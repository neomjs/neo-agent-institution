import Container    from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import HealthSwatch from './SwatchComponent.mjs';
import SourceHealth from '../../../util/SourceHealth.mjs';

/**
 * Canonical category order for the health summary: the five permanent questions an operator asks of
 * a seat (working · idle · stuck · rate-limited · offline) plus the resting `sleeping` bucket, which
 * renders only while at least one seat is sleeping so awake rosters keep the compact five-swatch bar.
 * Why a seat is offline is its row's detail, never a bucket. One vocabulary shared
 * with {@link HealthSwatch} / {@link StateDot}.
 * @type {String[]}
 */
const HEALTH_ORDER = ['ok', 'idle', 'sleeping', 'wedged', 'limited', 'off'];

/**
 * The display states that carry ATTENTION weight — the ones an operator should act on. Working and
 * idle are nominal, and offline is a fact, not an alarm: most seats run outside Fleet today, so
 * weighting it would keep the header yellow for a healthy fleet (a header that is always yellow
 * trains the operator to ignore it).
 * @type {String[]}
 */
const ATTENTION_STATES = Object.freeze(['wedged', 'limited']);

/**
 * @summary Pure fleet → per-category counts — the scale-to-a-glance tally.
 * Buckets each agent through {@link SourceHealth.resolveFleetDisplayState}, the SAME resolver the
 * AgentCard renders from, so the glance tally and every card can never diverge. Every agent lands in
 * one of the six buckets (`sleeping` renders conditionally when non-zero), so the visible total never
 * undercounts the roster.
 * Pure + serializable; the bar renders its result, so the tally is unit-provable in isolation.
 * @param {Object[]} agents Roster entries carrying `state`, `sleep`, `sources` and
 *     `participationStatus` — FleetAgent records or plain rows.
 * @returns {Object} `{ok, idle, sleeping, wedged, limited, off}`, zero-filled; the counts sum to the
 *     roster length.
 */
export function healthCounts(agents) {
    const list   = Array.isArray(agents) ? agents : [],
          counts = {ok: 0, idle: 0, sleeping: 0, wedged: 0, limited: 0, off: 0};

    list.forEach(agent => {
        const {state} = SourceHealth.resolveFleetDisplayState({
            participationStatus: agent?.participationStatus,
            sleep              : agent?.sleep,
            sources            : agent?.sources,
            state              : agent?.state
        });

        // a runtime state outside the six (one this contract cannot name yet) counts offline:
        // the card still shows its literal word, and the bar never undercounts
        counts[Object.hasOwn(counts, state) ? state : 'off'] += 1
    });

    return counts
}

/**
 * @summary Pure counts → session-bucket attention: `true` when any attention-weighted bucket is
 * non-zero. Offline carries no weight: a seat Fleet does not run is the normal topology, and a
 * managed-stopped or benched seat is a fact, not an alarm. One input to
 * {@link #deriveAttention}; exported separately so the bucket matrix stays unit-provable alone.
 * @param {Object} counts The {@link #healthCounts} result.
 * @returns {Boolean}
 */
export function hasAttention(counts) {
    return ATTENTION_STATES.some(state => (counts?.[state] ?? 0) > 0)
}

/**
 * @summary The single aggregate attention projection — every truth the header dot claims to
 * summarize, folded in one pure derivation:
 * - **session buckets** ({@link #hasAttention}: wedged / rate-limited);
 * - **answered-abnormal sources**: any row source fact whose state is `missing` — a producer
 *   ANSWERED that something is gone. `not-wired` deliberately contributes nothing: it is the
 *   expected-absent state of every un-managed seat, and weighting it would make the header
 *   permanently yellow again — the exact falsified default this ticket retires;
 * - **degraded presence capability** (the roster-level chip's condition — the two surfaces read
 *   one fact, so the chip can never render over a green dot);
 * - **daemon fault** (the spine banner's own fault set, plumbed as a boolean — one authority).
 * @param {Object} options
 * @param {Object} [options.counts] The {@link #healthCounts} result.
 * @param {Object[]} [options.rows=[]] Roster rows carrying `sources` field bags.
 * @param {Boolean} [options.answered=true] Whether the roster has answered at all.
 * @param {Boolean} [options.daemonFault=false] Brain daemon in a fault state.
 * @param {Boolean} [options.presenceDegraded=false] Presence capability envelope degraded.
 * @returns {Boolean}
 */
export function deriveAttention({answered = true, counts, rows = [], daemonFault = false, presenceDegraded = false} = {}) {
    if (hasAttention(counts) || daemonFault || presenceDegraded) {
        return true
    }

    return (Array.isArray(rows) ? rows : []).some(row => {
        const sources = SourceHealth.normalizeFleetSources(row?.sources);

        // missing (a producer answered something is gone) and invalid (a present answer the
        // contract rejected) both carry weight; only genuine absence stays calm
        return SourceHealth.FLEET_SOURCE_KEYS.some(key => sources[key].state === 'missing' || sources[key].state === 'invalid')
    })
}

/**
 * @summary The fleet health-summary bar — the scale-to-a-glance instrument:
 * the counts must read before any single card does. Composes one {@link HealthSwatch} per canonical
 * category (working · idle · stuck · rate-limited · offline) in legend order, each carrying its live
 * count, tallied from the SAME bound roster Store the grid renders from ({@link AgentOS.store.FleetRoster}
 * records — no re-materialized plain-array copy). The Store is the reactive layer: a `load` re-tallies,
 * and a `recordChange` re-tallies when the session `state` moved a resident between buckets. The swatch
 * instances are STABLE across roster changes — counts update in place rather than rebuilding — so a
 * count transition animates smoothly instead of flashing, and the CSS pulse stays gated behind
 * `prefers-reduced-motion` (the count value, not the motion, carries the signal).
 *
 * @class AgentOS.view.fleet.health.Container
 * @extends Neo.container.Base
 */
class HealthBar extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.health.Container'
         * @protected
         */
        className: 'AgentOS.view.fleet.health.Container',
        /**
         * @member {String} ntype='fm-health-bar'
         * @protected
         */
        ntype: 'fm-health-bar',
        /**
         * @member {String[]} baseCls=['fm-health-bar']
         */
        baseCls: ['fm-health-bar'],
        /**
         * Wrap-capable: at a vessel width the swatches fold onto a second line inside the
         * bar instead of clipping the last states — a legend that drops a state says the state
         * does not exist. Wide rows stay one line.
         * @member {Object} layout={ntype:'hbox',align:'center',wrap:'wrap'}
         * @reactive
         */
        layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},
        /**
         * The bound roster Store the counts derive from — the same record seam the grid renders
         * (never a hand-pushed plain-array copy). Counts refresh on `load` and on session-`state`
         * record changes.
         * @member {Neo.data.Store|null} store_=null
         * @reactive
         */
        store_: null,
        /**
         * Whether count transitions animate — carried onto the bar as a class the CSS reads (the
         * animation itself is additionally gated behind `prefers-reduced-motion`, so this is the
         * explicit off-switch and reduced-motion is the implicit one).
         * @member {Boolean} animateCounts_=true
         * @reactive
         */
        animateCounts_: true,
        /**
         * The non-roster attention facts the aggregate dot folds beside the row-derived truth:
         * `{daemonFault: Boolean, presenceDegraded: Boolean}`, plumbed by the owning surface
         * (FleetGrid / the cockpit) from the authorities that already hold them — the bar derives
         * nothing about daemons or capabilities itself, it only summarizes what it is handed.
         * @member {Object|null} attentionInputs_=null
         * @reactive
         */
        attentionInputs_: null,
        /**
         * One stable swatch per canonical category, in legend order — counts update in place.
         * `sleeping` starts hidden and appears only while at least one seat is sleeping.
         * @member {Object[]} items
         */
        items: HEALTH_ORDER.map(state => ({
            module: HealthSwatch,
            flex  : 'none',
            hidden: state === 'sleeping',
            state,
            count : 0
        }))
    }

    /**
     * @summary Seed the counts once constructed (the swatches exist from static config; only their
     * counts are data-derived).
     * @param {...*} args
     */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.updateAnimateCls();
        this.applyCounts()
    }

    /**
     * Triggered after the store config changed — re-seats the reactive wire: the bar re-tallies on
     * the store's `load` and on session-`state` record changes.
     * @param {Neo.data.Store|null} value
     * @param {Neo.data.Store|null} oldValue
     * @protected
     */
    afterSetStore(value, oldValue) {
        let me        = this,
            listeners = me.getStoreListeners();

        oldValue?.un(listeners);
        value   ?.on(listeners);

        me.isConstructed && me.applyCounts()
    }

    /**
     * @param {Boolean} value
     * @param {Boolean} oldValue
     * @protected
     */
    afterSetAnimateCounts(value, oldValue) {
        this.isConstructed && this.updateAnimateCls()
    }

    /**
     * Triggered after the attentionInputs config changed — the non-roster halves of the aggregate
     * verdict moved (daemon fault / presence capability), so the fold re-derives.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetAttentionInputs(value, oldValue) {
        this.isConstructed && this.applyCounts()
    }

    /**
     * @summary The one listener set this bar seats on its bound store — kept in one place so
     * `afterSetStore` re-seating and `destroy` teardown stay symmetric.
     * @returns {Object}
     * @protected
     */
    getStoreListeners() {
        let me = this;

        return {load: me.onStoreLoad, recordChange: me.onStoreRecordChange, scope: me}
    }

    /**
     * @summary The store's `load` — the roster set changed: re-tally.
     * @param {Object} data The store load event `{items, ...}`.
     * @protected
     */
    onStoreLoad(data) {
        this.isConstructed && this.applyCounts()
    }

    /**
     * @summary One record's fields changed — a session-`state`, `sleep`, or `participationStatus`
     * change can move a resident between buckets, and a `sources` change can flip both the resolved
     * bucket (unmanaged↔managed) AND the answered-abnormal half of the aggregate verdict; anything
     * else is a no-op for the tally.
     * @param {Object} data The store recordChange event `{fields, record, index, model}`.
     * @protected
     */
    onStoreRecordChange({fields}) {
        this.isConstructed && fields.some(field => ['participationStatus', 'sleep', 'sources', 'state'].includes(field.name)) && this.applyCounts()
    }

    /**
     *
     */
    destroy() {
        this.store?.un(this.getStoreListeners());

        super.destroy()
    }

    /**
     * @summary Reflect the `animateCounts` switch as a class the CSS reads (the pulse stays
     * additionally gated behind `prefers-reduced-motion`).
     * @protected
     */
    updateAnimateCls() {
        this.toggleCls('fm-animate-counts', this.animateCounts)
    }

    /**
     * @summary Push the current per-category counts onto the stable swatch instances — in place, so
     * the transition animates rather than the bar rebuilding — and reflect the SINGLE aggregate
     * projection ({@link #deriveAttention}: session buckets + answered-abnormal sources + the
     * plumbed daemon/presence facts) as the nominal/attention class pair the skin colours.
     */
    applyCounts() {
        let me    = this,
            store = me.store,
            // the WHOLE fleet, always: the roster's view filters (hide offline / hide benched /
            // the idle fold) shape what the card list SHOWS, never what the fleet IS. While a
            // filter actively excludes rows, the unfiltered truth lives in `allItems`; with zero
            // active filters, `items` IS the whole fleet (the collection materializes `allItems`
            // as a snapshot on the first filter pass and does not route later adds into it while
            // nothing filters — reading the stale snapshot then would undercount joiners).
            rows   = ((store?.filters?.some(filter => !filter.disabled) ? store?.allItems?.items : null) ?? store?.items) ?? [],
            counts = healthCounts(rows),
            alert  = deriveAttention({
                counts,
                rows,
                daemonFault     : me.attentionInputs?.daemonFault      === true,
                presenceDegraded: me.attentionInputs?.presenceDegraded === true
            });

        me.items.forEach(swatch => {
            const count = counts[swatch.state] ?? 0;

            swatch.set({
                count: me.attentionInputs?.answered === false ? null : count,
                ...(swatch.state === 'sleeping' ? {hidden: count === 0} : {})
            })
        });

        me.toggleCls('fm-health-attention', alert);
        me.toggleCls('fm-health-nominal', me.attentionInputs?.answered !== false && !alert)
    }
}

export default Neo.setupClass(HealthBar);
