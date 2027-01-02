import ComponentController     from '../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import SetupAsks               from '../../util/SetupAsks.mjs';
import {FRESH_RUN, actionsFor} from './StepList.mjs';

/**
 * @summary Owns shell IPC, observation-ticket sequencing, and operator intent handling for the setup
 * card's **Create** door.
 *
 * Keeps {@link AgentOS.view.setup.CreateContainer} declarative and projection-only: every shell read
 * or mutation acquires a monotonically increasing observation ticket before leaving, and late
 * replies from superseded tickets are dropped rather than overwriting fresher state. On teardown,
 * pending tickets are invalidated so in-flight shell calls never mutate a destroyed door.
 *
 * @class AgentOS.view.setup.CreateController
 * @extends Neo.controller.Component
 */
class CreateController extends ComponentController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.setup.CreateController'
         * @protected
         */
        className: 'AgentOS.view.setup.CreateController',
        /**
         * Interval in milliseconds between automatic Docker re-checks while the Docker gate is active.
         * @member {Number} dockerPollIntervalMs=3000
         */
        dockerPollIntervalMs: 3000
    }

    /**
     * Highest observation ticket admitted so far; older replies are dropped.
     * @member {Number} admittedTicket=0
     * @protected
     */
    admittedTicket = 0
    /**
     * True while an automatic Docker gate re-check is in flight, preventing overlapping polls.
     * @member {Boolean} dockerPollInFlight=false
     * @protected
     */
    dockerPollInFlight = false
    /**
     * Active interval handle while the Docker gate waits for Docker to answer.
     * @member {Number|Object|null} dockerPollTimer=null
     * @protected
     */
    dockerPollTimer = null
    /**
     * Monotonic ticket counter incremented before every shell call that can answer an evaluation.
     * @member {Number} ticketSeq=0
     * @protected
     */
    ticketSeq = 0

    /**
     * @summary The shell's setup remotes, or `null` in a worker without the addon.
     * @returns {Object|null}
     * @protected
     */
    get shell() {
        return Neo.main?.addon?.ShellPlane ?? null
    }

    /**
     * @summary Projects a main-process reply onto the Create door, dropping stale-ticket replies.
     *
     * A fresh evaluation replaces the projected rows; a failed observation turns every held row
     * `unknown` with the read's reason; a refused action updates the status line while keeping the
     * last observation.
     * @param {Object}      data               Admission payload
     * @param {String}      data.failureLead   Status-line prefix shown when the reply is a refusal
     * @param {Boolean}     [data.observation] True when the reply answers an evaluation read
     * @param {Object}      data.reply         Shell reply (`{ok, evaluation}` or `{ok: false, reason}`)
     * @param {Number|null} [data.ticket]      Observation ticket issued before the request left
     * @protected
     */
    admitReply({failureLead, observation=false, reply, ticket=null}) {
        let me          = this,
            {component} = me,
            reason;

        if (me.isDestroyed || component?.isDestroyed) return;

        if (ticket !== null) {
            if (!me.isCurrent(ticket)) return;

            me.admittedTicket = ticket
        }

        if (reply?.ok && reply.evaluation) {
            component.evaluation = reply.evaluation;
            me.getReference('status-line').text = '';
            me.getReference('fresh-run').hidden = true;
            return
        }

        const
            rawReason    = reply?.reason ?? 'no answer',
            friendlyText = SetupAsks.isDockerUnavailableReason(rawReason)
                ? SetupAsks.formatStepReason({id: 'compose-up', status: 'failed', reason: rawReason})
                : rawReason;

        reason = `${failureLead}: ${friendlyText}`;
        me.getReference('status-line').text = reason;

        // a read that did not answer leaves no live row (none, or the held ones turned unknown below):
        // the card's own exit is a fresh run for the target, offered with its consent line
        if (observation && component.shellAvailable) {
            me.getReference('fresh-run').hidden = false
        }

        if (observation && component.evaluation) {
            // the held observation is not current any more: every row says so, in the read's words
            component.evaluation = {
                ...component.evaluation,
                steps   : component.evaluation.steps.map(step => ({...step, status: 'unknown', reason})),
                terminal: null
            }
        }
    }

    /**
     * @summary Sends one setup IPC call with the window id in the envelope; rejections read as refusals.
     * @param {String} name         ShellPlane method name
     * @param {Object} [request={}] Request payload fields
     * @returns {Promise<Object>}
     * @protected
     */
    async callShell(name, request={}) {
        let me      = this,
            {shell} = me;

        if (!shell?.[name]) {
            return {ok: false, reason: 'no-shell'}
        }

        return Promise.resolve(shell[name]({...request, windowId: me.component?.windowId ?? me.windowId}))
            .catch(error => ({ok: false, reason: error?.message ?? 'the shell did not answer'}))
    }

    /**
     * @summary Clears active polling, invalidates pending observation tickets, and destroys the controller.
     * @param {...*} args Arguments forwarded to `Neo.controller.Component#destroy`
     */
    destroy(...args) {
        let me = this;

        me.stopDockerPolling();
        me.admittedTicket = ++me.ticketSeq;
        super.destroy(...args)
    }

    /**
     * @summary Whether Docker is currently unavailable and blocks answering or editing setup questions.
     * @returns {Boolean}
     * @protected
     */
    isDockerQuestionBlocked() {
        let {component} = this;

        return Boolean(component?.dockerGateActive || component?.dockerState)
    }

    /**
     * @summary Checks whether a reply carrying the given ticket can still be admitted.
     * @param {Number} ticket Observation ticket to validate
     * @returns {Boolean}
     * @protected
     */
    isCurrent(ticket) {
        let me = this;

        return !me.isDestroyed && !me.component?.isDestroyed && ticket >= me.admittedTicket
    }

    /**
     * @summary Opens an answered block again; a Where change opens the preset choices with it.
     * @param {Object} data Click event payload carrying the link component
     */
    onChangeClick(data) {
        let me          = this,
            {component} = me,
            id          = data?.component?.askId;

        if (!id || me.isDockerQuestionBlocked()) return;

        component.reopened = id;

        if (id === 'where') {
            component.otherChoicesOpen = true
        }

        component.applyAsks()
    }

    /**
     * @summary Requests the initial evaluation, probe, and preset table once the door is constructed.
     */
    onComponentConstructed() {
        this.refresh()
    }

    /**
     * @summary Opens main's credential window for the plane credential or provider key.
     * @param {String|Object} [stepId='plane-credential'] Step id string, or button click data
     * @returns {Promise<void>}
     */
    async onCredentialClick(stepId='plane-credential') {
        let me          = this,
            {component} = me,
            id          = typeof stepId === 'string' ? stepId : 'plane-credential',
            button      = me.getReference(id === 'provider-key' ? 'provider-key-button' : 'credential-button'),
            reply, ticket;

        if (me.isDockerQuestionBlocked()) return;

        button.disabled = true;
        me.getReference('status-line').text = 'Enter the credential in the window that opens.';

        ticket = me.takeTicket();
        reply  = await me.callShell('setupCredential', {stepId: id});

        if (me.isDestroyed || component.isDestroyed) return;

        button.disabled = false;
        me.admitReply({
            failureLead: reply?.reason === 'canceled' ? 'Canceled. Nothing was stored' : 'The credential was not kept',
            reply,
            ticket
        })
    }

    /**
     * @summary Shows or hides the recipe's step ledger under the questions.
     */
    onDetailsClick() {
        let me          = this,
            {component} = me;

        component.detailsOpen = !component.detailsOpen;
        me.getReference('step-list').hidden    = !component.detailsOpen;
        me.getReference('details-toggle').text = component.detailsOpen ? 'Hide details' : 'Details'
    }

    /**
     * @summary Opens Docker Desktop's download page or Docker Desktop itself through the shell's
     * setup broker, matching the active Docker gate state.
     * @returns {Promise<void>}
     */
    async onDockerActionClick() {
        let me          = this,
            {component} = me,
            action      = component.dockerAction,
            button      = me.getReference('docker-action-button'),
            reply;

        if (!action) return;

        button && (button.disabled = true);
        me.getReference('status-line').text = '';

        reply = await me.callShell('setupOpenDocker', {action});

        if (me.isDestroyed || component.isDestroyed) return;

        button && (button.disabled = false);

        if (!reply?.ok) {
            me.getReference('status-line').text = action === 'install'
                ? `Could not open Docker Desktop's download page: ${reply?.reason ?? 'no answer'}`
                : `Could not open Docker Desktop: ${reply?.reason ?? 'no answer'}`
        }
    }

    /**
     * @summary Starts a fresh run from the card-level exit shown after a refused read.
     * @returns {Promise<void>}
     */
    onFreshRunClick() {
        return this.startFreshRun()
    }

    /**
     * @summary Shows or hides the preset choices under the Where block.
     */
    onOtherChoicesClick() {
        let me          = this,
            {component} = me;

        component.otherChoicesOpen = !component.otherChoicesOpen;
        component.applyAsks()
    }

    /**
     * @summary Consents to a preset choice and projects main's fresh evaluation.
     * @param {Object} data Click event payload carrying a component with `presetId`
     * @returns {Promise<void>}
     */
    async onPresetClick(data) {
        let me       = this,
            presetId = data?.component?.presetId,
            reply, ticket;

        if (!presetId || me.isDockerQuestionBlocked()) return;

        ticket = me.takeTicket();
        reply  = await me.callShell('setupAnswer', {answer: presetId, stepId: 'preset'});

        me.admitReply({failureLead: `The preset '${presetId}' was refused`, reply, ticket})
    }

    /**
     * @summary Projects a pasted CLI `--json` evaluation in a served cockpit without a shell.
     */
    onProjectPastedClick() {
        let me          = this,
            {component} = me,
            text        = me.getReference('pasted-json').value ?? '',
            parsed;

        try {
            parsed = JSON.parse(text);

            if (!Array.isArray(parsed?.steps)) {
                throw new Error('no steps array')
            }

            component.evaluation = parsed;
            me.getReference('status-line').text = ''
        } catch (error) {
            me.getReference('status-line').text = `That is not the command's JSON: ${error.message}`
        }
    }

    /**
     * @summary Opens main's credential window for the chosen preset's provider key.
     * @returns {Promise<void>}
     */
    onProviderKeyClick() {
        return this.onCredentialClick('provider-key')
    }

    /**
     * @summary Re-reads the placement from the Where block's Read again button, as the placement row's
     * re-read chip does.
     * @returns {Promise<void>}
     */
    onReadAgainClick() {
        return this.onStepClick({action: 're-read', record: this.component.store?.get('placement')})
    }

    /**
     * @summary Dispatches the Start block's active step action.
     * @returns {Promise<void>}
     */
    async onStartClick() {
        let me          = this,
            {component} = me;

        if (component.startRow) {
            await me.onStepClick({action: component.startAction, record: component.startRow})
        }
    }

    /**
     * @summary Dispatches a step row's action to main, staging inline confirmation for costly writes
     * or fresh runs before sending on the second press.
     * @param {Object}      data          Step click payload
     * @param {String|null} [data.action] Clicked chip verb, or null to use the row's first action
     * @param {Object}      data.record   Clicked step record
     * @returns {Promise<void>}
     */
    async onStepClick({action, record}) {
        let me          = this,
            {component} = me,
            list        = me.getReference('step-list'),
            pending     = list.confirmingId === record.id && list.confirmingAction;

        action ??= actionsFor(record)[0];

        if (record?.kind === 'question' && me.isDockerQuestionBlocked()) return;

        // the action first, the id second: the id's change is the one redraw, and it reads the action
        if ((action === 'write again' && record.duplicatePossible || action === FRESH_RUN) && pending !== action) {
            list.confirmingAction = action;
            list.confirmingId     = record.id;
            component.applyAsks();
            return
        }

        list.confirmingAction = null;
        list.confirmingId     = null;
        component.applyAsks();

        switch (action) {
            case 'open window':
                return me.onCredentialClick(record.id);
            case 'enable':
                return me.onWakeChoice('enabled');
            case 'decline':
                return me.onWakeChoice('declined');
            case 'run':
                return me.runEffect(record.effectId);
            case 'write again':
                return me.runEffect(record.effectId, true);
            case FRESH_RUN:
                return me.startFreshRun();
            case 're-check':
                if (record.exits) return me.runEffect(record.effectId);

                record.kind === 'effect' && component.rechecked.add(record.id);
                return me.reevaluate('The recipe could not be re-evaluated');
            case 're-read':
            case 'retry':
                return me.reevaluate('The recipe could not be re-evaluated');
            case 'which plane?':
                me.getReference('status-line').text = record.served
                    ? `the served plane is '${record.served.planeId ?? 'unnamed'}' at ${record.served.dataRoot ?? 'an unknown data root'}; the target is '${component.evaluation?.target?.planeId ?? 'unnamed'}'`
                    : record.reason;
                return;
            case 'open memories':
                component.fire('openMemories', {});
                return;
            default:
                return
        }
    }

    /**
     * @summary Consents to the recommended preset from the Where block's primary action.
     * @param {Object} data Click event payload carrying the Use button component
     * @returns {Promise<void>}
     */
    onUseClick(data) {
        return this.onPresetClick({component: {presetId: data?.component?.presetId}})
    }

    /**
     * @summary Records the operator's desktop-wake choice and projects main's fresh evaluation.
     * @param {String} answer `enabled` | `declined`
     * @returns {Promise<void>}
     */
    async onWakeChoice(answer) {
        let me = this;

        if (me.isDockerQuestionBlocked()) return;

        let ticket = me.takeTicket(),
            reply  = await me.callShell('setupAnswer', {answer, stepId: 'desktop-wake'});

        me.admitReply({failureLead: `Desktop wake '${answer}' was refused`, reply, ticket})
    }

    /**
     * @summary Declines the desktop wake receiver for a receiver-less local plane.
     * @returns {Promise<void>}
     */
    onWakeDeclineClick() {
        return this.onWakeChoice('declined')
    }

    /**
     * @summary Consents to enabling the user-owned macOS wake receiver service.
     * @returns {Promise<void>}
     */
    onWakeEnableClick() {
        return this.onWakeChoice('enabled')
    }

    /**
     * @summary Re-evaluates the recipe and machine probe while the Docker gate is active so the
     * setup questions appear automatically as soon as Docker answers, without overlapping polls.
     * @returns {Promise<void>}
     * @protected
     */
    async pollDockerReadiness() {
        let me          = this,
            {component} = me;

        if (me.isDestroyed || component?.isDestroyed || !component.dockerGateActive || me.dockerPollInFlight || component.shellAvailable === false) {
            return
        }

        me.dockerPollInFlight = true;

        try {
            let ticket              = me.takeTicket(),
                [evaluation, probe] = await Promise.all([me.callShell('setupEvaluate'), me.callShell('setupProbe')]);

            if (!me.isCurrent(ticket)) return;

            if (evaluation?.reason === 'no-shell') {
                me.stopDockerPolling();
                component.shellAvailable = false;
                return
            }

            if (evaluation?.ok && evaluation.evaluation) {
                if (probe?.ok && probe.probe) {
                    component.probe = probe.probe
                }

                me.admitReply({failureLead: 'The recipe could not be evaluated', observation: true, reply: evaluation, ticket})
            }
        } finally {
            me.dockerPollInFlight = false
        }
    }

    /**
     * @summary Runs a fresh evaluation read under its own observation ticket.
     * @param {String} failureLead Status-line lead if the evaluation read fails
     * @returns {Promise<void>}
     * @protected
     */
    async reevaluate(failureLead) {
        let me     = this,
            ticket = me.takeTicket(),
            reply  = await me.callShell('setupEvaluate');

        me.admitReply({failureLead, observation: true, reply, ticket})
    }

    /**
     * @summary Fetches the evaluation, probe, and presets in parallel and projects them onto the door.
     * @returns {Promise<void>}
     */
    async refresh() {
        let me                           = this,
            {component}                  = me,
            ticket                       = me.takeTicket(),
            [evaluation, probe, presets] = await Promise.all([me.callShell('setupEvaluate'), me.callShell('setupProbe'), me.callShell('setupPresets')]);

        if (!me.isCurrent(ticket)) return;

        if (evaluation.reason === 'no-shell') {
            component.shellAvailable = false;
            return
        }

        component.set({
            presets       : presets.ok ? presets.presets : null,
            probe         : probe.ok ? probe.probe : null,
            shellAvailable: true
        });

        me.admitReply({failureLead: 'The recipe could not be evaluated', observation: true, reply: evaluation, ticket})
    }

    /**
     * @summary Consents to one effect; when the shell cannot run effects, surfaces the CLI command
     * and counts a manual action.
     * @param {String}  effectId           Effect identifier from the step record
     * @param {Boolean} [newAttempt=false] True when consenting to write the witness again
     * @returns {Promise<void>}
     */
    async runEffect(effectId, newAttempt=false) {
        let me          = this,
            {component} = me,
            ticket      = me.takeTicket(),
            reply       = await me.callShell('setupEffect', newAttempt ? {effectId, newAttempt: true} : {effectId});

        if (me.isDestroyed || component.isDestroyed) return;

        if (!reply.ok && /^(no-brain-root|not-packaged|no-shell)/.test(reply.reason ?? '')) {
            component.manualActions++;
            me.getReference('status-line').text = `${effectId}: ${reply.reason ?? 'the shell could not run it'} — run \`${SetupAsks.CLI_COMMAND.replace(' --json', '')}\` on the host, then re-check`;
            return
        }

        me.admitReply({failureLead: `${effectId} could not run`, reply, ticket})
    }

    /**
     * @summary Requests a fresh run record for the same target, retiring the stuck record as history.
     * @returns {Promise<void>}
     */
    async startFreshRun() {
        let me          = this,
            {component} = me,
            ticket      = me.takeTicket(),
            reply       = await me.callShell('setupEvaluate', {fresh: true});

        if (!me.isCurrent(ticket)) return;

        if (reply?.ok && reply.evaluation) {
            component.freshRun = {retiredRunId: reply.retiredRunId ?? null, runId: reply.evaluation.runId ?? null}
        }

        me.admitReply({failureLead: 'A fresh run could not start', reply, ticket})
    }

    /**
     * @summary Clears any active automatic Docker re-check interval.
     * @protected
     */
    stopDockerPolling() {
        let me = this;

        if (me.dockerPollTimer !== null) {
            clearInterval(me.dockerPollTimer);
            me.dockerPollTimer = null
        }
    }

    /**
     * @summary Starts or stops the automatic Docker re-check interval matching the Docker gate state.
     * @param {Boolean} active True while the Docker gate blocks the setup questions
     * @protected
     */
    syncDockerPolling(active) {
        let me          = this,
            {component} = me;

        if (!active || me.isDestroyed || component?.isDestroyed || component?.shellAvailable === false) {
            me.stopDockerPolling();
            return
        }

        if (me.dockerPollTimer !== null) return;

        me.dockerPollTimer = setInterval(() => {
            me.pollDockerReadiness()
        }, me.dockerPollIntervalMs)
    }

    /**
     * @summary Issues the next monotonically increasing observation ticket.
     * @returns {Number}
     * @protected
     */
    takeTicket() {
        let me = this;

        me.ticketSeq += 1;

        return me.ticketSeq
    }
}

export default Neo.setupClass(CreateController);
