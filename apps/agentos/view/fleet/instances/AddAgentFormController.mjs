import AddAgentFlow        from '../../../util/AddAgentFlow.mjs';
import ComponentController from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import HarnessChoice       from '../../../util/HarnessChoice.mjs';
import MemoryCandidateList from './MemoryCandidateList.mjs';
import PlaneAdmission      from '../../../util/PlaneAdmission.mjs';
import SeatGitIdentity     from '../../../util/SeatGitIdentity.mjs';

/**
 * @summary Owns the async bridge workflows, event handlers, existing-memory discovery, and
 * lifecycle coordination for {@link AgentOS.view.fleet.instances.AddAgentForm}.
 *
 * Resolves the injected Fleet Registry bridge, fences `/fleet/probe` and memory-candidate reads,
 * handles forge/harness/memory controls, drives the `validate → probe → submit → credential-clear
 * → gitIdentity` round-trip, and manages `instanceStore` and `git-identity` listener lifetimes.
 *
 * @class AgentOS.view.fleet.instances.AddAgentFormController
 * @extends Neo.controller.Component
 */
class AddAgentFormController extends ComponentController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.instances.AddAgentFormController'
         * @protected
         */
        className: 'AgentOS.view.fleet.instances.AddAgentFormController'
    }

    /**
     * The `instanceStore` instance this controller currently listens to, for idempotent rebind/teardown.
     * @member {Neo.data.Store|null} boundInstanceStore=null
     * @protected
     */
    boundInstanceStore = null
    /**
     * True once the operator clicks a memory candidate row, pausing username-driven preselection.
     * @member {Boolean} memoryChoicePicked=false
     * @protected
     */
    memoryChoicePicked = false
    /**
     * The read that owns the next memory answer while it is in flight, or null. A submission waits for
     * it, so a choice never rests on an answer a newer read is about to replace.
     * @member {Promise|null} memoryRead=null
     * @protected
     */
    memoryRead = null
    /**
     * The latest memory request. Only its answer may land, so a reply to an earlier read paints nothing
     * and consents to nothing.
     * @member {Number} memoryRequest=0
     * @protected
     */
    memoryRequest = 0

    /**
     * @summary Detach `git-identity` and `instanceStore` listeners and retire in-flight requests.
     * The provider retains ownership of `instanceStore`.
     * @param {...*} args Arguments passed to `super.destroy()`
     */
    destroy(...args) {
        let me   = this,
            form = me.component;

        me.getReference('git-identity')?.un({
            declareGitIdentity: me.onDeclareGitIdentity,
            readGitIdentity   : me.readGitIdentity,
            scope             : me
        });
        me.syncInstanceStore(null);
        me.memoryRequest++;
        me.memoryRead = null;

        if (form) {
            form.identityRequest++;
            form.planeRequest++
        }

        super.destroy(...args)
    }

    /**
     * @summary Whether this controller and its owning form are still live (neither destroying nor destroyed).
     * @returns {Boolean}
     * @protected
     */
    isAlive() {
        let me   = this,
            form = me.component;

        return !me.isDestroyed && !me.isDestroying && Boolean(form && !form.isDestroyed && !form.isDestroying)
    }

    /**
     * @summary Seat the first product's harness, drop the token field for shell ingress, bind
     * child/store listeners, and probe the bridge seam so an absent bridge renders `gated` up-front.
     */
    onComponentConstructed() {
        let me          = this,
            form        = me.component,
            bridge      = AddAgentFlow.resolveRegistryBridge(form.bridgeResolver),
            secretField = form.getReference('field-credential');

        form.harnessType ??= HarnessChoice.products()[0]?.defaultType ?? null;
        form.syncHarnessChips();

        if (AddAgentFlow.isShellCredentialIngress(bridge)) {
            // the shell owns credential entry (harness/credentialPrompt.mjs): the field goes, and its
            // help line names the next step
            secretField && form.remove(secretField);
            me.getReference('credential-help')?.set({text: 'On Add, the app asks once for this agent\'s token.'})
        }

        me.syncInstanceStore(form.instanceStore);
        form.planeAdmission && form.applyPlaneAdmission(form.planeAdmission);
        form.syncForge();

        me.getReference('git-identity').on({
            declareGitIdentity: me.onDeclareGitIdentity,
            readGitIdentity   : me.readGitIdentity,
            scope             : me
        });

        if (!bridge?.defineAgent) {
            form.flowStatus = {state: 'gated', reason: AddAgentFlow.FLEET_OFFLINE_REASON}
        }
    }

    /**
     * @summary Declare the added seat's commit identity through `configureAgent`, then read it back:
     * the Fleet's answer, not the typed pair, is what the row shows.
     * @param {Object} [data={}]       Declaration payload
     * @param {String} [data.gitEmail] Commit author email
     * @param {String} [data.gitName]  Commit author name
     * @returns {Promise<void>}
     */
    onDeclareGitIdentity(data={}) {
        let me   = this,
            form = me.component;

        if (!me.isAlive()) {
            return Promise.resolve()
        }

        return SeatGitIdentity.declareForForm(form, AddAgentFlow.resolveRegistryBridge(form.bridgeResolver), data)
    }

    /**
     * @summary A forge chip selects the forge the seat's account lives on.
     * @param {Object} data Button click event payload
     */
    onForgeChipClick(data) {
        this.component.forge = data.component.forge
    }

    /**
     * @summary Refresh the destination after the roster loads, mutates, or changes a record.
     * @protected
     */
    onInstanceStoreChange() {
        this.isAlive() && this.component.updateDestinationLine()
    }

    /**
     * @summary A row is the operator's choice: an agent's memory to continue, or the empty row.
     * @param {Object} data        List item click payload
     * @param {Object} data.record Selected memory candidate record
     */
    onMemoryCandidateClick({record}) {
        this.memoryChoicePicked     = true;
        this.component.memoryChoice = record.source
    }

    /**
     * @summary *Retry* asks the Fleet again after a check that could not answer.
     */
    onMemoryRetryClick() {
        this.readMemory()
    }

    /**
     * @summary Ask the Fleet for existing memory and plane admission each time the form mounts;
     * retire open reads when the form leaves the screen so late answers paint nothing.
     * @param {Boolean} value    New mounted state
     * @param {Boolean} oldValue Previous mounted state
     */
    onMountedChange(value, oldValue) {
        let me   = this,
            form = me.component,
            bridge;

        if (!me.isAlive()) {
            return
        }

        bridge = AddAgentFlow.resolveRegistryBridge(form.bridgeResolver);

        if (value) {
            bridge?.defineAgent && me.readMemory();
            PlaneAdmission.hasProbe(bridge) && me.readPlaneAdmission()
        } else if (oldValue) {
            me.memoryRequest++;
            me.memoryRead = null;
            form.planeRequest++
        }
    }

    /**
     * @summary A product chip selects that product, keeping the current run mode when it has one.
     * @param {Object} data Button click event payload
     */
    onProductChipClick(data) {
        let form = this.component;

        form.harnessType = HarnessChoice.typeFor(data.component.product, HarnessChoice.choiceOf(form.harnessType)?.runsAs) ?? form.harnessType
    }

    /**
     * @summary An App / Command line chip selects the current product's type with that run mode.
     * @param {Object} data Button click event payload
     */
    onRunsAsChipClick(data) {
        let form   = this.component,
            choice = HarnessChoice.choiceOf(form.harnessType);

        if (choice) {
            form.harnessType = HarnessChoice.typeFor(choice.product, data.component.runsAs) ?? form.harnessType
        }
    }

    /**
     * @summary Drive one full flow round-trip: validate → probe → submit → render the terminal
     * outcome, clearing the token field on EVERY live settle path so credentials outlive no attempt.
     * An accepted readback resets the memory choice, fires `agentDefinitionAccepted`, and reads
     * the added seat's commit identity without holding or failing the define. Retires cleanly
     * without touching destroyed references or running follow-on identity work if the form or
     * controller dies while awaiting any step or during acceptance.
     * @returns {Promise<void>}
     */
    async onSubmitClick() {
        let me   = this,
            form = me.component,
            admission, bridge, memory, outcome, payload, shellOwned, validation, values;

        if (!me.isAlive()) {
            return
        }

        // the memory choice rests on the current answer: a fleet that could not be reached is asked
        // again, and a read in flight is awaited, even one a newer read replaces meanwhile
        form.memoryDiscovery.state === 'offline' && !me.memoryRead && me.readMemory();

        while (me.memoryRead) {
            await me.memoryRead;

            if (!me.isAlive()) {
                return
            }
        }

        values = await form.getSubmitValues();

        if (!me.isAlive()) {
            return
        }

        bridge     = AddAgentFlow.resolveRegistryBridge(form.bridgeResolver);
        shellOwned = AddAgentFlow.isShellCredentialIngress(bridge);
        memory     = AddAgentFlow.memoryImportFor({discovery: form.memoryDiscovery, choice: form.memoryChoice});
        payload    = AddAgentFlow.createDefineAgentIntent({
            credential    : values.credential,
            forge         : form.forge,
            forgeHost     : values.forgeHost,
            githubUsername: values.githubUsername,
            harnessType   : form.harnessType,
            memoryImport  : memory.memoryImport
        }, bridge);

        form.flowStatus   = {state: 'validating', reason: ''};
        form.addedAgentId = null;
        form.identityRequest++;
        me.getReference('git-identity')?.set({hidden: true, identity: null});

        try {
            admission = await me.readPlaneAdmission();

            if (!me.isAlive()) {
                return
            }

            if (admission?.state === 'unresolved') {
                form.flowStatus = {state: 'rejected', reason: admission.status, commands: admission.commands};
                return
            }

            validation = AddAgentFlow.validateDefinePayload(payload, {credentialRequired: !shellOwned});

            // an incomplete definition never renders `submitting` — nothing is in flight
            if (!validation.valid || !memory.valid) {
                form.flowStatus = {state: 'rejected', reason: validation.valid ? memory.reason : validation.reason};
                return
            }

            form.flowStatus = {state: 'submitting', reason: ''};

            outcome = await AddAgentFlow.submitDefineAgent({
                admission,
                bridgeResolver: form.bridgeResolver,
                payload       : {...payload, repoSlug: values.repoSlug}
            });

            if (!me.isAlive()) {
                return
            }

            form.flowStatus = {
                state : outcome.state,
                reason: outcome.reason,
                ...(outcome.commands ? {commands: outcome.commands} : {})
            };

            if (outcome.state === 'readback-confirmed') {
                if (!me.isAlive()) {
                    return
                }

                // one agent's memory choice never carries over to the next agent
                me.syncMemoryFrame();
                form.fire('agentDefinitionAccepted', {agent: outcome.definition});

                if (!me.isAlive()) {
                    return
                }

                form.addedAgentId = outcome.definition.id
            }
        } finally {
            me.isAlive() && me.getReference('field-credential')?.reset('')
        }

        // the define stands before the identity is read, so the read never holds or fails it
        if (me.isAlive() && form.addedAgentId) {
            await me.readGitIdentity()
        }
    }

    /**
     * @summary Refresh destination and cached plane admission when the bound target plane changes.
     */
    onTargetChange() {
        let me   = this,
            form = me.component;

        me.isAlive() && PlaneAdmission.onFormTargetChange(form, AddAgentFlow.resolveRegistryBridge(form.bridgeResolver))
    }

    /**
     * @summary Re-evaluate the default memory choice from the typed username until the operator clicks a row.
     * @param {Object} data       Field change event payload
     * @param {String} data.value Current username input value
     */
    onUsernameChange({value}) {
        let me   = this,
            form = me.component;

        if (me.isAlive() && !me.memoryChoicePicked && form.memoryDiscovery.state === 'candidates') {
            form.memoryChoice = AddAgentFlow.preselectedMemory(form.memoryDiscovery, value)
        }
    }

    /**
     * @summary Read the added seat's commit identity, and mount the row only when the operator has
     * something to do: a derived or declared identity asks nothing new.
     * @returns {Promise<Object|null>} The Fleet's answer, or `null` when a newer request owns the row.
     */
    readGitIdentity() {
        let me   = this,
            form = me.component;

        if (!me.isAlive()) {
            return Promise.resolve(null)
        }

        return SeatGitIdentity.readForForm(form, AddAgentFlow.resolveRegistryBridge(form.bridgeResolver))
    }

    /**
     * @summary Ask the Fleet which agents' memory this seat could continue. Only the latest request owns
     * the answer: a reply to an earlier read that lands late paints nothing and consents to nothing. The
     * frame stays as it is while a retry is in flight, and a submission waits for it (`memoryRead`).
     * @returns {Promise<void>} Settles once this request's answer has landed or been superseded.
     */
    readMemory() {
        let me   = this,
            form = me.component,
            request, retry;

        if (!me.isAlive()) {
            return Promise.resolve()
        }

        request        = ++me.memoryRequest;
        retry          = me.getReference('memory-retry');
        retry.disabled = true;

        // an answer that lands as the form is destroyed resumes after trap() could reject it
        return me.memoryRead = me.trap(AddAgentFlow.readMemoryCandidates({bridgeResolver: form.bridgeResolver})).then(discovery => {
            if (request === me.memoryRequest && me.isAlive()) {
                me.memoryRead        = null;
                form.memoryDiscovery = discovery;
                retry.disabled       = false
            }
        }).catch(error => {
            if (error !== Neo.isDestroyed) {
                throw error
            }
        })
    }

    /**
     * @summary Read `/fleet/probe` from the bridge and update `planeAdmission`.
     * @returns {Promise<Object|null>}
     */
    readPlaneAdmission() {
        let me   = this,
            form = me.component;

        if (!me.isAlive()) {
            return Promise.resolve(null)
        }

        return PlaneAdmission.readForForm(form, AddAgentFlow.resolveRegistryBridge(form.bridgeResolver))
    }

    /**
     * @summary Idempotently rebind the injected instance roster and refresh the destination label.
     * @param {Neo.data.Store|null} store Injected instance Store, or null to detach
     */
    syncInstanceStore(store) {
        let me        = this,
            listeners = {
                load        : me.onInstanceStoreChange,
                mutate      : me.onInstanceStoreChange,
                recordChange: me.onInstanceStoreChange,
                scope       : me
            };

        if (me.boundInstanceStore !== store) {
            me.boundInstanceStore?.un(listeners);
            store?.on(listeners);
            me.boundInstanceStore = store || null
        }

        me.isAlive() && me.component.updateDestinationLine()
    }

    /**
     * @summary Mark the operator's memory choice: the chosen row is selected, and Details follows it.
     */
    syncMemoryChoice() {
        let me   = this,
            form = me.component,
            list, record;

        if (!me.isAlive()) {
            return
        }

        list   = me.getReference('memory-list');
        record = form.memoryChoice ? list?.store.get(form.memoryChoice) : null;

        record ? list.selectItem(record) : list?.selectionModel.deselectAll();
        me.syncMemoryDetails()
    }

    /**
     * @summary Details holds the technical facts the rows and the lead leave out
     * ({@link AgentOS.util.AddAgentFlow#memoryDetail}). With none, it hides.
     */
    syncMemoryDetails() {
        let me   = this,
            form = me.component,
            details, text;

        if (!me.isAlive()) {
            return
        }

        details = me.getReference('memory-details');
        text    = AddAgentFlow.memoryDetail({discovery: form.memoryDiscovery, choice: form.memoryChoice});

        me.getReference('memory-note').hidden = !(form.memoryDiscovery.state === 'candidates' && form.memoryChoice && form.memoryChoice !== AddAgentFlow.MEMORY_IMPORT_NONE);
        details.vdom.cn[1].text               = text ?? '';
        details.hidden                        = !text;
        details.update()
    }

    /**
     * @summary Render the memory frame for the Fleet's answer. It stays hidden while the first read runs
     * and when no memory exists. Otherwise it offers the answer's rows (`AddAgentFlow.memoryChoices`): the
     * candidates and the empty row, or, when the check could not answer, its reason with the empty row
     * and *Retry*. A new answer starts a new choice (`AddAgentFlow.preselectedMemory`).
     */
    syncMemoryFrame() {
        let me   = this,
            form = me.component,
            discovery, frame, list, rows, unavailable;

        if (!me.isAlive()) {
            return
        }

        discovery   = form.memoryDiscovery;
        rows        = AddAgentFlow.memoryChoices(discovery);
        frame       = me.getReference('memory-frame');
        unavailable = discovery.state === 'unavailable';
        // built for the first answer with rows, so a form with no memory to offer carries no list
        list        = me.getReference('memory-list') ?? (rows.length > 0 ? frame.insert(2, {
            module   : MemoryCandidateList,
            flex     : 'none',
            listeners: {itemClick: 'onMemoryCandidateClick'},
            reference: 'memory-list'
        }) : null);

        me.memoryChoicePicked = false;
        form.memoryChoice     = null;
        list && (list.store.data = rows);
        form.memoryChoice = AddAgentFlow.preselectedMemory(discovery, me.getReference('field-username')?.value);

        frame.hidden = rows.length === 0;
        frame[unavailable ? 'addCls' : 'removeCls']('is-unavailable');

        me.getReference('memory-lead').text      = AddAgentFlow.memoryLead(discovery);
        me.getReference('memory-actions').hidden = !unavailable;

        me.syncMemoryDetails()
    }
}

export default Neo.setupClass(AddAgentFormController);
