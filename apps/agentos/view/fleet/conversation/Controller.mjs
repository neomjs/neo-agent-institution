import Controller               from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import HarnessChoice            from '../../../util/HarnessChoice.mjs';
import SeatConversationHistory  from '../../../util/SeatConversationHistory.mjs';
import SeatConversationStream   from '../../../util/SeatConversationStream.mjs';
import SeatEventReducer         from '../../../fleet/SeatEventReducer.mjs';
import SeatStoppedStatus        from '../../../util/SeatStoppedStatus.mjs';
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
 * keeps stopped seats' recorded history readable above a compact status bar, finalizes cut live
 * turns on stop, moves keyboard focus to the message list when Start dismisses the stopped bar,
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
     * True while a Start activated from the stopped bar is awaiting the seat's return to running
     * so keyboard focus moves to the message list when the Start button leaves the DOM.
     * @member {Boolean} focusListAfterStart=false
     * @protected
     */
    focusListAfterStart = false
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
     * @member {String|null} historySessionId=null
     * @protected
     */
    historySessionId = null
    /**
     * @member {Boolean} loadingOlder=false
     * @protected
     */
    loadingOlder = false
    /**
     * ISO stop instants observed live by this pane when a running seat transitioned to stopped,
     * keyed by `agentId` and cleared as soon as that seat runs again.
     * @member {Map<String, String>|null} observedStoppedAtBySeat=null
     * @protected
     */
    observedStoppedAtBySeat = null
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
     * Seat ids whose latest observed Start attempt while stopped ended in a failure or refusal,
     * distinguishing failed starts from unplanned exits on subsequent roster refreshes.
     * @member {Set<String>|null} startFailedSeats=null
     * @protected
     */
    startFailedSeats = null
    /**
     * Seat ids currently carrying an observed Start attempt initiated while stopped.
     * @member {Set<String>|null} startPendingSeats=null
     * @protected
     */
    startPendingSeats = null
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
     * @summary Initializes per-seat observed lifecycle tracking collections.
     * @param {Object} config
     */
    construct(config) {
        super.construct(config);

        let me = this;

        me.observedStoppedAtBySeat = new Map();
        me.startFailedSeats        = new Set();
        me.startPendingSeats       = new Set()
    }

    /**
     * @summary Advances the async fence generation and unconditionally clears any in-flight
     * older-page pagination flag so a Stop, Start, or seat transition never leaves pagination stuck.
     * @returns {Number} The new active generation token
     * @protected
     */
    advanceGeneration() {
        let me = this;

        me.generation++;
        me.loadingOlder = false;
        me.getStateProvider()?.setData({loadingOlder: false});
        return me.generation
    }

    /**
     * @summary Writes one of the honest non-active pane states into the StateProvider.
     * @param {'no-selection'|'unsupported-protocol'|'stopped'|'no-session'|'error'} viewState
     * @param {Object|null} record
     * @param {Object}      [extra={}]
     * @protected
     */
    applyNonActiveState(viewState, record, extra={}) {
        let me           = this,
            provider     = me.getStateProvider(),
            displayName  = record?.displayName || record?.agentId || 'This seat',
            harnessLabel = me.describeHarness(record),
            stoppedState = viewState === 'stopped' ? me.buildStoppedPatch(record) : me.clearStoppedPatch(),
            copy;

        if (!provider) return;

        copy = SeatConversationHistory.buildNonActiveCopy({
            displayName,
            extra,
            harnessLabel,
            record,
            stoppedOptions: me.getStoppedStatusOptions(record),
            viewState
        });

        provider.setData({
            ...stoppedState,
            ...me.seatIdentityPatch(record),
            agentId       : record?.agentId ?? null,
            canLoadOlder  : false,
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
     * @summary Builds the stopped-seat StateProvider patch and syncs hover receipt tooltips.
     * @param {Object|null} record Selected FleetAgent record or field bag
     * @returns {Object}
     * @protected
     */
    buildStoppedPatch(record) {
        let me     = this,
            result = SeatStoppedStatus.buildStatePatch(record, me.getStoppedStatusOptions(record));

        me.syncStoppedBarTitles(result.summaryTitle, result.startTitle);
        return result.patch
    }

    /**
     * @summary Returns the cleared stopped-seat StateProvider patch and clears stopped-bar tooltips.
     * @returns {Object}
     * @protected
     */
    clearStoppedPatch() {
        this.syncStoppedBarTitles(null, null);
        return SeatStoppedStatus.clearStatePatch()
    }

    /**
     * @summary Computes the next reconnect delay: fast fixed delay after a `gap`, or bounded
     * exponential backoff after an unexpected disconnect.
     * @param {Boolean} useBackoff
     * @returns {Number}
     * @protected
     */
    computeReconnectDelay(useBackoff) {
        return SeatConversationStream.computeReconnectDelay(this, useBackoff)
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
        me.observedStoppedAtBySeat?.clear();
        me.startFailedSeats?.clear();
        me.startPendingSeats?.clear();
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
     * @summary Moves keyboard focus to the active conversation message list row (or the list root
     * when empty) so hiding the stopped bar's Start button never strands focus on `document.body`.
     * @returns {Promise<Boolean>}
     * @protected
     */
    async focusMessageList() {
        let me   = this,
            list = me.getReference('message-list')?.getList?.();

        if (!list || list.isDestroyed) return false;

        if ((list.store?.getCount?.() ?? 0) === 0) {
            if (list.mounted) {
                Neo.main.DomAccess.focus({id: list.id, preventScroll: true, windowId: list.windowId});
                return true
            }

            return false
        }

        if (list.followEnd) {
            let focused = await list.focusLastMessage();

            if (focused) return true
        }

        return list.focusMessage(list.getVisibleFocusIndex())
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
     * @summary Returns the observed stop-moment and Start-failure options for `record`.
     * @param {Object|null} record Selected FleetAgent record or field bag
     * @returns {{startFailed: Boolean, stoppedAt: String|null}}
     * @protected
     */
    getStoppedStatusOptions(record) {
        let agentId = record?.agentId ?? null;

        return {
            startFailed: Boolean(agentId && this.startFailedSeats?.has(agentId)),
            stoppedAt  : agentId ? (this.observedStoppedAtBySeat?.get(agentId) ?? null) : null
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
     * @summary Reports whether `record` describes a stopped/offline seat via the canonical predicate.
     * @param {Object|null} record
     * @returns {Boolean}
     * @protected
     */
    isStoppedSeat(record) {
        return SeatStoppedStatus.isStopped(record)
    }

    /**
     * @summary Switches the conversation pane to `record` (or clears when `null`), tearing down
     * any previous stream, resetting the store and row geometry, classifying non-active states, or
     * loading initial history + opening the live tail stream.
     * @param {Object|null} record
     * @returns {Promise<void>}
     */
    async loadSeat(record) {
        let me    = this,
            gen   = me.advanceGeneration(),
            store = me.getMessageStore();

        me.ensureCollaborators();
        me.teardownStream();

        me.set({
            activeSeatId       : record?.agentId ?? null,
            activeSessionId    : null,
            firstLoadedSeq     : null,
            focusListAfterStart: false,
            hasMoreHistory     : false,
            historySessionId   : null,
            reconnectAttempts  : 0
        });

        me.reducer?.resetRun();
        me.translator?.reset({seatId: me.activeSeatId, sessionId: null});
        store?.clear();

        let list = me.getReference('message-list')?.getList?.();

        if (list) {
            list.geometry?.clearHeights();
            list.set({followEnd: true, unseenCount: 0})
        }

        if (!record) return me.applyNonActiveState('no-selection', null);
        if (!me.isAcpSeat(record)) return me.applyNonActiveState('unsupported-protocol', record);

        let provider  = me.getStateProvider(),
            agentId   = record.agentId,
            bridge    = me.getBridge(),
            pageLimit = Math.min(200, Math.max(1, Number(me.component?.pageLimit) || defaultPageLimit)),
            stopped   = me.isStoppedSeat(record);

        if (!stopped) {
            me.observedStoppedAtBySeat?.delete(agentId);
            me.startFailedSeats?.delete(agentId);
            me.startPendingSeats?.delete(agentId)
        }

        if (!bridge || (typeof bridge.readTranscript !== 'function' && typeof bridge.openSeatStream !== 'function')) {
            return me.applyNonActiveState('error', record, {
                reason: 'The Fleet bridge does not expose seat transcripts or live streams yet.'
            })
        }

        if (stopped && typeof bridge.readTranscript !== 'function') {
            return me.applyNonActiveState('stopped', record)
        }

        provider?.setData({
            ...(stopped ? me.buildStoppedPatch(record) : me.clearStoppedPatch()),
            ...me.seatIdentityPatch(record),
            agentId,
            canLoadOlder  : false,
            hasMoreHistory: false,
            liveStatus    : stopped ? 'idle' : 'connecting',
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
                me.historySessionId     = me.activeSessionId;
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

        let currentRecord = me.component?.record?.agentId === agentId ? me.component.record : record;

        stopped = me.isStoppedSeat(currentRecord);

        if ((me.getMessageStore()?.count ?? 0) > 0) {
            if (stopped) me.reducer?.interruptOpenMessages();

            provider?.setData({
                ...(stopped ? me.buildStoppedPatch(currentRecord) : me.clearStoppedPatch()),
                hasMoreHistory: me.hasMoreHistory,
                liveStatus    : stopped ? 'idle' : (typeof bridge.openSeatStream === 'function' ? 'connecting' : 'idle'),
                loadingHistory: false,
                sessionId     : me.activeSessionId,
                sessionTitle  : me.translator.sessionTitle ?? sessionTitle,
                viewState     : 'active'
            })
        } else if (stopped) {
            return me.applyNonActiveState('stopped', currentRecord, {sessionId: me.activeSessionId})
        } else {
            me.applyNonActiveState('no-session', currentRecord, {
                liveStatus: typeof bridge.openSeatStream === 'function' ? 'connecting' : 'idle',
                sessionId : me.activeSessionId
            })
        }

        if (!stopped && typeof bridge.openSeatStream === 'function') {
            me.openLiveStream({gen, seatId: agentId, sessionId: me.activeSessionId})
        }
    }

    /**
     * @summary Returns the current wall-clock epoch ms; overridable for deterministic unit specs.
     * @returns {Number}
     * @protected
     */
    now() {
        return Date.now()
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
        let me               = this,
            historySessionId = me.historySessionId ?? me.activeSessionId;

        if (
            me.loadingOlder || !me.hasMoreHistory || !me.activeSeatId || !historySessionId ||
            !Number.isInteger(me.firstLoadedSeq) || me.firstLoadedSeq <= 1
        ) {
            return false
        }

        let bridge = me.getBridge();

        if (typeof bridge?.readTranscript !== 'function') return false;

        let gen       = me.generation,
            seatId    = me.activeSeatId,
            sessionId = historySessionId,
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

            let {insertedCount, merged, prepended: didPrepend} = SeatConversationHistory.prependOlderPage({
                beforeSeq,
                entries,
                reducer: me.reducer,
                seatId,
                sessionId,
                store  : me.getMessageStore()
            });

            prepended = didPrepend;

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
            provider = me.getStateProvider(),
            agentId, currentView, hasMessages, loading, stopped, wasStopped;

        if (!record || !provider) return;

        agentId     = record.agentId;
        currentView = provider.getData('viewState');
        loading     = Boolean(provider.getData('loadingHistory'));
        hasMessages = (me.getMessageStore()?.count ?? 0) > 0;
        wasStopped  = Boolean(provider.getData('isStopped'));

        if (!me.isAcpSeat(record)) {
            if (currentView !== 'unsupported-protocol') me.loadSeat(record);
            return
        }

        if (agentId !== me.activeSeatId) {
            me.loadSeat(record);
            return
        }

        stopped = me.isStoppedSeat(record);

        if (stopped) {
            if (record.pendingAction === 'start') {
                me.startPendingSeats.add(agentId);
                me.startFailedSeats.delete(agentId)
            } else if (me.startPendingSeats.has(agentId)) {
                me.startPendingSeats.delete(agentId);
                me.startFailedSeats.add(agentId);
                if (record.controlReason) me.focusListAfterStart = false
            } else if (record.controlReason) {
                me.focusListAfterStart = false
            } else {
                me.startFailedSeats.delete(agentId)
            }

            if (!wasStopped) {
                if (!record.exitReason?.exitedAt && !SeatStoppedStatus.isEndedByItself(record, me.getStoppedStatusOptions(record))) {
                    me.observedStoppedAtBySeat.set(agentId, new Date(me.now()).toISOString())
                }
            }

            if (loading) {
                provider.setData({...me.buildStoppedPatch(record), ...me.seatIdentityPatch(record), liveStatus: 'idle'});
                return
            }

            if (currentView === 'active' && hasMessages) {
                if (!wasStopped) {
                    me.advanceGeneration();
                    me.teardownStream();
                    me.reconnectAttempts = 0;
                    me.reducer?.interruptOpenMessages({
                        timestamp: me.observedStoppedAtBySeat.get(agentId) ?? null
                    })
                }

                provider.setData({
                    ...me.buildStoppedPatch(record),
                    ...me.seatIdentityPatch(record),
                    liveStatus  : 'idle',
                    loadingOlder: false,
                    streamError : null
                });
                me.refreshMessageChrome();
                return
            }

            if (currentView === 'stopped') {
                me.applyNonActiveState('stopped', record, {sessionId: me.activeSessionId});
                return
            }

            me.advanceGeneration();
            me.teardownStream();
            me.applyNonActiveState('stopped', record, {sessionId: me.activeSessionId});
            return
        }

        me.observedStoppedAtBySeat.delete(agentId);
        me.startFailedSeats.delete(agentId);
        me.startPendingSeats.delete(agentId);

        if (loading) {
            provider.setData({...me.clearStoppedPatch(), ...me.seatIdentityPatch(record)});
            return
        }

        if (currentView === 'active' && wasStopped && hasMessages) {
            me.resumeRunningSeat(record);
            return
        }

        if (currentView === 'stopped' || currentView === 'unsupported-protocol') {
            me.loadSeat(record);
            return
        }

        provider.setData(me.seatIdentityPatch(record));
        me.refreshMessageChrome()
    }

    /**
     * @summary Starts the selected stopped seat via the cockpit's `lifecycleIntent` seam, guarding
     * rapid double-presses directly through `StateProvider.starting` and record lifecycle state.
     * @returns {Object|null} Fired lifecycle intent payload, or `null` when guarded.
     */
    onStartClick() {
        let me       = this,
            provider = me.getStateProvider(),
            record   = me.component?.record ?? null,
            intent;

        if (
            !record || !me.isStoppedSeat(record) || provider?.getData('starting') ||
            record.pendingAction || record.launchRefusal
        ) {
            return null
        }

        me.focusListAfterStart = true;
        me.startPendingSeats.add(record.agentId);
        me.startFailedSeats.delete(record.agentId);
        provider?.setData({startError: null, starting: true});

        intent = {action: 'start', agentId: record.agentId};
        me.component.fire('lifecycleIntent', intent);
        return intent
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
    onStreamFrame(data) {
        SeatConversationStream.handleFrame(this, data)
    }

    /**
     * @summary Subscribes to `registryBridge.openSeatStream` from the translator's committed cursor.
     * @param {Object}      data
     * @param {Number}      data.gen
     * @param {String}      data.seatId
     * @param {String|null} data.sessionId
     * @protected
     */
    openLiveStream(data) {
        SeatConversationStream.open(this, data)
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
     * @summary Resumes live streaming for the currently open seat after it transitions from stopped
     * back to running, keeping every loaded message on screen and appending new entries strictly
     * below without duplicates.
     * @param {Object} record Running FleetAgent record for {@link #activeSeatId}
     * @returns {Promise<void>}
     * @protected
     */
    resumeRunningSeat(record) {
        return SeatConversationHistory.resumeRunningSeat({controller: this, defaultPageLimit, record})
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
    scheduleStreamReconnect(data) {
        SeatConversationStream.scheduleReconnect(this, data)
    }

    /**
     * @summary Builds the StateProvider seat identity fields for `record`.
     * @param {Object|null} record
     * @returns {{displayName: String|null, harnessLabel: String|null, harnessType: String|null}}
     * @protected
     */
    seatIdentityPatch(record) {
        return {
            displayName : record?.displayName ?? record?.agentId ?? null,
            harnessLabel: record ? this.describeHarness(record) : null,
            harnessType : record?.harnessType ?? null
        }
    }

    /**
     * @summary Projects optional hover receipts (`title`) onto the stopped bar summary and Start
     * button only when the title value changes.
     * @param {String|null} summaryTitle Receipt tooltip for the stopped summary line
     * @param {String|null} startTitle   Optional tooltip explaining why Start is disabled
     * @protected
     */
    syncStoppedBarTitles(summaryTitle, startTitle) {
        let summaryCmp = this.getReference('stopped-summary'),
            startBtn   = this.getReference('stopped-start-button'),
            nextSum    = summaryTitle || null,
            nextStart  = startTitle || null;

        if (summaryCmp && (summaryCmp.vdom?.title ?? null) !== nextSum) {
            summaryCmp.changeVdomRootKey('title', nextSum)
        }

        if (startBtn && (startBtn.vdom?.title ?? null) !== nextStart) {
            startBtn.changeVdomRootKey('title', nextStart)
        }
    }

    /**
     * @summary Closes any open live stream handle and cancels pending reconnect timers.
     * @protected
     */
    teardownStream() {
        SeatConversationStream.teardown(this)
    }
}

export default Neo.setupClass(ConversationController);
