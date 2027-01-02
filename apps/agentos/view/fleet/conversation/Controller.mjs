import Controller               from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import HarnessChoice            from '../../../util/HarnessChoice.mjs';
import MessagesStore            from '../../../../../node_modules/neo.mjs/src/chat/store/Messages.mjs';
import SeatEventReducer         from '../../../fleet/SeatEventReducer.mjs';
import SeatTranscriptTranslator from '../../../util/SeatTranscriptTranslator.mjs';
import {isSelfOwningHarness}    from '../../../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';

/**
 * Default page size requested from `readTranscript` (bounded by Brain's 200-entry wire ceiling).
 * @type {Number}
 */
const defaultPageLimit = 100;

/**
 * @summary Orchestrates seat selection, initial transcript history loading, live seat-stream
 * subscription, `gap` reconnects, and `reachStart` older-page prepending for
 * {@link AgentOS.view.fleet.conversation.Container}.
 *
 * Enforces strict single-store ownership (`stores.messages` on the pane's StateProvider),
 * closes any prior `openSeatStream` handle immediately on seat switches or teardown, fences
 * every async reply and stream frame by monotonic generation + seat id so late frames from a
 * previous agent never leak into the active view, and loads older history pages through a
 * dedicated second reducer + temporary store before inserting records at index 0.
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
     * Currently subscribed seat identifier, or `null` when idle.
     * @member {String|null} activeSeatId=null
     * @protected
     */
    activeSeatId = null
    /**
     * Active ACP session identifier for the selected seat, or `null` when none exists yet.
     * @member {String|null} activeSessionId=null
     * @protected
     */
    activeSessionId = null
    /**
     * Lowest committed sequence number currently loaded in the live message store.
     * @member {Number|null} firstLoadedSeq=null
     * @protected
     */
    firstLoadedSeq = null
    /**
     * Monotonic fence incremented on every seat change, stop transition, or destroy.
     * @member {Number} generation=0
     * @protected
     */
    generation = 0
    /**
     * True when `readTranscript` indicated older entries exist before {@link #firstLoadedSeq}.
     * @member {Boolean} hasMoreHistory=false
     * @protected
     */
    hasMoreHistory = false
    /**
     * Re-entrancy guard preventing overlapping `reachStart` history requests.
     * @member {Boolean} loadingOlder=false
     * @protected
     */
    loadingOlder = false
    /**
     * Pending timer id scheduled for post-`gap` stream reconnects.
     * @member {*|null} reconnectTimer=null
     * @protected
     */
    reconnectTimer = null
    /**
     * Primary AG-UI reducer bound to `stores.messages`.
     * @member {AgentOS.fleet.SeatEventReducer|null} reducer=null
     * @protected
     */
    reducer = null
    /**
     * Active `{close()}` handle returned by `registryBridge.openSeatStream`.
     * @member {Object|null} streamHandle=null
     * @protected
     */
    streamHandle = null
    /**
     * Stateful Brain→AG-UI translator bound to the currently selected seat/session.
     * @member {AgentOS.util.SeatTranscriptTranslator|null} translator=null
     * @protected
     */
    translator = null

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
     * @summary Initializes translator + reducer once the component and its StateProvider exist,
     * then loads any seeded initial `record`.
     * @protected
     */
    onComponentConstructed() {
        super.onComponentConstructed();

        const me = this;

        me.ensureCollaborators();

        if (me.component?.record) {
            me.loadSeat(me.component.record)
        } else {
            me.applyNonActiveState('no-selection', null)
        }
    }

    /**
     * @summary Tears down any active seat stream, timers, translator, and reducer on destroy.
     * @param {...*} args
     */
    destroy(...args) {
        const me = this;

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
        const
            me    = this,
            store = me.getMessageStore();

        if (!me.translator) {
            me.translator = Neo.create(SeatTranscriptTranslator, {})
        }

        if (!me.reducer && store) {
            me.reducer = Neo.create(SeatEventReducer, {store})
        }
    }

    /**
     * @summary Closes any open live stream handle and cancels pending reconnect timers.
     * @protected
     */
    teardownStream() {
        const me = this;

        if (me.reconnectTimer !== null) {
            clearTimeout(me.reconnectTimer);
            me.reconnectTimer = null
        }

        if (me.streamHandle) {
            const handle = me.streamHandle;

            me.streamHandle = null;

            try {
                handle.close?.()
            } catch {/* stream teardown is best-effort */}
        }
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
     * @summary Reports whether `record` describes a stopped/offline seat.
     * @param {Object|null} record
     * @returns {Boolean}
     * @protected
     */
    isStoppedSeat(record) {
        const state = record?.state;

        return state === 'off' || state === 'stopped'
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
     * @summary Writes one of the honest non-active pane states into the StateProvider.
     * @param {'no-selection'|'unsupported-protocol'|'stopped'|'no-session'|'error'} viewState
     * @param {Object|null} record
     * @param {Object}      [extra={}]
     * @protected
     */
    applyNonActiveState(viewState, record, extra={}) {
        const
            provider     = this.getStateProvider(),
            displayName  = record?.displayName || record?.agentId || 'This seat',
            harnessLabel = this.describeHarness(record);

        if (!provider) return;

        let badge    = '',
            detail   = '',
            headline = '',
            nextStep = '';

        switch (viewState) {
            case 'unsupported-protocol':
                badge    = 'Protocol not supported';
                headline = `${displayName} does not speak the Agent Client Protocol`;
                detail   = `This seat runs on ${harnessLabel}, which does not stream structured conversation transcripts to the cockpit.`;
                nextStep = 'Next step: inspect its current status and lane in Agent detail, or seat an ACP-compatible agent from Add agent to follow turns live.';
                break;

            case 'stopped':
                badge    = 'Seat stopped';
                headline = `${displayName} is stopped`;
                detail   = 'This seat is not running right now, so no live session stream is open.';
                nextStep = `Next step: start ${displayName} from its card in the Fleet roster to begin a session and watch turns appear here.`;
                break;

            case 'no-session':
                badge    = 'Waiting for session';
                headline = `${displayName} has no session yet`;
                detail   = 'The seat is running and connected, with no recorded or active conversation session yet.';
                nextStep = 'Next step: start a turn or wait for mail to wake this seat — live messages will appear here automatically.';
                break;

            case 'error':
                badge    = 'Conversation unavailable';
                headline = `Could not load ${displayName}'s conversation`;
                detail   = extra.reason || 'The Fleet bridge did not answer the transcript or live stream request.';
                nextStep = 'Next step: check the Fleet connection in the top bar and select the agent again.';
                break;

            default:
                badge    = 'No agent selected';
                headline = 'Select a seated agent';
                detail   = 'Choose an agent in the Fleet roster to follow what it says and does.';
                nextStep = 'Next step: click any agent card in the Fleet panel to open its conversation.';
                break
        }

        provider.setData({
            agentId       : record?.agentId ?? null,
            displayName   : record?.displayName ?? record?.agentId ?? null,
            harnessLabel  : record ? harnessLabel : null,
            harnessType   : record?.harnessType ?? null,
            hasMoreHistory: false,
            liveStatus    : extra.liveStatus ?? 'idle',
            loadingHistory: false,
            loadingOlder  : false,
            sessionId     : extra.sessionId ?? null,
            sessionTitle  : null,
            statusBadge   : badge,
            statusDetail  : detail,
            statusHeadline: headline,
            statusNextStep: nextStep,
            streamError   : extra.streamError ?? null,
            viewState
        })
    }

    /**
     * @summary Reacts to a live mutation of the currently selected roster record (e.g. a stopped
     * ACP seat being started or a running seat being stopped).
     */
    onSelectedRecordUpdate() {
        const
            me       = this,
            record   = me.component?.record ?? null,
            provider = me.getStateProvider();

        if (!record || !provider) return;

        const currentView = provider.getData('viewState');

        if (!me.isAcpSeat(record)) {
            if (currentView !== 'unsupported-protocol') {
                me.loadSeat(record)
            }
            return
        }

        if (me.isStoppedSeat(record)) {
            if (currentView !== 'stopped') {
                me.loadSeat(record)
            }
            return
        }

        // Running ACP seat whose record just became active or changed harness
        if (currentView === 'stopped' || currentView === 'unsupported-protocol' || record.agentId !== me.activeSeatId) {
            me.loadSeat(record)
        } else {
            provider.setData({
                displayName : record.displayName ?? record.agentId ?? null,
                harnessLabel: me.describeHarness(record),
                harnessType : record.harnessType ?? null
            })
        }
    }

    /**
     * @summary Switches the conversation pane to `record` (or clears when `null`), tearing down
     * any previous stream, resetting the store, classifying non-active states, or loading initial
     * history + opening the live tail stream.
     * @param {Object|null} record
     * @returns {Promise<void>}
     */
    async loadSeat(record) {
        const
            me    = this,
            gen   = ++me.generation,
            store = me.getMessageStore();

        me.ensureCollaborators();
        me.teardownStream();

        me.activeSeatId    = record?.agentId ?? null;
        me.activeSessionId = null;
        me.firstLoadedSeq  = null;
        me.hasMoreHistory  = false;
        me.loadingOlder    = false;

        me.reducer?.resetRun();
        me.translator?.reset({seatId: me.activeSeatId, sessionId: null});
        store?.clear();

        const list = me.getReference('message-list')?.getList?.();

        if (list) {
            list.followEnd   = true;
            list.unseenCount = 0
        }

        if (!record) {
            me.applyNonActiveState('no-selection', null);
            return
        }

        if (!me.isAcpSeat(record)) {
            me.applyNonActiveState('unsupported-protocol', record);
            return
        }

        if (me.isStoppedSeat(record)) {
            me.applyNonActiveState('stopped', record);
            return
        }

        const
            provider     = me.getStateProvider(),
            agentId      = record.agentId,
            bridge       = me.getBridge(),
            harnessLabel = me.describeHarness(record),
            pageLimit    = Math.min(200, Math.max(1, Number(me.component?.pageLimit) || defaultPageLimit));

        if (!bridge || (typeof bridge.readTranscript !== 'function' && typeof bridge.openSeatStream !== 'function')) {
            me.applyNonActiveState('error', record, {
                reason: 'The Fleet bridge does not expose seat transcripts or live streams yet.'
            });
            return
        }

        provider?.setData({
            agentId,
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
                const listed = await bridge.listTranscripts({agentId});

                if (gen !== me.generation || me.isDestroyed) return;

                const newest = listed?.sessions?.[0] ?? null;

                if (newest?.sessionId) {
                    sessionId    = newest.sessionId;
                    sessionTitle = newest.title ?? null
                }
            }

            if (sessionId && typeof bridge.readTranscript === 'function') {
                const page = await bridge.readTranscript({
                    agentId,
                    limit: pageLimit,
                    sessionId
                });

                if (gen !== me.generation || me.isDestroyed) return;

                me.activeSessionId       = page?.sessionId ?? sessionId;
                me.translator.sessionId  = me.activeSessionId;

                if (Array.isArray(page?.entries) && page.entries.length > 0) {
                    const events = me.translator.translateHistory(page.entries);

                    me.reducer.apply(events);

                    me.firstLoadedSeq = page.firstSeq ?? page.entries[0]?.seq ?? me.translator.firstSeq;
                    me.hasMoreHistory = Boolean(page.hasMore) && (me.firstLoadedSeq ?? 0) > 1
                }
            }
        } catch (error) {
            if (gen !== me.generation || me.isDestroyed) return;

            me.applyNonActiveState('error', record, {
                liveStatus : 'error',
                reason     : error?.message || 'Reading the seat transcript failed.',
                streamError: error?.message || 'Transcript read failed'
            });
            return
        }

        if (gen !== me.generation || me.isDestroyed) return;

        const hasMessages = (me.getMessageStore()?.count ?? 0) > 0;

        if (hasMessages) {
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
            me.openLiveStream(gen, agentId, me.activeSessionId)
        }
    }

    /**
     * @summary Subscribes to `registryBridge.openSeatStream` from the translator's committed cursor.
     * @param {Number}      gen
     * @param {String}      seatId
     * @param {String|null} sessionId
     * @protected
     */
    openLiveStream(gen, seatId, sessionId) {
        const
            me     = this,
            bridge = me.getBridge();

        if (gen !== me.generation || me.isDestroyed || typeof bridge?.openSeatStream !== 'function') return;

        me.teardownStream();

        const
            cursor = me.translator?.getCursor() ?? {lastSeq: 0, sessionId: null},
            opts   = {
                after  : cursor.lastSeq,
                onEvent: frame => me.onStreamFrame(gen, seatId, frame),
                ...(sessionId || cursor.sessionId ? {sessionId: sessionId || cursor.sessionId} : {})
            };

        try {
            me.streamHandle = bridge.openSeatStream(seatId, opts)
        } catch (error) {
            if (gen === me.generation && !me.isDestroyed) {
                me.getStateProvider()?.setData({
                    liveStatus : 'error',
                    streamError: error?.message || 'Could not open live seat stream'
                })
            }
        }
    }

    /**
     * @summary Consumes one live frame from `openSeatStream`, rejecting stale-generation or
     * foreign-seat frames, applying AG-UI updates to the store, and reconnecting cleanly on `gap`.
     * @param {Number} gen
     * @param {String} expectedSeatId
     * @param {Object} frame
     * @protected
     */
    onStreamFrame(gen, expectedSeatId, frame) {
        const me = this;

        if (gen !== me.generation || me.isDestroyed) return;
        if (frame?.seatId && frame.seatId !== expectedSeatId) return;

        const
            provider          = me.getStateProvider(),
            {control, events} = me.translator.translateStreamFrame(frame);

        if (control) {
            if (control.type === 'ready') {
                if (control.sessionId && !me.activeSessionId) {
                    me.activeSessionId = control.sessionId
                }

                provider?.setData({
                    liveStatus : 'live',
                    sessionId  : me.activeSessionId ?? control.sessionId ?? null,
                    streamError: null
                })
            } else if (control.type === 'gap') {
                me.handleStreamGap(gen, expectedSeatId);
                return
            } else if (control.type === 'error') {
                provider?.setData({
                    liveStatus : 'error',
                    streamError: control.reason || 'Seat stream interrupted'
                })
            }
        }

        if (events.length > 0) {
            me.reducer.apply(events);

            const
                store        = me.getMessageStore(),
                cursor       = me.translator.getCursor(),
                nextPatch    = {};

            if (cursor.sessionId && cursor.sessionId !== me.activeSessionId) {
                me.activeSessionId  = cursor.sessionId;
                nextPatch.sessionId = cursor.sessionId
            }

            if (me.firstLoadedSeq === null && cursor.firstSeq !== null) {
                me.firstLoadedSeq = cursor.firstSeq
            }

            if (me.translator.sessionTitle && provider?.getData('sessionTitle') !== me.translator.sessionTitle) {
                nextPatch.sessionTitle = me.translator.sessionTitle
            }

            if ((store?.count ?? 0) > 0 && provider?.getData('viewState') !== 'active') {
                nextPatch.viewState      = 'active';
                nextPatch.loadingHistory = false;
                nextPatch.streamError    = null
            }

            if (Object.keys(nextPatch).length > 0) {
                provider?.setData(nextPatch)
            }
        }
    }

    /**
     * @summary Handles a backpressure `gap` frame by closing the ended stream and re-opening from
     * the last committed sequence cursor without losing or duplicating records.
     * @param {Number} gen
     * @param {String} seatId
     * @protected
     */
    handleStreamGap(gen, seatId) {
        const
            me    = this,
            delay = Math.max(0, Number(me.component?.reconnectDelayMs ?? 150));

        if (gen !== me.generation || me.isDestroyed) return;

        me.teardownStream();
        me.getStateProvider()?.setData({
            liveStatus: 'reconnecting'
        });

        const reopen = () => {
            me.reconnectTimer = null;

            if (gen !== me.generation || me.isDestroyed) return;

            me.openLiveStream(gen, seatId, me.activeSessionId)
        };

        if (delay === 0) {
            reopen()
        } else {
            me.reconnectTimer = setTimeout(reopen, delay)
        }
    }

    /**
     * @summary Loads an older page of transcript entries when {@link Neo.chat.MessageList} fires
     * `reachStart`, reducing them through a second reducer + temporary store and inserting the
     * resulting records at index 0 while `MessageRows` keeps the visible reading anchor steady.
     * @returns {Promise<Boolean>} True when older records were prepended.
     */
    async onReachStart() {
        const me = this;

        if (
            me.loadingOlder ||
            !me.hasMoreHistory ||
            !me.activeSeatId ||
            !me.activeSessionId ||
            !Number.isInteger(me.firstLoadedSeq) ||
            me.firstLoadedSeq <= 1
        ) {
            return false
        }

        const bridge = me.getBridge();

        if (typeof bridge?.readTranscript !== 'function') return false;

        const
            gen       = me.generation,
            seatId    = me.activeSeatId,
            sessionId = me.activeSessionId,
            beforeSeq = me.firstLoadedSeq,
            pageLimit = Math.min(200, Math.max(1, Number(me.component?.pageLimit) || defaultPageLimit)),
            provider  = me.getStateProvider();

        me.loadingOlder = true;
        provider?.setData({loadingOlder: true});

        let prepended = false;

        try {
            const page = await bridge.readTranscript({
                agentId  : seatId,
                before   : beforeSeq,
                limit    : pageLimit,
                sessionId
            });

            if (gen !== me.generation || me.isDestroyed) return false;

            const entries = Array.isArray(page?.entries) ? page.entries : [];

            if (entries.length === 0) {
                me.hasMoreHistory = false;
                provider?.setData({hasMoreHistory: false});
                return false
            }

            const
                olderTranslator = Neo.create(SeatTranscriptTranslator, {seatId, sessionId}),
                olderStore      = Neo.create(MessagesStore, {}),
                olderReducer    = Neo.create(SeatEventReducer, {store: olderStore}),
                liveStore       = me.getMessageStore();

            try {
                const olderEvents = olderTranslator.translateHistory(entries);

                olderReducer.apply(olderEvents);

                if (liveStore && olderStore.count > 0) {
                    const toInsert = [];

                    for (let i = 0; i < olderStore.count; i++) {
                        const rec = olderStore.getAt(i);

                        if (rec && !liveStore.get(rec.id)) {
                            toInsert.push({
                                createdAt: rec.createdAt,
                                id       : rec.id,
                                metadata : rec.metadata,
                                parentId : rec.parentId,
                                parts    : rec.parts,
                                role     : rec.role,
                                status   : rec.status
                            })
                        }
                    }

                    if (toInsert.length > 0) {
                        liveStore.insert(0, toInsert);
                        prepended = true
                    }
                }
            } finally {
                olderReducer.destroy();
                olderStore.destroy();
                olderTranslator.destroy()
            }

            const nextFirst = page.firstSeq ?? entries[0]?.seq ?? beforeSeq;

            me.firstLoadedSeq = Math.min(beforeSeq, nextFirst);
            me.hasMoreHistory = Boolean(page.hasMore) && me.firstLoadedSeq > 1;
            provider?.setData({hasMoreHistory: me.hasMoreHistory})
        } catch (error) {
            if (gen === me.generation && !me.isDestroyed) {
                provider?.setData({
                    streamError: error?.message || 'Could not load earlier turns'
                })
            }
        } finally {
            if (gen === me.generation && !me.isDestroyed) {
                me.loadingOlder = false;
                provider?.setData({loadingOlder: false})
            }
        }

        return prepended
    }
}

export default Neo.setupClass(ConversationController);
