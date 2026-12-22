import ComponentController   from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import AddAgentFlow          from '../../../util/AddAgentFlow.mjs';
import ConfigIntentRoundTrip from '../../../util/ConfigIntentRoundTrip.mjs';
import SeatModel             from '../../../util/SeatModel.mjs';

/**
 * @summary The inspector controller's Seat-group layer: what the group shows, taken from the joined definition and the
 * roster record, and its two round-trips, one for a declared setting and one for the memory consent. Each request is
 * bound to the seat the group showed when it started, so an answer for another one paints nothing. The subclass joins
 * the records, wires the group's events, and retires open requests when its Store changes or its view goes.
 * @class AgentOS.view.fleet.detail.SeatSettingsController
 * @extends Neo.controller.Component
 */
class SeatSettingsController extends ComponentController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.detail.SeatSettingsController'
         * @protected
         */
        className: 'AgentOS.view.fleet.detail.SeatSettingsController'
    }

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
                compactWindow  : definition.compactWindow ?? null,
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
     * @summary Declare one of the shown seat's settings through the shared runner, with the group as its own owner
     * token, so a configuration change and a declaration on the same seat never silence each other. The accepted
     * readback lands on the definition, and the group re-seats from it.
     * @param {Object}             data
     * @param {String}             data.field One of {@link AgentOS.util.SeatModel#fields}
     * @param {String|Number|null} data.value `null` hands the field back to the harness
     * @returns {Promise<void>}
     */
    onDeclareSeatModel({field, value} = {}) {
        const
            me      = this,
            row     = me.getReference('seat-model'),
            binding = me.seatBinding();

        if (!binding || !Object.hasOwn(SeatModel.fields, field)) {
            return Promise.resolve()
        }

        const request = ++me.seatRequest;

        // the write lands on its Store whatever is shown by then; only its feedback is bound to the group
        return ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            intent       : {id: binding.id, [field]: value},
            owner        : row,
            store        : binding.store,
            setSaveStatus: (id, state, reason, detail) => {
                if (request !== me.seatRequest || me.isDestroyed || row.isDestroyed || !me.holdsSeatBinding(binding)) {
                    return
                }

                state === 'accepted'
                    ? row.set({editing: null, status: field === 'compactWindow' ? me.landContextWindow(value, detail?.pending) : {state: 'idle', reason: ''}})
                    : row.status = {state, reason: state === 'pending' ? '' : reason}
            }
        })
    }

    /**
     * @summary What a saved context window means for the shown seat. The Fleet writes the seat's settings before it
     * answers, so the roster's older read of them is brought along until its next poll; with a `pending` reason they
     * did not take the size, and the row keeps showing both.
     * @param {Number|null} value     The declared size, `null` for one handed back
     * @param {String}      [pending] Why the seat's settings did not take it, in the Fleet's words
     * @returns {{state: String, reason: String}} The group's status
     */
    landContextWindow(value, pending) {
        const me = this, {record} = me.component;

        if (pending) {
            return {state: 'saved', reason: `Saved, but ${pending}. The next start tries again.`}
        }

        if (record?.harnessSettings) {
            const {harnessSettings} = record;

            record.set({harnessSettings: {...harnessSettings, compactWindow: value ?? harnessSettings.compactWindowDefault ?? null}});
            me.applySeatModel()
        }

        return {state: 'saved', reason: 'Saved. The next session uses it.'}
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
}

export default Neo.setupClass(SeatSettingsController);
