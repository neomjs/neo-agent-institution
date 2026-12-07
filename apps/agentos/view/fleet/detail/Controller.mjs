import ComponentController   from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import AddAgentFlow          from '../../../util/AddAgentFlow.mjs';
import ConfigIntentRoundTrip from '../../../util/ConfigIntentRoundTrip.mjs';
import PublishSwitch         from '../../../util/PublishSwitch.mjs';
import SeatCredential        from '../../../util/SeatCredential.mjs';
import SeatGitIdentity       from '../../../util/SeatGitIdentity.mjs';
import SeatModel             from '../../../util/SeatModel.mjs';
import SourceHealth          from '../../../util/SourceHealth.mjs';

const FAMILY_ACCEPTED  = new Set(['accepted', 'already-accepted', 'idempotent']),
      FAMILY_RETRYABLE = new Set(['ambiguous', 'pending', 'reconcile-required', 'unavailable']);

/**
 * @class AgentOS.view.fleet.detail.Controller
 * @extends Neo.controller.Component
 * @summary Owns the inspector's configuration and freshness lifecycle. The component renders
 * shared records; ConfigIntentRoundTrip retains cross-surface canonical write arbitration. The
 * commit-identity row is read once per shown seat, and its declaration rides the same runner.
 */
class Controller extends ComponentController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.detail.Controller'
         * @protected
         */
        className: 'AgentOS.view.fleet.detail.Controller'
    }

    /**
     * The seat whose commit identity the row shows.
     * @member {String|null} identityAgentId=null
     * @protected
     */
    identityAgentId = null
    /**
     * The latest identity request, a read or a declaration. Only its answer may paint the row, so an
     * older reply, of the same seat or of a seat shown again since (A → B → A), paints nothing.
     * @member {Number} identityRequest=0
     * @protected
     */
    identityRequest = 0
    /**
     * The latest Memory-row request, a candidate read or a consent: only its answer may paint the row.
     * @member {Number} memoryRequest=0
     * @protected
     */
    memoryRequest = 0
    /**
     * The latest Seat-group request, a catalog read or a declaration: only its answer may paint the group.
     * @member {Number} seatRequest=0
     * @protected
     */
    seatRequest = 0
    /**
     * The bound seat, Store and bridge currently represented by the admitted family panel.
     * @member {Object|null} familyBinding=null
     * @protected
     */
    familyBinding = null
    /**
     * Only the latest request for this binding can paint the family panel.
     * @member {Number} familyRequest=0
     * @protected
     */
    familyRequest = 0
    /**
     * One immutable intent retained so the current panel can retry it after an uncertain reply.
     * @member {Object|null} pendingFamilyAct=null
     * @protected
     */
    pendingFamilyAct = null
    /**
     * Exact model options read under the current selection and bridge.
     * @member {Object|null} familyModelOffer=null
     * @protected
     */
    familyModelOffer = null
    /**
     * The latest Publishing-switch read request fence.
     * @member {Number} publishSwitchRequest=0
     * @protected
     */
    publishSwitchRequest = 0

    /**
     * @summary Wire the completed inspector's config card, identity row and shared Store, then
     * start its existing freshness cadence. The component may have received its Store during
     * construction.
     */
    onComponentConstructed() {
        const
            me   = this,
            card = me.getReference('config-pane');

        card.on({configIntent: me.onConfigIntent, scope: me});
        me.getReference('seat-runtime').on({
            lifecycleIntent   : me.onRuntimeLifecycleIntent,
            replaceTokenIntent: me.onRuntimeReplaceTokenIntent,
            scope             : me
        });
        me.getReference('seat-credential')?.on({
            seatCredentialReplaced: me.onSeatCredentialReplaced,
            scope                 : me
        });
        me.getReference('seat-rename-section')?.on({
            requestSeatRenameApply: me.onRequestSeatRenameApply,
            requestSeatRenamePlan : me.onRequestSeatRenamePlan,
            scope                 : me
        });
        me.getReference('publish-switches')?.on({
            readPublishSwitches: me.readPublishSwitches,
            setPublishSwitch   : me.onSetPublishSwitch,
            scope              : me
        });
        me.getReference('identity-row').on({declareGitIdentity: me.onDeclareGitIdentity, readGitIdentity: me.readGitIdentity, scope: me});
        me.getReference('seat-model').on({declareSeatModel: me.onDeclareSeatModel, readSeatCatalog: me.readSeatCatalog, scope: me});
        me.getReference('seat-memory').on({declareSeatMemory: me.onDeclareSeatMemory, readSeatMemory: me.readSeatMemory, scope: me});
        me.getReference('seat-family').on(me.getSeatFamilyListeners());
        // a roster refresh re-seats the same definition: only another seat is read again
        me.observeConfig(card, 'record', (value, oldValue) => {
            value?.id !== oldValue?.id && me.readGitIdentity()
        });
        // Returning to the same seat or harness must not revive its earlier pending memory read.
        me.observeConfig(me.getReference('seat-model'), 'seat', (value, oldValue) => {
            if (value?.id !== oldValue?.id || value?.harnessType !== oldValue?.harnessType) {
                me.memoryRequest++;
                me.getReference('seat-memory').set({closed: false, discovery: null, editing: false, status: {state: 'idle', reason: ''}})
            }
        });
        me.onDefinitionsStoreChange(me.component.agentDefinitions, null);
        // a seat the card showed before this subscription existed is read once here
        (card.record?.id ?? null) !== me.identityAgentId && me.readGitIdentity();
        me.component.record && me.readPublishSwitches({peer: PublishSwitch.peerIdOf(me.component.record)});
        me.startFreshnessAging()
    }

    /**
     * @summary Detach intent and Store subscriptions before the inspector's children leave.
     * The inherited lifecycle cancels this controller's pending freshness timeout.
     * @param {...*} args
     */
    destroy(...args) {
        const me = this;

        me.component.agentDefinitions?.un(me.getDefinitionsStoreListeners());
        me.getReference('config-pane')?.un({configIntent: me.onConfigIntent, scope: me});
        me.getReference('seat-rename-section')?.un({
            requestSeatRenameApply: me.onRequestSeatRenameApply,
            requestSeatRenamePlan : me.onRequestSeatRenamePlan,
            scope                 : me
        });
        me.getReference('publish-switches')?.un({
            readPublishSwitches: me.readPublishSwitches,
            setPublishSwitch   : me.onSetPublishSwitch,
            scope              : me
        });
        me.getReference('seat-runtime')?.un({
            lifecycleIntent   : me.onRuntimeLifecycleIntent,
            replaceTokenIntent: me.onRuntimeReplaceTokenIntent,
            scope             : me
        });
        me.getReference('seat-credential')?.un({
            seatCredentialReplaced: me.onSeatCredentialReplaced,
            scope                 : me
        });
        me.getReference('identity-row')?.un({declareGitIdentity: me.onDeclareGitIdentity, readGitIdentity: me.readGitIdentity, scope: me});
        me.getReference('seat-model')?.un({declareSeatModel: me.onDeclareSeatModel, readSeatCatalog: me.readSeatCatalog, scope: me});
        me.getReference('seat-memory')?.un({declareSeatMemory: me.onDeclareSeatMemory, readSeatMemory: me.readSeatMemory, scope: me});
        me.getReference('seat-family')?.un(me.getSeatFamilyListeners());
        me.familyRequest++;
        me.pendingFamilyAct = null;
        // a reply still on its way finds no request of its own
        me.identityRequest++;
        me.memoryRequest++;
        me.seatRequest++;
        me.publishSwitchRequest++;
        super.destroy(...args)
    }

    /** @summary Relays a matching selected-seat intent without replacing its displayed target. */
    onRuntimeLifecycleIntent({action='restart', agentId, expectedRuntimeGeneration, expectedStartedAt, approvals}) {
        const record = this.component.record;
        if (!agentId || agentId !== record?.agentId) return;
        if (action === 'setupNativeWake' && expectedStartedAt !== record.nativeWakeSetup?.expectedStartedAt) return;
        if (!['restart', 'setupNativeWake', 'approveCodexHooks'].includes(action)) return;
        this.component.fire('lifecycleIntent', {action, agentId, expectedRuntimeGeneration, expectedStartedAt, approvals});
    }

    /**
     * @summary Switches to the Configuration tab and starts `"Replace token"` for the selected stopped seat.
     * @param {Object} [data] `{agentId}`
     * @returns {Promise<Object|null>|null}
     */
    onRuntimeReplaceTokenIntent({agentId} = {}) {
        const record = this.component.record;

        if (!agentId || agentId !== record?.agentId) {
            return null
        }

        this.getReference('detail-tabs').activeIndex = 1;
        return this.getReference('seat-credential')?.onReplaceClick() ?? null
    }

    /**
     * @summary Retire pre-replacement credential observations on the selected `FleetAgent` record,
     * repaint `AgentDetail`, and notify any cockpit owner once a stopped seat's token is replaced.
     * @param {Object} data `{agentId, receipt, replacedAt, scope}`
     */
    onSeatCredentialReplaced(data = {}) {
        const
            {agentId, replacedAt} = data,
            record                = this.component.record;

        if (record && (!agentId || record.agentId === agentId)) {
            SeatCredential.retireReplacedObservations(record, replacedAt);
            this.component.applyRecord()
        }

        this.component.fire('seatCredentialReplaced', data)
    }

    /**
     * @summary Read the shown seat's commit identity into the row, which says "not yet read" and
     * "Reading…" until the answer lands. No definition shown, no row.
     * @returns {Promise<void>}
     */
    async readGitIdentity() {
        const
            me      = this,
            row     = me.getReference('identity-row'),
            agentId = me.getReference('config-pane').record?.id ?? null,
            request = ++me.identityRequest;

        me.identityAgentId = agentId;
        row.set({hidden: !agentId, identity: null});

        if (agentId) {
            row.status = {state: 'pending', reason: 'Reading…'};

            const identity = await SeatGitIdentity.read(globalThis.AgentOS?.fleet?.registryBridge ?? null, agentId);

            if (request === me.identityRequest && !me.isDestroyed && !row.isDestroyed) {
                row.identity = identity
            }
        }
    }

    /**
     * @summary Declare the shown seat's commit identity through the shared runner, with the row as
     * its own owner token, like the Repositories card: a configuration change and a declaration on
     * the same seat never silence each other. An accepted declaration is read back, so the row shows
     * the Fleet's answer rather than the typed pair.
     * @param {Object} data
     * @param {String} data.gitEmail
     * @param {String} data.gitName
     * @returns {Promise<void>}
     */
    onDeclareGitIdentity(data={}) {
        const
            me      = this,
            row     = me.getReference('identity-row'),
            agentId = me.identityAgentId,
            pair    = SeatGitIdentity.pairOf(data);

        if (!agentId) {
            return Promise.resolve()
        }

        if (!pair) {
            row.status = {state: 'rejected', reason: SeatGitIdentity.PAIR_REQUIRED};
            return Promise.resolve()
        }

        // the declaration is the latest request now: a read still on its way paints nothing
        const request = ++me.identityRequest;

        return ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            intent       : {id: agentId, ...pair},
            owner        : row,
            store        : me.component.agentDefinitions,
            setSaveStatus: (id, state, reason) => {
                if (request !== me.identityRequest || me.isDestroyed || row.isDestroyed) {
                    return
                }

                // pending paints its own word; rejected and superseded keep the runner's reason
                state === 'accepted' ? me.readGitIdentity() : row.status = {state, reason: state === 'pending' ? '' : reason}
            }
        })
    }

    /**
     * @summary Fresh listener descriptors for the shared definitions Store. Observable consumes
     * descriptor keys, so attach and detach each receive their own map.
     * @returns {Object}
     * @private
     */
    getDefinitionsStoreListeners() {
        return {
            load        : this.onDefinitionsStoreMutation,
            mutate      : this.onDefinitionsStoreMutation,
            recordChange: this.onDefinitionRecordChange,
            scope       : this
        }
    }

    /**
     * @summary Move subscriptions between provider-owned Stores and re-seat the rendered join.
     * Neither this controller nor the inspector owns the Store's destruction.
     * @param {Neo.data.Store|null} value
     * @param {Neo.data.Store|null} oldValue
     */
    onDefinitionsStoreChange(value, oldValue) {
        const me = this;

        oldValue?.un(me.getDefinitionsStoreListeners());
        value?.on(me.getDefinitionsStoreListeners());

        // another Store is another binding: the Seat group's catalog and feedback belonged to the last one, even
        // where the new Store holds the same seat on the same harness
        if (oldValue && value !== oldValue) {
            me.memoryRequest++;
            me.seatRequest++;
            me.getReference('seat-model')?.set({catalog: null, editing: null, status: {state: 'idle', reason: ''}});
            me.getReference('seat-memory')?.set({closed: false, discovery: null, editing: false, status: {state: 'idle', reason: ''}})
        }

        me.component.applyConfigRecord()
    }

    /**
     * @summary A reload or membership change may add, replace or remove the displayed definition.
     * The view resolves the same registry-key join against the current shared Store.
     */
    onDefinitionsStoreMutation() {
        this.component.applyConfigRecord()
    }

    /**
     * @summary Refresh a same-identity record after a field readback; reactive record assignment
     * alone cannot observe an in-place change.
     * @param {Object} data The Store's recordChange event.
     */
    onDefinitionRecordChange(data) {
        const card = this.getReference('config-pane');

        if (card.record && data.record?.id === card.record.id) {
            card.refresh();
            this.syncSeatConfiguration()
        }
    }

    /** @summary Sync both seat panels from the existing configuration join. */
    syncSeatConfiguration() {
        this.applySeatModel();
        this.syncSeatFamily()
    }

    /**
     * @summary Seat the Seat group from the joined definition (what is declared, the memory consent included) and the
     * roster record (what the harness's config is set to, and why the Fleet refused its latest start, if it did). No
     * definition, no group.
     */
    applySeatModel() {
        const
            me         = this,
            row        = me.getReference('seat-model'),
            definition = me.getReference('config-pane')?.record ?? null,
            record     = me.component.record;

        if (!row) return;

        row.set({
            configured: record?.harnessSettings ?? null,
            hidden    : !definition,
            refusal   : SeatModel.refusedReason(record?.seatModel ?? null, definition),
            seat      : definition && {
                harnessType    : definition.harnessType,
                id             : definition.id,
                model          : definition.model ?? null,
                reasoningEffort: definition.reasoningEffort ?? null
            }
        });

        me.getReference('seat-memory').seat = definition && {id: definition.id, memoryImport: definition.memoryImport ?? null}
    }

    /**
     * @summary What the Seat group is bound to now: the shown definition's id and harness, and the Store it came from.
     * A catalog read or a declaration answers the group only while its binding still holds.
     * @returns {{id: String, harnessType: String|null, store: Object}|null}
     * @protected
     */
    seatBinding() {
        const seat = this.getReference('seat-model')?.seat;

        return seat?.id ? {id: seat.id, harnessType: seat.harnessType ?? null, store: this.component.agentDefinitions} : null
    }

    /**
     * @param {Object|null} binding A {@link seatBinding} taken when a read or a declaration started
     * @returns {Boolean} Whether the group still shows that seat, on that harness, from that Store
     * @protected
     */
    holdsSeatBinding(binding) {
        const current = this.seatBinding();

        return !!binding && !!current && binding.id === current.id && binding.harnessType === current.harnessType && binding.store === current.store
    }

    /** @summary The family panel emits intents for the selected Detail owner. @protected */
    getSeatFamilyListeners() {
        return {
            readSeatFamily      : this.readSeatFamily,
            readSeatFamilyModels: this.readSeatFamilyModels,
            retrySeatFamily     : this.retrySeatFamily,
            submitSeatFamily    : this.submitSeatFamily,
            scope               : this
        }
    }

    /** @summary Captures the selected definition and its provider and connection identities. @protected */
    readFamilyBinding() {
        let me = this;
        const record = me.getReference('config-pane')?.record;

        return record?.id ? {
            seatId     : record.id,
            incarnation: record.bindingIncarnation ?? null,
            store      : me.component.agentDefinitions,
            profile    : me.component.boundProfileId,
            endpoint   : me.component.shellPlaneBase,
            bridge     : globalThis.AgentOS?.fleet?.registryBridge ?? null
        } : null
    }

    /** @summary Compares the exact local binding without borrowing authority from a model declaration. @protected */
    holdsFamilyBinding(binding) {
        const current = this.readFamilyBinding();

        return !!binding && !!current && Object.keys(binding).every(key => binding[key] === current[key])
    }

    /** @summary Retires a previous selection and reads the new seat only when its binding changes. */
    syncSeatFamily() {
        let me = this;
        const row = me.getReference('seat-family');

        if (!row || me.holdsFamilyBinding(me.familyBinding)) return;

        me.familyBinding = me.readFamilyBinding();
        me.familyRequest++;
        me.pendingFamilyAct = null;
        me.familyModelOffer = null;
        row.resetFamily();
        row.hidden = !me.familyBinding;

        if (me.familyBinding) me.readSeatFamily()
    }

    /**
     * @summary Reads canonical family facts. A superseded response cannot repaint the inspector.
     * @returns {Promise<Object|null>}
     */
    async readSeatFamily() {
        let me = this;
        const {familyBinding: binding} = me,
              row = me.getReference('seat-family');

        if (!row || !me.holdsFamilyBinding(binding) || row.feedback?.busy) return null;

        const request = ++me.familyRequest;
        let detail = null;
        try {
            const query = {seatId: binding.seatId};
            detail = await binding.bridge?.fleetSeatFamilyDetail?.({...query, includeKnownFamilies: true});
            if (detail?.code === 'invalid-family-detail-query') {
                detail = await binding.bridge.fleetSeatFamilyDetail(query)
            }
        } catch {
            // A disconnected or older Fleet is reported by the empty canonical read below.
        }

        if (request !== me.familyRequest || me.isDestroyed || row.isDestroyed || !me.holdsFamilyBinding(binding)) return null;

        const pending = me.pendingFamilyAct?.params,
              previous = row.detail,
              incarnation = pending?.selection.incarnation ?? previous?.incarnation,
              target = pending?.target ?? previous?.target;
        row.detail = detail?.seatId === binding.seatId ? detail : null;
        me.familyModelOffer = null;
        row.set({modelOptions: [], proposedModel: null});
        if (incarnation && row.detail?.incarnation && (incarnation !== row.detail.incarnation ||
            target?.planeId !== row.detail.target?.planeId || target?.dataRoot !== row.detail.target?.dataRoot)) {
            me.pendingFamilyAct = null;
            row.set({correction: null, feedback: {message: 'The seat binding changed. Review the current declaration before submitting.'}});
        }
        return row.detail
    }

    /**
     * @summary Offers exact model IDs from the current seat's supported harness catalog.
     * A catalog option becomes an attestation only through the operator's explicit family act.
     * @returns {Promise<void>}
     */
    async readSeatFamilyModels() {
        let me = this;
        const {familyBinding: binding, familyRequest: request} = me,
              row = me.getReference('seat-family'),
              detail = row?.detail;

        if (!detail?.canConfirm || !detail.selection || !me.holdsFamilyBinding(binding) || me.pendingFamilyAct) return;

        const catalog = await SeatModel.readCatalog(binding.bridge, binding.seatId);
        if (request !== me.familyRequest || me.isDestroyed || row.isDestroyed ||
            row.detail !== detail || !me.holdsFamilyBinding(binding) || me.pendingFamilyAct) return;

        const models = catalog?.state === 'complete' && Array.isArray(catalog.models)
            ? catalog.models.map(entry => entry?.id).filter(id => typeof id === 'string' && id.trim()) : [];
        me.familyModelOffer = {detail, models};
        row.set({modelOptions: models, proposedModel: null, feedback: models.length ? null : {
            message: 'This seat has no available model catalog. You can still confirm without attesting a model.'
        }})
    }

    /**
     * @summary Captures one explicit act against the currently read seat selection.
     * @param {Object} intent Exact family, introduce flag and optional correction target.
     * @returns {Promise<void>}
     */
    async submitSeatFamily({family, newFamily, model = null, reason, targetAdmissionId, unattestedReason} = {}) {
        let me = this;
        const {familyBinding: binding} = me,
              row = me.getReference('seat-family'),
              detail = row?.detail,
              selection = detail?.selection,
              target = detail?.target;

        if (!me.holdsFamilyBinding(binding) || me.pendingFamilyAct || detail?.canConfirm !== true ||
            !selection || !target || selection.incarnation !== detail.incarnation) return;

        const canCorrect = !targetAdmissionId || detail.declarationHistory?.some(entry =>
            entry.admissionId === targetAdmissionId && entry.canCorrect === true);
        const correctionReason = typeof reason === 'string' ? reason.trim() : '',
              modelReason = typeof unattestedReason === 'string' ? unattestedReason.trim() : '',
              validModel = model === null ? !!modelReason
                  : me.familyModelOffer?.detail === detail && me.familyModelOffer.models.includes(model);
        if (!canCorrect || !validModel || typeof family !== 'string' || !family.trim() ||
            (targetAdmissionId && !correctionReason)) {
            row.feedback = {message: 'Enter the exact family name and the requested reasons before submitting.'};
            return
        }

        me.pendingFamilyAct = {
            binding,
            method: targetAdmissionId ? 'correctSeatFamily' : 'confirmSeatFamily',
            params: Object.freeze({
                family, newFamily: newFamily === true, model, unattestedReason: model === null ? modelReason : null,
                seatId: binding.seatId, target: Object.freeze({...target}), selection: Object.freeze({...selection}),
                retryToken: globalThis.crypto.randomUUID(),
                ...(targetAdmissionId ? {targetAdmissionId, reason: correctionReason} : {})
            })
        };
        await me.retrySeatFamily()
    }

    /**
     * @summary Sends or retries the same intent and refreshes the projection through the bound Fleet bridge.
     * @returns {Promise<void>}
     */
    async retrySeatFamily() {
        let me = this;
        const act = me.pendingFamilyAct,
              row = me.getReference('seat-family');

        if (!act || !row || row.feedback?.busy || !me.holdsFamilyBinding(act.binding)) return;

        const request = ++me.familyRequest;
        row.feedback = {busy: true, message: 'Submitting the family declaration…'};

        let result;
        try {
            result = await act.binding.bridge?.[act.method]?.(act.params)
        } catch {
            // A lost reply leaves the exact same act available for retry.
        }

        if (request !== me.familyRequest || me.isDestroyed || row.isDestroyed || !me.holdsFamilyBinding(act.binding)) return;

        const status = result?.seatId === act.params.seatId ? result.status : 'unavailable';
        if (!status || FAMILY_RETRYABLE.has(status)) {
            row.feedback = {
                retryable: true,
                message  : status === 'pending' ? 'Fleet has the request. Retry the same request to check its outcome.'
                    : 'Fleet could not confirm the outcome. Retry the same request before starting another.'
            };
            return
        }

        me.pendingFamilyAct = null;
        if (FAMILY_ACCEPTED.has(status) && result.receipt) {
            row.set({correction: null, editing: false, feedback: {message: 'Fleet admitted the declaration.'}})
        } else if (status === 'conflict') {
            row.set({correction: null, editing: false, feedback: {message: 'The seat changed. Check its current declaration before trying again.'}})
        } else {
            const credential = ['fleet-credential-refused', 'no-principal', 'other-operator', 'unowned',
                'seat-credential-refused', 'correction-principal-mismatch'].includes(result.code);
            row.feedback = {message: credential
                ? 'Fleet refused this action for the current operator. Check who operates this seat.'
                : 'Fleet refused the declaration. Check the family name and selected declaration, then try again.'}
        }
        await me.readSeatFamily()
    }

    /**
     * @summary Read what the shown seat's harness offers into the Seat group, for its Change.
     * @returns {Promise<void>}
     */
    async readSeatCatalog() {
        const
            me      = this,
            row     = me.getReference('seat-model'),
            binding = me.seatBinding(),
            request = ++me.seatRequest;

        if (!binding) return;

        const catalog = await SeatModel.readCatalog(globalThis.AgentOS?.fleet?.registryBridge ?? null, binding.id);

        if (request === me.seatRequest && !me.isDestroyed && !row.isDestroyed && me.holdsSeatBinding(binding)) {
            row.catalog = catalog
        }
    }

    /**
     * @summary Declare the shown seat's model or effort through the shared runner, with the group as its own owner
     * token, so a configuration change and a declaration on the same seat never silence each other. The accepted
     * readback lands on the definition, and the group re-seats from it.
     * @param {Object}      data
     * @param {String}      data.field `model` or `reasoningEffort`
     * @param {String|null} data.value `null` hands the field back to the harness
     * @returns {Promise<void>}
     */
    onDeclareSeatModel({field, value} = {}) {
        const
            me      = this,
            row     = me.getReference('seat-model'),
            binding = me.seatBinding();

        if (!binding || (field !== 'model' && field !== 'reasoningEffort')) {
            return Promise.resolve()
        }

        const request = ++me.seatRequest;

        // the write lands on its Store whatever is shown by then; only its feedback is bound to the group
        return ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            intent       : {id: binding.id, [field]: value},
            owner        : row,
            store        : binding.store,
            setSaveStatus: (id, state, reason) => {
                if (request !== me.seatRequest || me.isDestroyed || row.isDestroyed || !me.holdsSeatBinding(binding)) {
                    return
                }

                state === 'accepted'
                    ? row.set({editing: null, status: {state: 'idle', reason: ''}})
                    : row.status = {state, reason: state === 'pending' ? '' : reason}
            }
        })
    }

    /**
     * @summary Ask the Fleet for the shown seat's scoped memory candidates; only its current binding may paint the row.
     * @returns {Promise<void>}
     */
    async readSeatMemory() {
        const
            me      = this,
            row     = me.getReference('seat-memory'),
            binding = me.seatBinding(),
            request = ++me.memoryRequest;

        if (!binding) return;

        row.discovery = {state: 'reading'};

        const discovery = await AddAgentFlow.readMemoryCandidates({id: binding.id});

        if (request === me.memoryRequest && !me.isDestroyed && !row.isDestroyed && me.holdsSeatBinding(binding)) {
            row.discovery = discovery
        }
    }

    /**
     * @summary Record the shown seat's memory consent through the shared runner, with the row as its own owner token.
     * The accepted readback lands on the definition, and the row re-seats from it. Every refusal stays on the row in the
     * Fleet's words. Only the Fleet's code for a closed choice ({@link AgentOS.util.AddAgentFlow#MEMORY_IMPORT_CLOSED},
     * a seat that runs or already holds its memory) withdraws the offer. Any other refusal, and an unreachable or
     * invalid answer, leaves the choice open to correct and try again. Nothing reaches the definition but readback.
     * @param {Object} data
     * @param {String} data.memoryImport A candidate's `source`, or `'none'`
     * @returns {Promise<void>}
     */
    onDeclareSeatMemory({memoryImport} = {}) {
        const
            me      = this,
            row     = me.getReference('seat-memory'),
            binding = me.seatBinding();

        if (!binding || !memoryImport) {
            return Promise.resolve()
        }

        const request = ++me.memoryRequest;

        return ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            intent       : {id: binding.id, memoryImport},
            owner        : row,
            store        : binding.store,
            setSaveStatus: (id, state, reason, detail) => {
                if (request !== me.memoryRequest || me.isDestroyed || row.isDestroyed || !me.holdsSeatBinding(binding)) {
                    return
                }

                if (state === 'accepted') {
                    row.set({discovery: null, editing: false, status: {state: 'idle', reason: ''}})
                } else if (detail?.code === AddAgentFlow.MEMORY_IMPORT_CLOSED) {
                    row.set({closed: true, discovery: null, editing: false, status: {state, reason}})
                } else {
                    row.status = {state, reason: state === 'pending' ? '' : reason}
                }
            }
        })
    }

    /**
     * @summary Submit the config card's intent to the shared round-trip owner. A late response
     * can still update its surviving provider Store, but cannot paint a dead or rebound inspector.
     * The card itself keeps statuses scoped to its currently displayed agent.
     * @param {Object} intent `{id, harnessType?, mcpServers?, mcpTarget?}` plus the event envelope.
     * @returns {Promise<void>}
     */
    onConfigIntent(intent={}) {
        const
            me          = this,
            {component} = me,
            store       = component.agentDefinitions;

        return ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            intent,
            owner        : me,
            store,
            setSaveStatus: (agentId, state, reason) => {
                if (!me.isDestroyed && !component.isDestroying && !component.isDestroyed &&
                    store === component.agentDefinitions) {
                    me.getReference('config-pane').setSaveStatus(agentId, state, reason)
                }
            }
        })
    }

    /**
     * @summary Synchronizes the `Change id…` button, inline `SeatRenameContainer`, `SeatCredentialContainer`,
     * and `PublishSwitchContainer` when `record` changes.
     * @param {Object|null} record
     */
    syncSeatRename(record) {
        const
            me              = this,
            section         = me.getReference('seat-rename-section'),
            credential      = me.getReference('seat-credential'),
            button          = me.getReference('change-seat-id-button'),
            publishSwitches = me.getReference('publish-switches');

        credential?.updateRecord(record, me.component.now);

        if (publishSwitches) {
            const prevPeer = publishSwitches.peerId;
            publishSwitches.record = record;
            const nextPeer = publishSwitches.peerId;

            if (nextPeer && nextPeer !== prevPeer) {
                me.readPublishSwitches({peer: nextPeer})
            }
        }

        if (!record) {
            section?.reset();
            return
        }

        const
            display   = SourceHealth.resolveFleetDisplayState(record),
            agentId   = record.agentId ?? '',
            canRename = (display.reason === 'stopped' || (record.state === 'off' && display.state !== 'ok' && display.state !== 'idle')) && !record.pendingAction;

        if (button) {
            const stopReason = 'stop the seat to change its id';
            button.disabled = !canRename;
            if (canRename) {
                delete button.vdom.title;
                delete button.vdom['aria-label']
            } else {
                button.vdom.title        = stopReason;
                button.vdom['aria-label'] = `Change id… (${stopReason})`
            }
            button.update()
        }

        section?.updateSeat({agentId, canRename})
    }

    /**
     * @summary Resolves the shell-plane addon (or an injected test seam on the component).
     * @returns {Object|null}
     * @protected
     */
    resolveShellPlane() {
        return this.component.shellPlane ?? Neo.main?.addon?.ShellPlane ?? null
    }

    /**
     * @summary Requests a dry-run seat-rename plan from the shell broker and paints the section.
     * @param {Object} data `{id, to}`
     * @returns {Promise<Object>}
     */
    async onRequestSeatRenamePlan({id, to} = {}) {
        const
            me      = this,
            section = me.getReference('seat-rename-section'),
            shell   = me.resolveShellPlane();

        let result;
        try {
            result = shell?.seatRenamePlan
                ? await shell.seatRenamePlan({id, to})
                : {state: 'refused', code: 'no-shell', reason: 'no-shell'}
        } catch (error) {
            result = {state: 'refused', code: 'plan-failed', stage: 'plan', reason: error?.message || String(error)}
        }

        if (!me.isDestroyed && !me.component.isDestroying && !me.component.isDestroyed) {
            section?.applyPlanResult(result)
        }

        return result
    }

    /**
     * @summary Applies a fingerprinted seat rename through the shell broker, updates the shared
     * definitions Store, and fires `seatRenamed` so the cockpit re-seats selection onto `to`.
     * @param {Object} data `{id, to, fingerprint}`
     * @returns {Promise<Object>}
     */
    async onRequestSeatRenameApply({id, to, fingerprint} = {}) {
        const
            me          = this,
            {component} = me,
            section     = me.getReference('seat-rename-section'),
            shell       = me.resolveShellPlane();

        let result;
        try {
            result = shell?.seatRenameApply
                ? await shell.seatRenameApply({id, to, fingerprint})
                : {state: 'refused', code: 'no-shell', reason: 'no-shell'}
        } catch (error) {
            result = {state: 'refused', code: 'apply-failed', stage: 'apply', reason: error?.message || String(error)}
        }

        if (me.isDestroyed || component.isDestroying || component.isDestroyed) {
            return result
        }

        section?.applyRenameResult(result);

        if (result?.state === 'renamed') {
            const
                store    = component.agentDefinitions,
                previous = store?.get(id) ?? null;

            if (store) {
                previous && store.remove(previous);
                if (result.agent) {
                    store.add(result.agent)
                }
            }

            component.fire('seatRenamed', {
                agent: result.agent ?? null,
                from : id,
                result,
                to
            })
        }

        return result
    }

    /**
     * @summary Read the shown seat's per-channel Publishing gate switches from the Fleet bridge and admit
     * the authoritative answer into `PublishSwitchContainer`.
     * @param {Object} [data] `{peer?}`
     * @returns {Promise<Object|null>}
     */
    async readPublishSwitches({peer} = {}) {
        const
            me         = this,
            section    = me.getReference('publish-switches'),
            targetPeer = peer || section?.peerId || PublishSwitch.peerIdOf(me.component.record);

        if (!section || !targetPeer) {
            return null
        }

        const
            request = ++me.publishSwitchRequest,
            answer  = await PublishSwitch.read(globalThis.AgentOS?.fleet?.registryBridge ?? null, targetPeer);

        if (request === me.publishSwitchRequest && !me.isDestroyed && !section.isDestroyed && section.peerId === targetPeer) {
            section.applyFleetSwitches(answer)
        }

        return answer
    }

    /**
     * @summary Apply an operator-authenticated `setPublishSwitch` transition (one-click downgrade or
     * confirmed promote with `expectedFrom` and `reason`) and re-read the seat's switches.
     * @param {Object} data `{peer, channel, to, expectedFrom, reason}`
     * @returns {Promise<Object>}
     */
    async onSetPublishSwitch({peer, channel, to, expectedFrom, reason} = {}) {
        const
            me         = this,
            section    = me.getReference('publish-switches'),
            targetPeer = peer || section?.peerId || PublishSwitch.peerIdOf(me.component.record);

        if (!section || !targetPeer || !channel) {
            return {ok: false, reason: 'invalid-switch-request'}
        }

        section.applyChannelOutcome(channel, {state: 'pending'});

        const outcome = await PublishSwitch.write(globalThis.AgentOS?.fleet?.registryBridge ?? null, {
            peer: targetPeer,
            channel,
            to,
            expectedFrom,
            reason
        });

        if (me.isDestroyed || section.isDestroyed || section.peerId !== targetPeer) {
            return outcome
        }

        if (outcome.ok) {
            section.applyChannelOutcome(channel, {state: 'ok', switch: outcome.switch});
            await me.readPublishSwitches({peer: targetPeer})
        } else {
            section.applyChannelOutcome(channel, {state: 'refused', reason: outcome.reason || 'refused'});
            if (outcome.reason === 'switch-moved') {
                await me.readPublishSwitches({peer: targetPeer})
            }
        }

        return outcome
    }

    /**
     * @summary Re-age the inspector without requiring a new roster row. Preserve its cadence and
     * injected-clock behavior: an empty inspector skips rendering and keeps the loop alive.
     * @returns {Promise<void>} This wait's completion, including normal destruction cancellation.
     */
    startFreshnessAging() {
        const
            me          = this,
            {component} = me;

        return me.timeout(component.freshnessRefreshMs).then(() => {
            if (!me.isDestroyed && !component.isDestroying && !component.isDestroyed) {
                component.record && component.applyPaneFreshness();
                me.startFreshnessAging()
            }
        }).catch(error => {
            if (error !== Neo.isDestroyed) throw error
        })
    }
}

export default Neo.setupClass(Controller);
