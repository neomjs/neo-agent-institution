import Controller       from '../../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import SeatDependencies from '../../../../util/SeatDependencies.mjs';
import SourceHealth     from '../../../../util/SourceHealth.mjs';

/**
 * @summary Controller for {@link AgentOS.view.fleet.roster.card.Container}: emits lifecycle intents
 * and owns the card's abortable lane-claim and launch-admission aging timers.
 *
 * Turns the card's start/stop/restart controls (the B4 lane) into a single lifecycle **intent**
 * event — and stops there. The card owns the intent-emit; the cockpit→lifecycle round-trip that
 * consumes it (`FleetControlBridge.startAgent` and its siblings) is the Lane C (C2) seam. Keeping
 * the boundary here means the card stays a pure presentation + intent surface and never imports
 * the Brain-side fleet bridge. Also manages abortable timers for relative lane-claim aging and
 * launch-admission retry-budget aging, tearing down all active waits on destroy.
 *
 * @class AgentOS.view.fleet.roster.card.Controller
 * @extends Neo.controller.Component
 */
class AgentCardController extends Controller {
    /**
     * Re-render relative lane age at the same cadence as the Agent Detail freshness panes.
     * @member {Number} LANE_AGE_REFRESH_MS=30000
     * @static
     */
    static LANE_AGE_REFRESH_MS = 30_000

    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.card.Controller'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.card.Controller'
    }

    /**
     * Owns the one wait for the instant the admission words change on their own (the end of the
     * launcher's retry budget for an unanswered proof), retired with the words and with the card.
     * @member {AbortController|null} admissionAgeAbortController=null
     * @protected
     */
    admissionAgeAbortController = null
    /**
     * Instant (epoch ms) the active admission wait targets, so an unchanged line arms no second wait.
     * @member {Number|null} admissionUntil=null
     * @protected
     */
    admissionUntil = null
    /**
     * Owns the active relative lane-age wait; canceled on destroy, card re-seat, or when the claim
     * stops being ageable.
     * @member {AbortController|null} laneAgeAbortController=null
     * @protected
     */
    laneAgeAbortController = null

    /**
     * @summary Aborts the card's active lane and admission aging waits when this controller is
     * destroyed so owner tokens and re-seat paths settle together with the card.
     * @param {Boolean} value    The new destroying flag value.
     * @param {Boolean} oldValue The previous destroying flag value.
     * @protected
     */
    afterSetIsDestroying(value, oldValue) {
        let me = this;

        if (value) {
            me.stopLaneAging();
            me.stopAdmissionAging()
        }
    }

    /**
     * @summary Opens the seated agent's conversation pane directly when the operator clicks the
     * card's asking-question indicator.
     */
    onAskingClick() {
        let agentId = this.component.record?.agentId ?? null;

        agentId && this.component.fire('openConversation', {agentId})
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
     * @summary Re-applies the record at the instant the admission words change on their own: the end
     * of the launcher's retry budget for an unanswered proof. One wait per instant, fired or pending;
     * a changed or absent instant retires it.
     * @param {Number|null} until The instant the current admission line names, or null.
     * @param {Number}      now   The clock the wait is measured from.
     * @protected
     */
    scheduleAdmissionAging(until, now) {
        let me          = this,
            {component} = me,
            controller;

        if (until === me.admissionUntil) return;

        me.stopAdmissionAging();
        me.admissionUntil = until;

        if (until === null || me.isDestroyed || me.isDestroying || !component || component.isDestroyed || component.isDestroying) {
            return
        }

        controller                     = new AbortController();
        me.admissionAgeAbortController = controller;

        component.timeout(Math.max(0, until - now), {signal: controller.signal}).then(() => {
            if (me.isDestroyed || me.isDestroying || component.isDestroyed || component.isDestroying || controller.signal.aborted || me.admissionAgeAbortController !== controller) {
                return
            }

            me.admissionAgeAbortController = null;
            component.applyRecord()
        }).catch(error => {
            // Base.timeout rejects on destroy; the abort signal rejects when the words or the card retire.
            if (!controller.signal.aborted && error !== Neo.isDestroyed) throw error
        })
    }

    /**
     * @summary Re-renders only the lane text on the card's owned timeout and continues while the
     * same card still has an ageable claim.
     * @param {AbortController} controller The current wait cancellation token.
     * @protected
     */
    scheduleLaneAging(controller) {
        let me          = this,
            {component} = me;

        if (me.isDestroyed || me.isDestroying || !component || component.isDestroyed || component.isDestroying) {
            return
        }

        component.timeout(me.constructor.LANE_AGE_REFRESH_MS, {signal: controller.signal}).then(() => {
            if (me.isDestroyed || me.isDestroying || component.isDestroyed || component.isDestroying || controller.signal.aborted || me.laneAgeAbortController !== controller) {
                return
            }

            if (component.renderLaneLine(component.record, SourceHealth.normalizeFleetSources(component.record?.sources).lane)) {
                me.scheduleLaneAging(controller)
            } else {
                me.stopLaneAging()
            }
        }).catch(error => {
            // Base.timeout rejects on destroy; the abort signal rejects on record/source changes.
            if (!controller.signal.aborted && error !== Neo.isDestroyed) throw error
        })
    }

    /**
     * @summary Starts one card-owned wait while the current claim needs aging.
     * @protected
     */
    startLaneAging() {
        let me          = this,
            {component} = me;

        if (me.laneAgeAbortController || me.isDestroyed || me.isDestroying || !component || component.isDestroyed || component.isDestroying) {
            return
        }

        me.laneAgeAbortController = new AbortController();
        me.scheduleLaneAging(me.laneAgeAbortController)
    }

    /**
     * @summary Cancels the admission wait when its words or the card are retired.
     * @protected
     */
    stopAdmissionAging() {
        let me = this;

        me.admissionAgeAbortController?.abort();
        me.admissionAgeAbortController = null;
        me.admissionUntil              = null
    }

    /**
     * @summary Cancels the current lane-age wait when its claim or card is retired.
     * @protected
     */
    stopLaneAging() {
        let me = this;

        me.laneAgeAbortController?.abort();
        me.laneAgeAbortController = null
    }
}

export default Neo.setupClass(AgentCardController);
