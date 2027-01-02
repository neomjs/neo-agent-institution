import Button                                      from '../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container                                   from '../../../../node_modules/neo.mjs/src/container/Base.mjs';
import CreateController                            from './CreateController.mjs';
import {isDescriptor}                              from '../../../../node_modules/neo.mjs/src/core/ConfigSymbols.mjs';
import PresetCardsContainer                        from './PresetCardsContainer.mjs';
import SetupAsks                                   from '../../util/SetupAsks.mjs';
import SetupSteps                                  from '../../store/SetupSteps.mjs';
import StepList, {BLOCK_CONFIRM_LINES, actionsFor} from './StepList.mjs';
import TextArea                                    from '../../../../node_modules/neo.mjs/src/form/field/TextArea.mjs';

const COLD_LEDE = 'Three questions, then one action at a time. Nothing is written until you say so, and every step says what it observed.';

/**
 * @summary The setup card's **Create** door: projects the first-run recipe inline as three question blocks with a step ledger under Details.
 *
 * Owns declarative layout, reactive projection configs, and the {@link AgentOS.store.SetupSteps} store;
 * shell IPC, ticket sequencing, and intent dispatch live on {@link AgentOS.view.setup.CreateController}.
 * @class AgentOS.view.setup.CreateContainer
 * @extends Neo.container.Base
 */
class CreateContainer extends Container {
    /**
     * @summary Builds one question block: title, lead line, wrapping control row (with optional Change link), and trailing items.
     * @param {Object}   data                    Block descriptor
     * @param {Boolean}  [data.changeable=false] True to append the quiet Change link to the control row
     * @param {Object[]} data.controls           Control-row item configs
     * @param {String}   data.id                 `token` | `where` | `start`
     * @param {Object}   data.line               Lead line `{reference, text}`
     * @param {Object[]} data.tail               Trailing help or child item configs
     * @param {String}   data.title              Heading text
     * @returns {Object}
     * @protected
     */
    static askBlock({changeable=false, controls, id, line, tail, title}) {
        let rowItems = changeable ? [...controls, {
            module   : Button,
            askId    : id,
            cls      : ['fm-setup-link', 'fm-setup-change'],
            handler  : 'onChangeClick',
            hidden   : true,
            reference: `${id}-change`,
            text     : 'Change'
        }] : controls;

        return {
            ntype    : 'container',
            cls      : ['fm-setup-ask', `fm-setup-ask-${id}`, 'is-next'],
            flex     : 'none',
            layout   : {ntype: 'vbox'},
            reference: `ask-${id}`,
            items    : [
                {ntype: 'component', cls: ['fm-setup-ask-title'], flex: 'none', text: title},
                {ntype: 'component', cls: ['fm-setup-ask-line'],  flex: 'none', ...line},
                {ntype: 'container', cls: ['fm-setup-ask-controls'], flex: 'none', layout: {ntype: 'hbox', align: 'center'}, reference: `${id}-controls`, items: rowItems},
                ...tail
            ]
        }
    }

    static config = {
        /**
         * @member {String} className='AgentOS.view.setup.CreateContainer'
         * @protected
         */
        className: 'AgentOS.view.setup.CreateContainer',
        /**
         * @member {String[]} cls=['fm-setup-door','fm-setup-create']
         * @reactive
         */
        cls: ['fm-setup-door', 'fm-setup-create'],
        /**
         * @member {Neo.controller.Component} controller=CreateController
         * @reactive
         */
        controller: CreateController,
        /** @member {Boolean} detailsOpen=false */
        detailsOpen: false,
        /**
         * Last evaluation answered by main (or pasted in a served cockpit); always treated as fresh.
         * @member {Object|null} evaluation_=null
         * @reactive
         */
        evaluation_: {
            [isDescriptor]: true,
            isEqual       : () => false,
            value         : null
        },
        /**
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            ntype    : 'component',
            cls      : ['agent-plane-setup-lede'],
            flex     : 'none',
            reference: 'lede',
            text     : COLD_LEDE
        }, {
            ntype    : 'container',
            cls      : ['fm-setup-served'],
            flex     : 'none',
            hidden   : true,
            layout   : {ntype: 'vbox'},
            reference: 'served',
            items    : [
                {ntype: 'component', cls: ['fm-setup-served-line'], text: 'This cockpit is served without a vessel, so it cannot run the recipe. Run it on the host and paste its output here; the card projects it the same way.'},
                {ntype: 'component', cls: ['fm-setup-served-command'], tag: 'code', text: SetupAsks.CLI_COMMAND},
                {module: TextArea, cls: ['fm-setup-served-json'], labelText: 'The command\'s JSON', reference: 'pasted-json'},
                {module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-project-button'], handler: 'onProjectPastedClick', reference: 'project-button', text: 'Project'}
            ]
        }, {
            ntype    : 'container',
            cls      : ['fm-setup-docker-gate'],
            flex     : 'none',
            hidden   : true,
            layout   : {ntype: 'vbox'},
            reference: 'docker-gate',
            items    : [
                {ntype: 'component', cls: ['fm-setup-ask-title', 'fm-setup-docker-title'], flex: 'none', reference: 'docker-gate-title', text: ''},
                {ntype: 'component', cls: ['fm-setup-ask-line', 'fm-setup-docker-line'],   flex: 'none', reference: 'docker-gate-line',  text: ''},
                {ntype: 'container', cls: ['fm-setup-ask-controls'],                       flex: 'none', layout: {ntype: 'hbox', align: 'center'}, items: [
                    {module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-docker-button'], handler: 'onDockerActionClick', reference: 'docker-action-button', text: 'Get Docker Desktop'}
                ]},
                {ntype: 'component', cls: ['fm-setup-ask-help', 'fm-setup-docker-help'],   flex: 'none', reference: 'docker-gate-help',  text: ''}
            ]
        }, {
            ntype    : 'container',
            cls      : ['fm-setup-questions', 'fm-setup-asks'],
            flex     : 'none',
            layout   : {ntype: 'vbox'},
            reference: 'questions',
            items    : [
                CreateContainer.askBlock({
                    changeable: true,
                    id        : 'token',
                    title     : 'Your GitHub token',
                    line      : {reference: 'credential-line', text: 'One token. It lets your agents read and write your repositories, and it signs you in here.'},
                    controls  : [{module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-credential-button'], handler: 'onCredentialClick', reference: 'credential-button', text: 'Enter your token'}],
                    tail      : [{ntype: 'component', cls: ['fm-setup-ask-help'], flex: 'none', reference: 'credential-help', text: 'Entered in the app\'s own window and kept as an owner-only file; this card only ever shows its path.'}]
                }),
                CreateContainer.askBlock({
                    changeable: true,
                    id        : 'where',
                    title     : 'Where it runs',
                    line      : {reference: 'placement-line', text: 'Measuring this machine…'},
                    controls  : [
                        {module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-use-button'], handler: 'onUseClick', hidden: true, reference: 'use-button', text: 'Use this'},
                        {module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-key-button'], handler: 'onProviderKeyClick', hidden: true, reference: 'provider-key-button', text: 'Enter the provider key'},
                        {module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-wake-enable'], handler: 'onWakeEnableClick', hidden: true, reference: 'wake-enable-button', text: 'Enable desktop wakes'},
                        {module: Button, cls: ['fm-setup-link', 'fm-setup-wake-decline'], handler: 'onWakeDeclineClick', hidden: true, reference: 'wake-decline-button', text: 'Continue without wakes'},
                        {module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-read-again'], handler: 'onReadAgainClick', hidden: true, reference: 'read-again-button', text: 'Read again'},
                        {module: Button, cls: ['fm-setup-link', 'fm-setup-other-choices-toggle'], handler: 'onOtherChoicesClick', reference: 'other-choices-toggle', text: 'Other choices'}
                    ],
                    tail      : [
                        {ntype: 'component', cls: ['fm-setup-ask-help', 'fm-setup-key-line'], flex: 'none', hidden: true, reference: 'provider-key-line', text: ''},
                        {ntype: 'component', cls: ['fm-setup-ask-help', 'fm-setup-wake-line'], flex: 'none', hidden: true, reference: 'wake-line', text: ''},
                        {ntype: 'component', cls: ['fm-setup-ask-help', 'fm-setup-budget'], flex: 'none', reference: 'budget-line', text: 'not probed yet'},
                        {module: PresetCardsContainer, reference: 'presets'}
                    ]
                }),
                CreateContainer.askBlock({
                    id      : 'start',
                    title   : 'Start',
                    line    : {reference: 'start-line', text: ''},
                    controls: [{module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-start-button'], handler: 'onStartClick', hidden: true, reference: 'start-button', text: 'Run next step'}],
                    tail    : [{ntype: 'component', cls: ['fm-setup-ask-help'], flex: 'none', reference: 'start-help', text: ''}]
                })
            ]
        }, {
            module   : Button,
            cls      : ['fm-setup-link', 'fm-setup-details-toggle'],
            flex     : 'none',
            handler  : 'onDetailsClick',
            reference: 'details-toggle',
            text     : 'Details'
        }, {
            module   : StepList,
            flex     : 'none',
            hidden   : true,
            listeners: {itemClick: 'onStepClick'},
            reference: 'step-list'
        }, {
            ntype    : 'component',
            cls      : ['agent-plane-setup-status'],
            flex     : 'none',
            reference: 'status-line',
            role     : 'status',
            text     : ''
        }, {
            ntype    : 'container',
            cls      : ['fm-setup-fresh'],
            flex     : 'none',
            hidden   : true,
            layout   : {ntype: 'vbox'},
            reference: 'fresh-run',
            items    : [
                {ntype: 'component', cls: ['fm-setup-fresh-line'], flex: 'none', reference: 'fresh-run-line', text: 'A fresh run starts a new record for the same target and leaves this one on disk as history; nothing is deleted. A step whose result the host shows reads ok, the others ask again.'},
                {module: Button, cls: ['agent-plane-setup-connect', 'fm-setup-fresh-button'], flex: 'none', handler: 'onFreshRunClick', reference: 'fresh-run-button', text: 'Start a fresh run'}
            ]
        }, {
            ntype    : 'component',
            cls      : ['fm-setup-quiet'],
            flex     : 'none',
            hidden   : true,
            reference: 'quiet-line',
            text     : ''
        }],
        /**
         * Content-sized column (`align: null` avoids `flex: 1` inline from `Container`'s `align: 'stretch'`).
         * @member {Object} layout={ntype:'vbox'}
         * @reactive
         */
        layout: {ntype: 'vbox'},
        /** @member {Number} manualActions=0 */
        manualActions: 0,
        /** @member {Boolean} otherChoicesOpen=false */
        otherChoicesOpen: false,
        /**
         * @member {Object[]|null} presets_=null
         * @reactive
         */
        presets_: null,
        /**
         * @member {Object|null} probe_=null
         * @reactive
         */
        probe_: null,
        /** @member {String|null} reopened=null */
        reopened: null,
        /**
         * @member {Boolean|null} shellAvailable_=null
         * @reactive
         */
        shellAvailable_: null
    }

    /** @member {'install'|'open'|null} dockerAction=null */
    dockerAction = null
    /** @member {Boolean} dockerGateActive=false */
    dockerGateActive = false
    /** @member {'missing'|'stopped'|null} dockerState=null */
    dockerState = null
    /** @member {Boolean} firstPersistenceFired=false */
    firstPersistenceFired = false
    /** @member {Object|null} freshRun=null */
    freshRun = null
    /** @member {Set<String>} rechecked=new Set() */
    rechecked = new Set()
    /** @member {String|null} startAction=null */
    startAction = null
    /** @member {Object|null} startRow=null */
    startRow = null
    /** @member {AgentOS.store.SetupSteps|null} store=null */
    store = null

    /**
     * @summary Projects a fresh evaluation into the step store, blocks, lede, quiet line, and provider.
     * @param {Object|null} value    New evaluation payload
     * @param {Object|null} oldValue Previous evaluation payload
     * @protected
     */
    afterSetEvaluation(value, oldValue) {
        let me   = this,
            list = me.getReference('step-list');

        if (!me.store) return;

        // a fresh evaluation ends a pending confirmation; silent, the projection draws the rows once
        list._confirmingId    = null;
        list.confirmingAction = null;
        me.reopened           = null;

        if (value?.runId !== oldValue?.runId) {
            me.rechecked.clear();
            me.freshRun = me.freshRun?.runId === value?.runId ? me.freshRun : null
        }

        list.freshRunIds = me.freshRunExits(value);
        me.store.projectEvaluation(value);
        me.applyAsks();
        me.applyLede();
        me.applyQuietLine();
        me.publishRun()
    }

    /**
     * @summary Re-projects the Where block and preset cards when the preset table updates.
     * @param {Object[]|null} value    New preset table
     * @param {Object[]|null} oldValue Previous preset table
     * @protected
     */
    afterSetPresets(value, oldValue) {
        this.getReference('presets') && this.applyAsks()
    }

    /**
     * @summary Updates the budgets line from the latest machine probe and refreshes the Docker gate.
     * @param {Object|null} value    New probe payload
     * @param {Object|null} oldValue Previous probe payload
     * @protected
     */
    afterSetProbe(value, oldValue) {
        let me = this;

        me.getReference('budget-line')?.set({text: SetupAsks.budgetText(value)});
        me.store?.getCount() > 0 && me.applyDockerGate()
    }

    /**
     * @summary Toggles the served CLI paste path against the live question blocks and Docker gate.
     * @param {Boolean|null} value    New shell availability flag
     * @param {Boolean|null} oldValue Previous shell availability flag
     * @protected
     */
    afterSetShellAvailable(value, oldValue) {
        let me = this;

        if (!me.getReference('served')) return;

        me.applyVisibility();
        me.controller?.syncDockerPolling(me.dockerGateActive)
    }

    /**
     * @summary Projects the machine-first Docker gate panel and synchronizes automatic polling.
     * @protected
     */
    applyDockerGate() {
        let me = this;

        if (!me.store || !me.getReference('docker-gate')) return;

        let gate = SetupAsks.describeDockerGate(me.store, me.probe);

        me.dockerAction     = gate.action;
        me.dockerGateActive = gate.active;
        me.dockerState      = gate.dockerState;

        me.getReference('docker-gate-title').text      = gate.title;
        me.getReference('docker-gate-line').text       = gate.line;
        me.getReference('docker-gate-help').text       = gate.help;
        me.getReference('docker-action-button').text   = gate.buttonText || 'Get Docker Desktop';

        me.applyVisibility();
        me.controller?.syncDockerPolling(gate.active)
    }

    /**
     * @summary Reconciles visibility across the served CLI path, machine-first Docker gate, question
     * blocks, lede, and Details ledger so only the active surface is shown.
     * @protected
     */
    applyVisibility() {
        let me = this;

        if (!me.getReference('served')) return;

        let served = me.shellAvailable === false,
            gated  = !served && me.dockerGateActive;

        me.getReference('served').hidden         = !served;
        me.getReference('docker-gate').hidden    = !gated;
        me.getReference('questions').hidden      = served || gated;
        me.getReference('lede').hidden           = gated;
        me.getReference('details-toggle').hidden = gated;
        me.getReference('step-list').hidden      = gated || !me.detailsOpen
    }

    /**
     * @summary Sets one block's state class (`is-open`, `is-answered`, or `is-next`).
     * @param {String} id    Block identifier (`token` | `where` | `start`)
     * @param {String} state Active state name
     * @protected
     */
    applyAskState(id, state) {
        let block = this.getReference(`ask-${id}`);

        if (!block) return;

        block.removeCls(['is-open', 'is-answered', 'is-next']);
        block.addCls(`is-${state}`)
    }

    /**
     * @summary Projects the three question blocks, preset choices, and Start action from the store.
     * @protected
     */
    applyAsks() {
        let me    = this,
            store = me.store;

        if (!store || !me.getReference('ask-token')) return;

        let {token, where, start, startRow} = SetupAsks.describeAsks(store, me.reopened),
            dockerGate = SetupAsks.describeDockerGate(store, me.probe),
            presets    = me.presets ?? [],
            presetsCmp = me.getReference('presets'),
            whereState = SetupAsks.describeWhere(store, presets, me.reopened),
            list       = me.getReference('step-list'),
            action     = startRow ? (list.confirmingId === startRow.id ? list.confirmingAction : actionsFor(startRow)[0] ?? null) : null,
            startState = SetupAsks.describeStart({
                action,
                confirmLines    : BLOCK_CONFIRM_LINES,
                confirming      : Boolean(startRow && list.confirmingId === startRow.id),
                confirmingAction: list.confirmingAction,
                done            : store.get('done'),
                progress        : store.describeProgress(),
                start,
                startRow
            });

        me.applyAskState('token', token);
        me.applyAskState('where', where);
        me.applyAskState('start', start);

        me.getReference('credential-line').text = SetupAsks.tokenLine(store.get('plane-credential'));
        me.getReference('token-change').hidden  = token !== 'answered' || Boolean(dockerGate.dockerState);

        if (whereState.placement && !whereState.recommended && !whereState.chosen) {
            me.otherChoicesOpen = true
        }

        me.getReference('placement-line').text        = whereState.line;
        me.getReference('use-button').set({hidden: whereState.useHidden, presetId: whereState.recommended?.id ?? null, text: whereState.useText});
        me.getReference('provider-key-button').hidden = whereState.keyButtonHidden;
        me.getReference('provider-key-line').set({hidden: whereState.keyLineHidden, text: whereState.keyText});
        me.getReference('wake-enable-button').hidden  = whereState.wakeEnableHidden;
        me.getReference('wake-decline-button').hidden = whereState.wakeDeclineHidden;
        me.getReference('wake-line').set({hidden: !whereState.wakeNeeded, text: whereState.wakeText});
        me.getReference('read-again-button').hidden  = whereState.readAgainHidden;
        me.getReference('other-choices-toggle').text  = me.otherChoicesOpen ? 'Fewer choices' : 'Other choices';
        me.getReference('where-change').hidden        = where !== 'answered' || Boolean(dockerGate.dockerState);
        presetsCmp.hidden = !me.otherChoicesOpen;
        presetsCmp.project({placement: whereState.placement, chosen: whereState.chosen, presets});

        me.set({startAction: action, startRow});
        me.getReference('start-line').text = startState.line;
        me.getReference('start-help').text = startState.help;
        me.getReference('start-button').set({hidden: !action, text: startState.buttonText});
        me.applyDockerGate()
    }

    /**
     * @summary Updates the lede for a fresh, resumed, or cold run.
     * @protected
     */
    applyLede() {
        let me = this;

        me.getReference('lede').text = SetupAsks.ledeText(me.evaluation, me.freshRun, COLD_LEDE)
    }

    /**
     * @summary Shows the quiet confirmation line and fires `firstPersistence` once when `done` is ok.
     * @protected
     */
    applyQuietLine() {
        let me               = this,
            {finished, text} = SetupAsks.describeQuiet(me.store, me.presets);

        me.getReference('quiet-line').set({hidden: !finished, text});

        if (finished && !me.firstPersistenceFired) {
            me.firstPersistenceFired = true;
            me.fire('firstPersistence', {density: SetupAsks.countDensity(me.evaluation, me.manualActions), evaluation: me.evaluation})
        }
    }

    /**
     * @summary Destroys the owned projection store alongside the door.
     * @param {...*} args Arguments forwarded to `Neo.container.Base#destroy`
     */
    destroy(...args) {
        let me = this;

        me.store?.destroy();
        me.store = null;
        super.destroy(...args)
    }

    /**
     * @summary Returns effect row ids re-checked in this card that remain `reconcile-required`.
     * @param {Object|null} evaluation Evaluation payload to inspect
     * @returns {String[]|null}
     * @protected
     */
    freshRunExits(evaluation) {
        let ids = [...this.rechecked].filter(id => {
            let step = evaluation?.steps?.find(item => item?.id === id);

            return step?.kind === 'effect' && step.status === 'reconcile-required' && !Array.isArray(step.exits)
        });

        return ids.length > 0 ? ids : null
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onChangeClick}.
     * @param {Object} data Click event payload carrying the link component
     */
    onChangeClick(data) {
        return this.controller.onChangeClick(data)
    }

    /**
     * @summary Creates the projection store and seats it on the step list once items exist.
     */
    onConstructed() {
        let me = this;

        super.onConstructed();
        me.store = Neo.create(SetupSteps, {});
        me.getReference('step-list').store = me.store
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onCredentialClick}.
     * @param {String|Object} [stepId] Step id string, or button click data
     * @returns {Promise<void>}
     */
    onCredentialClick(stepId) {
        return this.controller.onCredentialClick(stepId)
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onDockerActionClick}.
     * @returns {Promise<void>}
     */
    onDockerActionClick() {
        return this.controller.onDockerActionClick()
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onFreshRunClick}.
     * @returns {Promise<void>}
     */
    onFreshRunClick() {
        return this.controller.onFreshRunClick()
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onOtherChoicesClick}.
     */
    onOtherChoicesClick() {
        return this.controller.onOtherChoicesClick()
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onPresetClick} (also reached via `up.onPresetClick` from {@link AgentOS.view.setup.PresetCardsContainer}).
     * @param {Object} data Click event payload carrying a component with `presetId`
     * @returns {Promise<void>}
     */
    onPresetClick(data) {
        return this.controller.onPresetClick(data)
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onProjectPastedClick}.
     */
    onProjectPastedClick() {
        return this.controller.onProjectPastedClick()
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onReadAgainClick}.
     * @returns {Promise<void>}
     */
    onReadAgainClick() {
        return this.controller.onReadAgainClick()
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onStartClick}.
     * @returns {Promise<void>}
     */
    onStartClick() {
        return this.controller.onStartClick()
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onStepClick}.
     * @param {Object} data Step click payload (`{action, record}`)
     * @returns {Promise<void>}
     */
    onStepClick(data) {
        return this.controller.onStepClick(data)
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onWakeDeclineClick}.
     * @returns {Promise<void>}
     */
    onWakeDeclineClick() {
        return this.controller.onWakeDeclineClick()
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#onWakeEnableClick}.
     * @returns {Promise<void>}
     */
    onWakeEnableClick() {
        return this.controller.onWakeEnableClick()
    }

    /**
     * @summary Publishes the run facts and step progress to the view root's state provider.
     * @protected
     */
    publishRun() {
        let me       = this,
            provider = me.getStateProvider();

        provider?.setData(SetupAsks.describePublishedRun(me.store, me.evaluation, me.manualActions))
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#reevaluate}.
     * @param {String} failureLead Status-line lead if the evaluation read fails
     * @returns {Promise<void>}
     */
    reevaluate(failureLead) {
        return this.controller.reevaluate(failureLead)
    }

    /**
     * @summary Forwards to {@link AgentOS.view.setup.CreateController#runEffect}.
     * @param {String}  effectId           Effect identifier from the step record
     * @param {Boolean} [newAttempt=false] True when consenting to write the witness again
     * @returns {Promise<void>}
     */
    runEffect(effectId, newAttempt=false) {
        return this.controller.runEffect(effectId, newAttempt)
    }
}

export default Neo.setupClass(CreateContainer);
