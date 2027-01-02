import Base                    from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import SeatConversationHistory from './SeatConversationHistory.mjs';
import SeatTranscriptFormat    from './SeatTranscriptFormat.mjs';

const
    defaultPermissionPollFastMs = 400,
    defaultPermissionPollIdleMs = 2500;

/**
 * @summary Coordinator helper owned by {@link AgentOS.view.fleet.conversation.Controller} managing
 * interactive ACP seat prompts (`promptSeat`), turn cancellation (`cancelSeatTurn`), live pending
 * permission synchronization (`listPermissionRequests` / `answerPermission`), login-wait detection,
 * and undelivered queued prompt draft recovery.
 *
 * Keeps `ConversationController` cleanly scoped below the app-file size ceiling while ensuring
 * every async call is strictly fenced by the controller's `generation` and `activeSeatId`, drafts
 * never vanish on refused or undelivered prompts, and Fleet roster cards stay synchronized with
 * each seat's live pending permission count.
 *
 * @class AgentOS.util.SeatConversationActions
 * @extends Neo.core.Base
 */
class SeatConversationActions extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatConversationActions'
         * @protected
         */
        className: 'AgentOS.util.SeatConversationActions',
        /**
         * Owning {@link AgentOS.view.fleet.conversation.Controller}.
         * @member {Object|null} controller=null
         */
        controller: null
    }

    /**
     * In-flight single-flight latch for `listPermissionRequests`.
     * @member {Boolean} permissionPollInFlight=false
     * @protected
     */
    permissionPollInFlight = false
    /**
     * Active timer handle for adaptive pending-permission polling.
     * @member {*|null} permissionPollTimer=null
     * @protected
     */
    permissionPollTimer = null

    /**
     * @summary Answers one open permission request through `bridge.answerPermission`, handling
     * first-answer-wins cross-window settlements (`already-answered`, `cancelled`, `timed-out`,
     * `gone`), Brain confirmation requirements, and transient transport errors without losing state.
     * @param {Object} data `ConversationInterrupt` `resolve` event payload
     * @returns {Promise<Object|null>}
     */
    async answerPermission(data) {
        let me         = this,
            controller = me.controller,
            provider   = controller?.getStateProvider?.(),
            bridge     = controller?.getBridge?.(),
            payload    = data?.payload ?? {},
            requestId  = SeatTranscriptFormat.nonEmptyString(payload.requestId),
            optionId   = SeatTranscriptFormat.nonEmptyString(payload.optionId),
            optionKind = SeatTranscriptFormat.trimmedString(payload.kind),
            card       = data?.component ?? null,
            gen        = controller?.generation,
            seatId     = controller?.activeSeatId;

        if (!controller || !requestId || !optionId) return null;

        if (typeof bridge?.answerPermission !== 'function') {
            card?.unlockSubmission?.('The Fleet bridge cannot answer permission requests yet.');
            return null
        }

        let options        = Array.isArray(card?.part?.metadata?.options) ? card.part.metadata.options : [],
            matching       = options.filter(opt => opt?.optionId === optionId),
            duplicateId    = matching.length > 1,
            needsConfirmed = duplicateId || optionKind !== 'reject_once',
            params         = {
                ...(needsConfirmed ? {confirmed: true} : {}),
                optionId,
                requestId
            };

        let response;

        try {
            response = await bridge.answerPermission(params)
        } catch (error) {
            if (gen !== controller.generation || controller.isDestroyed) return null;

            let msg = error?.message || 'Could not send permission answer. Try again.';

            card?.unlockSubmission?.(msg);
            provider?.setData({composerNoticeKind: 'error', composerNoticeText: msg});
            return null
        }

        if (gen !== controller.generation || controller.isDestroyed) return response;

        if (response?.ok === true) {
            me.applyResolvedPermission({
                asked    : response.asked ?? null,
                decidedAt: response.decidedAt ?? new Date().toISOString(),
                decidedBy: response.decidedBy ?? null,
                option   : response.option ?? {kind: optionKind, name: payload.name ?? optionId, optionId},
                optionId : response.optionId ?? optionId,
                outcome  : 'selected',
                reason   : response.reason ?? null,
                requestId,
                status   : response.status ?? 'answered'
            });
            provider?.setData({composerNoticeKind: null, composerNoticeText: ''});
            await me.refreshPendingPermissions({gen, seatId});
            return response
        }

        if (['already-answered', 'cancelled', 'gone', 'timed-out'].includes(response?.status)) {
            me.applyResolvedPermission({
                decidedAt: response.decidedAt ?? null,
                decidedBy: response.decidedBy ?? null,
                option   : response.option ?? null,
                optionId : response.optionId ?? null,
                outcome  : response.optionId || response.option ? 'selected' : 'cancelled',
                reason   : response.reason ?? (response.status === 'already-answered' ? 'Answered in another window' : response.status),
                requestId,
                status   : response.status
            });
            await me.refreshPendingPermissions({gen, seatId});
            return response
        }

        if (response?.status === 'confirmation-required') {
            card?.unlockSubmission?.('Explicit confirmation is required before approving this action.');
            return response
        }

        let refusal = response?.reason || 'The Fleet refused the permission answer.';

        card?.unlockSubmission?.(refusal);
        provider?.setData({composerNoticeKind: 'error', composerNoticeText: refusal});
        return response
    }

    /**
     * @summary Applies a resolved permission decision into the live store immediately so the card
     * updates in place before or alongside the durable SSE `permission` entry.
     * @param {Object} data Resolved permission descriptor
     * @protected
     */
    applyResolvedPermission(data) {
        let controller = this.controller,
            events     = controller?.translator?.translateLivePermissionResolved(data) ?? [];

        if (events.length > 0) {
            controller.reducer?.apply(events)
        }
    }

    /**
     * @summary Calls `bridge.cancelSeatTurn({agentId})` for the active seat without stopping the
     * agent process, keeping the composer ready for the next prompt once cancellation completes.
     * @returns {Promise<Object|null>}
     */
    async cancelTurn() {
        let me         = this,
            controller = me.controller,
            provider   = controller?.getStateProvider?.(),
            bridge     = controller?.getBridge?.(),
            seatId     = controller?.activeSeatId,
            gen        = controller?.generation;

        if (!controller || !seatId) return null;

        if (typeof bridge?.cancelSeatTurn !== 'function') {
            provider?.setData({
                composerNoticeKind: 'error',
                composerNoticeText: 'This Fleet bridge does not support stopping a running turn yet.'
            });
            return null
        }

        provider?.setData({cancellingTurn: true, composerNoticeKind: null, composerNoticeText: ''});

        let response;

        try {
            response = await bridge.cancelSeatTurn({agentId: seatId})
        } catch (error) {
            if (gen !== controller.generation || controller.isDestroyed) return null;

            provider?.setData({
                cancellingTurn    : false,
                composerNoticeKind: 'error',
                composerNoticeText: error?.message || 'Could not stop the running turn.'
            });
            return null
        }

        if (gen !== controller.generation || controller.isDestroyed) return response;

        if (response?.ok === true) {
            me.scheduleNextPermissionPoll({gen, seatId});
            return response
        }

        if (response?.reason === 'idle') {
            provider?.setData({
                cancellingTurn    : false,
                composerNoticeKind: null,
                composerNoticeText: '',
                queuedCount       : 0,
                turnRunning       : false
            });
            return response
        }

        provider?.setData({
            cancellingTurn    : false,
            composerNoticeKind: 'warning',
            composerNoticeText: response?.reason
                ? `Could not stop turn (${response.reason}).`
                : 'Could not stop the running turn.'
        });
        return response
    }

    /**
     * @summary Checks `bridge.fleetRuntimeStatus()` once per seat load to detect whether an ACP
     * seat is currently waiting for login (`authRequired === true`).
     * @param {Object} data
     * @param {Number} data.gen
     * @param {String} data.seatId
     * @returns {Promise<Boolean>}
     */
    async checkSeatRuntimeAuth({gen, seatId}) {
        let controller = this.controller,
            bridge     = controller?.getBridge?.(),
            provider   = controller?.getStateProvider?.();

        if (!controller || typeof bridge?.fleetRuntimeStatus !== 'function' || provider?.getData('isStopped')) return false;

        try {
            let rows = await bridge.fleetRuntimeStatus();

            if (gen !== controller.generation || controller.isDestroyed || provider?.getData('isStopped')) return false;

            let row = Array.isArray(rows)
                ? rows.find(item => (item?.agentId ?? item?.id) === seatId)
                : null;

            if (row?.authRequired === true) {
                let displayName = provider?.getData('displayName') || seatId,
                    patch       = {needsLogin: true};

                if (provider?.getData('viewState') === 'no-session') {
                    Object.assign(patch, SeatConversationActions.describeNonActiveState('no-session', {displayName, needsLogin: true}))
                }

                provider?.setData(patch);
                return true
            }

            if (row?.authRequired === false && provider?.getData('needsLogin') === true) {
                provider?.setData({needsLogin: false})
            }
        } catch {/* runtime-status auth check is opportunistic */}

        return false
    }

    /**
     * @summary Counts unresolved Brain permission interrupts currently held in `stores.messages`.
     * @returns {Number}
     */
    countOpenPermissions() {
        let store = this.controller?.getMessageStore?.(),
            count = 0;

        if (!store) return 0;

        for (let i = 0; i < store.count; i++) {
            let parts = store.getAt(i)?.parts;

            if (!Array.isArray(parts)) continue;

            for (const part of parts) {
                if (part?.type === 'interrupt' && part.resolution == null && part.metadata?.requestId) {
                    count++
                }
            }
        }

        return count
    }

    /**
     * @summary Builds the honest non-active state panel copy (`statusBadge`, `statusDetail`,
     * `statusHeadline`, `statusNextStep`) for stopped, login-waiting, idle, unsupported, or error seats.
     * @param {'no-selection'|'unsupported-protocol'|'stopped'|'no-session'|'error'} viewState
     * @param {Object} [options={}]
     * @param {String} [options.displayName='This seat']
     * @param {String} [options.harnessLabel='a non-ACP harness']
     * @param {Boolean} [options.needsLogin=false]
     * @param {String|null} [options.reason=null]
     * @returns {{statusBadge: String, statusDetail: String, statusHeadline: String, statusNextStep: String}}
     */
    static describeNonActiveState(viewState, {displayName = 'This seat', harnessLabel = 'a non-ACP harness', needsLogin = false, reason = null, record = null, stoppedOptions = {}} = {}) {
        let copy = SeatConversationHistory.buildNonActiveCopy({
            displayName: displayName || 'This seat',
            extra      : {needsLogin, reason},
            harnessLabel,
            record,
            stoppedOptions,
            viewState
        });

        return {
            statusBadge   : copy.badge,
            statusDetail  : copy.detail,
            statusHeadline: copy.headline,
            statusNextStep: copy.nextStep
        }
    }

    /**
     * @summary Stops all active polling timers when destroyed.
     * @param {...*} args
     */
    destroy(...args) {
        this.stopPermissionPoll();
        this.controller = null;
        super.destroy(...args)
    }

    /**
     * @summary Formats a human-readable composer refusal notice for a rejected `promptSeat` reply.
     * @param {Object} data
     * @param {String} data.displayName
     * @param {String} data.reason
     * @returns {{kind: String, needsLogin: Boolean, text: String}}
     * @protected
     */
    formatPromptRefusal({displayName, reason}) {
        let name = displayName || 'This seat';

        switch (reason) {
            case 'stopped':
                return {
                    kind      : 'warning',
                    needsLogin: false,
                    text      : `${name} is stopped — start ${name} from the Fleet roster to send. Your draft is saved.`
                };
            case 'ending':
                return {
                    kind      : 'warning',
                    needsLogin: false,
                    text      : `${name} is stopping right now — wait for it to stop and start it again. Your draft is saved.`
                };
            case 'login':
                return {
                    kind      : 'warning',
                    needsLogin: true,
                    text      : `${name} is waiting for sign-in — sign in to ${name} before sending. Your draft is saved.`
                };
            case 'too-many':
                return {
                    kind      : 'warning',
                    needsLogin: false,
                    text      : `${name}'s prompt queue is full — wait for a turn to finish or press Stop. Your draft is saved.`
                };
            case 'too-long':
                return {
                    kind      : 'error',
                    needsLogin: false,
                    text      : 'Message is too long (maximum 64 KB). Shorten it and try again — your draft is saved.'
                };
            case 'starting':
                return {
                    kind      : 'warning',
                    needsLogin: false,
                    text      : `${name} is still starting — try again in a moment. Your draft is saved.`
                };
            default:
                return {
                    kind      : 'error',
                    needsLogin: false,
                    text      : reason
                        ? `Could not send message (${reason}). Your draft is saved.`
                        : 'Could not send message. Your draft is saved.'
                }
        }
    }

    /**
     * @summary Restores any live `seat_undelivered_prompt` events back into the seat's draft in
     * `StateProvider` and explains why the queued prompt could not run.
     * @param {Object[]} events Translated AG-UI events from a live stream frame
     */
    handleUndeliveredEvents(events) {
        if (!Array.isArray(events) || events.length === 0) return;

        let controller  = this.controller,
            provider    = controller?.getStateProvider?.(),
            seatId      = controller?.activeSeatId,
            undelivered = events.filter(ev => ev?.type === 'CUSTOM' && ev?.name === 'seat_undelivered_prompt' && ev?.value?.text);

        if (!provider || !seatId || undelivered.length === 0) return;

        let currentDraft = provider.getDraft(seatId),
            restoredText = undelivered.map(ev => ev.value.text).join('\n\n'),
            mergedDraft  = currentDraft && !currentDraft.includes(restoredText)
                ? `${restoredText}\n\n${currentDraft}`
                : (currentDraft || restoredText),
            lastReason   = undelivered.at(-1)?.value?.reason ?? 'stopped',
            displayName  = provider.getData('displayName') || seatId,
            notice       = lastReason === 'login'
                ? `${displayName} needs sign-in — your queued message was restored to the draft.`
                : lastReason === 'crashed'
                    ? `${displayName} stopped unexpectedly — your queued message was restored to the draft.`
                    : `${displayName} stopped before running your queued message — restored to the draft.`;

        provider.setDraft(seatId, mergedDraft);
        controller.syncComposerDraft(mergedDraft);
        provider.setData({
            cancellingTurn    : false,
            composerNoticeKind: 'warning',
            composerNoticeText: notice,
            ...(lastReason === 'login' ? {needsLogin: true} : {}),
            queuedCount       : 0,
            turnRunning       : false
        })
    }

    /**
     * @summary Reconciles live turn activity, queue depth, open permission counts, and undelivered
     * prompt drafts after `events` have been applied to the message store.
     * @param {Object}      data
     * @param {Object|null} data.control
     * @param {Object[]}    data.events
     * @param {Number}      data.gen
     * @param {String}      data.seatId
     * @returns {Object} Provider patch entries to merge
     */
    reconcileLiveEvents({control, events, gen, seatId}) {
        let me            = this,
            controller    = me.controller,
            provider      = controller?.getStateProvider?.(),
            patch         = {},
            sawTurnEnd    = false,
            sawTurnActive = false,
            sawPermChange = control?.type === 'permission_request' || control?.type === 'permission_resolved';

        me.handleUndeliveredEvents(events);

        for (const ev of events) {
            if (ev.type === 'RUN_ERROR') {
                sawTurnEnd = true
            } else if (ev.type === 'RUN_FINISHED') {
                if (ev.outcome?.type === 'interrupt') {
                    sawPermChange = true
                } else {
                    sawTurnEnd = true
                }
            } else if (
                ev.type === 'RUN_STARTED' ||
                ev.type === 'TEXT_MESSAGE_START' ||
                ev.type === 'TEXT_MESSAGE_CONTENT' ||
                ev.type === 'REASONING_MESSAGE_START' ||
                ev.type === 'TOOL_CALL_START' ||
                (ev.type === 'ACTIVITY_SNAPSHOT' && (ev.activityType === 'plan' || ev.activityType === 'permission'))
            ) {
                sawTurnActive = true;
                if (ev.type === 'ACTIVITY_SNAPSHOT' && ev.activityType === 'permission') sawPermChange = true
            } else if (ev.type === 'ACTIVITY_SNAPSHOT' && ev.activityType === 'permission_resolved') {
                sawPermChange = true
            }
        }

        if (sawTurnEnd) {
            let remainingQueue = Math.max(0, (provider?.getData('queuedCount') ?? 0) - 1);

            patch.cancellingTurn = false;
            patch.queuedCount    = remainingQueue;
            patch.turnRunning    = remainingQueue > 0
        } else if (sawTurnActive) {
            patch.turnRunning = true
        }

        if (sawPermChange) {
            let openCount = me.countOpenPermissions();

            patch.pendingPermissionCount = openCount;
            me.syncRosterPendingCount(seatId, openCount)
        }

        if (sawTurnActive && !sawTurnEnd) {
            me.scheduleNextPermissionPoll({gen, seatId})
        }

        return patch
    }

    /**
     * @summary Polls `bridge.listPermissionRequests({seatId})` once (single-flight + generation-fenced),
     * upserting any open permission questions into the conversation store and syncing the seat's
     * pending permission count to both the pane provider and the Fleet roster record.
     * @param {Object} data
     * @param {Number} data.gen
     * @param {String} data.seatId
     * @returns {Promise<Number>} Current pending permission count for `seatId`
     */
    async refreshPendingPermissions({gen, seatId}) {
        let me         = this,
            controller = me.controller,
            bridge     = controller?.getBridge?.(),
            provider   = controller?.getStateProvider?.();

        if (!controller || !seatId || gen !== controller.generation || controller.isDestroyed || provider?.getData('isStopped')) return 0;
        if (typeof bridge?.listPermissionRequests !== 'function') return 0;
        if (me.permissionPollInFlight) return provider?.getData('pendingPermissionCount') ?? 0;

        me.permissionPollInFlight = true;

        try {
            let result = await bridge.listPermissionRequests({seatId});

            if (gen !== controller.generation || controller.isDestroyed || provider?.getData('isStopped')) return 0;

            let requests = result?.ok !== false && Array.isArray(result?.requests)
                ? result.requests.filter(req => !req?.seatId || req.seatId === seatId)
                : [];

            for (const req of requests) {
                let events = controller.translator.translateLivePermissionRequest(req);

                if (events.length > 0) {
                    controller.reducer.apply(events)
                }
            }

            let store     = controller.getMessageStore(),
                prevCount = provider?.getData('pendingPermissionCount') ?? 0,
                patch     = {pendingPermissionCount: requests.length};

            if (requests.length > 0) {
                patch.turnRunning = true;

                if ((store?.count ?? 0) > 0 && provider?.getData('viewState') !== 'active') {
                    patch.viewState      = 'active';
                    patch.loadingHistory = false;
                    patch.streamError    = null
                }
            }

            provider?.setData(patch);
            me.syncRosterPendingCount(seatId, requests.length);

            if (requests.length > prevCount) {
                let messageList = controller.getReference('message-list');

                if (messageList?.getList?.()?.followEnd !== false) {
                    messageList?.scrollToEnd?.()
                }
            }

            return requests.length
        } catch {
            return provider?.getData('pendingPermissionCount') ?? 0
        } finally {
            me.permissionPollInFlight = false;
            if (gen === controller.generation && !controller.isDestroyed && controller.activeSeatId === seatId && !provider?.getData('isStopped')) {
                me.scheduleNextPermissionPoll({gen, seatId})
            }
        }
    }

    /**
     * @summary Schedules the next adaptive pending-permission poll: fast while a turn is running or
     * a permission question is waiting, calm while idle.
     * @param {Object} data
     * @param {Number} data.gen
     * @param {String} data.seatId
     */
    scheduleNextPermissionPoll({gen, seatId}) {
        let me         = this,
            controller = me.controller,
            provider   = controller?.getStateProvider?.(),
            bridge     = controller?.getBridge?.();

        me.stopPermissionPoll();

        if (!controller || !seatId || gen !== controller.generation || controller.isDestroyed || provider?.getData('isStopped')) return;
        if (typeof bridge?.listPermissionRequests !== 'function') return;

        let viewState = provider?.getData('viewState');

        if (viewState !== 'active' && viewState !== 'no-session') return;

        let fast  = Boolean(provider?.getData('turnRunning')) || (provider?.getData('pendingPermissionCount') ?? 0) > 0,
            delay = fast
                ? Math.max(50, Number(controller.component?.permissionPollFastMs ?? defaultPermissionPollFastMs))
                : Math.max(100, Number(controller.component?.permissionPollIdleMs ?? defaultPermissionPollIdleMs));

        me.permissionPollTimer = setTimeout(() => {
            me.permissionPollTimer = null;
            if (gen === controller.generation && !controller.isDestroyed && controller.activeSeatId === seatId) {
                me.refreshPendingPermissions({gen, seatId})
            }
        }, delay);
        me.permissionPollTimer.unref?.()
    }

    /**
     * @summary Sends one prompt to the active seat via `bridge.promptSeat({agentId, text})` without
     * inserting a local duplicate bubble (letting the prompt arrive once from the live stream).
     * Restores the draft into `StateProvider` and composer on any refusal or transport error.
     * @param {String} text Raw prompt text submitted from the composer
     * @returns {Promise<Object|null>}
     */
    async sendPrompt(text) {
        let me         = this,
            controller = me.controller,
            provider   = controller?.getStateProvider?.(),
            bridge     = controller?.getBridge?.(),
            seatId     = controller?.activeSeatId,
            gen        = controller?.generation,
            trimmed    = typeof text === 'string' ? text.trim() : '';

        if (!controller || !seatId || !trimmed) return null;

        let restoreDraft = (kind, notice, extra={}) => {
            provider?.setDraft(seatId, text);
            if (gen === controller.generation && !controller.isDestroyed) {
                controller.syncComposerDraft(text);
                provider?.setData({
                    composerNoticeKind: kind,
                    composerNoticeText: notice,
                    ...extra
                })
            }
        };

        if (typeof bridge?.promptSeat !== 'function') {
            restoreDraft('error', 'The Fleet bridge cannot send prompts to seated agents yet. Your draft is saved.');
            return null
        }

        provider?.clearDraft(seatId);
        provider?.setData({composerNoticeKind: null, composerNoticeText: ''});

        let response;

        try {
            response = await bridge.promptSeat({agentId: seatId, text})
        } catch (error) {
            restoreDraft('error', `${error?.message || 'Could not send message.'} Your draft is saved.`);
            return null
        }

        if (gen !== controller.generation || controller.isDestroyed) {
            if (!response?.ok) provider?.setDraft(seatId, text);
            return response
        }

        if (response?.ok === true) {
            let queued = response.status === 'queued',
                ahead  = queued ? Math.max(1, Number(response.ahead) || 1) : 0;

            provider?.setData({
                cancellingTurn    : false,
                composerNoticeKind: null,
                composerNoticeText: '',
                needsLogin        : false,
                queuedCount       : queued ? ahead : 0,
                turnRunning       : true
            });
            controller.getReference('message-list')?.scrollToEnd?.();
            me.scheduleNextPermissionPoll({gen, seatId});
            return response
        }

        let displayName = provider?.getData('displayName') || seatId,
            refusal     = me.formatPromptRefusal({
                displayName,
                reason: response?.reason ?? 'refused'
            }),
            extra       = refusal.needsLogin
                ? {
                    needsLogin: true,
                    ...(provider?.getData('viewState') === 'no-session'
                        ? SeatConversationActions.describeNonActiveState('no-session', {displayName, needsLogin: true})
                        : {})
                }
                : {};

        restoreDraft(refusal.kind, refusal.text, extra);
        return response
    }

    /**
     * @summary Clears any scheduled permission poll timer.
     */
    stopPermissionPoll() {
        if (this.permissionPollTimer !== null) {
            clearTimeout(this.permissionPollTimer);
            this.permissionPollTimer = null
        }
    }

    /**
     * @summary Projects the live pending permission count onto the matching `FleetAgent` record
     * in the cockpit's shared `stores.fleetRoster` store (if mounted inside the cockpit).
     * @param {String} seatId
     * @param {Number} count
     * @protected
     */
    syncRosterPendingCount(seatId, count) {
        let provider = this.controller?.getStateProvider?.(),
            roster   = null;

        for (let current = provider; current; current = current.getParent?.()) {
            if (current.stores && Object.hasOwn(current.stores, 'fleetRoster')) {
                roster = current.getStore('fleetRoster');
                break
            }
        }

        let rec = roster?.get?.(seatId) ?? roster?.allItems?.get?.(seatId) ?? null;

        if (rec && rec.pendingPermissionCount !== count) {
            rec.set({pendingPermissionCount: count})
        }
    }
}

export default Neo.setupClass(SeatConversationActions);
