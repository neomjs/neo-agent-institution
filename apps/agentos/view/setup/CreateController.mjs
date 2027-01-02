import ComponentController     from '../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import SetupAsks               from '../../util/SetupAsks.mjs';
import SetupRun                from '../../util/SetupRun.mjs';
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
        dockerPollIntervalMs: 3000,
        /**
         * How often a run reads the recipe again for an answer that isn't there yet, before it asks the person.
         * @member {Number} runReadAttempts=20
         */
        runReadAttempts: 20,
        /**
         * Interval in milliseconds between these readings.
         * @member {Number} runReadIntervalMs=3000
         */
        runReadIntervalMs: 3000
    }

    /**
     * Highest observation ticket admitted so far; older replies are dropped.
     * @member {Number} admittedTicket=0
     * @protected
     */
    admittedTicket = 0
    /**
     * True while {@link #waitForDocker} is polling for Docker readiness.
     * @member {Boolean} dockerWait=false
     * @protected
     */
    dockerWait = false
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

        // a run says a refusal in the Start block, beside the button that goes on from the last answer it had
        if (component.run?.active) {
            me.getReference('status-line').text = '';
            return
        }

        reason = `${failureLead}: ${SetupAsks.formatReason(reply?.reason ?? 'no answer')}`;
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
     * @summary Connects this app to the institution the setup has started, then leads to its first agent. A shell that
     * starts again for it comes back there by itself. A refusal stays on screen and leads to **Connect**, nothing is
     * tried twice.
     * @returns {Promise<void>}
     * @protected
     */
    async connectShell() {
        let me          = this,
            {component} = me,
            button      = me.getReference('start-button'),
            focused     = button.containsFocus,
            reply;

        component.connection = {active: true};

        reply = await me.callShell('setupConnect');

        if (me.isDestroyed || component.isDestroyed) return;

        if (reply.ok && reply.relaunching) {
            component.connection = {relaunching: true}
        } else if (reply.ok) {
            component.connection = null;
            component.fire('connected', {});
            component.fire('addAgent', {})
        } else if (reply.reason === 'not-finished') {
            component.connection = null;
            await me.reevaluate('The setup could not be read')
        } else {
            component.connection = {reason: reply.reason};
            // the press disabled the button, and with that the keyboard lost it
            focused && component.promiseUpdate().then(() => button.focus(), () => {})
        }
    }

    /**
     * @summary Invalidates pending observation tickets and destroys the controller.
     * @param {...*} args Arguments forwarded to `Neo.controller.Component#destroy`
     */
    destroy(...args) {
        let me = this;

        me.admittedTicket = ++me.ticketSeq;
        super.destroy(...args)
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

        if (!id) return;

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
            action      = component.dockerGate?.action,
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

        if (!presetId) return;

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
     * @summary The Start block's one button: runs the listed steps, hands a finished setup over to its first agent, and
     * connects this app first where that is missing, or sends the step action only a person decides.
     * @returns {Promise<void>}
     */
    async onStartClick() {
        let me                      = this,
            {run, startState, store} = me.component;

        if (!startState || run?.active) return;

        switch (startState.action) {
            case 'run':
                return me.runSteps();
            case 'add agent':
                me.component.fire('addAgent', {});
                return;
            case 'connect':
                return me.connectShell();
            case 'connect by hand':
                me.component.fire('openConnect', {});
                return;
            default:
                return me.onStepClick({action: startState.action, record: store.get(startState.row.id)})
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
     * @summary Ends the run after the step that is running. A step is never cut.
     */
    onStopClick() {
        let {component} = this;

        if (component.run?.active) {
            component.run = {...component.run, stopping: true}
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
        let me     = this,
            ticket = me.takeTicket(),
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
     * @summary Runs a fresh evaluation read under its own observation ticket.
     * @param {String} failureLead Status-line lead if the evaluation read fails
     * @returns {Promise<Object>} The shell's reply
     * @protected
     */
    async reevaluate(failureLead) {
        let me     = this,
            ticket = me.takeTicket(),
            reply  = await me.callShell('setupEvaluate');

        me.admitReply({failureLead, observation: true, reply, ticket});

        return reply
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

        component.docker = probe.ok ? (probe.docker ?? null) : null;
        component.set({
            presets       : presets.ok ? presets.presets : null,
            probe         : probe.ok ? probe.probe : null,
            shellAvailable: true
        });

        me.admitReply({failureLead: 'The recipe could not be evaluated', observation: true, reply: evaluation, ticket})
    }

    /**
     * @summary Consents to one effect with the answers this card shows; when the shell cannot run effects, surfaces the
     * CLI command and counts a manual action.
     * @param {String}  effectId           Effect identifier from the step record
     * @param {Boolean} [newAttempt=false] True when consenting to write the witness again
     * @returns {Promise<Object>} The shell's reply
     */
    async runEffect(effectId, newAttempt=false) {
        let me          = this,
            {component} = me,
            fingerprint = component.evaluation?.fingerprint,
            ticket      = me.takeTicket(),
            reply       = await me.callShell('setupEffect', {effectId, fingerprint, ...(newAttempt && {newAttempt})});

        if (me.isDestroyed || component.isDestroyed) return reply;

        if (!reply.ok && /^(no-brain-root|not-packaged|no-shell)/.test(reply.reason ?? '')) {
            component.manualActions++;
            me.getReference('status-line').text = `${effectId}: ${reply.reason ?? 'the shell could not run it'} — run \`${SetupAsks.CLI_COMMAND.replace(' --json', '')}\` on the host, then re-check`;
            return reply
        }

        me.admitReply({failureLead: `${effectId} could not run`, reply, ticket});

        return reply
    }

    /**
     * @summary Runs the listed steps, one consent each and in the recipe's order, until one fails, a person is needed or
     * **Stop after this step** was pressed. {@link AgentOS.util.SetupRun#next} decides from every fresh evaluation whether it goes on.
     * @returns {Promise<void>}
     * @protected
     */
    async runSteps() {
        let me          = this,
            {component} = me,
            ran         = [],
            reads       = 0,
            reason      = null,
            run         = SetupRun.begin(component.evaluation),
            end, kind, reply, row;

        try {
            while (!end) {
                ({kind, row} = SetupRun.next({evaluation: component.evaluation, ran, run}));

                reads = kind === 'read' ? reads + 1 : 0;

                // a step that says no is read once more, one that says nothing is read for a while
                if (!['read', 'run'].includes(kind) || reads > (row.status === 'failed' ? 1 : me.runReadAttempts)) {
                    end = kind;
                    break
                }

                component.run = {
                    ...run,
                    active : true,
                    rowId  : row.id,
                    since  : component.run?.rowId === row.id ? component.run.since : Date.now(),
                    waiting: reads > 1
                };

                if (kind === 'run') {
                    ran.push(row.id);
                    reply = await me.trap(me.runEffect(row.effectId))
                } else {
                    reads > 1 && await me.timeout(me.runReadIntervalMs);
                    reply = await me.trap(me.reevaluate('The setup could not be read'))
                }

                if (!reply.ok) {
                    end    = reply.reason?.startsWith('steps-changed') ? 'changed' : 'refused';
                    reason = reply.reason ?? ''
                } else if (component.run.stopping) {
                    end = 'stopped'
                }
            }

            // the answers this run was given for are gone: the block shows the steps with the new ones
            if (reply && !reply.ok && end === 'changed') {
                await me.trap(me.reevaluate('The setup could not be read'))
            }

            component.run = {...run, active: false, end, reason}
        } catch (error) {
            if (error !== Neo.isDestroyed) throw error
        }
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
     * @summary Issues the next monotonically increasing observation ticket.
     * @returns {Number}
     * @protected
     */
    takeTicket() {
        let me = this;

        me.ticketSeq += 1;

        return me.ticketSeq
    }

    /**
     * @summary Polls `setupProbe` while the Docker gate stands and the door is mounted, preserving
     * any status line text, then triggers one full evaluation once Docker answers.
     * @returns {Promise<void>}
     * @protected
     */
    async waitForDocker() {
        let me          = this,
            {component} = me;

        if (me.dockerWait || me.isDestroyed || component?.isDestroyed || component.shellAvailable === false) {
            return
        }

        me.dockerWait = true;

        try {
            while (component.dockerGate && component.shellAvailable !== false) {
                await me.timeout(me.dockerPollIntervalMs);

                if (!component.dockerGate || component.shellAvailable === false) return;
                if (!component.mounted) continue;

                let reply = await me.trap(me.callShell('setupProbe'));

                if (reply?.reason === 'no-shell') {
                    component.shellAvailable = false;
                    return
                }

                if (reply?.ok) {
                    component.docker = reply.docker ?? null;
                    reply.probe && (component.probe = reply.probe);

                    if (!component.docker) break;

                    component.applyDockerGate()
                }
            }

            if (!component.docker && component.shellAvailable !== false) {
                await me.trap(me.reevaluate('The recipe could not be evaluated'));
                component.applyDockerGate()
            }
        } catch (error) {
            if (error !== Neo.isDestroyed) throw error
        } finally {
            if (!me.isDestroyed) {
                me.dockerWait = false
            }
        }
    }
}

export default Neo.setupClass(CreateController);
