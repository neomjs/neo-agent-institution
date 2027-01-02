import Base                 from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import SeatStreamReconciler from './SeatStreamReconciler.mjs';
import SeatTranscriptFormat from './SeatTranscriptFormat.mjs';

/**
 * @summary Pure, view-free and store-free translator converting Brain ACP transcript entries and
 * live `openSeatStream` frames into canonical AG-UI events for {@link AgentOS.fleet.SeatEventReducer}.
 *
 * Guarantees identical message records whether a session is read from durable history
 * (`readTranscript`) or streamed live (`openSeatStream` across both packaged-shell IPC envelopes
 * and direct HTTP SSE frames). Deduplicates repeated committed entries by per-session `seq`,
 * delegates chunked text/thought `offset` deduplication and commit reconciliation to
 * {@link AgentOS.util.SeatStreamReconciler}, reconciles live tools/plans against their durable
 * commits without duplication, and tracks the latest committed cursor for `gap` reconnects.
 *
 * @class AgentOS.util.SeatTranscriptTranslator
 * @extends Neo.core.Base
 */
class SeatTranscriptTranslator extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatTranscriptTranslator'
         * @protected
         */
        className: 'AgentOS.util.SeatTranscriptTranslator',
        /**
         * Optional seat identifier currently being translated.
         * @member {String|null} seatId=null
         */
        seatId: null,
        /**
         * Optional active ACP session identifier. Updated automatically from incoming entries or `ready`.
         * @member {String|null} sessionId=null
         */
        sessionId: null
    }

    /**
     * Lowest committed sequence number observed for the current session.
     * @member {Number|null} firstSeq=null
     */
    firstSeq = null
    /**
     * Highest committed sequence number observed per session id (`Map<String, Number>`).
     * @member {Map<String, Number>} lastSeqBySession=null
     * @protected
     */
    lastSeqBySession = null
    /**
     * Most recent `usage` payload observed in the current session, if any.
     * @member {Object|null} lastUsage=null
     */
    lastUsage = null
    /**
     * Open live tool calls awaiting terminal `tool_call` entries, keyed by `toolCallId`.
     * @member {Map<String, Object>} openTools=null
     * @protected
     */
    openTools = null
    /**
     * Seen committed sequence sets keyed by session id (`Map<String, Set<Number>>`).
     * @member {Map<String, Set<Number>>} seenSeqBySession=null
     * @protected
     */
    seenSeqBySession = null
    /**
     * Latest session title observed from `session_info` entries.
     * @member {String|null} sessionTitle=null
     */
    sessionTitle = null
    /**
     * Live text/thought chunk reconciler owned by this translator instance.
     * @member {AgentOS.util.SeatStreamReconciler|null} streamReconciler=null
     * @protected
     */
    streamReconciler = null
    /**
     * Per-turn deterministic part counters and run flags keyed by `${sessionKey}:t${turn}`.
     * @member {Map<String, Object>} turnStates=null
     * @protected
     */
    turnStates = null

    /**
     * @summary Initializes per-session tracking maps and the chunk stream reconciler.
     * @param {Object} config
     */
    construct(config) {
        super.construct(config);
        this.streamReconciler = Neo.create(SeatStreamReconciler);
        this.initState()
    }

    /**
     * @summary Initializes fresh internal tracking collections without discarding configured identity.
     * @protected
     */
    initState() {
        let me = this;

        me.firstSeq         = null;
        me.lastSeqBySession = new Map();
        me.lastUsage        = null;
        me.openTools        = new Map();
        me.seenSeqBySession = new Map();
        me.sessionTitle     = null;
        me.turnStates       = new Map();
        me.streamReconciler?.reset()
    }

    /**
     * @summary Resets all deduplication, stream, and turn tracking state for a fresh seat or session.
     * @param {Object}      [options={}]
     * @param {String|null} [options.seatId]
     * @param {String|null} [options.sessionId]
     */
    reset({seatId, sessionId}={}) {
        let me = this;

        if (seatId !== undefined)    me.seatId    = seatId;
        if (sessionId !== undefined) me.sessionId = sessionId;

        me.initState()
    }

    /**
     * @summary Destroys the owned stream reconciler alongside this translator.
     * @param {...*} args
     */
    destroy(...args) {
        this.streamReconciler?.destroy();
        this.streamReconciler = null;
        super.destroy(...args)
    }

    /**
     * @summary Returns the latest committed stream cursor for reconnects and `gap` recovery.
     * @returns {{firstSeq: Number|null, lastSeq: Number, sessionId: String|null}}
     */
    getCursor() {
        let me        = this,
            sessionId = me.sessionId,
            lastSeq   = sessionId ? (me.lastSeqBySession.get(sessionId) ?? 0) : (me.lastSeqBySession.get('default') ?? 0);

        return {
            firstSeq: me.firstSeq,
            lastSeq,
            sessionId
        }
    }

    /**
     * @summary Returns the canonical session key for deterministic IDs and per-session tracking.
     * @param {String|null|undefined} sessionId
     * @returns {String}
     * @protected
     */
    resolveSessionKey(sessionId) {
        const resolved = SeatTranscriptFormat.nonEmptyString(sessionId) ?? SeatTranscriptFormat.nonEmptyString(this.sessionId) ?? 'default';

        if (!this.sessionId && SeatTranscriptFormat.nonEmptyString(sessionId)) {
            this.sessionId = sessionId
        }

        return resolved
    }

    /**
     * @summary Returns (creating if needed) deterministic per-turn coordination state.
     * @param {String} sessionKey
     * @param {Number} turn
     * @returns {Object}
     * @protected
     */
    getTurnState(sessionKey, turn) {
        const
            turnNum = Number.isInteger(turn) && turn >= 0 ? turn : 0,
            key     = `${sessionKey}:t${turnNum}`;

        let state = this.turnStates.get(key);

        if (!state) {
            state = {
                assistantId        : `${key}:assistant`,
                hasAssistantMessage: false,
                key,
                runId              : key,
                runOpen            : false,
                sessionKey,
                textIndex          : 0,
                thoughtIndex       : 0,
                toolIndex          : 0,
                turn               : turnNum,
                userIndex          : 0
            };
            this.turnStates.set(key, state)
        }

        return state
    }

    /**
     * @summary Ensures an AG-UI run is open for `turnState`, emitting `RUN_STARTED` when needed.
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    ensureRunOpen(turnState, events) {
        if (!turnState.runOpen) {
            turnState.runOpen = true;
            events.push({
                runId   : turnState.runId,
                threadId: turnState.sessionKey,
                type    : 'RUN_STARTED'
            })
        }
    }

    /**
     * @summary Records a committed sequence number, returning `false` if this entry was already processed.
     * @param {String} sessionKey
     * @param {Number} seq
     * @returns {Boolean} `true` when new; `false` when duplicate.
     * @protected
     */
    admitSeq(sessionKey, seq) {
        if (!Number.isInteger(seq)) return true;

        let seen = this.seenSeqBySession.get(sessionKey);

        if (!seen) {
            seen = new Set();
            this.seenSeqBySession.set(sessionKey, seen)
        }

        if (seen.has(seq)) return false;

        seen.add(seq);

        const prevLast = this.lastSeqBySession.get(sessionKey) ?? 0;

        if (seq > prevLast) {
            this.lastSeqBySession.set(sessionKey, seq)
        }

        if (this.firstSeq === null || seq < this.firstSeq) {
            this.firstSeq = seq
        }

        return true
    }

    /**
     * @summary Translates an ordered array of durable Brain transcript entries (`readTranscript().entries`
     * or an `entries` stream payload) into AG-UI events.
     * @param {Object[]} entries
     * @returns {Object[]}
     */
    translateEntries(entries) {
        if (!Array.isArray(entries) || entries.length === 0) return [];

        const events = [];

        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue;

            for (const event of this.translateEntry(entry)) {
                events.push(event)
            }
        }

        return events
    }

    /**
     * @summary Alias for {@link #translateEntries} used when translating a history page from `readTranscript`.
     * @param {Object[]} entries
     * @returns {Object[]}
     */
    translateHistory(entries) {
        return this.translateEntries(entries)
    }

    /**
     * @summary Translates one durable Brain transcript entry into zero or more AG-UI events.
     * @param {Object} entry
     * @returns {Object[]}
     */
    translateEntry(entry) {
        if (!entry || typeof entry !== 'object') return [];

        const
            me         = this,
            sessionKey = me.resolveSessionKey(entry.sessionId);

        if (!me.admitSeq(sessionKey, entry.seq)) return [];

        const
            turn      = Number.isInteger(entry.turn) && entry.turn >= 0 ? entry.turn : 0,
            turnState = me.getTurnState(sessionKey, turn),
            events    = [];

        switch (entry.kind) {
            case 'message':      me.streamReconciler.translateCommittedMessage(entry, turnState, events, me); break;
            case 'thought':      me.streamReconciler.translateCommittedThought(entry, turnState, events, me); break;
            case 'tool_call':    me.translateCommittedToolCall(entry, turnState, events); break;
            case 'permission':   me.translatePermissionEntry(entry, turnState, events); break;
            case 'plan':         me.translatePlanPayload(entry, turnState, events, {removed: false, timestamp: entry.ts ?? null}); break;
            case 'plan_removed': me.translatePlanPayload(entry, turnState, events, {removed: true, timestamp: entry.ts ?? null}); break;
            case 'turn_end':     me.translateTurnEnd(entry, turnState, events); break;
            case 'session_info':
                if (typeof entry.title === 'string' && entry.title.trim()) {
                    me.sessionTitle = entry.title.trim()
                }
                break;
            case 'usage':
                if (entry.usage && typeof entry.usage === 'object') {
                    me.lastUsage = entry.usage
                }
                break;
            case 'config_option':
            case 'unknown':
            default:
                break
        }

        return events
    }

    /**
     * @summary Translates one `openSeatStream` frame (from either Electron shell transport or HTTP SSE)
     * into AG-UI events plus an optional stream control signal (`ready`, `gap`, `error`, `heartbeat`).
     * @param {Object|null} frame
     * @returns {{control: Object|null, events: Object[]}}
     */
    translateStreamFrame(frame) {
        if (!frame || typeof frame !== 'object') return {control: null, events: []};

        const {ok, payload} = SeatTranscriptFormat.parseStreamFramePayload(frame);

        if (!ok) return {control: null, events: []};

        return this.translateStreamEvent(frame.event ?? frame.type, payload, {
            id    : frame.id ?? null,
            seatId: frame.seatId ?? null
        })
    }

    /**
     * @summary Translates one named Brain stream event (`ready`, `entries`, `chunk`, `tool`, `plan`,
     * `gap`, `heartbeat`, `error`) and its parsed payload.
     * @param {String}      eventName
     * @param {Object|null} data
     * @param {Object}      [meta={}]
     * @returns {{control: Object|null, events: Object[]}}
     */
    translateStreamEvent(eventName, data, meta={}) {
        const me = this;

        switch (eventName) {
            case 'ready': {
                const sessionId = SeatTranscriptFormat.nonEmptyString(data?.sessionId);

                if (sessionId) me.sessionId = sessionId;

                return {
                    control: {
                        after    : Number.isInteger(data?.after) ? data.after : 0,
                        seatId   : data?.seatId ?? meta.seatId ?? me.seatId,
                        sessionId: sessionId ?? me.sessionId,
                        type     : 'ready'
                    },
                    events: []
                }
            }

            case 'entries':
                if (SeatTranscriptFormat.nonEmptyString(data?.sessionId)) {
                    me.resolveSessionKey(data.sessionId)
                }

                return {control: null, events: me.translateEntries(data?.entries ?? [])};

            case 'chunk':
                return {control: null, events: me.streamReconciler.translateLiveChunk(data, me)};

            case 'tool':
                return {control: null, events: me.translateLiveTool(data)};

            case 'plan':
                return {control: null, events: me.translateLivePlan(data)};

            case 'gap':
                return {
                    control: {
                        from: Number.isInteger(data?.from) ? data.from : me.getCursor().lastSeq + 1,
                        gap : true,
                        type: 'gap'
                    },
                    events: []
                };

            case 'error':
                return {
                    control: {
                        reason: typeof data?.reason === 'string' ? data.reason : 'Seat stream error',
                        status: Number.isInteger(data?.status) ? data.status : null,
                        type  : 'error'
                    },
                    events: []
                };

            case 'heartbeat':
                return {control: {type: 'heartbeat'}, events: []};

            default:
                return {control: null, events: []}
        }
    }

    /**
     * @summary Translates one live `tool` progress stream payload (`pending` / `in_progress`).
     * @param {Object|null} data
     * @returns {Object[]}
     * @protected
     */
    translateLiveTool(data) {
        const tool = data?.tool;

        if (!tool || typeof tool !== 'object') return [];

        const
            me            = this,
            sessionKey    = me.resolveSessionKey(data.sessionId),
            turn          = Number.isInteger(data.turn) && data.turn >= 0 ? data.turn : 0,
            turnState     = me.getTurnState(sessionKey, turn),
            toolCallId    = SeatTranscriptFormat.nonEmptyString(tool.toolCallId) ?? `${turnState.key}:tool:${turnState.toolIndex++}`,
            lastCommitted = me.lastSeqBySession.get(sessionKey) ?? 0;

        if (Number.isInteger(data.baseSeq) && data.baseSeq < lastCommitted && !me.openTools.has(toolCallId)) {
            return []
        }

        const events = [];

        me.ensureToolCallOpened(tool, toolCallId, turnState, events, {markRunning: tool.status === 'in_progress'});
        return events
    }

    /**
     * @summary Opens or updates an in-flight tool call in `openTools`, emitting `TOOL_CALL_START`,
     * `TOOL_CALL_ARGS` (only on new or changed args), and optionally `TOOL_CALL_END`.
     * @param {Object}      tool
     * @param {String}      toolCallId
     * @param {Object}      turnState
     * @param {Object[]}    events
     * @param {Object}      [options={}]
     * @param {Boolean}     [options.markRunning=false]
     * @param {String|null} [options.timestamp=null]
     * @returns {Object} Tracked tool state.
     * @protected
     */
    ensureToolCallOpened(tool, toolCallId, turnState, events, {markRunning=false, timestamp=null}={}) {
        const
            me       = this,
            name     = SeatTranscriptFormat.nonEmptyString(tool.title)
                ?? SeatTranscriptFormat.nonEmptyString(tool.toolKind)
                ?? SeatTranscriptFormat.nonEmptyString(tool.kind !== 'tool_call' ? tool.kind : null)
                ?? toolCallId,
            argsText = SeatTranscriptFormat.serializeToolInput(tool.rawInput),
            metadata = SeatTranscriptFormat.buildToolMetadata(tool);

        let state = me.openTools.get(toolCallId);

        if (!state) {
            me.ensureRunOpen(turnState, events);
            turnState.hasAssistantMessage = true;

            state = {argsSent: '', ended: false, name, toolCallId};
            me.openTools.set(toolCallId, state);

            events.push({
                ...(metadata ? {metadata} : {}),
                parentMessageId: turnState.assistantId,
                ...(timestamp ? {timestamp} : {}),
                toolCallId,
                toolCallName   : name,
                type           : 'TOOL_CALL_START'
            })
        }

        if (argsText && argsText !== state.argsSent) {
            const replace = state.argsSent.length > 0;

            state.argsSent = argsText;
            events.push({delta: argsText, ...(replace ? {replace: true} : {}), toolCallId, type: 'TOOL_CALL_ARGS'})
        }

        if (markRunning && !state.ended) {
            state.ended = true;
            events.push({toolCallId, type: 'TOOL_CALL_END'})
        }

        return state
    }

    /**
     * @summary Translates one committed `kind: 'tool_call'` durable entry into `TOOL_CALL_START`,
     * `TOOL_CALL_ARGS`, `TOOL_CALL_END`, and `TOOL_CALL_RESULT` (skipping steps already streamed live).
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    translateCommittedToolCall(entry, turnState, events) {
        const
            me         = this,
            toolCallId = SeatTranscriptFormat.nonEmptyString(entry.toolCallId) ?? `${turnState.key}:tool:${turnState.toolIndex++}`,
            state      = me.ensureToolCallOpened(entry, toolCallId, turnState, events, {
                markRunning: true,
                timestamp  : entry.ts ?? null
            }),
            rawResult  = entry.rawOutput !== undefined && entry.rawOutput !== null ? entry.rawOutput : entry.content,
            result     = SeatTranscriptFormat.extractReadableContent(rawResult),
            isFailed   = entry.status === 'failed',
            isStopped  = entry.status === 'cancelled' || (entry.interrupted === true && entry.status !== 'completed' && !isFailed),
            metadata   = SeatTranscriptFormat.buildToolMetadata(entry);

        if (!state.ended) {
            state.ended = true;
            events.push({toolCallId, type: 'TOOL_CALL_END'})
        }

        events.push({
            content  : result,
            isError  : isFailed,
            ...(metadata ? {metadata} : {}),
            status   : isStopped ? 'stopped' : (isFailed ? 'failed' : 'done'),
            timestamp: entry.ts ?? null,
            toolCallId,
            type     : 'TOOL_CALL_RESULT'
        });

        me.openTools.delete(toolCallId)
    }

    /**
     * @summary Translates one committed `kind: 'permission'` durable entry into an AG-UI
     * `RUN_FINISHED` event carrying `outcome: {type: 'interrupt', interrupts: [...]}`.
     *
     * When the permission references an unopened `toolCall` with a `toolCallId`, opens the
     * `toolCall` first without a timestamp so the final tool commit stamps it identically to
     * live progress frames, preserving identical part ordering between history and live replay.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    translatePermissionEntry(entry, turnState, events) {
        const
            me          = this,
            toolCall    = entry.toolCall && typeof entry.toolCall === 'object' ? entry.toolCall : null,
            toolCallId  = SeatTranscriptFormat.nonEmptyString(toolCall?.toolCallId),
            interruptId = `${turnState.key}:permission:${SeatTranscriptFormat.nonEmptyString(entry.requestId) ?? `seq-${entry.seq ?? 0}`}`;

        me.ensureRunOpen(turnState, events);

        if (toolCall && toolCallId && !me.openTools.has(toolCallId)) {
            me.ensureToolCallOpened(toolCall, toolCallId, turnState, events, {markRunning: false, timestamp: null})
        }

        turnState.hasAssistantMessage = true;
        turnState.runOpen             = false;

        events.push({
            messageId: turnState.assistantId,
            outcome  : {
                interrupts: [SeatTranscriptFormat.buildPermissionInterrupt(entry, {interruptId, toolCall, toolCallId})],
                type      : 'interrupt'
            },
            runId    : turnState.runId,
            timestamp: entry.ts ?? null,
            type     : 'RUN_FINISHED'
        })
    }

    /**
     * @summary Translates one live `plan` stream payload into an AG-UI `ACTIVITY_SNAPSHOT` event.
     * @param {Object|null} data
     * @returns {Object[]}
     * @protected
     */
    translateLivePlan(data) {
        if (!data || typeof data !== 'object') return [];

        const
            me            = this,
            sessionKey    = me.resolveSessionKey(data.sessionId),
            turn          = Number.isInteger(data.turn) && data.turn >= 0 ? data.turn : 0,
            lastCommitted = me.lastSeqBySession.get(sessionKey) ?? 0;

        if (Number.isInteger(data.baseSeq) && data.baseSeq < lastCommitted) return [];

        const
            turnState = me.getTurnState(sessionKey, turn),
            events    = [];

        me.translatePlanPayload(data, turnState, events, {removed: false, timestamp: null});
        return events
    }

    /**
     * @summary Emits one AG-UI `ACTIVITY_SNAPSHOT` event carrying normalized plan content.
     * @param {Object}      plan
     * @param {Object}      turnState
     * @param {Object[]}    events
     * @param {Object}      [options={}]
     * @param {Boolean}     [options.removed=false]
     * @param {String|null} [options.timestamp=null]
     * @protected
     */
    translatePlanPayload(plan, turnState, events, {removed=false, timestamp=null}={}) {
        const
            content = SeatTranscriptFormat.buildPlanSnapshotContent(plan, {removed}),
            partId  = `${turnState.key}:plan:${content.planId ?? 'default'}`;

        this.ensureRunOpen(turnState, events);
        turnState.hasAssistantMessage = true;

        events.push({
            activityType: 'plan',
            content,
            messageId   : turnState.assistantId,
            partId,
            ...(timestamp ? {timestamp} : {}),
            type        : 'ACTIVITY_SNAPSHOT'
        })
    }

    /**
     * @summary Translates one durable `kind: 'turn_end'` entry into `RUN_FINISHED` (including
     * cancelled/interrupted turns) or `RUN_ERROR`.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    translateTurnEnd(entry, turnState, events) {
        const
            stopReason  = SeatTranscriptFormat.nonEmptyString(entry.stopReason) ?? 'end_turn',
            isCancelled = stopReason === 'cancelled' || (entry.interrupted === true && !entry.error),
            hasError    = Boolean(entry.error) && stopReason !== 'cancelled',
            metadata    = {stopReason};

        if (entry.interrupted === true || isCancelled) {
            metadata.interrupted = true
        }

        if (entry.usage && typeof entry.usage === 'object') {
            this.lastUsage = entry.usage;
            metadata.usage = entry.usage
        }

        turnState.runOpen = false;

        if (hasError) {
            events.push({
                code     : stopReason,
                message  : SeatTranscriptFormat.formatTurnError(entry.error),
                messageId: turnState.assistantId,
                runId    : turnState.runId,
                timestamp: entry.ts ?? null,
                type     : 'RUN_ERROR'
            });
            return
        }

        events.push({
            messageId: turnState.assistantId,
            metadata,
            outcome  : {
                stopReason,
                type: isCancelled ? 'cancelled' : 'success'
            },
            runId    : turnState.runId,
            timestamp: entry.ts ?? null,
            type     : 'RUN_FINISHED'
        })
    }
}

export default Neo.setupClass(SeatTranscriptTranslator);
