import Controller                  from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import FleetLifecycleIntentAdapter from '../../../util/FleetLifecycleIntentAdapter.mjs';
import HarnessChoice               from '../../../util/HarnessChoice.mjs';
import SeatConversationHistory     from '../../../util/SeatConversationHistory.mjs';
import SeatConversationStream      from '../../../util/SeatConversationStream.mjs';
import SeatEventReducer            from '../../../fleet/SeatEventReducer.mjs';
import SeatStoppedStatus           from '../../../util/SeatStoppedStatus.mjs';
import SeatTranscriptTranslator    from '../../../util/SeatTranscriptTranslator.mjs';
import {isSelfOwningHarness}       from '../../../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';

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
     * @member {String|null} historySessionId=null
     * @protected
     */
    historySessionId = null
    /**
     * @member {String|null} lastSessionEnd=null
     * @protected
     */
    lastSessionEnd = null
    /**
     * @member {Boolean} loadingOlder=false
     * @protected
     */
    loadingOlder = false
    /**
     * @member {String|null} localStartError=null
     * @protected
     */
    localStartError = null
    /**
     * @member {Boolean} localStarting=false
     * @protected
     */
    localStarting = false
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
     * @param {Object}                                                     data           Non-active state payload
     * @param {Object}                                                     [data.extra={}] Optional extra fields (`liveStatus`, `reason`, `sessionId`, `streamError`)
     * @param {Object|null}                                                data.record    Selected FleetAgent record or null
     * @param {'no-selection'|'unsupported-protocol'|'stopped'|'no-session'|'error'} data.viewState Target non-active view state
     * @protected
     */
    applyNonActiveState({extra={}, record, viewState}) {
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
            stoppedOptions: {
                fallbackSince  : me.resolveFallbackSince(),
                localStartError: me.localStartError,
                localStarting  : me.localStarting
            },
            viewState
        });

        provider.setData({
            ...stoppedState,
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
     * @summary Builds the stopped-seat StateProvider patch and syncs hover receipt tooltips.
     * @param {Object|null} record Selected FleetAgent record or field bag
     * @returns {Object}
     * @protected
     */
    buildStoppedPatch(record) {
        let me     = this,
            result = SeatStoppedStatus.buildStatePatch(record, {
                fallbackSince  : me.resolveFallbackSince(),
                localStartError: me.localStartError,
                localStarting  : me.localStarting
            });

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
            historySessionId : null,
            lastSessionEnd   : null,
            loadingOlder     : false,
            localStartError  : null,
            localStarting    : false,
            reconnectAttempts: 0
        });

        me.reducer?.resetRun();
        me.translator?.reset({seatId: me.activeSeatId, sessionId: null});
        store?.clear();

        let list = me.getReference('message-list')?.getList?.();

        if (list) list.set({followEnd: true, unseenCount: 0});

        if (!record) return me.applyNonActiveState({record: null, viewState: 'no-selection'});
        if (!me.isAcpSeat(record)) return me.applyNonActiveState({record, viewState: 'unsupported-protocol'});

        let provider     = me.getStateProvider(),
            agentId      = record.agentId,
            bridge       = me.getBridge(),
            harnessLabel = me.describeHarness(record),
            pageLimit    = Math.min(200, Math.max(1, Number(me.component?.pageLimit) || defaultPageLimit)),
            stopped      = me.isStoppedSeat(record);

        if (!bridge || (typeof bridge.readTranscript !== 'function' && typeof bridge.openSeatStream !== 'function')) {
            return me.applyNonActiveState({
                extra    : {reason: 'The Fleet bridge does not expose seat transcripts or live streams yet.'},
                record,
                viewState: 'error'
            })
        }

        if (stopped && typeof bridge.readTranscript !== 'function') {
            return me.applyNonActiveState({record, viewState: 'stopped'})
        }

        provider?.setData({
            ...(stopped ? me.buildStoppedPatch(record) : me.clearStoppedPatch()),
            agentId,
            canLoadOlder  : false,
            displayName   : record.displayName ?? agentId,
            harnessLabel,
            harnessType   : record.harnessType ?? null,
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
                    sessionId         = newest.sessionId;
                    sessionTitle      = newest.title ?? null;
                    me.lastSessionEnd = newest.end ?? newest.updatedAt ?? null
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

            return me.applyNonActiveState({
                extra: {
                    liveStatus : 'error',
                    reason     : error?.message || 'Reading the seat transcript failed.',
                    streamError: error?.message || 'Transcript read failed'
                },
                record,
                viewState: 'error'
            })
        }

        if (gen !== me.generation || me.isDestroyed) return;

        let currentRecord = me.component?.record?.agentId === agentId ? me.component.record : record;

        stopped = me.isStoppedSeat(currentRecord);

        if ((me.getMessageStore()?.count ?? 0) > 0) {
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
            return me.applyNonActiveState({
                extra    : {sessionId: me.activeSessionId},
                record   : currentRecord,
                viewState: 'stopped'
            })
        } else {
            me.applyNonActiveState({
                extra: {
                    liveStatus: typeof bridge.openSeatStream === 'function' ? 'connecting' : 'idle',
                    sessionId : me.activeSessionId
                },
                record   : currentRecord,
                viewState: 'no-session'
            })
        }

        if (!stopped && typeof bridge.openSeatStream === 'function') {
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
        me.component?.record ? me.loadSeat(me.component.record) : me.applyNonActiveState({record: null, viewState: 'no-selection'})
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
            currentView, hasMessages, loading, stopped;

        if (!record || !provider) return;

        currentView = provider.getData('viewState');
        loading     = Boolean(provider.getData('loadingHistory'));
        hasMessages = (me.getMessageStore()?.count ?? 0) > 0;

        if (!me.isAcpSeat(record)) {
            if (currentView !== 'unsupported-protocol') me.loadSeat(record);
            return
        }

        if (record.agentId !== me.activeSeatId) {
            me.loadSeat(record);
            return
        }

        stopped = me.isStoppedSeat(record);

        if (stopped) {
            if (loading) {
                provider.setData({
                    ...me.buildStoppedPatch(record),
                    displayName : record.displayName ?? record.agentId ?? null,
                    harnessLabel: me.describeHarness(record),
                    harnessType : record.harnessType ?? null,
                    liveStatus  : 'idle'
                });
                return
            }

            if (currentView === 'active' && hasMessages) {
                if (!provider.getData('seatStopped')) {
                    me.generation++;
                    me.teardownStream();
                    me.set({
                        localStartError  : null,
                        localStarting    : false,
                        reconnectAttempts: 0
                    })
                }

                provider.setData({
                    ...me.buildStoppedPatch(record),
                    displayName : record.displayName ?? record.agentId ?? null,
                    harnessLabel: me.describeHarness(record),
                    harnessType : record.harnessType ?? null,
                    liveStatus  : 'idle',
                    streamError : null
                });
                me.refreshMessageChrome();
                return
            }

            if (currentView === 'stopped') {
                me.applyNonActiveState({extra: {sessionId: me.activeSessionId}, record, viewState: 'stopped'});
                return
            }

            me.generation++;
            me.teardownStream();
            me.applyNonActiveState({extra: {sessionId: me.activeSessionId}, record, viewState: 'stopped'});
            return
        }

        if (loading) {
            provider.setData({
                ...me.clearStoppedPatch(),
                displayName : record.displayName ?? record.agentId ?? null,
                harnessLabel: me.describeHarness(record),
                harnessType : record.harnessType ?? null
            });
            return
        }

        if (currentView === 'active' && provider.getData('seatStopped') && hasMessages) {
            me.resumeRunningSeat(record);
            return
        }

        if (currentView === 'stopped' || currentView === 'unsupported-protocol') {
            me.loadSeat(record);
            return
        }

        provider.setData({
            displayName : record.displayName ?? record.agentId ?? null,
            harnessLabel: me.describeHarness(record),
            harnessType : record.harnessType ?? null
        });
        me.refreshMessageChrome()
    }

    /**
     * @summary Starts the selected stopped seat via the cockpit's `lifecycleIntent` seam when hosted,
     * or directly through {@link AgentOS.util.FleetLifecycleIntentAdapter} when mounted standalone.
     * @returns {Promise<Object|null>}
     */
    onStartClick() {
        let me     = this,
            record = me.component?.record ?? null,
            intent;

        if (!record || !me.isStoppedSeat(record) || me.localStarting || record.pendingAction || record.launchRefusal) {
            return Promise.resolve(null)
        }

        intent = {action: 'start', agentId: record.agentId};
        me.component.fire('lifecycleIntent', intent);

        if (intent.source) {
            return Promise.resolve(intent)
        }

        return me.startSeatDirectly(record)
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
     * @summary Returns the newest real timestamp already observed in loaded transcript history,
     * used only when the roster record itself carries no exit or activity timestamp.
     * @returns {String|null}
     * @protected
     */
    resolveFallbackSince() {
        let store = this.getMessageStore(),
            last  = store && store.count > 0 ? store.getAt(store.count - 1) : null;

        return last?.createdAt ?? this.lastSessionEnd ?? null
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
     * @summary Drives a standalone Start request via {@link AgentOS.util.FleetLifecycleIntentAdapter}
     * when the pane is mounted without a parent cockpit `lifecycleIntent` listener.
     * @param {Object} record Stopped FleetAgent record or field bag
     * @returns {Promise<Object|null>}
     * @protected
     */
    async startSeatDirectly(record) {
        let me      = this,
            gen     = me.generation,
            agentId = record.agentId,
            bridge  = me.getBridge(),
            currentRecord, result;

        me.set({
            localStartError: null,
            localStarting  : true
        });
        me.syncStoppedState(record);

        result = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent(
            {action: 'start', agentId},
            record,
            {
                bridge,
                isCurrent: () => gen === me.generation && !me.isDestroyed && me.activeSeatId === agentId
            }
        );

        if (gen !== me.generation || me.isDestroyed || me.activeSeatId !== agentId) {
            return result
        }

        me.set({
            localStartError: result?.ok ? null : (result?.controlReason?.reason ?? 'Start request failed'),
            localStarting  : false
        });

        currentRecord = me.component?.record ?? record;

        if (!me.isStoppedSeat(currentRecord)) {
            me.onSelectedRecordUpdate()
        } else {
            me.syncStoppedState(currentRecord)
        }

        return result
    }

    /**
     * @summary Projects optional hover receipts (`title`) onto the stopped bar summary and Start button.
     * @param {String|null} summaryTitle Receipt tooltip for the stopped summary line
     * @param {String|null} startTitle   Optional tooltip explaining why Start is disabled
     * @protected
     */
    syncStoppedBarTitles(summaryTitle, startTitle) {
        let summaryCmp = this.getReference('stopped-summary'),
            startBtn   = this.getReference('stopped-start-button');

        summaryCmp?.changeVdomRootKey('title', summaryTitle || null);
        startBtn?.changeVdomRootKey('title', startTitle || null)
    }

    /**
     * @summary Recomputes and writes stopped-bar view state for `record` into the StateProvider.
     * @param {Object|null} record Selected FleetAgent record or field bag
     * @protected
     */
    syncStoppedState(record) {
        let provider = this.getStateProvider();

        if (!provider || !record) return;

        provider.setData(this.buildStoppedPatch(record))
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
