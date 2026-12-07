import Controller       from '../../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import SeatCodexHooks   from '../../../../util/SeatCodexHooks.mjs';
import SeatDependencies from '../../../../util/SeatDependencies.mjs';

/**
 * Controller for {@link AgentOS.view.fleet.roster.card.Container}: turns the card's start/stop/restart controls
 * (the B4 lane) into a single lifecycle **intent** event — and stops there. The card owns the
 * intent-emit; the cockpit→lifecycle round-trip that consumes it (`FleetControlBridge.startAgent`
 * and its siblings) is the Lane C (C2) seam. Keeping the boundary here means the card stays a pure
 * presentation + intent surface and never imports the Brain-side fleet bridge.
 *
 * @class AgentOS.view.fleet.roster.card.Controller
 * @extends Neo.controller.Component
 */
class AgentCardController extends Controller {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.card.Controller'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.card.Controller'
    }

    /**
     * @summary Fires the card's lifecycle intent for the clicked control.
     *
     * Reads the durable `agentId` from the card's record and the `action`
     * (`start` | `stop` | `restart`) off the button that triggered it, then fires ONE
     * `lifecycleIntent` event `{action, agentId}` on the card. The Lane C (C2) round-trip listens
     * for this and drives `FleetControlBridge`; this controller intentionally does NOT call the
     * bridge — that boundary is the B4 ÷ C2 seam.
     * @param {Object} data The button click event; `data.component.action` carries the verb.
     */
    onLifecycleIntent(data) {
        let me      = this,
            action  = data.component.action,
            agentId = me.component.record?.agentId ?? null;

        me.component.fire('lifecycleIntent', {action, agentId})
    }

    /**
     * @summary Fires the contextual power intent — `start` when the resident is off, `stop` when running,
     * and `stop` while the Fleet still prepares a Start, which cancels it.
     *
     * The single power toggle replaces a start+stop pair: only one of the two is ever valid for a
     * given session state, so rendering both (one disabled) is noise, not safety. Reads `state`, the live
     * dependency rows and the durable `agentId` from the card's record; intent-only (Lane-C owns the round-trip).
     * @param {Object} data The button click event.
     */
    onToggleLifecycle(data) {
        let me        = this,
            {record}  = me.component,
            agentId   = record?.agentId ?? null,
            preparing = Boolean(SeatDependencies.liveLine(record?.dependencyOutcomes)),
            action    = !preparing && (record?.state ?? 'off') === 'off' ? 'start' : 'stop';

        me.component.fire('lifecycleIntent', {action, agentId})
    }

    /**
     * @summary Fires the operator's explicit Codex Fleet hook approval intent carrying the exact
     * reviewed `{slot, currentHash}` pairs shown on the card.
     */
    onApproveCodexHooks() {
        let me        = this,
            {record}  = me.component,
            agentId   = record?.agentId ?? null,
            approvals = SeatCodexHooks.approvalsPayload(record?.controlReason);

        if (!agentId || !approvals) return;

        me.component.fire('lifecycleIntent', {action: 'approveCodexHooks', agentId, approvals})
    }
}

export default Neo.setupClass(AgentCardController);
