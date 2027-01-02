import AddAgentFlow           from '../../../util/AddAgentFlow.mjs';
import AddAgentFormController from './AddAgentFormController.mjs';
import AgentGalleryContainer  from './AgentGalleryContainer.mjs';
import Button                 from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import FormContainer          from '../../../../../node_modules/neo.mjs/src/form/Container.mjs';
import GitIdentityContainer   from '../shared/GitIdentityContainer.mjs';
import HarnessChoice          from '../../../util/HarnessChoice.mjs';
import PasswordField          from '../../../../../node_modules/neo.mjs/src/form/field/Password.mjs';
import PlaneAdmission         from '../../../util/PlaneAdmission.mjs';
import TextField              from '../../../../../node_modules/neo.mjs/src/form/field/Text.mjs';
import {displayBoundAgentOs}  from './MenuList.mjs';

/**
 * The forges a seat's account can live on, in chip order.
 * @member {Object} FORGE_LABELS
 */
const FORGE_LABELS = Object.freeze({github: 'GitHub', gitlab: 'GitLab'});

/**
 * @summary The one add-agent form (design SSOT Lane D1) serving the cockpit rail and Accounts view.
 *
 * Collects account credentials (forge, GitLab instance, username, and direct-browser PAT), working
 * repository, existing-memory choice, and product-first harness (`HarnessChoice.products()`),
 * rendering {@link AgentOS.util.AddAgentFlow} states (`idle → validating → submitting →
 * readback-confirmed | gated | rejected`). Async bridge reads, chip/candidate handlers, submission,
 * credential clearing, and commit-identity repair live in
 * {@link AgentOS.view.fleet.instances.AddAgentFormController}.
 *
 * Mount-independent: ends at `agentDefinitionAccepted` carrying canonical readback while the owner
 * writes the roster. Direct-browser tokens clear on every settle path; `credentialIngress: 'shell'`
 * omits the token field and sends public intent only.
 *
 * @class AgentOS.view.fleet.instances.AddAgentForm
 * @extends Neo.form.Container
 */
class AddAgentForm extends FormContainer {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.instances.AddAgentForm'
         * @protected
         */
        className: 'AgentOS.view.fleet.instances.AddAgentForm',
        /**
         * @member {String} ntype='fm-add-agent-form'
         * @protected
         */
        ntype: 'fm-add-agent-form',
        /**
         * Selected ACP registry agent id chosen from the gallery, or null for built-in harnesses.
         * @member {String|null} acpAgent_=null
         * @reactive
         */
        acpAgent_: null,
        /**
         * Display metadata (`{id, name, version, maker, iconDataUri}`) for the chosen ACP agent.
         * @member {Object|null} acpAgentMeta_=null
         * @reactive
         */
        acpAgentMeta_: null,
        /**
         * Selected ACP registry agent version chosen from the gallery, or null.
         * @member {String|null} acpVersion_=null
         * @reactive
         */
        acpVersion_: null,
        /**
         * Loads the shared selector-chip skin (`fleet/mailbox/Chips.css`) for forge and harness chips.
         * @member {String[]} additionalThemeFiles=['AgentOS.view.fleet.mailbox.Chips']
         */
        additionalThemeFiles: ['AgentOS.view.fleet.mailbox.Chips'],
        /**
         * @member {String[]} baseCls=['fm-add-agent-form']
         */
        baseCls: ['fm-add-agent-form'],
        /**
         * The currently bound Agent OS profile and its provider-owned roster.
         * @member {String|null} boundProfileId_=null
         * @reactive
         */
        boundProfileId_: null,
        /**
         * Optional Fleet-Registry-bridge resolver (DI seam); null falls back to `AgentOS.fleet.registryBridge`.
         * @member {Function|null} bridgeResolver=null
         */
        bridgeResolver: null,
        /**
         * Flow, bridge, and event controller for this form.
         * @member {AgentOS.view.fleet.instances.AddAgentFormController} controller=AddAgentFormController
         * @reactive
         */
        controller: AddAgentFormController,
        /**
         * Rendered lifecycle state (`{state, reason, commands?}` from {@link AgentOS.util.AddAgentFlow#ADD_AGENT_STATES}).
         * @member {Object} flowStatus_={state:'idle',reason:''}
         * @reactive
         */
        flowStatus_: {state: 'idle', reason: ''},
        /**
         * Selected forge (`github` or `gitlab`); instance field, token hint, and repo shape follow it.
         * @member {String} forge_='github'
         * @reactive
         */
        forge_: 'github',
        /**
         * Selected catalog harness type; product and run-mode chips both derive selection from it.
         * @member {String|null} harnessType_=null
         * @reactive
         */
        harnessType_: null,
        /**
         * True once the ACP gallery catalog has loaded at least one agent entry.
         * @member {Boolean} hasGalleryAgents_=false
         * @reactive
         */
        hasGalleryAgents_: false,
        /**
         * Provider-owned instance roster used to resolve the bound destination label.
         * @member {Neo.data.Store|null} instanceStore_=null
         * @reactive
         */
        instanceStore_: null,
        /**
         * Form anatomy: optional gallery first step, pane head, chosen ACP summary, account fields,
         * optional existing-memory frame, working repo, harness chips, action slot, status line,
         * plane commands, and inline commit-identity row. Every row uses `flex: 'none'` so rows keep
         * natural height inside stretched hosts.
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            module   : AgentGalleryContainer,
            flex     : 'none',
            hidden   : true,
            listeners: {
                agentChosen: 'onGalleryAgentChosen',
                skipGallery: 'onGallerySkipped'
            },
            reference: 'agent-gallery'
        }, {
            ntype : 'container',
            cls   : ['fm-pane-head'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            items : [{
                ntype: 'component',
                cls  : ['fm-pane-title'],
                flex : 1,
                text : 'Add an agent'
            }, {
                module   : Button,
                cls      : ['fm-add-gallery-trigger', 'neo-button-ghost'],
                flex     : 'none',
                handler  : 'onOpenGalleryClick',
                hidden   : true,
                reference: 'open-gallery-button',
                text     : 'Choose from gallery'
            }]
        }, {
            ntype    : 'container',
            cls      : ['fm-add-acp-choice'],
            flex     : 'none',
            hidden   : true,
            layout   : {ntype: 'hbox', align: 'center'},
            reference: 'acp-choice-banner',

            items: [{
                ntype    : 'component',
                cls      : ['fm-add-acp-choice-media'],
                flex     : 'none',
                reference: 'acp-choice-media'
            }, {
                ntype : 'container',
                cls   : ['fm-add-acp-choice-info'],
                flex  : 1,
                layout: {ntype: 'vbox', align: 'stretch'},

                items: [{
                    ntype    : 'component',
                    cls      : ['fm-add-acp-choice-name'],
                    flex     : 'none',
                    reference: 'acp-choice-name'
                }, {
                    ntype    : 'component',
                    cls      : ['fm-add-acp-choice-meta'],
                    flex     : 'none',
                    reference: 'acp-choice-meta'
                }]
            }, {
                module   : Button,
                cls      : ['fm-chip', 'fm-add-acp-change'],
                flex     : 'none',
                handler  : 'onOpenGalleryClick',
                reference: 'acp-change-button',
                text     : 'Change'
            }]
        }, {
            ntype    : 'component',
            cls      : ['fm-add-destination'],
            flex     : 'none',
            reference: 'destination-line'
        }, {
            ntype    : 'component',
            cls      : ['fm-add-plane-admission'],
            flex     : 'none',
            hidden   : true,
            reference: 'plane-admission-line',
            role     : 'status'
        }, {
            ntype: 'component',
            cls  : ['fm-add-section'],
            flex : 'none',
            text : 'Account'
        }, {
            // the selected chip names the forge once; the token, instance and repository follow it
            ntype    : 'container',
            cls      : ['fm-add-forge-row'],
            flex     : 'none',
            layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            reference: 'forge-row',

            items: Object.entries(FORGE_LABELS).map(([forge, text]) => ({
                module : Button,
                cls    : ['fm-chip'],
                text,
                handler: 'onForgeChipClick',
                forge
            }))
        }, {
            // a GitLab seat's PAT is presented to this origin only
            module         : TextField,
            clearable      : true,
            flex           : 'none',
            hidden         : true,
            labelPosition  : 'inline',
            labelText      : 'GitLab instance',
            name           : 'forgeHost',
            placeholderText: 'https://gitlab.example.com',
            reference      : 'field-forge-host',
            required       : true,
            value          : 'https://gitlab.com'
        }, {
            module         : TextField,
            clearable      : true,
            flex           : 'none',
            labelPosition  : 'inline',
            labelText      : 'Username',
            listeners      : {change: 'onUsernameChange'},
            name           : 'githubUsername',
            placeholderText: 'neo-kimi-phoebe',
            reference      : 'field-username',
            required       : true
        }, {
            module         : PasswordField,
            clearable      : true,
            flex           : 'none',
            labelPosition  : 'inline',
            labelText      : 'Personal access token',
            name           : 'credential',
            placeholderText: 'github_pat_…',
            reference      : 'field-credential',
            required       : true
        }, {
            ntype    : 'component',
            cls      : ['fm-add-credential-help'],
            flex     : 'none',
            reference: 'credential-help',
            text     : 'This token gives the agent access to its repositories and the connected Agent OS.'
        }, {
            // shown only when memory candidates exist or the discovery check could not answer
            ntype    : 'container',
            cls      : ['fm-add-memory'],
            flex     : 'none',
            hidden   : true,
            reference: 'memory-frame',

            items: [{
                ntype: 'component',
                cls  : ['fm-add-section'],
                flex : 'none',
                text : 'Existing memory'
            }, {
                ntype    : 'component',
                cls      : ['fm-add-memory-lead'],
                flex     : 'none',
                reference: 'memory-lead'
            }, {
                ntype    : 'component',
                cls      : ['fm-add-memory-note'],
                flex     : 'none',
                hidden   : true,
                reference: 'memory-note',
                text     : AddAgentFlow.MEMORY_COPY_NOTE
            }, {
                // technical facts kept off the rows: chosen candidate folder or producer error detail
                ntype    : 'component',
                cls      : ['fm-add-memory-details'],
                flex     : 'none',
                hidden   : true,
                reference: 'memory-details',
                vdom     : {tag: 'details', cn: [{tag: 'summary', text: 'Details'}, {cls: ['fm-add-memory-source']}]}
            }, {
                ntype    : 'container',
                cls      : ['fm-add-memory-actions'],
                flex     : 'none',
                hidden   : true,
                layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
                reference: 'memory-actions',

                items: [{
                    module   : Button,
                    cls      : ['fm-chip'],
                    handler  : 'onMemoryRetryClick',
                    reference: 'memory-retry',
                    text     : 'Retry'
                }]
            }]
        }, {
            // the repo the seat's first Start clones and runs in
            module         : TextField,
            flex           : 'none',
            labelPosition  : 'inline',
            labelText      : 'Working repository',
            name           : 'repoSlug',
            placeholderText: 'owner/repo',
            reference      : 'field-repo',
            required       : true,
            value          : AddAgentFlow.DEFAULT_REPO_SLUG
        }, {
            ntype: 'component',
            cls  : ['fm-add-section'],
            flex : 'none',
            text : 'Harness'
        }, {
            // one chip per product in the Brain's catalog: a new product is one more chip here
            ntype    : 'container',
            cls      : ['fm-add-harness-row'],
            flex     : 'none',
            layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            reference: 'product-row',

            items: HarnessChoice.products().map(entry => ({
                module : Button,
                cls    : ['fm-chip'],
                text   : entry.label,
                handler: 'onProductChipClick',
                product: entry.product
            }))
        }, {
            // App / Command line — shown only while the selected product ships both
            ntype    : 'container',
            cls      : ['fm-add-harness-row', 'fm-add-runs-as-row'],
            flex     : 'none',
            layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            reference: 'runs-as-row',

            items: Object.entries(HarnessChoice.RUNS_AS_LABELS).map(([runsAs, text]) => ({
                module : Button,
                cls    : ['fm-chip'],
                text,
                handler: 'onRunsAsChipClick',
                runsAs
            }))
        }, {
            ntype : 'container',
            cls   : ['fm-pane-actions'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'center'},

            items: [{
                module   : Button,
                cls      : ['fm-add-submit'],
                handler  : 'onSubmitClick',
                reference: 'submit-button',
                text     : 'Add agent'
            }]
        }, {
            ntype    : 'component',
            cls      : ['fm-add-status', 'is-idle'],
            flex     : 'none',
            reference: 'flow-status'
        }, {
            ntype    : 'component',
            cls      : ['fm-add-plane-commands'],
            flex     : 'none',
            hidden   : true,
            reference: 'plane-commands',
            vdom     : {
                tag: 'details',
                cn : [
                    {tag: 'summary', text: 'Show the commands'},
                    {tag: 'pre', cls: ['fm-add-plane-command'], cn: [{tag: 'code'}]},
                    {tag: 'pre', cls: ['fm-add-plane-command'], cn: [{tag: 'code'}]}
                ]
            }
        }, {
            // the added seat's commit identity, mounted only when its derivation fails
            module   : GitIdentityContainer,
            flex     : 'none',
            hidden   : true,
            inline   : true,
            reference: 'git-identity'
        }],
        /**
         * The operator's memory choice: a row's `source` (`'none'` for the empty row), or null.
         * @member {String|null} memoryChoice_=null
         * @reactive
         */
        memoryChoice_: null,
        /**
         * Existing-memory discovery outcome from {@link AgentOS.util.AddAgentFlow#readMemoryCandidates}.
         * @member {Object} memoryDiscovery_={state:'reading'}
         * @reactive
         */
        memoryDiscovery_: {state: 'reading'},
        /**
         * The plane's owner-principal admission from `/fleet/probe`.
         * @member {Object|null} planeAdmission_=null
         * @reactive
         */
        planeAdmission_: null,
        /**
         * Whether the packaged shell owns the connected plane binding.
         * @member {Boolean} shellCustody_=false
         * @reactive
         */
        shellCustody_: false,
        /**
         * The attached shell plane base, or null when the shell runs its own Agent OS.
         * @member {String|null} shellPlaneBase_=null
         * @reactive
         */
        shellPlaneBase_: null,
        /**
         * Active add-agent step: `'gallery'` shows the ACP agent picker; `'form'` shows seat details.
         * @member {'form'|'gallery'} step_='form'
         * @reactive
         */
        step_: 'form'
    }

    /**
     * The id of the seat this form added last, whose commit identity the inline row repairs.
     * @member {String|null} addedAgentId=null
     * @protected
     */
    addedAgentId = null
    /**
     * The latest identity request, a read or a declaration. Only its answer may paint the row, so an
     * older reply of the same seat paints nothing.
     * @member {Number} identityRequest=0
     * @protected
     */
    identityRequest = 0
    /**
     * Monotonic fence for `/fleet/probe` reads owned by this form.
     * @member {Number} planeRequest=0
     * @protected
     */
    planeRequest = 0

    /**
     * @summary The in-flight existing-memory read owned by this form's controller, or null.
     * @returns {Promise|null}
     */
    get memoryRead() {
        return this.controller?.memoryRead ?? null
    }

    /**
     * @summary Refresh the chosen-ACP banner when `acpAgent` changes.
     * @param {String|null} value    New ACP agent id
     * @param {String|null} oldValue Previous ACP agent id
     * @protected
     */
    afterSetAcpAgent(value, oldValue) {
        if (oldValue !== undefined) {
            this.syncAcpChoice();
            this.syncStep()
        }
    }

    /**
     * @summary Refresh the chosen-ACP banner when display metadata changes.
     * @param {Object|null} value    New ACP agent metadata
     * @param {Object|null} oldValue Previous metadata
     * @protected
     */
    afterSetAcpAgentMeta(value, oldValue) {
        oldValue !== undefined && this.syncAcpChoice()
    }

    /**
     * @summary Refresh the chosen-ACP banner when `acpVersion` changes.
     * @param {String|null} value    New ACP agent version
     * @param {String|null} oldValue Previous version
     * @protected
     */
    afterSetAcpVersion(value, oldValue) {
        oldValue !== undefined && this.syncAcpChoice()
    }

    /**
     * @summary Refresh the destination when the bound profile changes.
     * @param {String|null} value    New profile id
     * @param {String|null} oldValue Previous profile id
     * @protected
     */
    afterSetBoundProfileId(value, oldValue) {
        oldValue !== undefined && this.controller?.onTargetChange()
    }

    /**
     * @summary Render the status line, plane commands, and submit disabled state on `flowStatus` transitions.
     * @param {Object} value    New `{state, reason, commands?}` status
     * @param {Object} oldValue Previous status
     * @protected
     */
    afterSetFlowStatus(value, oldValue) {
        if (oldValue === undefined) {
            return
        }

        let me     = this,
            status = me.getReference('flow-status'),
            submit = me.getReference('submit-button'),
            busy   = value.state === 'validating' || value.state === 'submitting';

        status?.set({
            cls : ['fm-add-status', `is-${value.state}`],
            text: value.reason || me.statusLineFor(value.state)
        });

        PlaneAdmission.syncFormCommands(me, value);
        submit?.set({disabled: value.state === 'gated' || busy})
    }

    /**
     * @summary Re-mark the forge chips and the fields that follow them when `forge` changes.
     * @param {String} value    New forge identifier
     * @param {String} oldValue Previous forge identifier
     * @protected
     */
    afterSetForge(value, oldValue) {
        oldValue !== undefined && this.syncForge()
    }

    /**
     * @summary Re-mark both harness chip rows when `harnessType` changes.
     * @param {String|null} value    New harness type
     * @param {String|null} oldValue Previous harness type
     * @protected
     */
    afterSetHarnessType(value, oldValue) {
        if (oldValue !== undefined) {
            this.syncHarnessChips();
            this.syncAcpChoice()
        }
    }

    /**
     * @summary Toggle the gallery shortcut button once gallery agents are available.
     * @param {Boolean} value    Whether gallery agents are loaded
     * @param {Boolean} oldValue Previous flag
     * @protected
     */
    afterSetHasGalleryAgents(value, oldValue) {
        oldValue !== undefined && this.syncStep()
    }

    /**
     * @summary Rebind the injected instance roster and refresh the read-only destination label.
     * @param {Neo.data.Store|null} value    New instance Store
     * @param {Neo.data.Store|null} oldValue Previous instance Store
     * @protected
     */
    afterSetInstanceStore(value, oldValue) {
        oldValue !== undefined && this.controller?.syncInstanceStore(value)
    }

    /**
     * @summary Mark the chosen memory row and sync its Details disclosure.
     * @param {String|null} value    New memory source choice
     * @param {String|null} oldValue Previous memory source choice
     * @protected
     */
    afterSetMemoryChoice(value, oldValue) {
        oldValue !== undefined && this.controller?.syncMemoryChoice()
    }

    /**
     * @summary Render the memory frame for the latest Fleet memory discovery outcome.
     * @param {Object} value    New discovery outcome
     * @param {Object} oldValue Previous discovery outcome
     * @protected
     */
    afterSetMemoryDiscovery(value, oldValue) {
        oldValue !== undefined && this.controller?.syncMemoryFrame()
    }

    /**
     * @summary Trigger memory and plane-admission reads on mount, and retire open reads on unmount.
     * @param {Boolean} value    New mounted state
     * @param {Boolean} oldValue Previous mounted state
     * @protected
     */
    afterSetMounted(value, oldValue) {
        super.afterSetMounted(value, oldValue);
        this.controller?.onMountedChange(value, oldValue)
    }

    /**
     * @summary Paint the plane-admission line when `planeAdmission` changes.
     * @param {Object|null} value    New plane admission snapshot
     * @param {Object|null} oldValue Previous plane admission snapshot
     * @protected
     */
    afterSetPlaneAdmission(value, oldValue) {
        oldValue !== undefined && this.applyPlaneAdmission(value)
    }

    /**
     * @summary Refresh the destination when shell-custody mode changes.
     * @param {Boolean} value    New shell-custody flag
     * @param {Boolean} oldValue Previous shell-custody flag
     * @protected
     */
    afterSetShellCustody(value, oldValue) {
        oldValue !== undefined && this.controller?.onTargetChange()
    }

    /**
     * @summary Refresh the destination when the attached shell plane changes.
     * @param {String|null} value    New shell plane base URL
     * @param {String|null} oldValue Previous shell plane base URL
     * @protected
     */
    afterSetShellPlaneBase(value, oldValue) {
        oldValue !== undefined && this.controller?.onTargetChange()
    }

    /**
     * @summary Toggle between the gallery picker step and the add-agent form step.
     * @param {'form'|'gallery'} value    Active step
     * @param {'form'|'gallery'} oldValue Previous step
     * @protected
     */
    afterSetStep(value, oldValue) {
        oldValue !== undefined && this.syncStep()
    }

    /**
     * @summary Seeds the embedded ACP gallery from an explicit catalog snapshot (e.g. test fixtures).
     * @param {Object} catalog           Raw or normalized catalog envelope
     * @param {Object} [options={}]      Optional step behavior (`{openGallery}`)
     * @returns {Number} Count of loaded agent records
     */
    applyGalleryCatalog(catalog, options={}) {
        return this.controller?.applyGalleryCatalog(catalog, options) ?? 0
    }

    /**
     * @summary Render the plane-state line beneath the destination from `/fleet/probe`.
     * @param {Object|null} value Plane admission snapshot
     * @protected
     */
    applyPlaneAdmission(value) {
        PlaneAdmission.applyToForm(this, value)
    }

    /**
     * @summary Delegate ACP registry gallery loading to the form controller.
     * @param {Object} [options={}] Load options (`{refresh}`)
     * @returns {Promise<Object>}
     */
    loadGallery(options={}) {
        return this.controller?.loadGallery(options) ?? Promise.resolve({agents: [], state: 'unavailable'})
    }

    /**
     * @summary Delegate commit-identity declaration to the form controller.
     * @param {Object} [data={}] `{gitEmail, gitName}` payload
     * @returns {Promise<void>}
     */
    onDeclareGitIdentity(data={}) {
        return this.controller?.onDeclareGitIdentity(data) ?? Promise.resolve()
    }

    /**
     * @summary Delegate forge chip selection to the form controller.
     * @param {Object} data Button click event payload
     */
    onForgeChipClick(data) {
        this.controller?.onForgeChipClick(data)
    }

    /**
     * @summary Delegate gallery agent selection ("Give it a seat") to the form controller.
     * @param {Object} data Gallery choice payload (`{agent}`)
     */
    onGalleryAgentChosen(data) {
        this.controller?.onGalleryAgentChosen(data)
    }

    /**
     * @summary Delegate gallery skip ("Built-in harnesses") to the form controller.
     */
    onGallerySkipped() {
        this.controller?.onGallerySkipped()
    }

    /**
     * @summary Delegate memory candidate row selection to the form controller.
     * @param {Object} data List item click payload
     */
    onMemoryCandidateClick(data) {
        this.controller?.onMemoryCandidateClick(data)
    }

    /**
     * @summary Delegate memory discovery retry to the form controller.
     */
    onMemoryRetryClick() {
        this.controller?.onMemoryRetryClick()
    }

    /**
     * @summary Delegate switching back to the ACP gallery step to the form controller.
     */
    onOpenGalleryClick() {
        this.controller?.onOpenGalleryClick()
    }

    /**
     * @summary Delegate harness product chip selection to the form controller.
     * @param {Object} data Button click event payload
     */
    onProductChipClick(data) {
        this.controller?.onProductChipClick(data)
    }

    /**
     * @summary Delegate harness run-mode chip selection to the form controller.
     * @param {Object} data Button click event payload
     */
    onRunsAsChipClick(data) {
        this.controller?.onRunsAsChipClick(data)
    }

    /**
     * @summary Delegate form submission round-trip to the form controller.
     * @returns {Promise<void>}
     */
    onSubmitClick() {
        return this.controller?.onSubmitClick() ?? Promise.resolve()
    }

    /**
     * @summary Delegate username change memory preselection to the form controller.
     * @param {Object} data Field change event payload
     */
    onUsernameChange(data) {
        this.controller?.onUsernameChange(data)
    }

    /**
     * @summary Delegate commit-identity read to the form controller.
     * @returns {Promise<Object|null>}
     */
    readGitIdentity() {
        return this.controller?.readGitIdentity() ?? Promise.resolve(null)
    }

    /**
     * @summary Delegate existing-memory candidate discovery to the form controller.
     * @returns {Promise<void>}
     */
    readMemory() {
        return this.controller?.readMemory() ?? Promise.resolve()
    }

    /**
     * @summary Delegate `/fleet/probe` plane admission read to the form controller.
     * @returns {Promise<Object|null>}
     */
    readPlaneAdmission() {
        return this.controller?.readPlaneAdmission() ?? Promise.resolve(null)
    }

    /**
     * @summary Default operator-facing line per flow state, used when an outcome carries no reason.
     * @param {String} state Flow state key
     * @returns {String}
     */
    statusLineFor(state) {
        return {
            validating          : 'Checking the definition…',
            submitting          : 'Adding the agent…',
            'readback-confirmed': 'Agent added.'
        }[state] ?? ''
    }

    /**
     * @summary Delegate chosen-ACP banner rendering to the form controller.
     */
    syncAcpChoice() {
        this.controller?.syncAcpChoice()
    }

    /**
     * @summary Mark the selected forge chip, show the instance field only for GitLab, and let the
     * token and repository hints follow the forge.
     */
    syncForge() {
        let me     = this,
            gitlab = me.forge === 'gitlab',
            host   = me.getReference('field-forge-host'),
            repo   = me.getReference('field-repo'),
            token  = me.getReference('field-credential');

        me.getReference('forge-row')?.items.forEach(chip => {
            chip[chip.forge === me.forge ? 'addCls' : 'removeCls']('is-selected')
        });

        if (host) host.hidden = !gitlab;
        if (token) token.placeholderText = gitlab ? 'glpat-…' : 'github_pat_…';

        if (repo) {
            repo.placeholderText = gitlab ? 'group/project' : 'owner/repo';

            if (gitlab && repo.value === AddAgentFlow.DEFAULT_REPO_SLUG) {
                repo.value = ''
            } else if (!gitlab && !repo.value) {
                repo.value = AddAgentFlow.DEFAULT_REPO_SLUG
            }
        }
    }

    /**
     * @summary Mark the selected product chip, and show the App / Command line row with its
     * selected run mode only while the product ships both.
     */
    syncHarnessChips() {
        let me      = this,
            choice  = HarnessChoice.choiceOf(me.harnessType),
            product = HarnessChoice.products().find(item => item.product === choice?.product),
            runsAs  = me.getReference('runs-as-row');

        me.getReference('product-row')?.items.forEach(chip => {
            chip[chip.product === choice?.product ? 'addCls' : 'removeCls']('is-selected')
        });

        if (runsAs) {
            runsAs.hidden = !product?.runsAs.length;

            runsAs.items.forEach(chip => {
                chip[chip.runsAs === choice?.runsAs ? 'addCls' : 'removeCls']('is-selected')
            })
        }
    }

    /**
     * @summary Delegate gallery/form step visibility toggling to the form controller.
     */
    syncStep() {
        this.controller?.syncStep()
    }

    /**
     * @summary Render the current bound Agent OS destination without offering a target selector.
     */
    updateDestinationLine() {
        let me     = this,
            record = (me.boundProfileId && me.instanceStore?.get(me.boundProfileId)) || null,
            label  = displayBoundAgentOs({shellCustody: me.shellCustody, shellPlaneBase: me.shellPlaneBase, record}) ?? 'no instance';

        me.getReference('destination-line')?.set({text: `Agent OS: ${label}`})
    }
}

export default Neo.setupClass(AddAgentForm);
