import Base                 from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import SeatStreamReconciler from './SeatStreamReconciler.mjs';
import SeatTranscriptFormat from './SeatTranscriptFormat.mjs';

/**
 * @summary Pure, view-free and store-free translator converting Brain ACP transcript entries and
 * live `openSeatStream` frames into canonical AG-UI events for {@link AgentOS.fleet.SeatEventReducer}.
 *
 * Guarantees identical message records across durable history (`readTranscript`) and live streams
 * (`openSeatStream` over both Electron shell IPC and HTTP SSE), deduplicates committed entries by
 * per-session `seq`, delegates live chunk reconciliation to {@link AgentOS.util.SeatStreamReconciler},
 * reconciles live tools/plans against commits, and tracks the latest committed cursor for reconnects.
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

    /** @member {Number|null} firstSeq=null */
    firstSeq = null
    /**
     * @member {Map<String, Number>} lastSeqBySession=null
     * @protected
     */
    lastSeqBySession = null
    /**
     * @member {Map<String, Object>} openTools=null
     * @protected
     */
    openTools = null
    /**
     * @member {Map<String, Set<Number>>} seenSeqBySession=null
     * @protected
     */
    seenSeqBySession = null
    /** @member {String|null} sessionTitle=null */
    sessionTitle = null
    /**
     * @member {AgentOS.util.SeatStreamReconciler|null} streamReconciler=null
     * @protected
     */
    streamReconciler = null
    /**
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
     * @summary Records a committed sequence number, returning `false` when already processed.
     * @param {String} sessionKey
     * @param {Number} seq
     * @returns {Boolean}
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

        if (seq > (this.lastSeqBySession.get(sessionKey) ?? 0)) this.lastSeqBySession.set(sessionKey, seq);
        if (this.firstSeq === null || seq < this.firstSeq)      this.firstSeq = seq;
        return true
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
     * @summary Ensures an AG-UI run is open for `turnState`, emitting `RUN_STARTED` when needed.
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    ensureRunOpen(turnState, events) {
        if (!turnState.runOpen) {
            turnState.runOpen = true;
            events.push({runId: turnState.runId, threadId: turnState.sessionKey, type: 'RUN_STARTED'})
        }
    }

    /**
     * @summary Opens or updates an in-flight tool call in `openTools`, emitting `TOOL_CALL_START`,
     * `TOOL_CALL_ARGS` (only on new or changed args), and optionally `TOOL_CALL_END`.
     * @param {Object}      tool
     * @param {String}      toolCallId
     * @param {Object}      turnState
     * @param {Object[]}    events
     * @param {Object}      [options={}]
     * @returns {Object}
     * @protected
     */
    ensureToolCallOpened(tool, toolCallId, turnState, events, {markRunning=false, timestamp=null}={}) {
        let me       = this,
            name     = SeatTranscriptFormat.nonEmptyString(tool.title)
                ?? SeatTranscriptFormat.nonEmptyString(tool.toolKind)
                ?? SeatTranscriptFormat.nonEmptyString(tool.kind !== 'tool_call' ? tool.kind : null)
                ?? toolCallId,
            argsText = SeatTranscriptFormat.serializeToolInput(tool.rawInput),
            metadata = SeatTranscriptFormat.buildToolMetadata(tool),
            state    = me.openTools.get(toolCallId);

        if (!state) {
            me.ensureRunOpen(turnState, events);
            turnState.hasAssistantMessage = true;
            state = {argsSent: '', ended: false, name, toolCallId, turnKey: turnState.key};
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
            let replace = state.argsSent.length > 0;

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
     * @summary Returns the active turn state for `sessionKey`, advancing to `maxTurn + 1` when the
     * highest previously seen turn has already ended so a live permission arriving before the next
     * user prompt's SSE frame attaches to the incoming turn instead of a completed one.
     * @param {String|null} [sessionId=null]
     * @returns {Object}
     */
    getCurrentTurnState(sessionId=null) {
        let sessionKey = this.resolveSessionKey(sessionId),
            latest     = null;

        for (const state of this.turnStates.values()) {
            if (state.sessionKey === sessionKey && (!latest || state.turn > latest.turn)) {
                latest = state
            }
        }

        if (!latest) return this.getTurnState(sessionKey, 1);

        return latest.ended ? this.getTurnState(sessionKey, latest.turn + 1) : latest
    }

    /**
     * @summary Returns the latest committed stream cursor for reconnects and `gap` recovery.
     * @returns {{firstSeq: Number|null, lastSeq: Number, sessionId: String|null}}
     */
    getCursor() {
        let me        = this,
            sessionId = me.sessionId,
            lastSeq   = sessionId ? (me.lastSeqBySession.get(sessionId) ?? 0) : (me.lastSeqBySession.get('default') ?? 0);

        return {firstSeq: me.firstSeq, lastSeq, sessionId}
    }

    /**
     * @summary Returns (creating if needed) deterministic per-turn coordination state.
     * @param {String} sessionKey
     * @param {Number} turn
     * @returns {Object}
     * @protected
     */
    getTurnState(sessionKey, turn) {
        let turnNum = Number.isInteger(turn) && turn >= 0 ? turn : 0,
            key     = `${sessionKey}:t${turnNum}`,
            state   = this.turnStates.get(key);

        if (!state) {
            state = {
                assistantId        : `${key}:assistant`,
                ended              : false,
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
     * @summary Initializes fresh internal tracking collections without discarding configured identity.
     * @protected
     */
    initState() {
        let me = this;

        me.set({
            firstSeq        : null,
            lastSeqBySession: new Map(),
            openTools       : new Map(),
            seenSeqBySession: new Map(),
            sessionTitle    : null,
            turnStates      : new Map()
        });
        me.streamReconciler?.reset()
    }

    /**
     * @summary Resets all deduplication, stream, and turn tracking state for a fresh seat or session.
     * @param {Object} [options={}]
     */
    reset({seatId, sessionId}={}) {
        if (seatId !== undefined)    this.seatId    = seatId;
        if (sessionId !== undefined) this.sessionId = sessionId;
        this.initState()
    }

    /**
     * @summary Returns the canonical session key for deterministic IDs and per-session tracking.
     * @param {String|null|undefined} sessionId
     * @returns {String}
     * @protected
     */
    resolveSessionKey(sessionId) {
        let resolved = SeatTranscriptFormat.nonEmptyString(sessionId) ?? SeatTranscriptFormat.nonEmptyString(this.sessionId) ?? 'default';

        if (!this.sessionId && SeatTranscriptFormat.nonEmptyString(sessionId)) this.sessionId = sessionId;
        return resolved
    }

    /**
     * @summary Translates one committed `kind: 'tool_call'` durable entry into AG-UI tool events
     * without fabricating a start timestamp when `entry.startedAt` is absent.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    translateCommittedToolCall(entry, turnState, events) {
        let me         = this,
            toolCallId = SeatTranscriptFormat.nonEmptyString(entry.toolCallId) ?? `${turnState.key}:tool:${turnState.toolIndex++}`,
            state      = me.ensureToolCallOpened(entry, toolCallId, turnState, events, {
                markRunning: true,
                timestamp  : entry.startedAt ?? null
            }),
            rawResult  = entry.rawOutput !== undefined && entry.rawOutput !== null ? entry.rawOutput : entry.content,
            isFailed   = entry.status === 'failed',
            isStopped  = entry.status === 'cancelled' || (entry.interrupted === true && entry.status !== 'completed' && !isFailed),
            metadata   = SeatTranscriptFormat.buildToolMetadata(entry);

        if (!state.ended) {
            state.ended = true;
            events.push({toolCallId, type: 'TOOL_CALL_END'})
        }

        events.push({
            content  : SeatTranscriptFormat.extractReadableContent(rawResult),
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
     * @summary Translates an ordered array of durable Brain transcript entries into AG-UI events.
     * @param {Object[]} entries
     * @returns {Object[]}
     */
    translateEntries(entries) {
        if (!Array.isArray(entries) || entries.length === 0) return [];

        let events = [];

        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') continue;
            for (const event of this.translateEntry(entry)) events.push(event)
        }

        return events
    }

    /**
     * @summary Translates one durable Brain transcript entry into zero or more AG-UI events.
     * @param {Object} entry
     * @returns {Object[]}
     */
    translateEntry(entry) {
        if (!entry || typeof entry !== 'object') return [];

        let me         = this,
            sessionKey = me.resolveSessionKey(entry.sessionId);

        if (!me.admitSeq(sessionKey, entry.seq)) return [];

        let turnState = me.getTurnState(sessionKey, entry.turn),
            events    = [];

        switch (entry.kind) {
            case 'message':      me.streamReconciler.translateCommittedMessage(entry, turnState, events, me); break;
            case 'thought':      me.streamReconciler.translateCommittedThought(entry, turnState, events, me); break;
            case 'tool_call':    me.translateCommittedToolCall(entry, turnState, events); break;
            case 'permission':   me.translatePermissionEntry(entry, turnState, events); break;
            case 'plan':         me.translatePlanPayload(entry, turnState, events, {removed: false, timestamp: entry.ts ?? null}); break;
            case 'plan_removed': me.translatePlanPayload(entry, turnState, events, {removed: true, timestamp: entry.ts ?? null}); break;
            case 'turn_end':     me.translateTurnEnd(entry, turnState, events); break;
            case 'undelivered':  me.translateUndeliveredEntry(entry, sessionKey, events); break;
            case 'session_info':
                if (typeof entry.title === 'string' && entry.title.trim()) me.sessionTitle = entry.title.trim();
                break;
            default:
                break
        }

        return events
    }

    /**
     * @summary Alias for {@link #translateEntries} used when translating a history page.
     * @param {Object[]} entries
     * @returns {Object[]}
     */
    translateHistory(entries) {
        return this.translateEntries(entries)
    }

    /**
     * @summary Translates one live `permission_request` stream payload or `listPermissionRequests` item
     * into an AG-UI `ACTIVITY_SNAPSHOT` (`activityType: 'permission'`) event.
     * @param {Object|null} request
     * @returns {Object[]}
     */
    translateLivePermissionRequest(request) {
        if (!request || typeof request !== 'object') return [];

        let me          = this,
            turnState   = Number.isInteger(request.turn) && request.turn >= 0
                ? me.getTurnState(me.resolveSessionKey(request.sessionId), request.turn)
                : me.getCurrentTurnState(request.sessionId),
            requestId   = SeatTranscriptFormat.nonEmptyString(request.requestId),
            interruptId = `${turnState.key}:permission:${requestId ?? `live-${Date.now()}`}`,
            events      = [];

        me.ensureRunOpen(turnState, events);
        turnState.hasAssistantMessage = true;

        events.push({
            activityType: 'permission',
            content     : SeatTranscriptFormat.buildLivePermissionInterrupt(request, {interruptId}),
            messageId   : turnState.assistantId,
            runId       : turnState.runId,
            timestamp   : request.since ?? null,
            type        : 'ACTIVITY_SNAPSHOT'
        });

        return events
    }

    /**
     * @summary Translates one live `permission_resolved` stream payload into an AG-UI
     * `ACTIVITY_SNAPSHOT` (`activityType: 'permission_resolved'`) event.
     * @param {Object|null} data
     * @returns {Object[]}
     */
    translateLivePermissionResolved(data) {
        if (!data || typeof data !== 'object') return [];

        let requestId  = SeatTranscriptFormat.nonEmptyString(data.requestId),
            resolution = SeatTranscriptFormat.buildPermissionResolution(data);

        if (!requestId || !resolution) return [];

        return [{
            activityType: 'permission_resolved',
            content     : {
                asked    : data.asked ? SeatTranscriptFormat.normalizePermissionDetails(data) : null,
                requestId,
                resolution
            },
            timestamp   : data.decidedAt ?? null,
            type        : 'ACTIVITY_SNAPSHOT'
        }]
    }

    /**
     * @summary Translates one live `plan` stream payload into an AG-UI `ACTIVITY_SNAPSHOT` event.
     * @param {Object|null} data
     * @returns {Object[]}
     * @protected
     */
    translateLivePlan(data) {
        if (!data || typeof data !== 'object') return [];

        let sessionKey = this.resolveSessionKey(data.sessionId);

        if (Number.isInteger(data.baseSeq) && data.baseSeq < (this.lastSeqBySession.get(sessionKey) ?? 0)) return [];

        let events = [];

        this.translatePlanPayload(data, this.getTurnState(sessionKey, data.turn), events, {removed: false, timestamp: null});
        return events
    }

    /**
     * @summary Translates one live `tool` progress stream payload (`pending` / `in_progress`).
     * @param {Object|null} data
     * @returns {Object[]}
     * @protected
     */
    translateLiveTool(data) {
        let tool = data?.tool;

        if (!tool || typeof tool !== 'object') return [];

        let me         = this,
            sessionKey = me.resolveSessionKey(data.sessionId),
            turnState  = me.getTurnState(sessionKey, data.turn),
            toolCallId = SeatTranscriptFormat.nonEmptyString(tool.toolCallId) ?? `${turnState.key}:tool:${turnState.toolIndex++}`;

        if (Number.isInteger(data.baseSeq) && data.baseSeq < (me.lastSeqBySession.get(sessionKey) ?? 0) && !me.openTools.has(toolCallId)) {
            return []
        }

        let events = [];

        me.ensureToolCallOpened(tool, toolCallId, turnState, events, {
            markRunning: tool.status === 'in_progress',
            timestamp  : data.startedAt ?? tool.startedAt ?? null
        });
        return events
    }

    /**
     * @summary Translates one committed `kind: 'permission'` durable entry into an AG-UI
     * `RUN_FINISHED` event carrying `outcome: {type: 'interrupt', interrupts: [...]}`.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    translatePermissionEntry(entry, turnState, events) {
        let me          = this,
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
     * @summary Emits one AG-UI `ACTIVITY_SNAPSHOT` event carrying normalized plan content.
     * @param {Object}   plan
     * @param {Object}   turnState
     * @param {Object[]} events
     * @param {Object}   [options={}]
     * @protected
     */
    translatePlanPayload(plan, turnState, events, {removed=false, timestamp=null}={}) {
        let content = SeatTranscriptFormat.buildPlanSnapshotContent(plan, {removed});

        this.ensureRunOpen(turnState, events);
        turnState.hasAssistantMessage = true;

        events.push({
            activityType: 'plan',
            content,
            messageId   : turnState.assistantId,
            partId      : `${turnState.key}:plan:${content.planId ?? 'default'}`,
            ...(timestamp ? {timestamp} : {}),
            type        : 'ACTIVITY_SNAPSHOT'
        })
    }

    /**
     * @summary Translates one named Brain stream event (`ready`, `entries`, `chunk`, `tool`, `plan`,
     * `gap`, `closed`, `replaced`, `heartbeat`, `error`) and its parsed payload.
     * @param {String}      eventName
     * @param {Object|null} data
     * @param {Object}      [meta={}]
     * @returns {{control: Object|null, events: Object[]}}
     */
    translateStreamEvent(eventName, data, meta={}) {
        let me = this;

        switch (eventName) {
            case 'ready': {
                let sessionId = SeatTranscriptFormat.nonEmptyString(data?.sessionId);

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
                if (SeatTranscriptFormat.nonEmptyString(data?.sessionId)) me.resolveSessionKey(data.sessionId);
                return {control: null, events: me.translateEntries(data?.entries ?? [])};

            case 'chunk':
                return {control: null, events: me.streamReconciler.translateLiveChunk(data, me)};

            case 'tool':
                return {control: null, events: me.translateLiveTool(data)};

            case 'plan':
                return {control: null, events: me.translateLivePlan(data)};

            case 'permission_request':
                return {
                    control: {request: data ?? null, type: 'permission_request'},
                    events : me.translateLivePermissionRequest(data)
                };

            case 'permission_resolved':
                return {
                    control: {resolution: data ?? null, type: 'permission_resolved'},
                    events : me.translateLivePermissionResolved(data)
                };

            case 'gap':
                return {control: {from: Number.isInteger(data?.from) ? data.from : me.getCursor().lastSeq + 1, gap: true, type: 'gap'}, events: []};

            case 'closed':
                return {control: {reason: SeatTranscriptFormat.trimmedString(data?.reason) ?? 'Connection lost', type: 'closed'}, events: []};

            case 'replaced':
                return {control: {reason: SeatTranscriptFormat.trimmedString(data?.reason) ?? 'Stream moved to another window', type: 'replaced'}, events: []};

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
     * @summary Translates one `openSeatStream` frame into AG-UI events plus optional control signal.
     * @param {Object|null} frame
     * @returns {{control: Object|null, events: Object[]}}
     */
    translateStreamFrame(frame) {
        if (!frame || typeof frame !== 'object') return {control: null, events: []};

        let {ok, payload} = SeatTranscriptFormat.parseStreamFramePayload(frame);

        return ok
            ? this.translateStreamEvent(frame.event ?? frame.type, payload, {id: frame.id ?? null, seatId: frame.seatId ?? null})
            : {control: null, events: []}
    }

    /**
     * @summary Translates one durable `kind: 'turn_end'` entry into `RUN_FINISHED` or `RUN_ERROR`.
     * @param {Object}   entry
     * @param {Object}   turnState
     * @param {Object[]} events
     * @protected
     */
    translateTurnEnd(entry, turnState, events) {
        let stopReason  = SeatTranscriptFormat.nonEmptyString(entry.stopReason) ?? 'end_turn',
            isCancelled = stopReason === 'cancelled' || (entry.interrupted === true && !entry.error),
            hasError    = (Boolean(entry.error) || stopReason === 'error' || stopReason === 'failed') && stopReason !== 'cancelled',
            metadata    = {stopReason};

        if (entry.interrupted === true || isCancelled) metadata.interrupted = true;
        if (SeatTranscriptFormat.trimmedString(entry.cancelledBy)) metadata.cancelledBy = SeatTranscriptFormat.trimmedString(entry.cancelledBy);
        if (entry.usage && typeof entry.usage === 'object') metadata.usage = entry.usage;

        turnState.ended   = true;
        turnState.runOpen = false;

        for (const [toolId, toolState] of [...this.openTools.entries()]) {
            if (toolState.turnKey === turnState.key) {
                this.openTools.delete(toolId)
            }
        }

        if (hasError) {
            events.push({
                code     : stopReason,
                message  : SeatTranscriptFormat.formatTurnError(entry.error),
                messageId: turnState.assistantId,
                metadata,
                runId    : turnState.runId,
                timestamp: entry.ts ?? null,
                type     : 'RUN_ERROR'
            });
            return
        }

        events.push({
            messageId: turnState.assistantId,
            metadata,
            outcome  : {stopReason, type: isCancelled ? 'cancelled' : 'success'},
            runId    : turnState.runId,
            timestamp: entry.ts ?? null,
            type     : 'RUN_FINISHED'
        })
    }

    /**
     * @summary Translates one durable `kind: 'undelivered'` entry into a `CUSTOM` event so the
     * live conversation controller can return queued prompt text to the seat's draft.
     * @param {Object}   entry
     * @param {String}   sessionKey
     * @param {Object[]} events
     * @protected
     */
    translateUndeliveredEntry(entry, sessionKey, events) {
        let extracted = SeatTranscriptFormat.extractEntryText(entry);

        if (!extracted.text) return;

        events.push({
            name     : 'seat_undelivered_prompt',
            timestamp: entry.ts ?? null,
            type     : 'CUSTOM',
            value    : {
                author   : SeatTranscriptFormat.trimmedString(entry.author),
                reason   : SeatTranscriptFormat.trimmedString(entry.reason),
                seq      : Number.isInteger(entry.seq) ? entry.seq : null,
                sessionId: sessionKey,
                source   : SeatTranscriptFormat.trimmedString(entry.source),
                text     : extracted.text
            }
        })
    }
}

export default Neo.setupClass(SeatTranscriptTranslator);
