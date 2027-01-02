import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary Pure, stateless normalization and formatting helpers translating Brain ACP transcript
 * fields and stream frames into canonical payloads for {@link AgentOS.util.SeatTranscriptTranslator}
 * and {@link AgentOS.view.fleet.conversation.MessageView}.
 *
 * Isolates Brain wire-shape parsing, content-block summarization, permission/plan payload shaping,
 * and structured turn-origin classification (`cockpit`, `operator`, `wake`, and `author`) away from
 * the stateful sequence/offset tracking state machine. Never guesses wake turns from prose text.
 *
 * @class AgentOS.util.SeatTranscriptFormat
 * @extends Neo.core.Base
 */
class SeatTranscriptFormat extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatTranscriptFormat'
         * @protected
         */
        className: 'AgentOS.util.SeatTranscriptFormat'
    }

    /**
     * @summary Returns a non-empty string value, or `null` otherwise.
     * @param {*} value
     * @returns {String|null}
     * @static
     */
    static nonEmptyString(value) {
        return typeof value === 'string' && value.length > 0 ? value : null
    }

    /**
     * @summary Returns a trimmed non-empty string value, or `null` otherwise.
     * @param {*} value
     * @returns {String|null}
     * @static
     */
    static trimmedString(value) {
        if (typeof value !== 'string') return null;

        const trimmed = value.trim();

        return trimmed.length > 0 ? trimmed : null
    }

    /**
     * @summary Serializes tool input arguments deterministically to a JSON or text string.
     * @param {*} rawInput
     * @returns {String}
     * @static
     */
    static serializeToolInput(rawInput) {
        if (rawInput === null || rawInput === undefined) return '';
        if (typeof rawInput === 'string') return rawInput;

        try {
            return JSON.stringify(rawInput)
        } catch {
            return String(rawInput)
        }
    }

    /**
     * @summary Extracts human-readable text from ACP content blocks or raw tool output without
     * dumping unnecessary wire wrappers when plain text content is carried inside.
     * @param {*} value
     * @returns {*}
     * @static
     */
    static extractReadableContent(value) {
        if (value === null || value === undefined) return null;
        if (typeof value === 'string') return value;

        if (Array.isArray(value)) {
            const lines = [];

            for (const item of value) {
                if (typeof item === 'string') {
                    lines.push(item)
                } else if (item && typeof item === 'object') {
                    if (item.type === 'text' && typeof item.text === 'string') {
                        lines.push(item.text)
                    } else if (item.type === 'content' && item.content?.type === 'text' && typeof item.content.text === 'string') {
                        lines.push(item.content.text)
                    } else if (item.type === 'diff' && typeof item.path === 'string') {
                        lines.push(`Updated ${item.path}`)
                    } else if (typeof item.text === 'string') {
                        lines.push(item.text)
                    }
                }
            }

            if (lines.length === value.length && lines.length > 0) {
                return lines.join('\n')
            }
        }

        if (value && typeof value === 'object' && value.truncated === true && typeof value.preview === 'string') {
            const sizeLabel = Number.isFinite(value.bytes) ? ` (${value.bytes} bytes total)` : '';

            return `${value.preview}\n… truncated${sizeLabel}`
        }

        return value
    }

    /**
     * @summary Builds the human-facing question summary for a Brain `permission` transcript entry.
     * @param {Object} entry
     * @returns {String}
     * @static
     */
    static formatPermissionQuestion(entry) {
        if (typeof entry.asked === 'string' && entry.asked.trim()) {
            return entry.asked.trim()
        }

        if (entry.asked && typeof entry.asked === 'object' && typeof entry.asked.summary === 'string' && entry.asked.summary.trim()) {
            return entry.asked.summary.trim()
        }

        if (typeof entry.toolCall?.title === 'string' && entry.toolCall.title.trim()) {
            return entry.toolCall.title.trim()
        }

        return 'Permission requested'
    }

    /**
     * @summary Builds a structured resolution payload when a permission entry carries a recorded answer.
     * @param {Object} entry
     * @returns {Object|null}
     * @static
     */
    static buildPermissionResolution(entry) {
        const hasDecision = Boolean(
            entry.outcome ||
            entry.optionId ||
            entry.option ||
            entry.decidedAt ||
            entry.decidedBy
        );

        if (!hasDecision) return null;

        return {
            decidedAt: entry.decidedAt ?? null,
            decidedBy: entry.decidedBy ?? null,
            option   : entry.option && typeof entry.option === 'object'
                ? {
                    kind    : entry.option.kind ?? null,
                    name    : entry.option.name ?? entry.option.optionId ?? null,
                    optionId: entry.option.optionId ?? null
                }
                : null,
            optionId: entry.optionId ?? entry.option?.optionId ?? null,
            outcome : entry.outcome ?? null,
            reason  : entry.reason ?? null
        }
    }

    /**
     * @summary Builds the canonical AG-UI interrupt object for one Brain `permission` entry.
     * @param {Object}      entry
     * @param {Object}      options
     * @param {String}      options.interruptId
     * @param {Object|null} [options.toolCall=null]
     * @param {String|null} [options.toolCallId=null]
     * @returns {Object}
     * @static
     */
    static buildPermissionInterrupt(entry, {interruptId, toolCall=null, toolCallId=null}) {
        return {
            id        : interruptId,
            message   : SeatTranscriptFormat.formatPermissionQuestion(entry),
            metadata  : {
                asked    : entry.asked ?? null,
                options  : Array.isArray(entry.options)
                    ? entry.options.map(opt => (opt && typeof opt === 'object' ? {...opt} : opt))
                    : [],
                requestId: entry.requestId ?? null,
                toolCall : toolCall ? {...toolCall} : null
            },
            reason    : entry.reason ?? null,
            resolution: SeatTranscriptFormat.buildPermissionResolution(entry),
            toolCallId: toolCallId ?? null
        }
    }

    /**
     * @summary Builds normalized metadata attached to a `toolCall` part from progress or committed frames.
     * @param {Object} source
     * @returns {Object|null}
     * @static
     */
    static buildToolMetadata(source) {
        const metadata = {};

        if (source.toolKind ?? source.kind) {
            const kind = source.toolKind ?? (source.kind !== 'tool_call' ? source.kind : null);

            if (kind) metadata.toolKind = kind
        }

        if (Array.isArray(source.locations) && source.locations.length > 0) {
            metadata.locations = source.locations.map(loc => (loc && typeof loc === 'object' ? {...loc} : loc))
        }

        if (source.interrupted === true) {
            metadata.interrupted = true
        }

        return Object.keys(metadata).length > 0 ? metadata : null
    }

    /**
     * @summary Builds normalized plan snapshot content for an AG-UI `ACTIVITY_SNAPSHOT` event.
     * @param {Object}  plan
     * @param {Object}  [options={}]
     * @param {Boolean} [options.removed=false]
     * @returns {Object}
     * @static
     */
    static buildPlanSnapshotContent(plan, {removed=false}={}) {
        const
            planId   = SeatTranscriptFormat.nonEmptyString(plan.planId),
            planType = plan.planType === 'markdown' ? 'markdown' : 'items',
            spilled  = Boolean(plan.entries && !Array.isArray(plan.entries) && plan.entries.truncated);

        return {
            content  : planType === 'markdown' ? (typeof plan.content === 'string' ? plan.content : '') : null,
            count    : Number.isInteger(plan.count) ? plan.count : (Array.isArray(plan.entries) ? plan.entries.length : null),
            entries  : Array.isArray(plan.entries)
                ? plan.entries.map(item => (item && typeof item === 'object' ? {...item} : {content: String(item ?? ''), status: 'pending'}))
                : [],
            path     : SeatTranscriptFormat.nonEmptyString(plan.path),
            planId,
            planType,
            preview  : spilled && typeof plan.entries.preview === 'string' ? plan.entries.preview : null,
            removed  : Boolean(removed),
            truncated: spilled
        }
    }

    /**
     * @summary Builds optional message metadata from durable message fields without parsing prose.
     * @param {Object} entry
     * @returns {Object|null}
     * @static
     */
    static buildMessageMetadata(entry) {
        const metadata = {};

        if (entry.interrupted === true) {
            metadata.interrupted = true
        }

        if (entry.replayed === true) {
            metadata.replayed = true
        }

        // Preserve structured origin fields verbatim when supplied by Brain; never guess from prose.
        if (entry.source != null) metadata.source = entry.source;
        if (entry.author != null) metadata.author = entry.author;

        return Object.keys(metadata).length > 0 ? metadata : null
    }

    /**
     * @summary Classifies structured user-turn origin metadata into a canonical rendering bucket.
     *
     * Treats `source === 'wake'` strictly as a wake turn (`origin: 'wake'`). Treats both
     * `source === 'cockpit'` and legacy `source === 'operator'` — as well as any non-`'wake'`
     * user turn carrying a structured `author` — as a cockpit/person-sent turn (`origin: 'cockpit'`).
     * Unstamped user turns return `origin: null` so the renderer falls back honestly to default role text.
     * @param {Object|null} record Chat message record
     * @returns {{author: String|null, label: String|null, origin: String|null, source: String|null}}
     * @static
     */
    static classifyTurnOrigin(record) {
        if (!record || record.role !== 'user') {
            return {author: null, label: null, origin: null, source: null}
        }

        const
            metadata   = record.metadata && typeof record.metadata === 'object' ? record.metadata : null,
            rawSource  = SeatTranscriptFormat.trimmedString(metadata?.source),
            sourceKey  = rawSource ? rawSource.toLowerCase() : null,
            author     = SeatTranscriptFormat.trimmedString(metadata?.author);

        if (sourceKey === 'wake') {
            return {
                author,
                label : author ? `Wake · ${author}` : 'Wake',
                origin: 'wake',
                source: rawSource
            }
        }

        if (sourceKey === 'cockpit' || sourceKey === 'operator' || (sourceKey !== 'wake' && author)) {
            return {
                author,
                label : author ? `Cockpit · ${author}` : 'Cockpit',
                origin: 'cockpit',
                source: rawSource
            }
        }

        if (rawSource) {
            return {
                author: null,
                label : Neo.capitalize(rawSource),
                origin: 'other',
                source: rawSource
            }
        }

        return {author: null, label: null, origin: null, source: null}
    }

    /**
     * @summary Extracts a safe string message from a `turn_end` error value.
     * @param {*} error
     * @returns {String}
     * @static
     */
    static formatTurnError(error) {
        if (typeof error === 'string' && error.trim()) return error.trim();
        if (error && typeof error === 'object' && typeof error.message === 'string' && error.message.trim()) {
            return error.message.trim()
        }

        return 'Turn failed'
    }

    /**
     * @summary Formats non-text content blocks into a readable fallback line when a message has empty `text`.
     * @param {*} blocks
     * @returns {String}
     * @static
     */
    static summarizeBlocks(blocks) {
        if (!Array.isArray(blocks) || blocks.length === 0) return '';

        return blocks.map(block => {
            if (typeof block === 'string') return block;
            if (!block || typeof block !== 'object') return '';
            if (typeof block.text === 'string') return block.text;
            if (typeof block.preview === 'string') return block.preview;
            if (block.type === 'resource' && typeof block.uri === 'string') return `[Resource: ${block.uri}]`;
            if (block.type === 'image') return `[Image${block.mimeType ? `: ${block.mimeType}` : ''}]`;

            return block.type ? `[${block.type}]` : ''
        }).filter(Boolean).join('\n')
    }

    /**
     * @summary Parses a stream frame's `data` field (object or JSON string) safely.
     * @param {Object|null} frame
     * @returns {{ok: Boolean, payload: *}}
     * @static
     */
    static parseStreamFramePayload(frame) {
        let payload = frame?.data ?? null;

        if (typeof payload === 'string') {
            try {
                payload = JSON.parse(payload)
            } catch {
                return {ok: false, payload: null}
            }
        }

        return {ok: true, payload}
    }
}

export default Neo.setupClass(SeatTranscriptFormat);
