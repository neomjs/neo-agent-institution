import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

const
    commandKeys              = Object.freeze(['command', 'cmd', 'script']),
    explicitInvisiblePoints  = new Set([
        0x00A0, 0x00AD, 0x034F, 0x061C, 0x115F, 0x1160, 0x1680, 0x17B4,
        0x17B5, 0x180B, 0x180C, 0x180D, 0x180E, 0x2800, 0x3000, 0x3164,
        0xFEFF, 0xFFA0, 0x1D159
    ]),
    pathArrayKeys            = Object.freeze(['paths', 'files', 'targets']),
    pathScalarKeys           = Object.freeze([
        'path', 'filePath', 'file_path', 'filepath',
        'target', 'targetPath', 'source', 'sourcePath',
        'destination', 'dest', 'cwd', 'dir', 'directory'
    ]),
    unicodeHiddenRe          = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/**
 * @summary Pure, stateless normalization and formatting helpers translating Brain ACP transcript
 * fields and stream frames into canonical payloads for {@link AgentOS.util.SeatTranscriptTranslator}
 * and {@link AgentOS.view.fleet.conversation.MessageView}.
 *
 * Isolates Brain wire-shape parsing, truncated spill-descriptor handling, content-block
 * summarization, permission/plan payload shaping, and structured turn-origin classification
 * without guessing wake turns from prose text.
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
     * @summary Builds the canonical AG-UI interrupt object for one live pending permission request
     * returned by `listPermissionRequests` or a live `permission_request` stream event.
     * @param {Object} request
     * @param {Object} options
     * @param {String} options.interruptId
     * @returns {Object}
     * @static
     */
    static buildLivePermissionInterrupt(request, {interruptId}) {
        let details = SeatTranscriptFormat.normalizePermissionDetails(request),
            options = SeatTranscriptFormat.normalizePermissionOptions(request?.options);

        return {
            id        : interruptId,
            message   : details.summary,
            metadata  : {
                asked    : details,
                options,
                requestId: SeatTranscriptFormat.nonEmptyString(request?.requestId),
                seatId   : SeatTranscriptFormat.nonEmptyString(request?.seatId),
                sessionId: SeatTranscriptFormat.nonEmptyString(request?.sessionId),
                since    : SeatTranscriptFormat.nonEmptyString(request?.since),
                timeoutMs: Number.isFinite(request?.timeoutMs) ? request.timeoutMs : null,
                toolCall : request?.toolCall && typeof request.toolCall === 'object' ? {...request.toolCall} : null
            },
            reason    : 'permission',
            resolution: null,
            toolCallId: SeatTranscriptFormat.nonEmptyString(request?.toolCallId ?? request?.toolCall?.toolCallId)
        }
    }

    /**
     * @summary Builds optional message metadata from durable message fields without parsing prose.
     * @param {Object} entry
     * @returns {Object|null}
     * @static
     */
    static buildMessageMetadata(entry) {
        let metadata = {};

        if (entry.interrupted === true) metadata.interrupted = true;
        if (entry.replayed === true)    metadata.replayed    = true;
        if (entry.source != null)       metadata.source      = entry.source;
        if (entry.author != null)       metadata.author      = entry.author;

        return Object.keys(metadata).length > 0 ? metadata : null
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
        let details = SeatTranscriptFormat.normalizePermissionDetails(entry);

        return {
            id        : interruptId,
            message   : details.summary,
            metadata  : {
                asked    : details,
                options  : SeatTranscriptFormat.normalizePermissionOptions(entry.options),
                requestId: SeatTranscriptFormat.nonEmptyString(entry.requestId),
                seatId   : SeatTranscriptFormat.nonEmptyString(entry.seatId ?? entry.agentId),
                sessionId: SeatTranscriptFormat.nonEmptyString(entry.sessionId),
                since    : SeatTranscriptFormat.nonEmptyString(entry.since),
                toolCall : toolCall ? {...toolCall} : null
            },
            reason    : entry.reason ?? 'permission',
            resolution: SeatTranscriptFormat.buildPermissionResolution(entry),
            toolCallId: toolCallId ?? SeatTranscriptFormat.nonEmptyString(entry.toolCallId)
        }
    }

    /**
     * @summary Builds a structured resolution payload when a permission entry or answer carries a recorded decision.
     * @param {Object} entry
     * @returns {Object|null}
     * @static
     */
    static buildPermissionResolution(entry) {
        if (!entry || typeof entry !== 'object') return null;

        let hasDecision = Boolean(
            entry.outcome || entry.optionId || entry.option || entry.decidedAt || entry.decidedBy ||
            (entry.status && ['already-answered', 'answered', 'cancelled', 'gone', 'timed-out'].includes(entry.status))
        );

        if (!hasDecision) return null;

        let rawOpt     = entry.option && typeof entry.option === 'object' ? entry.option : null,
            optionId   = SeatTranscriptFormat.nonEmptyString(entry.optionId ?? rawOpt?.optionId),
            optionName = rawOpt
                ? SeatTranscriptFormat.revealInvisibleChars(typeof rawOpt.name === 'string' && rawOpt.name.length > 0 ? rawOpt.name : (rawOpt.optionId ?? '')).text
                : null,
            outcome    = entry.outcome
                ?? (entry.status === 'cancelled' || entry.status === 'gone' ? 'cancelled' : (optionId ? 'selected' : 'cancelled'));

        return {
            decidedAt : entry.decidedAt ?? null,
            decidedBy : entry.decidedBy ? SeatTranscriptFormat.revealInvisibleChars(String(entry.decidedBy)).text : null,
            option    : rawOpt
                ? {
                    kind    : SeatTranscriptFormat.trimmedString(rawOpt.kind),
                    name    : optionName || optionId,
                    optionId: rawOpt.optionId ?? optionId
                }
                : null,
            optionId,
            outcome,
            reason    : entry.reason ? SeatTranscriptFormat.revealInvisibleChars(String(entry.reason)).text : null,
            resolvedAt: entry.resolvedAt ?? entry.decidedAt ?? null,
            status    : entry.status ?? null
        }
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
        let planId   = SeatTranscriptFormat.nonEmptyString(plan.planId),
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
     * @summary Builds normalized metadata attached to a `toolCall` part from progress or committed frames.
     * @param {Object} source
     * @returns {Object|null}
     * @static
     */
    static buildToolMetadata(source) {
        let metadata = {},
            kind     = source.toolKind ?? (source.kind && source.kind !== 'tool_call' ? source.kind : null);

        if (kind) metadata.toolKind = kind;
        if (Array.isArray(source.locations) && source.locations.length > 0) {
            metadata.locations = source.locations.map(loc => (loc && typeof loc === 'object' ? {...loc} : loc))
        }
        if (source.interrupted === true) metadata.interrupted = true;

        return Object.keys(metadata).length > 0 ? metadata : null
    }

    /**
     * @summary Classifies structured user-turn origin metadata into a canonical rendering bucket.
     * @param {Object|null} record Chat message record
     * @returns {{author: String|null, label: String|null, origin: String|null, source: String|null}}
     * @static
     */
    static classifyTurnOrigin(record) {
        if (!record || record.role !== 'user') {
            return {author: null, label: null, origin: null, source: null}
        }

        let metadata  = record.metadata && typeof record.metadata === 'object' ? record.metadata : null,
            rawSource = SeatTranscriptFormat.trimmedString(metadata?.source),
            sourceKey = rawSource ? rawSource.toLowerCase() : null,
            author    = SeatTranscriptFormat.trimmedString(metadata?.author);

        if (sourceKey === 'wake') {
            return {author, label: author ? `Wake · ${author}` : 'Wake', origin: 'wake', source: rawSource}
        }

        if (sourceKey === 'cockpit' || sourceKey === 'operator' || (sourceKey !== 'wake' && author)) {
            return {author, label: author ? `Cockpit · ${author}` : 'Cockpit', origin: 'cockpit', source: rawSource}
        }

        if (rawSource) {
            return {author: null, label: Neo.capitalize(rawSource), origin: 'other', source: rawSource}
        }

        return {author: null, label: null, origin: null, source: null}
    }

    /**
     * @summary Extracts message or thought text from a committed transcript entry, recognizing
     * plain strings, Brain spill descriptors (`{artifact, bytes, preview, truncated: true}`), and
     * block fallbacks without silently discarding truncated objects.
     * @param {Object|null} entry Committed Brain transcript entry
     * @returns {{bytes: Number|null, text: String, truncated: Boolean}}
     * @static
     */
    static extractEntryText(entry) {
        if (!entry || typeof entry !== 'object') return {bytes: null, text: '', truncated: false};

        let rawText = entry.text;

        if (typeof rawText === 'string') {
            return {
                bytes    : Number.isFinite(entry.bytes) ? entry.bytes : null,
                text     : rawText.length > 0 ? rawText : SeatTranscriptFormat.summarizeBlocks(entry.blocks),
                truncated: entry.truncated === true
            }
        }

        if (rawText && typeof rawText === 'object') {
            let preview = typeof rawText.preview === 'string'
                ? rawText.preview
                : (typeof rawText.text === 'string' ? rawText.text : '');

            return {
                bytes    : Number.isFinite(rawText.bytes) ? rawText.bytes : (Number.isFinite(entry.bytes) ? entry.bytes : null),
                text     : preview.length > 0 ? preview : SeatTranscriptFormat.summarizeBlocks(entry.blocks),
                truncated: rawText.truncated === true || entry.truncated === true
            }
        }

        return {bytes: null, text: SeatTranscriptFormat.summarizeBlocks(entry.blocks), truncated: false}
    }

    /**
     * @summary Extracts human-readable text from ACP content blocks or raw tool output without
     * dumping unnecessary wire wrappers when plain text content is carried inside.
     * @param {*} value
     * @returns {*}
     * @static
     */
    static extractReadableContent(value) {
        if (value === null || value === undefined || typeof value === 'string') return value ?? null;

        if (Array.isArray(value)) {
            let lines = [];

            for (const item of value) {
                if (typeof item === 'string') {
                    lines.push(item)
                } else if (item && typeof item === 'object') {
                    if (item.type === 'text' && typeof item.text === 'string')                                       lines.push(item.text);
                    else if (item.type === 'content' && item.content?.type === 'text' && typeof item.content.text === 'string') lines.push(item.content.text);
                    else if (item.type === 'diff' && typeof item.path === 'string')                                  lines.push(`Updated ${item.path}`);
                    else if (typeof item.text === 'string')                                                          lines.push(item.text)
                }
            }

            if (lines.length === value.length && lines.length > 0) return lines.join('\n')
        }

        if (value && typeof value === 'object' && value.truncated === true && typeof value.preview === 'string') {
            let sizeLabel = Number.isFinite(value.bytes) ? ` (${SeatTranscriptFormat.formatByteCount(value.bytes)} total)` : '';

            return `${value.preview}\n… truncated${sizeLabel}`
        }

        return value
    }

    /**
     * @summary Formats a byte length in plain human-readable form (for example `20,018 bytes (19.5 KB)`).
     * @param {Number} bytes Non-negative byte count
     * @returns {String}
     * @static
     */
    static formatByteCount(bytes) {
        let count = Math.max(0, Math.round(Number(bytes) || 0)),
            exact = `${count.toLocaleString('en-US')} ${count === 1 ? 'byte' : 'bytes'}`;

        if (count < 1024)        return exact;
        if (count < 1024 * 1024) return `${exact} (${(count / 1024).toFixed(1)} KB)`;

        return `${exact} (${(count / (1024 * 1024)).toFixed(1)} MB)`
    }

    /**
     * @summary Extracts a command string strictly from structured toolCall fields, never from `title`.
     * @param {Object|null} toolCall
     * @returns {String|null}
     * @static
     */
    static extractStructuredCommand(toolCall) {
        if (!toolCall || typeof toolCall !== 'object') return null;

        let rawInput = toolCall.rawInput && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput)
                ? toolCall.rawInput
                : null,
            sources  = [toolCall, rawInput].filter(Boolean);

        for (const source of sources) {
            if (Array.isArray(source.argv) && source.argv.length > 0) {
                let tokens = source.argv.filter(item => typeof item === 'string' && item.length > 0);

                if (tokens.length > 0) return tokens.join(' ')
            }

            for (const key of commandKeys) {
                let value = source[key];

                if (typeof value === 'string' && value.length > 0) {
                    if (Array.isArray(source.args) && source.args.length > 0) {
                        let args = source.args.filter(item => typeof item === 'string' && item.length > 0);

                        if (args.length > 0) return `${value} ${args.join(' ')}`
                    }

                    return value
                }

                if (Array.isArray(value) && value.length > 0) {
                    let tokens = value.filter(item => typeof item === 'string' && item.length > 0);

                    if (tokens.length > 0) return tokens.join(' ')
                }
            }
        }

        return null
    }

    /**
     * @summary Extracts deduplicated target paths strictly from structured `locations` and `rawInput`, never from `title`.
     * @param {Object|null} toolCall
     * @returns {String[]}
     * @static
     */
    static extractStructuredPaths(toolCall) {
        if (!toolCall || typeof toolCall !== 'object') return [];

        let seen   = new Set(),
            result = [],
            add    = value => {
                if (typeof value === 'string' && value.length > 0 && !seen.has(value)) {
                    seen.add(value);
                    result.push(value)
                }
            };

        if (Array.isArray(toolCall.locations)) {
            for (const loc of toolCall.locations) {
                if (typeof loc === 'string') add(loc);
                else if (loc && typeof loc === 'object') add(loc.path)
            }
        }

        let rawInput = toolCall.rawInput && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput)
                ? toolCall.rawInput
                : null,
            sources  = [toolCall, rawInput].filter(Boolean);

        for (const source of sources) {
            for (const key of pathScalarKeys) {
                if (typeof source[key] === 'string') add(source[key])
            }

            for (const key of pathArrayKeys) {
                if (Array.isArray(source[key])) {
                    for (const item of source[key]) {
                        if (typeof item === 'string') add(item);
                        else if (item && typeof item === 'object') add(item.path)
                    }
                }
            }
        }

        return result
    }

    /**
     * @summary Builds the human-facing question summary for a Brain `permission` transcript entry
     * strictly from structured `kind`, `command`, `paths`, and `details` (never the agent's `title`).
     * @param {Object} entry
     * @returns {String}
     * @static
     */
    static formatPermissionQuestion(entry) {
        return SeatTranscriptFormat.normalizePermissionDetails(entry).summary
    }

    /**
     * @summary Formats a truncated history text preview with a plain-word notice naming the full length.
     * @param {Object}      data
     * @param {Number|null} [data.bytes=null] Full byte length before truncation
     * @param {String}      [data.text='']    Leading preview text
     * @returns {String}
     * @static
     */
    static formatTruncatedText({bytes=null, text=''}={}) {
        let notice = Number.isFinite(bytes)
            ? `[Truncated in transcript history — full text was ${SeatTranscriptFormat.formatByteCount(bytes)}.]`
            : '[Truncated in transcript history.]';

        return text.length > 0 ? `${text}\n\n${notice}` : notice
    }

    /**
     * @summary Extracts a concrete, safe failure reason string from a `turn_end` error value.
     * @param {*}      error
     * @param {String} [fallback='Turn failed'] Fallback message when `error` carries no text
     * @returns {String}
     * @static
     */
    static formatTurnError(error, fallback='Turn failed') {
        let direct = SeatTranscriptFormat.trimmedString(error);

        if (direct) return direct;

        if (error && typeof error === 'object') {
            if (error.truncated === true && typeof error.preview === 'string') {
                return SeatTranscriptFormat.formatTruncatedText({
                    bytes: Number.isFinite(error.bytes) ? error.bytes : null,
                    text : error.preview.trim()
                })
            }

            let nested = SeatTranscriptFormat.trimmedString(error.message)
                ?? SeatTranscriptFormat.trimmedString(error.reason)
                ?? SeatTranscriptFormat.trimmedString(error.error);

            if (nested) return nested;
            if (error.error && typeof error.error === 'object') {
                return SeatTranscriptFormat.formatTurnError(error.error, fallback)
            }
        }

        return fallback
    }

    /**
     * @summary Reports whether one Unicode character is an invisible, control, format, bidi-override,
     * or non-ASCII whitespace code point that must be revealed visibly as `[U+XXXX]`.
     * @param {String} char Single Unicode scalar
     * @param {Number} [cp=char.codePointAt(0)] Numeric code point
     * @returns {Boolean}
     * @static
     */
    static isHiddenCodePoint(char, cp=char.codePointAt(0)) {
        if (cp === 0x20) return false;
        if (cp <= 0x1F || (cp >= 0x7F && cp <= 0x9F)) return true;
        if (cp >= 0x2000 && cp <= 0x200F) return true;
        if (cp >= 0x2028 && cp <= 0x202F) return true;
        if (cp >= 0x205F && cp <= 0x206F) return true;
        if (cp >= 0xFE00 && cp <= 0xFE0F) return true;
        if (cp >= 0xFFF0 && cp <= 0xFFFF) return true;
        if (cp >= 0x1D173 && cp <= 0x1D17A) return true;
        if (cp >= 0xE0000 && cp <= 0xE01EF) return true;
        if (explicitInvisiblePoints.has(cp)) return true;

        return unicodeHiddenRe.test(char)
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
     * @summary Builds normalized structured permission details strictly from `kind`, `command`,
     * `paths`, and `details` (never consulting untrusted agent `title` or `agentTitle`), revealing
     * any raw invisible/bidi characters as `[U+XXXX]` without double-escaping existing markers.
     * @param {Object|null} source Permission entry, request, or interrupt metadata bag
     * @returns {{command: String|null, details: String|null, hasHiddenCharacters: Boolean, hiddenCodePoints: String[], kind: String, paths: String[], summary: String}}
     * @static
     */
    static normalizePermissionDetails(source) {
        let asked    = source?.asked && typeof source.asked === 'object' ? source.asked : null,
            toolCall = source?.toolCall && typeof source.toolCall === 'object' ? source.toolCall : null,
            hidden   = new Set(),
            collect  = list => {
                if (Array.isArray(list)) {
                    for (const code of list) {
                        if (typeof code === 'string' && code.trim()) hidden.add(code.trim())
                    }
                }
            },
            reveal   = text => {
                let res = SeatTranscriptFormat.revealInvisibleChars(text);

                collect(res.hiddenCodePoints);
                return res.text
            };

        collect(asked?.hiddenCodePoints);
        collect(source?.hiddenCodePoints);

        let rawKind = SeatTranscriptFormat.trimmedString(asked?.kind)
                ?? SeatTranscriptFormat.trimmedString(source?.kind !== 'permission' ? source?.kind : null)
                ?? SeatTranscriptFormat.trimmedString(toolCall?.kind)
                ?? 'action',
            kind    = reveal(rawKind),
            rawCmd  = SeatTranscriptFormat.nonEmptyString(asked?.command)
                ?? SeatTranscriptFormat.nonEmptyString(source?.command)
                ?? SeatTranscriptFormat.extractStructuredCommand(toolCall),
            command = rawCmd !== null ? reveal(rawCmd) : null,
            rawPath = Array.isArray(asked?.paths) && asked.paths.length > 0
                ? asked.paths
                : (Array.isArray(source?.paths) && source.paths.length > 0
                    ? source.paths
                    : SeatTranscriptFormat.extractStructuredPaths(toolCall)),
            paths   = rawPath
                .filter(item => typeof item === 'string' && item.length > 0)
                .map(item => reveal(item)),
            rawDet  = SeatTranscriptFormat.nonEmptyString(asked?.details)
                ?? SeatTranscriptFormat.nonEmptyString(source?.details),
            details = rawDet !== null ? reveal(rawDet) : null,
            summary;

        if (command !== null || paths.length > 0) {
            if (command !== null && paths.length > 0) {
                summary = `${kind}: ${command} [${paths.join(', ')}]`
            } else if (command !== null) {
                summary = `${kind}: ${command}`
            } else {
                summary = `${kind}: ${paths.join(', ')}`
            }
        } else if (details !== null) {
            summary = `${kind}: ${details}`
        } else if (typeof source?.asked === 'string' && source.asked.trim().length > 0) {
            summary = reveal(source.asked.trim())
        } else if (typeof asked?.summary === 'string' && asked.summary.trim().length > 0) {
            summary = reveal(asked.summary.trim())
        } else {
            summary = `${kind} (no command or paths provided)`
        }

        let hiddenCodePoints = [...hidden].sort();

        return {
            command,
            details,
            hasHiddenCharacters: Boolean(asked?.hasHiddenCharacters || source?.hasHiddenCharacters || hiddenCodePoints.length > 0),
            hiddenCodePoints,
            kind,
            paths,
            summary
        }
    }

    /**
     * @summary Normalizes offered permission options preserving verbatim `optionId`, `kind`, and
     * revealed `name` (falling back to `optionId` when unnamed).
     * @param {Object[]|null|undefined} options
     * @returns {Array<{kind: String|null, name: String, optionId: String}>}
     * @static
     */
    static normalizePermissionOptions(options) {
        if (!Array.isArray(options)) return [];

        let normalized = [];

        for (const option of options) {
            if (!option || typeof option !== 'object') continue;

            let optionId = SeatTranscriptFormat.nonEmptyString(option.optionId);

            if (!optionId) continue;

            let rawLabel = SeatTranscriptFormat.nonEmptyString(option.name) ?? SeatTranscriptFormat.nonEmptyString(option.label) ?? optionId;

            normalized.push({
                kind    : SeatTranscriptFormat.trimmedString(option.kind),
                name    : SeatTranscriptFormat.revealInvisibleChars(rawLabel).text,
                optionId
            })
        }

        return normalized
    }

    /**
     * @summary Replaces every invisible, control, format, bidi-override, and non-ASCII whitespace
     * character with an explicit `[U+XXXX]` marker while passing printable ASCII (including already
     * formatted `[U+XXXX]` markers) through untouched so values are never double-escaped.
     * @param {*} input
     * @returns {{hiddenCodePoints: String[], text: String}}
     * @static
     */
    static revealInvisibleChars(input) {
        if (typeof input !== 'string' || input.length === 0) {
            return {hiddenCodePoints: [], text: ''}
        }

        let found = new Set(),
            parts = [];

        for (const char of input) {
            let cp = char.codePointAt(0);

            if (SeatTranscriptFormat.isHiddenCodePoint(char, cp)) {
                let label = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

                found.add(label);
                parts.push(`[${label}]`)
            } else {
                parts.push(char)
            }
        }

        return {
            hiddenCodePoints: [...found].sort(),
            text            : parts.join('')
        }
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
     * @summary Returns a trimmed non-empty string value, or `null` otherwise.
     * @param {*} value
     * @returns {String|null}
     * @static
     */
    static trimmedString(value) {
        if (typeof value !== 'string') return null;

        let trimmed = value.trim();

        return trimmed.length > 0 ? trimmed : null
    }
}

export default Neo.setupClass(SeatTranscriptFormat);
