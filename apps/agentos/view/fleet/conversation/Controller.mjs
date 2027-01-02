import Controller               from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import HarnessChoice            from '../../../util/HarnessChoice.mjs';
import MessagesStore            from '../../../../../node_modules/neo.mjs/src/chat/store/Messages.mjs';
import SeatEventReducer         from '../../../fleet/SeatEventReducer.mjs';
import SeatTranscriptTranslator from '../../../util/SeatTranscriptTranslator.mjs';
import {isSelfOwningHarness}    from '../../../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';

const defaultPageLimit = 100;

/**
 * @summary Orchestrates seat selection, initial transcript history loading, live seat-stream
 * subscription, automatic reconnects with backoff, and `reachStart` older-page prepending for
 * {@link AgentOS.view.fleet.conversation.Container}.
 *
 * Enforces strict single-store ownership (`stores.messages`), tears down prior streams on seat
 * switches or destroy, fences async replies and stream frames by monotonic generation + seat id,
 * reconnects from the last committed cursor on unexpected disconnects while halting on `replaced`,
 * and delegates cross-page split-turn merging to {@link AgentOS.fleet.SeatEventReducer}.
 *
 * @class AgentOS.view.fleet.conversation.Controller
 * @extends Neo.controller.Component
 */
class ConversationController extends Controller {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.Controller'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.Controller',
        /**
         * @member {String} ntype='fm-seat-conversation-controller'
         * @protected
         */
        ntype: 'fm-seat-conversation-controller'
    }

    /**
     * @member {String|null} activeSeatId=null
     * @protected
     */
    activeSeatId = null
    /**
     * @member {String|null} activeSessionId=null
     * @protected
     */
    activeSessionId = null
    /**
     * @member {Number|null} firstLoadedSeq=null
     * @protected
     */
    firstLoadedSeq = null
    /**
     * @member {Number} generation=0
     * @protected
     */
    generation = 0
    /**
     * @member {Boolean} hasMoreHistory=false
     * @protected
     */
    hasMoreHistory = false
    /**
     * @member {Boolean} loadingOlder=false
     * @protected
     */
    loadingOlder = false
    /**
     * @member {Number} reconnectAttempts=0
     * @protected
     */
    reconnectAttempts = 0
    /**
     * @member {*|null} reconnectTimer=null
     * @protected
     */
    reconnectTimer = null
    /**
     * @member {AgentOS.fleet.SeatEventReducer|null} reducer=null
     * @protected
     */
    reducer = null
    /**
     * @member {Object|null} streamHandle=null
     * @protected
     */
    streamHandle = null
    /**
     * @member {AgentOS.util.SeatTranscriptTranslator|null} translator=null
     * @protected
     */
    translator = null

    /**
     * @summary Writes one of the honest non-active pane states into the StateProvider.
     * @param {'no-selection'|'unsupported-protocol'|'stopped'|'no-session'|'error'} viewState
     * @param {Object|null} record
     * @param {Object}      [extra={}]
     * @protected
     */
    applyNonActiveState(viewState, record, extra={}) {
        let provider     = this.getStateProvider(),
            displayName  = record?.displayName || record?.agentId || 'This seat',
            harnessLabel = this.describeHarness(record);

        if (!provider) return;

        let copy = {
            error: {
                badge   : 'Conversation unavailable',
                detail  : extra.reason || 'The Fleet bridge did not answer the transcript or live stream request.',
                headline: `Could not load ${displayName}'s conversation`,
                nextStep: 'Check the Fleet connection in the top bar, then try again.'
            },
            'no-selection': {
                badge   : 'No agent selected',
                detail  : 'Choose an agent in the Fleet roster to follow what it says and does.',
                headline: 'Select a seated agent',
                nextStep: 'Next step: click any agent card in the Fleet panel to open its conversation.'
            },
            'no-session': {
                badge   : 'Waiting for session',
                detail  : 'The seat is running and connected, with no recorded or active conversation session yet.',
                headline: `${displayName} has no session yet`,
                nextStep: 'Next step: start a turn or wait for mail to wake this seat — live messages will appear here automatically.'
            },
            stopped: {
                badge   : 'Seat stopped',
                detail  : 'This seat is not running right now, so no live session stream is open.',
                headline: `${displayName} is stopped`,
                nextStep: `Next step: start ${displayName} from its card in the Fleet roster to begin a session and watch turns appear here.`
            },
            'unsupported-protocol': {
                badge   : 'Protocol not supported',
                detail  : `This seat runs on ${harnessLabel}, which does not stream structured conversation transcripts to the cockpit.`,
                headline: `${displayName} does not speak the Agent Client Protocol`,
                nextStep: 'Next step: inspect its current status and lane in Agent detail, or seat an ACP-compatible agent from Add agent to follow turns live.'
            }
        }[viewState] ?? {
            badge   : 'No agent selected',
            detail  : 'Choose an agent in the Fleet roster to follow what it says and does.',
            headline: 'Select a seated agent',
            nextStep: 'Next step: click any agent card in the Fleet panel to open its conversation.'
        };

        provider.setData({
            agentId       : record?.agentId ?? null,
            canLoadOlder  : false,
            displayName   : record?.displayName ?? record?.agentId ?? null,
            harnessLabel  : record ? harnessLabel : null,
            harnessType   : record?.harnessType ?? null,
            hasMoreHistory: false,
            liveStatus    : extra.liveStatus ?? 'idle',
            loadingHistory: false,
            loadingOlder  : false,
            sessionId     : extra.sessionId ?? null,
            sessionTitle  : null,
            statusBadge   : copy.badge,
            statusDetail  : copy.detail,
            statusHeadline: copy.headline,
            statusNextStep: copy.nextStep,
            streamError   : extra.streamError ?? null,
            viewState
        })
    }

    /**
     * @summary Computes the next reconnect delay: fast fixed delay after a `gap`, or bounded
     * exponential backoff after an unexpected disconnect.
     * @param {Boolean} useBackoff
     * @returns {Number}
     * @protected
     */
    computeReconnectDelay(useBackoff) {
        if (!useBackoff) {
            return Math.max(0, Number(this.component?.reconnectDelayMs ?? 150))
        }

        this.reconnectAttempts++;

        let floor      = Math.max(0, Number(this.component?.reconnectFloorMs ?? 2000)),
            maxBackoff = Math.max(floor, Number(this.component?.reconnectMaxBackoffMs ?? 30000));

        return Math.min(floor * (2 ** (this.reconnectAttempts - 1)), maxBackoff)
    }

    /**
     * @summary Formats a human-readable harness label for copy and headers.
     * @param {Object|null} record
     * @returns {String}
     * @protected
     */
    describeHarness(record) {
        if (!record) return '';

        return HarnessChoice.describe(record.harnessType)
            ?? (typeof record.harnessType === 'string' && record.harnessType.trim() ? record.harnessType.trim() : 'a non-ACP harness')
    }

    /**
     * @summary Tears down any active seat stream, timers, translator, and reducer on destroy.
     * @param {...*} args
     */
    destroy(...args) {
        let me = this;

        me.generation++;
        me.teardownStream();
        me.reducer?.destroy();
        me.reducer = null;
        me.translator?.destroy();
        me.translator = null;
        super.destroy(...args)
    }

    /**
     * @summary Lazily constructs the primary translator and reducer bound to `stores.messages`.
     * @protected
     */
    ensureCollaborators() {
        let me    = this,
            store = me.getMessageStore();

        if (!me.translator) me.translator = Neo.create(SeatTranscriptTranslator, {});
        if (!me.reducer && store) me.reducer = Neo.create(SeatEventReducer, {store})
    }

    /**
     * @summary Resolves the active Fleet bridge fresh per call so instance switches apply immediately.
     * @returns {Object|null}
     * @protected
     */
    getBridge() {
        return this.component?.bridgeOverride ?? globalThis.AgentOS?.fleet?.registryBridge ?? null
    }

    /**
     * @summary Returns the pane's single authoritative {@link Neo.chat.store.Messages} store.
     * @returns {Neo.chat.store.Messages|null}
     * @protected
     */
    getMessageStore() {
        return this.getStateProvider()?.getStore('messages') ?? null
    }

    /**
     * @summary Reports whether `record` describes an ACP-speaking seat.
     * @param {Object|null} record
     * @returns {Boolean}
     * @protected
     */
    isAcpSeat(record) {
        return Boolean(record && isSelfOwningHarness(record.harnessType))
    }

    /**
     * @summary Reports whether an HTTP status code is a permanent client refusal rather than a
     * transient disconnect or restart.
     * @param {Number|null|undefined} status
     * @returns {Boolean}
     * @protected
     */
    isPermanentStreamError(status) {
        return status === 400 || status === 401 || status === 403 || status === 404
    }

    /**
     * @summary Reports whether `record` describes a stopped/offline seat.
     * @param {Object|null} record
     * @returns {Boolean}
     * @protected
     */
    isStoppedSeat(record) {
        let state = record?.state;

        return state === 'off' || state === 'stopped'
    }

    /**
     * @summary Switches the conversation pane to `record` (or clears when `null`), tearing down
     * any previous stream, resetting the store, classifying non-active states, or loading initial
     * history + opening the live tail stream.
     * @param {Object|null} record
     * @returns {Promise<void>}
     */
    async loadSeat(record) {
        let me    = this,
            gen   = ++me.generation,
            store = me.getMessageStore();

        me.ensureCollaborators();
        me.teardownStream();

        me.set({
            activeSeatId     : record?.agentId ?? null,
            activeSessionId  : null,
            firstLoadedSeq   : null,
            hasMoreHistory   : false,
            loadingOlder     : false,
            reconnectAttempts: 0
        });

        me.reducer?.resetRun();
        me.translator?.reset({seatId: me.activeSeatId, sessionId: null});
        store?.clear();

        let list = me.getReference('message-list')?.getList?.();

        if (list) list.set({followEnd: true, unseenCount: 0});

        if (!record) return me.applyNonActiveState('no-selection', null);
        if (!me.isAcpSeat(record)) return me.applyNonActiveState('unsupported-protocol', record);
        if (me.isStoppedSeat(record)) return me.applyNonActiveState('stopped', record);

        let provider     = me.getStateProvider(),
            agentId      = record.agentId,
            bridge       = me.getBridge(),
            harnessLabel = me.describeHarness(record),
            pageLimit    = Math.min(200, Math.max(1, Number(me.component?.pageLimit) || defaultPageLimit));

        if (!bridge || (typeof bridge.readTranscript !== 'function' && typeof bridge.openSeatStream !== 'function')) {
            return me.applyNonActiveState('error', record, {
                reason: 'The Fleet bridge does not expose seat transcripts or live streams yet.'
            })
        }

        provider?.setData({
            agentId,
            canLoadOlder  : false,
            displayName   : record.displayName ?? agentId,
            harnessLabel,
            harnessType   : record.harnessType ?? null,
            hasMoreHistory: false,
            liveStatus    : 'connecting',
            loadingHistory: true,
            loadingOlder  : false,
            sessionId     : null,
            sessionTitle  : null,
            streamError   : null
        });

        let sessionId    = null,
            sessionTitle = null;

        try {
            if (typeof bridge.listTranscripts === 'function') {
                let listed = await bridge.listTranscripts({agentId});

                if (gen !== me.generation || me.isDestroyed) return;

                let newest = listed?.sessions?.[0] ?? null;

                if (newest?.sessionId) {
                    sessionId    = newest.sessionId;
                    sessionTitle = newest.title ?? null
                }
            }

            if (sessionId && typeof bridge.readTranscript === 'function') {
                let page = await bridge.readTranscript({agentId, limit: pageLimit, sessionId});

                if (gen !== me.generation || me.isDestroyed) return;

                me.activeSessionId      = page?.sessionId ?? sessionId;
                me.translator.sessionId = me.activeSessionId;

                if (Array.isArray(page?.entries) && page.entries.length > 0) {
                    me.reducer.apply(me.translator.translateHistory(page.entries));
                    me.firstLoadedSeq = page.firstSeq ?? page.entries[0]?.seq ?? me.translator.firstSeq;
                    me.hasMoreHistory = Boolean(page.hasMore) && (me.firstLoadedSeq ?? 0) > 1
                }
            }
        } catch (error) {
            if (gen !== me.generation || me.isDestroyed) return;

            return me.applyNonActiveState('error', record, {
                liveStatus : 'error',
                reason     : error?.message || 'Reading the seat transcript failed.',
                streamError: error?.message || 'Transcript read failed'
            })
        }

        if (gen !== me.generation || me.isDestroyed) return;

        if ((me.getMessageStore()?.count ?? 0) > 0) {
            provider?.setData({
                hasMoreHistory: me.hasMoreHistory,
                loadingHistory: false,
                sessionId     : me.activeSessionId,
                sessionTitle  : me.translator.sessionTitle ?? sessionTitle,
                viewState     : 'active'
            })
        } else {
            me.applyNonActiveState('no-session', record, {
                liveStatus: typeof bridge.openSeatStream === 'function' ? 'connecting' : 'idle',
                sessionId : me.activeSessionId
            })
        }

        if (typeof bridge.openSeatStream === 'function') {
            me.openLiveStream({gen, seatId: agentId, sessionId: me.activeSessionId})
        }
    }

    /**
     * @summary Initializes translator + reducer once constructed, then loads any seeded `record`.
     * @protected
     */
    onComponentConstructed() {
        super.onComponentConstructed();

        let me = this;

        me.ensureCollaborators();
        me.component?.record ? me.loadSeat(me.component.record) : me.applyNonActiveState('no-selection', null)
    }

    /**
     * @summary Loads an older page of transcript entries when {@link Neo.chat.MessageList} fires
     * `reachStart` (or the reader clicks the load-earlier control), merging cross-page split turns
     * into existing records and inserting earlier turns at index 0.
     * @returns {Promise<Boolean>} True when older records or parts were added.
     */
    async onReachStart() {
        let me = this;

        if (
            me.loadingOlder || !me.hasMoreHistory || !me.activeSeatId || !me.activeSessionId ||
            !Number.isInteger(me.firstLoadedSeq) || me.firstLoadedSeq <= 1
        ) {
            return false
        }

        let bridge = me.getBridge();

        if (typeof bridge?.readTranscript !== 'function') return false;

        let gen       = me.generation,
            seatId    = me.activeSeatId,
            sessionId = me.activeSessionId,
            beforeSeq = me.firstLoadedSeq,
            pageLimit = Math.min(200, Math.max(1, Number(me.component?.pageLimit) || defaultPageLimit)),
            provider  = me.getStateProvider(),
            prepended = false;

        me.loadingOlder = true;
        provider?.setData({loadingOlder: true});

        try {
            let page = await bridge.readTranscript({agentId: seatId, before: beforeSeq, limit: pageLimit, sessionId});

            if (gen !== me.generation || me.isDestroyed) return false;

            let entries = Array.isArray(page?.entries) ? page.entries : [];

            if (entries.length === 0) {
                me.hasMoreHistory = false;
                provider?.setData({canLoadOlder: false, hasMoreHistory: false});
                return false
            }

            let olderTranslator = Neo.create(SeatTranscriptTranslator, {seatId, sessionId}),
                olderStore      = Neo.create(MessagesStore, {}),
                olderReducer    = Neo.create(SeatEventReducer, {store: olderStore}),
                liveStore       = me.getMessageStore(),
                insertedCount   = 0,
                merged          = false;

            try {
                olderReducer.apply(olderTranslator.translateHistory(entries));

                if (liveStore && olderStore.count > 0) {
                    let toInsert = [],
                        i;

                    for (i = 0; i < olderStore.count; i++) {
                        let rec      = olderStore.getAt(i),
                            existing = rec ? liveStore.get(rec.id) : null;

                        if (existing) {
                            me.reducer.mergeOlderRecord({beforeSeq, existing, older: rec});
                            merged = true
                        } else if (rec) {
                            toInsert.push({
                                createdAt: rec.createdAt, id    : rec.id,    metadata: rec.metadata,
                                parentId : rec.parentId,  parts : rec.parts, role    : rec.role,
                                status   : rec.status
                            })
                        }
                    }

                    if (toInsert.length > 0) {
                        liveStore.insert(0, toInsert);
                        insertedCount = toInsert.length
                    }

                    prepended = insertedCount > 0 || merged
                }
            } finally {
                olderReducer.destroy();
                olderStore.destroy();
                olderTranslator.destroy()
            }

            let nextFirst = page.firstSeq ?? entries[0]?.seq ?? beforeSeq;

            me.firstLoadedSeq = Math.min(beforeSeq, nextFirst);
            me.hasMoreHistory = Boolean(page.hasMore) && me.firstLoadedSeq > 1 && me.firstLoadedSeq < beforeSeq;
            provider?.setData({
                canLoadOlder  : insertedCount === 0 && merged && me.hasMoreHistory,
                hasMoreHistory: me.hasMoreHistory
            })
        } catch (error) {
            if (gen === me.generation && !me.isDestroyed) {
                provider?.setData({streamError: error?.message || 'Could not load earlier turns'})
            }
        } finally {
            if (gen === me.generation && !me.isDestroyed) {
                me.loadingOlder = false;
                provider?.setData({loadingOlder: false})
            }
        }

        return prepended
    }

    /**
     * @summary Reloads the currently selected seat from the error state's "Try again" button.
     */
    onRetryClick() {
        this.loadSeat(this.component?.record ?? null)
    }

    /**
     * @summary Reacts to a live mutation of the currently selected roster record.
     */
    onSelectedRecordUpdate() {
        let me       = this,
            record   = me.component?.record ?? null,
            provider = me.getStateProvider();

        if (!record || !provider) return;

        let currentView = provider.getData('viewState');

        if (!me.isAcpSeat(record)) {
            if (currentView !== 'unsupported-protocol') me.loadSeat(record);
            return
        }

        if (me.isStoppedSeat(record)) {
            if (currentView !== 'stopped') me.loadSeat(record);
            return
        }

        if (currentView === 'stopped' || currentView === 'unsupported-protocol' || record.agentId !== me.activeSeatId) {
            me.loadSeat(record)
        } else {
            provider.setData({
                displayName : record.displayName ?? record.agentId ?? null,
                harnessLabel: me.describeHarness(record),
                harnessType : record.harnessType ?? null
            });
            me.refreshMessageChrome()
        }
    }

    /**
     * @summary Consumes one live frame from `openSeatStream`, rejecting stale-generation or
     * foreign-seat frames, applying AG-UI updates to the store, reconnecting with backoff on
     * unexpected disconnect, and halting cleanly on `replaced`.
     * @param {Object} data
     * @param {String} data.expectedSeatId
     * @param {Object} data.frame
     * @param {Number} data.gen
     * @protected
     */
    onStreamFrame({expectedSeatId, frame, gen}) {
        let me = this;

        if (gen !== me.generation || me.isDestroyed) return;
        if (frame?.seatId && frame.seatId !== expectedSeatId) return;

        let provider          = me.getStateProvider(),
            {control, events} = me.translator.translateStreamFrame(frame);

        if (control) {
            if (control.type === 'ready') {
                me.reconnectAttempts = 0;

                if (control.sessionId && !me.activeSessionId) me.activeSessionId = control.sessionId;

                provider?.setData({
                    liveStatus : 'live',
                    sessionId  : me.activeSessionId ?? control.sessionId ?? null,
                    streamError: null
                })
            } else if (control.type === 'replaced') {
                me.teardownStream();
                me.reconnectAttempts = 0;
                provider?.setData({
                    liveStatus : 'replaced',
                    streamError: control.reason || 'Stream moved to another window'
                });
                return
            } else if (control.type === 'gap') {
                me.scheduleStreamReconnect({gen, seatId: expectedSeatId, useBackoff: false});
                return
            } else if (control.type === 'closed') {
                me.scheduleStreamReconnect({gen, seatId: expectedSeatId, useBackoff: true});
                return
            } else if (control.type === 'error') {
                if (me.isPermanentStreamError(control.status)) {
                    me.teardownStream();
                    provider?.setData({
                        liveStatus : 'error',
                        streamError: control.reason || 'Seat stream unavailable'
                    })
                } else {
                    me.scheduleStreamReconnect({gen, seatId: expectedSeatId, useBackoff: true})
                }
                return
            }
        }

        if (events.length > 0) {
            me.reducer.apply(events);

            let store     = me.getMessageStore(),
                cursor    = me.translator.getCursor(),
                nextPatch = {};

            if (cursor.sessionId && cursor.sessionId !== me.activeSessionId) {
                me.activeSessionId  = cursor.sessionId;
                nextPatch.sessionId = cursor.sessionId
            }

            if (me.firstLoadedSeq === null && cursor.firstSeq !== null) me.firstLoadedSeq = cursor.firstSeq;

            if (me.translator.sessionTitle && provider?.getData('sessionTitle') !== me.translator.sessionTitle) {
                nextPatch.sessionTitle = me.translator.sessionTitle
            }

            if ((store?.count ?? 0) > 0 && provider?.getData('viewState') !== 'active') {
                nextPatch.viewState      = 'active';
                nextPatch.loadingHistory = false;
                nextPatch.streamError    = null
            }

            if (Object.keys(nextPatch).length > 0) provider?.setData(nextPatch)
        }
    }

    /**
     * @summary Subscribes to `registryBridge.openSeatStream` from the translator's committed cursor.
     * @param {Object}      data
     * @param {Number}      data.gen
     * @param {String}      data.seatId
     * @param {String|null} data.sessionId
     * @protected
     */
    openLiveStream({gen, seatId, sessionId}) {
        let me     = this,
            bridge = me.getBridge();

        if (gen !== me.generation || me.isDestroyed || typeof bridge?.openSeatStream !== 'function') return;

        me.teardownStream();

        let cursor = me.translator?.getCursor() ?? {lastSeq: 0, sessionId: null},
            opts   = {
                after  : cursor.lastSeq,
                onEvent: frame => me.onStreamFrame({expectedSeatId: seatId, frame, gen}),
                ...(sessionId || cursor.sessionId ? {sessionId: sessionId || cursor.sessionId} : {})
            };

        try {
            me.streamHandle = bridge.openSeatStream(seatId, opts)
        } catch {
            if (gen === me.generation && !me.isDestroyed) {
                me.scheduleStreamReconnect({gen, seatId, useBackoff: true})
            }
        }
    }

    /**
     * @summary Refreshes visible pooled message views when seat metadata mutates in place.
     * @protected
     */
    refreshMessageChrome() {
        let items = this.getReference('message-list')?.getList?.()?.items;

        if (!items) return;

        for (const item of Object.values(items)) item?.syncChrome?.()
    }

    /**
     * @summary Closes the current stream, sets `liveStatus` to `'reconnecting'`, and schedules
     * reopening from the last committed cursor after the computed delay.
     * @param {Object}  data
     * @param {Number}  data.gen
     * @param {String}  data.seatId
     * @param {Boolean} [data.useBackoff=false]
     * @protected
     */
    scheduleStreamReconnect({gen, seatId, useBackoff=false}) {
        let me = this;

        if (gen !== me.generation || me.isDestroyed) return;

        me.teardownStream();
        me.getStateProvider()?.setData({liveStatus: 'reconnecting', streamError: null});

        let delay  = me.computeReconnectDelay(useBackoff),
            reopen = () => {
                me.reconnectTimer = null;
                if (gen === me.generation && !me.isDestroyed) {
                    me.openLiveStream({gen, seatId, sessionId: me.activeSessionId})
                }
            };

        delay === 0 ? reopen() : (me.reconnectTimer = setTimeout(reopen, delay))
    }

    /**
     * @summary Closes any open live stream handle and cancels pending reconnect timers.
     * @protected
     */
    teardownStream() {
        let me = this;

        if (me.reconnectTimer !== null) {
            clearTimeout(me.reconnectTimer);
            me.reconnectTimer = null
        }

        if (me.streamHandle) {
            let handle = me.streamHandle;

            me.streamHandle = null;

            try {
                handle.close?.()
            } catch {/* stream teardown is best-effort */}
        }
    }
}

export default Neo.setupClass(ConversationController);
