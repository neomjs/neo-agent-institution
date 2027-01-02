import Controller               from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import HarnessChoice            from '../../../util/HarnessChoice.mjs';
import SeatConversationActions  from '../../../util/SeatConversationActions.mjs';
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
 * turns on stop, moves keyboard focus to the message list when Start is activated, and delegates
 * cross-page split-turn merging to {@link AgentOS.fleet.SeatEventReducer}.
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
     * Interactive prompt/cancel/permission coordinator owned by this controller.
     * @member {AgentOS.util.SeatConversationActions|null} actions=null
     * @protected
     */
    actions = null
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
     * @member {Boolean} loadingOlder=false
     * @protected
     */
    loadingOlder = false
    /**
     * ISO stop instant observed live for the currently displayed seat when it transitioned from
     * running to stopped; cleared whenever another seat is selected or the seat is no longer stopped.
     * @member {String|null} observedStoppedAt=null
     * @protected
     */
    observedStoppedAt = null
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
            agentId               : record?.agentId ?? null,
            canLoadOlder          : false,
            cancellingTurn        : false,
            composerNoticeKind    : extra.composerNoticeKind ?? null,
            composerNoticeText    : extra.composerNoticeText ?? '',
            draftText             : record?.agentId ? provider.getDraft(record.agentId) : '',
            hasMoreHistory        : false,
            liveStatus            : extra.liveStatus ?? 'idle',
            loadingHistory        : false,
            loadingOlder          : false,
            needsLogin            : viewState !== 'stopped' && Boolean(extra.needsLogin),
            pendingPermissionCount: 0,
            queuedCount           : 0,
            sessionId             : extra.sessionId ?? null,
            sessionTitle          : null,
            statusBadge           : copy.badge,
            statusDetail          : copy.detail,
            statusHeadline        : copy.headline,
            statusNextStep        : copy.nextStep,
            streamError           : extra.streamError ?? null,
            turnRunning           : false,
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
     * @summary Tears down any active seat stream, timers, actions coordinator, translator, and reducer on destroy.
     * @param {...*} args
     */
    destroy(...args) {
        let me = this;

        me.generation++;
        me.teardownStream();
        me.observedStoppedAt = null;
        me.actions?.destroy();
        me.actions = null;
        me.reducer?.destroy();
        me.reducer = null;
        me.translator?.destroy();
        me.translator = null;
        super.destroy(...args)
    }

    /**
     * @summary Lazily constructs the primary translator, reducer, and actions coordinator bound to `stores.messages`.
     * @protected
     */
    ensureCollaborators() {
        let me    = this,
            store = me.getMessageStore();

        if (!me.translator) me.translator = Neo.create(SeatTranscriptTranslator, {});
        if (!me.reducer && store) me.reducer = Neo.create(SeatEventReducer, {store});
        if (!me.actions) me.actions = Neo.create(SeatConversationActions, {controller: me})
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

        if (!list || list.isDestroyed || !list.mounted) return false;

        if ((list.store?.getCount?.() ?? 0) === 0) {
            Neo.main.DomAccess.focus({id: list.id, preventScroll: true, windowId: list.windowId});
            return true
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
     * @summary Returns the observed stop-moment option for the currently displayed seat.
     * @param {Object|null} record Selected FleetAgent record or field bag
     * @returns {{stoppedAt: String|null}}
     * @protected
     */
    getStoppedStatusOptions(record) {
        let agentId = record?.agentId ?? null;

        return {
            stoppedAt: agentId && agentId === this.activeSeatId ? this.observedStoppedAt : null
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
     * @summary Reports whether `record` indicates the seat is waiting for authentication/login.
     * @param {Object|null} record
     * @returns {Boolean}
     * @protected
     */
    isLoginSeat(record) {
        return Boolean(
            record && (
                record.authRequired === true ||
                record.state === 'login' ||
                record.loginState?.state === 'login'
            )
        )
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
        let me       = this,
            gen      = me.advanceGeneration(),
            store    = me.getMessageStore(),
            provider = me.getStateProvider(),
            prevSeat = me.activeSeatId,
            composer = me.getReference('composer');

        me.ensureCollaborators();

        if (prevSeat && composer) {
            provider?.setDraft(prevSeat, composer.getText())
        }

        me.teardownStream();

        me.set({
            activeSeatId     : record?.agentId ?? null,
            activeSessionId  : null,
            firstLoadedSeq   : null,
            hasMoreHistory   : false,
            historySessionId : null,
            observedStoppedAt: null,
            reconnectAttempts: 0
        });

        me.reducer?.resetRun();
        me.translator?.reset({seatId: me.activeSeatId, sessionId: null});
        store?.clear();

        let list = me.getReference('message-list')?.getList?.();

        if (list) {
            list.geometry?.clearHeights();
            list.set({followEnd: true, unseenCount: 0})
        }

        let restoredDraft = record?.agentId ? (provider?.getDraft(record.agentId) ?? '') : '';

        me.syncComposerDraft(restoredDraft);

        if (!record) return me.applyNonActiveState('no-selection', null);
        if (!me.isAcpSeat(record)) return me.applyNonActiveState('unsupported-protocol', record);

        let agentId    = record.agentId,
            bridge     = me.getBridge(),
            pageLimit  = Math.min(200, Math.max(1, Number(me.component?.pageLimit) || defaultPageLimit)),
            stopped    = me.isStoppedSeat(record),
            needsLogin = !stopped && me.isLoginSeat(record);

        if (!bridge || (typeof bridge.readTranscript !== 'function' && typeof bridge.openSeatStream !== 'function')) {
            return me.applyNonActiveState('error', record, {
                needsLogin,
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
            canLoadOlder          : false,
            cancellingTurn        : false,
            composerNoticeKind    : null,
            composerNoticeText    : '',
            draftText             : restoredDraft,
            hasMoreHistory        : false,
            liveStatus            : stopped ? 'idle' : 'connecting',
            loadingHistory        : true,
            loadingOlder          : false,
            needsLogin,
            pendingPermissionCount: !stopped && Number.isInteger(record.pendingPermissionCount) ? record.pendingPermissionCount : 0,
            queuedCount           : 0,
            sessionId             : null,
            sessionTitle          : null,
            streamError           : null,
            turnRunning           : false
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
                needsLogin,
                reason     : error?.message || 'Reading the seat transcript failed.',
                streamError: error?.message || 'Transcript read failed'
            })
        }

        if (gen !== me.generation || me.isDestroyed) return;

        let currentRecord = me.component?.record?.agentId === agentId ? me.component.record : record,
            lastRecord    = me.getMessageStore()?.last?.() ?? null,
            turnRunning;

        stopped     = me.isStoppedSeat(currentRecord);
        needsLogin  = !stopped && me.isLoginSeat(currentRecord);
        turnRunning = !stopped && lastRecord?.status === 'streaming';

        if ((me.getMessageStore()?.count ?? 0) > 0) {
            if (stopped) me.reducer?.interruptOpenMessages({timestamp: me.observedStoppedAt});

            provider?.setData({
                ...(stopped ? me.buildStoppedPatch(currentRecord) : me.clearStoppedPatch()),
                ...(stopped ? {cancellingTurn: false, pendingPermissionCount: 0, queuedCount: 0} : {}),
                hasMoreHistory: me.hasMoreHistory,
                liveStatus    : stopped ? 'idle' : (typeof bridge.openSeatStream === 'function' ? 'connecting' : 'idle'),
                loadingHistory: false,
                needsLogin,
                sessionId     : me.activeSessionId,
                sessionTitle  : me.translator.sessionTitle ?? sessionTitle,
                turnRunning,
                viewState     : 'active'
            })
        } else if (stopped) {
            return me.applyNonActiveState('stopped', currentRecord, {sessionId: me.activeSessionId})
        } else {
            me.applyNonActiveState('no-session', currentRecord, {
                liveStatus: typeof bridge.openSeatStream === 'function' ? 'connecting' : 'idle',
                needsLogin,
                sessionId : me.activeSessionId
            })
        }

        if (!stopped) {
            if (typeof bridge.openSeatStream === 'function') {
                me.openLiveStream({gen, seatId: agentId, sessionId: me.activeSessionId})
            }

            void me.actions?.refreshPendingPermissions({gen, seatId: agentId});
            void me.actions?.checkSeatRuntimeAuth({gen, seatId: agentId})
        }
    }

    /**
     * @summary Announces the current blocked-send notice when the user presses Enter on a stopped
     * or login-waiting seat without discarding their typed draft.
     */
    onComposerBlockedSubmit() {
        let provider = this.getStateProvider();

        if (!provider) return;

        if (!provider.getData('composerStatusText')) {
            let name = provider.getData('displayName') || this.activeSeatId || 'This seat';

            provider.setData({
                composerNoticeKind: 'warning',
                composerNoticeText: `${name} cannot accept prompts right now. Your draft is saved.`
            })
        }
    }

    /**
     * @summary Persists every composer draft edit into `StateProvider` keyed by the active `agentId`.
     * @param {Object} data `draftChange` event payload from {@link AgentOS.view.fleet.conversation.Composer}
     */
    onComposerDraftChange(data) {
        if (!this.activeSeatId) return;

        this.getStateProvider()?.setDraft(this.activeSeatId, data?.draft?.text ?? '')
    }

    /**
     * @summary Submits the composed text through {@link AgentOS.util.SeatConversationActions#sendPrompt}.
     * @param {Object} data `send` event payload from {@link AgentOS.view.fleet.conversation.Composer}
     * @returns {Promise<Object|null>}
     */
    onComposerSend(data) {
        return this.actions?.sendPrompt(data?.text ?? '')
    }

    /**
     * @summary Cancels the active turn through {@link AgentOS.util.SeatConversationActions#cancelTurn}.
     * @returns {Promise<Object|null>}
     */
    onComposerStop() {
        return this.actions?.cancelTurn()
    }

    /**
     * @summary Scrolls the message list to the latest turn so an open permission question is visible,
     * keeping focus off approval buttons.
     */
    onJumpToQuestionClick() {
        this.getReference('message-list')?.scrollToEnd?.()
    }

    /**
     * @summary Routes explicit permission option activations from {@link AgentOS.view.fleet.conversation.Interrupt}
     * to {@link AgentOS.util.SeatConversationActions#answerPermission}.
     * @param {Object} data `resolve` event payload
     * @returns {Promise<Object|null>}
     */
    onPermissionResolve(data) {
        return this.actions?.answerPermission(data)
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
            if (!wasStopped && !record.exitReason?.exitedAt && !SeatStoppedStatus.isEndedByItself(record)) {
                me.observedStoppedAt = new Date(me.now()).toISOString()
            }

            if (loading) {
                provider.setData({
                    ...me.buildStoppedPatch(record),
                    ...me.seatIdentityPatch(record),
                    cancellingTurn        : false,
                    liveStatus            : 'idle',
                    needsLogin            : false,
                    pendingPermissionCount: 0,
                    queuedCount           : 0,
                    turnRunning           : false
                });
                return
            }

            if (currentView === 'active' && hasMessages) {
                if (!wasStopped) {
                    me.advanceGeneration();
                    me.teardownStream();
                    me.reconnectAttempts = 0;
                    me.reducer?.interruptOpenMessages({
                        timestamp: me.observedStoppedAt
                    });
                    me.actions?.syncRosterPendingCount(agentId, 0)
                }

                provider.setData({
                    ...me.buildStoppedPatch(record),
                    ...me.seatIdentityPatch(record),
                    cancellingTurn        : false,
                    liveStatus            : 'idle',
                    loadingOlder          : false,
                    needsLogin            : false,
                    pendingPermissionCount: 0,
                    queuedCount           : 0,
                    streamError           : null,
                    turnRunning           : false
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

        me.observedStoppedAt = null;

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

        provider.setData({
            ...me.seatIdentityPatch(record),
            ...(record.authRequired === true ? {needsLogin: true} : record.authRequired === false ? {needsLogin: false} : {})
        });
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

        provider?.setData({startError: null, starting: true});
        void me.focusMessageList();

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
     * @summary Applies `text` to the mounted composer without losing focus or emitting spurious
     * draft-change loops during seat switches or restored drafts.
     * @param {String} text
     */
    syncComposerDraft(text) {
        let composer = this.getReference('composer'),
            nextText = typeof text === 'string' ? text : '';

        if (composer && composer.getText() !== nextText) {
            composer.draft = {files: [], text: nextText}
        }
    }

    /**
     * @summary Closes any open live stream handle and cancels pending reconnect and permission timers.
     * @protected
     */
    teardownStream() {
        SeatConversationStream.teardown(this)
    }
}

export default Neo.setupClass(ConversationController);
