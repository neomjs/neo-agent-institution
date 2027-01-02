import AwaitingMerge               from './AwaitingMergeButton.mjs';
import Button                      from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import ClassSystemUtil             from '../../../../../node_modules/neo.mjs/src/util/ClassSystem.mjs';
import Component                   from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import Container                   from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import HarnessGenerationsContainer from './HarnessGenerationsContainer.mjs';
import HealthBar                   from '../health/Container.mjs';
import PeerSection                 from './peer/Container.mjs';
import PlaneAdmission              from '../../../util/PlaneAdmission.mjs';
import RosterController            from './Controller.mjs';
import RosterList                  from './List.mjs';
import Store                       from '../../../../../node_modules/neo.mjs/src/data/Store.mjs';

/**
 * @summary The fleet roster — the cockpit's default view (SSOT §01 fleet zone): a health-summary
 * bar and a sort/filter cluster over the ANIMATED {@link AgentOS.view.fleet.roster.List} of
 * {@link AgentOS.view.fleet.roster.card.Container AgentCard}s, rendered from ONE bound
 * `data.Store` ({@link AgentOS.store.FleetRoster}) of {@link AgentOS.model.FleetAgent} records.
 *
 * The Store is the per-row reactive layer AND the ordering authority: sorters express the rank
 * (online first by default — the `tierRank` calculated field — with name and latest-activity as
 * operator choices), filters express visibility (hide offline, hide benched, and the density fold
 * re-expressed as a filter preset with its honest head count), and
 * {@link Neo.list.plugin.Animate} renders every consequence — a sort MOVES the surviving card
 * instances, a filter fades them, a joiner fades in, a leaver fades out. No rebuild, no flash, no
 * hand-rolled focus continuity: the list's own Navigator item focus + real `li` rows replace the
 * destroy/recreate compensation machinery wholesale.
 *
 * Selection is the cockpit's one picker ({@link AgentOS.view.fleet.roster.SelectionModel}): the
 * item itself is the target — a card click / Enter selects, the controller writes the provider
 * truth pair and fires `agentSelect` for the detail path, and a lifecycle-control click is carved
 * out so operating an agent never re-targets the panes.
 *
 * The header (title · liveness marker · presence-capability chip · {@link HealthBar} · the
 * awaiting-merge button) is a STABLE sub-tree updated in place. On adapter loss it degrades honestly — a stale banner over the
 * last-known roster, never a blanked grid.
 *
 * @class AgentOS.view.fleet.roster.Container
 * @extends Neo.container.Base
 */
class FleetGrid extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.Container'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.Container',
        /**
         * @member {String} ntype='fm-fleet-grid'
         * @protected
         */
        ntype: 'fm-fleet-grid',
        /**
         * @member {String[]} baseCls=['fm-fleet-grid']
         */
        baseCls: ['fm-fleet-grid'],
        /**
         * The roster's business logic (sort modes, filter toggles, fold preset, the selection
         * seam) lives on the controller — the view stays declarative.
         * @member {Neo.controller.Component} controller=RosterController
         */
        controller: RosterController,
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * The bound roster Store — every card, count and ordering derives from its records.
         * Pass the provider-hosted {@link AgentOS.store.FleetRoster} instance (or an isolated
         * Store of {@link AgentOS.model.FleetAgent} records in tests).
         * @member {Neo.data.Store|null} store_=null
         * @reactive
         */
        store_: null,
        /**
         * Registered-agent count at/above which the idle tier folds out of view by default (the
         * filter preset), summarized by the head chip's honest count. Config-driven so the
         * threshold is tunable, not hard-coded at the call site.
         * @member {Number} foldThreshold_=12
         * @reactive
         */
        foldThreshold_: 12,
        /**
         * Feed liveness — `cold` marks a roster no source has answered yet (the head says so and
         * the empty CTA stays hidden); `live` renders normally, an empty live answer rendering the
         * CTA; `stale` renders the degrade marker over the last-known roster (never a blanked grid).
         * @member {String} adapterState_='live'
         * @reactive
         */
        adapterState_: 'live',
        /**
         * The roster's presence-CAPABILITY envelope (the assembler DTO's `capabilities.presence`:
         * `{source, state, confidence, capturedAt, reason, reasonCode}`), plumbed by the cockpit's roster
         * load. Owns the header chip that NAMES an axis degradation: when the producer answered
         * `degraded`, every card's band correctly vanishes (absence of signal, never a verdict) —
         * but unnamed absence reads as "no one is online" to a human, the live operator falsifier.
         * `wired` and `not-wired` render NOTHING (bands speak for themselves; an expected-absent
         * axis must not become another permanent line), and recovery clears the chip on the next
         * plumbed snapshot.
         * @member {Object|null} presenceCapability_=null
         * @reactive
         */
        presenceCapability_: null,
        /**
         * Managed harness family generation state from the latest admitted roster snapshot, plumbed
         * by the cockpit and rendered by {@link AgentOS.view.fleet.roster.HarnessGenerationsContainer}.
         * @member {Object|Object[]|null} harnessGenerations_=null
         * @reactive
         */
        harnessGenerations_: null,
        /**
         * The plane's owner-principal admission from `/fleet/probe`, plumbed by the cockpit.
         * Renders `cannot own seats yet · register-forge` while `ownerResolution` is set,
         * `plane admission unknown` when a probe could not be read, and nothing when admitted.
         * @member {Object|null} planeAdmission_=null
         * @reactive
         */
        planeAdmission_: null,
        /**
         * Whether a Brain daemon sits in a fault state — the spine banner's own fault set
         * (`DAEMON_FAULT_STATES`), plumbed by the cockpit from the one lifecycle authority. Feeds
         * the health bar's aggregate attention fold; this roster derives nothing about daemons.
         * @member {Boolean} daemonFault_=false
         * @reactive
         */
        daemonFault_: false,
        /**
         * The merge queue the head's awaiting-merge button lists — the provider's
         * {@link AgentOS.store.FleetAwaitingMerge}, plumbed by the cockpit and handed on as given.
         * @member {Neo.data.Store|null} mergeQueueStore_=null
         * @reactive
         */
        mergeQueueStore_: null,
        /**
         * The open-work read's state (the provider's `openWork` block), plumbed by the cockpit and handed
         * to the awaiting-merge button, which words a stale or unavailable queue from it.
         * @member {Object|null} openWork_=null
         * @reactive
         */
        openWork_: null,
        /**
         * The tenant's external peers (the provider's {@link AgentOS.store.ExternalPeers}), plumbed by the cockpit
         * and handed to the peer section under the cards as given. Never this roster's store: no roster count,
         * sort, filter or selection reads it.
         * @member {Neo.data.Store|null} peerStore_=null
         * @reactive
         */
        peerStore_: null,
        /**
         * @member {Boolean} stageEnabled_=false Explicit development contribution.
         * @reactive
         */
        stageEnabled_: false,
        /**
         * @member {Object|null} stageOutcome_=null Owner-published launch result.
         * @reactive
         */
        stageOutcome_: null,
        /**
         * The stable chrome over the animated list: the header (title · liveness marker · flex
         * spacer · live {@link HealthBar}), the sort/filter cluster, the
         * {@link AgentOS.view.fleet.roster.List} (the scroll owner), and the bootstrap CTA (design
         * ruling on record: an EMPTY fleet must have a findable path to its first agent — renders
         * only at roster count 0, so the density contract holds for every populated fleet).
         * @member {Object[]} items
         */
        items: [{
            ntype    : 'container',
            cls      : ['fm-fleet-head', 'is-live'],
            flex     : 'none',
            // wrap: the head answers its OWN width — the pane's width is dock-owned (preset,
            // splitter, vessel), so the legend drops under the title once the row cannot hold all
            // seven states, instead of clipping the last ones. Wide rows stay one line.
            layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            reference: 'fleet-head',

            items: [
                {module: Component, cls: ['fm-fleet-title'], reference: 'fleet-title', flex: 'none', text: 'Fleet'},
                {module: Component, cls: ['fm-fleet-stale'], reference: 'fleet-stale', flex: 'none', text: ''},
                {
                    // the presence-capability chip: NAMES the axis degradation so absent bands stop
                    // reading as a verdict ("no one is online" — the operator falsifier this
                    // answers). Renders ONLY for a degraded producer; wired stays absent (bands
                    // speak) and not-wired stays absent (an expected-absent axis must not become
                    // another permanent line). role=status: it is the roster's presence live-region.
                    module   : Component,
                    cls      : ['fm-fleet-presence-cap'],
                    flex     : 'none',
                    hidden   : true,
                    reference: 'fleet-presence-cap',
                    role     : 'status'
                },
                {
                    module   : Component,
                    cls      : ['fm-fleet-plane-admission'],
                    flex     : 'none',
                    hidden   : true,
                    reference: 'fleet-plane-admission',
                    role     : 'status'
                },
                {ntype: 'component', flex: 1},
                {module: HealthBar, reference: 'fleet-health', flex: 'none'},
                // the operator's merge queue: approved, green, mergeable pull requests, after the bar
                {module: AwaitingMerge, reference: 'awaiting-merge', flex: 'none',
                    listeners: {stageRequest: 'onMergeMenuStageRequest'}}
            ]
        }, {
            // the operator's ordering + visibility levers, roster-owned (the cockpit top toolbar
            // is a different surface): three sort modes as toggle buttons, two visibility filters,
            // and the fold chip carrying the honest idle count while the density preset is armed
            ntype    : 'container',
            cls      : ['fm-fleet-controls'],
            flex     : 'none',
            layout   : {ntype: 'hbox', align: 'center'},
            reference: 'fleet-controls',

            itemDefaults: {
                module: Button,
                ui    : 'ghost'
            },

            items: [
                {cls: ['fm-roster-sort'],   handler: 'onSortModeClick',     pressed: true, reference: 'sort-online',    sortMode: 'online',   text: 'Online first'},
                {cls: ['fm-roster-sort'],   handler: 'onSortModeClick',     reference: 'sort-name',     sortMode: 'name',     text: 'Name'},
                {cls: ['fm-roster-sort'],   handler: 'onSortModeClick',     reference: 'sort-activity', sortMode: 'activity', text: 'Activity'},
                {ntype: 'component', flex: 1},
                {cls: ['fm-roster-filter'], handler: 'onFilterToggleClick', reference: 'filter-offline', filterProperty: 'state',               text: 'Hide offline'},
                {cls: ['fm-roster-filter'], handler: 'onFilterToggleClick', reference: 'filter-benched', filterProperty: 'participationStatus', text: 'Hide benched'},
                {cls: ['fm-roster-fold'],   handler: 'onIdleFoldClick',     hidden: true, reference: 'fold-chip', text: ''}
            ]
        }, {
            module   : HarnessGenerationsContainer,
            flex     : 'none',
            reference: 'harness-generations'
        }, {
            // THE CARD REGION: the list is the scroll owner, and the bootstrap CTA renders inside
            // the same box as the cards it stands in for — centered over it (the design ruling's
            // "real button in the card region") instead of trailing the empty list at the
            // pane bottom. The wrapper keeps the flex chain: only the cards scroll.
            ntype    : 'container',
            cls      : ['fm-fleet-card-region'],
            flex     : 1,
            reference: 'card-region',

            items: [{
                module   : RosterList,
                flex     : 1,
                listeners: {select: 'onRosterSelect'},
                reference: 'roster-list'
            }, {
                module   : Button,
                cls      : ['fm-fleet-empty-cta'],
                flex     : 'none',
                handler  : 'onEmptyCtaClick',
                hidden   : true,
                iconCls  : 'fa fa-plus',
                reference: 'empty-cta',
                text     : 'Add your first agent'
            }]
        }, {
            // the agents this Fleet does not run, beneath its own: hidden while none is declared
            module   : PeerSection,
            flex     : 'none',
            reference: 'external-peers'
        }]
    }

    /**
     * Whether the fold preset currently shows the idle tier — session-local view state the fold
     * chip toggles; never persisted.
     * @member {Boolean} idleShown=false
     */
    idleShown = false
    /**
     * The Store instances THIS container created from a config (the declarative form of the
     * `store` config) — it retires them on replacement and on its own destroy. An injected
     * instance is never in here: its owner (the provider, a test) keeps it.
     * @member {Set<Neo.data.Store>} ownedStores
     * @protected
     */
    ownedStores = new Set()

    /**
     * @summary Seat the roster-derived surfaces once constructed (the chrome exists from static
     * config; its content, the store wiring and the ordering seat are record-derived).
     * @param {...*} args
     */
    onConstructed(...args) {
        super.onConstructed(...args);

        let me         = this,
            controller = me.getController();

        // a11y: the roster is a named landmark region so screen-reader users can navigate to it as
        // a distinct cockpit surface. Set on the root before the first vdom flush.
        Object.assign(me.vdom, {role: 'region', 'aria-label': 'Fleet roster'});

        // the health bar tallies from the SAME bound store (its own reactive record seam, no array
        // copy); the list renders it; the controller seats ordering + view filters on it
        me.getReference('fleet-health').store = me.store;
        me.getReference('roster-list').store  = me.store;
        me.getReference('awaiting-merge').set({openWork: me.openWork, store: me.mergeQueueStore,
            stageEnabled: me.stageEnabled, stageOutcome: me.stageOutcome});
        me.getReference('external-peers').store = me.peerStore;
        controller.seatViewOrdering(me.store);

        // a create-time capability envelope lands after the reference tree exists — explicitly,
        // because isConstructed stays false until the whole onConstructed chain completes, so the
        // reactive hook cannot fire here (the HealthBar applyCounts pattern)
        me.presenceCapability && me.applyPresenceCapability(me.presenceCapability);
        me.planeAdmission     && me.applyPlaneAdmission(me.planeAdmission);
        me.harnessGenerations && (me.getReference('harness-generations').harnessGenerations = me.harnessGenerations);

        me.applyAdapterState();
        controller.syncRosterDerived()
    }

    /**
     * A store CONFIG becomes an instance THIS container owns — the list's own contract — so a
     * declarative roster (a seam witness, a demo page) seats the same way the provider-hosted
     * instance does, and leaves with the container ({@link #ownedStores}). An injected instance
     * passes through untouched; `null` stays `null`: the cockpit binds its store later, and no
     * interim instance is minted.
     * @param {Neo.data.Store|Object|null} value
     * @param {Neo.data.Store|null} oldValue
     * @returns {Neo.data.Store|null}
     * @protected
     */
    beforeSetStore(value, oldValue) {
        if (value && Neo.typeOf(value) === 'Object') {
            value = ClassSystemUtil.beforeSetInstance(value, Store);
            this.ownedStores.add(value)
        }

        return value
    }

    /**
     * Triggered after the store config changed — re-seats the reactive wire: the health bar and
     * the list read the same instance, the controller re-seats ordering + filters and re-derives
     * the counts, and this container listens for the load / tier-move edges the controller owns.
     * @param {Neo.data.Store|null} value
     * @param {Neo.data.Store|null} oldValue
     * @protected
     */
    afterSetStore(value, oldValue) {
        let me        = this,
            listeners = me.getStoreListeners();

        oldValue?.un(listeners);
        value   ?.on(listeners);

        if (me.isConstructed) {
            let controller = me.getController();

            controller.seatViewOrdering(value);
            me.getReference('fleet-health').store = value;
            me.getReference('roster-list').store  = value;
            controller.syncRosterDerived()
        }

        // a replaced store this container created leaves now; an injected one is its owner's to
        // keep — the children (list, health bar) only unbind on a re-seat, never retire
        if (oldValue && me.ownedStores.delete(oldValue) && !oldValue.isDestroyed) {
            oldValue.destroy()
        }
    }

    /**
     * @summary The one listener set this container seats on its bound store — kept in one place so
     * `afterSetStore` re-seating and `destroy` teardown stay symmetric. Thin delegates: the
     * consequences (counts, fold state, tier-move re-sort) are controller logic.
     * @returns {Object}
     * @protected
     */
    getStoreListeners() {
        let me = this;

        return {load: me.onStoreLoad, recordChange: me.onStoreRecordChange, scope: me}
    }

    /**
     * @param {Object} data The store load event.
     * @protected
     */
    onStoreLoad(data) {
        this.isConstructed && this.getController()?.onRosterStoreLoad(data)
    }

    /**
     * @param {Object} data The store recordChange event `{fields, record, index, model}`.
     * @protected
     */
    onStoreRecordChange(data) {
        this.isConstructed && this.getController()?.onRosterRecordChange(data)
    }

    /**
     * Triggered after the mergeQueueStore config changed — hands the queue to the head's button.
     * @param {Neo.data.Store|null} value
     * @param {Neo.data.Store|null} oldValue
     * @protected
     */
    afterSetMergeQueueStore(value, oldValue) {
        this.isConstructed && (this.getReference('awaiting-merge').store = value)
    }

    /**
     * Triggered after the peerStore config changed — hands the peers to the section under the cards.
     * @param {Neo.data.Store|null} value    The new peer Store
     * @param {Neo.data.Store|null} oldValue The previous peer Store
     * @protected
     */
    afterSetPeerStore(value, oldValue) {
        this.isConstructed && (this.getReference('external-peers').store = value)
    }

    /** @summary Relays the optional capability after the roster has constructed. */
    afterSetStageEnabled(value) {
        this.isConstructed && (this.getReference('awaiting-merge').stageEnabled = value)
    }

    /** @summary Relays the owner-published outcome to the open menu. */
    afterSetStageOutcome(value) {
        this.isConstructed && (this.getReference('awaiting-merge').stageOutcome = value)
    }

    /**
     * Triggered after the openWork config changed — hands the read's state to the head's button.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetOpenWork(value, oldValue) {
        this.isConstructed && (this.getReference('awaiting-merge').openWork = value)
    }

    /**
     * Triggered after the harnessGenerations config changed — hands the envelope to the status panel.
     * @param {Object|Object[]|null} value
     * @param {Object|Object[]|null} oldValue
     * @protected
     */
    afterSetHarnessGenerations(value, oldValue) {
        this.isConstructed && (this.getReference('harness-generations').harnessGenerations = value)
    }

    /**
     * Triggered after the presenceCapability config changed — routes to the applier once the
     * reference tree exists (the create-time envelope is applied explicitly from onConstructed,
     * where isConstructed is still false by design).
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetPresenceCapability(value, oldValue) {
        this.isConstructed && this.applyPresenceCapability(value)
    }

    /**
     * @summary Render the presence-capability envelope onto the header chip: a DEGRADED producer
     * gets named (with its own retained reason when one exists), every other envelope clears the
     * chip. The a11y label mirrors the visible words (no colour-only or hover-only channel).
     * Idempotent — a polling cockpit re-plumbing the same envelope re-renders the same chip.
     * @param {Object|null} value
     * @protected
     */
    applyPresenceCapability(value) {
        const
            degraded = value?.state === 'degraded',
            reason   = degraded && typeof value.reason === 'string' && value.reason.trim(),
            text     = degraded ? `presence unobservable${reason ? ` · ${reason}` : ''}` : '',
            chip     = this.getReference('fleet-presence-cap');

        chip.set({hidden: !degraded, text});
        chip.changeVdomRootKey('aria-label', degraded ? `Presence: unobservable.${reason ? ` ${reason}.` : ''}` : null);

        // the chip and the aggregate dot read ONE fact: a rendered degradation always carries
        // attention weight, so the chip can never sit over a green header
        this.pushAttentionInputs()
    }

    /**
     * Triggered after the planeAdmission config changed — updates the header's plane-state chip.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetPlaneAdmission(value, oldValue) {
        this.isConstructed && this.applyPlaneAdmission(value)
    }

    /**
     * @summary Render the plane-admission read onto the header chip: `cannot own seats yet · register-forge`
     * while `ownerResolution` is set, `plane admission unknown` when a probe could not be read, and
     * hidden when admitted or unprobed.
     * @param {Object|null} value
     * @protected
     */
    applyPlaneAdmission(value) {
        const
            {hidden, line, state} = PlaneAdmission.lineFor(value),
            chip                  = this.getReference('fleet-plane-admission');

        chip.set({
            cls   : ['fm-fleet-plane-admission', ...(state && !hidden ? [`is-${state}`] : [])],
            hidden,
            text  : line
        });
        chip.changeVdomRootKey('aria-label', !hidden && line ? `Plane admission: ${line}.` : null)
    }

    /**
     * Triggered after the daemonFault config changed — the cockpit-plumbed lifecycle fact feeds
     * the bar's aggregate fold.
     * @param {Boolean} value
     * @param {Boolean} oldValue
     * @protected
     */
    afterSetDaemonFault(value, oldValue) {
        this.isConstructed && this.pushAttentionInputs()
    }

    /**
     * @summary Hand the bar the non-roster attention facts this roster holds — one push site, so
     * the chip render and the aggregate verdict cannot diverge.
     * @protected
     */
    pushAttentionInputs() {
        this.getReference('fleet-health').attentionInputs = {
            answered        : this.adapterState !== 'cold',
            daemonFault     : this.daemonFault === true,
            presenceDegraded: this.presenceCapability?.state === 'degraded'
        }
    }

    /**
     * @param {Number} value
     * @param {Number} oldValue
     * @protected
     */
    afterSetFoldThreshold(value, oldValue) {
        this.isConstructed && this.getController()?.syncRosterDerived()
    }

    /**
     * @param {String} value
     * @param {String} oldValue
     * @protected
     */
    afterSetAdapterState(value, oldValue) {
        this.isConstructed && this.applyAdapterState()
    }

    /**
     * @summary Render the feed-liveness state onto the stable header: the stale / not-answered
     * marker text and the head's state cls. 'not answered yet' makes no offline claim: cold only
     * says no source has answered, never WHY — the transport may be connecting or silent, and the
     * spine banner is the surface that knows which. The empty CTA follows the same truth: it is
     * the roster's answer-was-empty state, so a cold roster keeps it hidden.
     * @protected
     */
    applyAdapterState() {
        const me             = this,
              {adapterState} = me;

        me.getReference('fleet-stale').text = adapterState === 'stale'
            ? 'stale — reconnecting'
            : adapterState === 'cold' ? 'not answered yet' : '';

        me.getReference('fleet-head').cls = ['fm-fleet-head', `is-${adapterState}`];
        me.getReference('harness-generations').adapterState = adapterState;

        me.pushAttentionInputs();
        me.getController().syncRosterDerived()
    }

    /**
     *
     */
    destroy() {
        let me = this;

        me.store?.un(me.getStoreListeners());

        // the stores this container created leave with it; an injected one stays its owner's
        me.ownedStores.forEach(store => !store.isDestroyed && store.destroy());
        me.ownedStores.clear();

        super.destroy()
    }
}

export default Neo.setupClass(FleetGrid);
