import {isDescriptor, mergeFrom} from '../../../../../node_modules/neo.mjs/src/core/ConfigSymbols.mjs';
import AgentFreshness            from '../../../util/AgentFreshness.mjs';
import Button                    from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container                 from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import HeldPullRequests          from '../../../store/HeldPullRequests.mjs';
import OpenWorkSeat              from '../../../util/OpenWorkSeat.mjs';
import PullRequestList           from './PullRequestList.mjs';
import RepositoryBodyContainer   from './RepositoryBodyContainer.mjs';
import SeatRuntimeContainer      from './SeatRuntimeContainer.mjs';
import SeatSleepContainer        from './SeatSleepContainer.mjs';
import SeatWindowTargetContainer from './SeatWindowTargetContainer.mjs';
import SourceHealth              from '../../../util/SourceHealth.mjs';
import ThoughtStreamBodyContainer from './ThoughtStreamBodyContainer.mjs';

/**
 * What each pane waits for while no source has answered for it, on the freshness pill's title —
 * each names the producer that owns the pane's fact, so an operator reads a gap, never a bug: the
 * thought stream waits for a Fleet server whose bridge serves recent turns (a bridge without the verb
 * fronts a server behind the Brain pin that added it), the lane waits for the roster row's lane stamp
 * (the latest lane claim per seat, one derivation for the card and this pane).
 * @type {Readonly<Object<String, String>>}
 */
const AWAITING = Object.freeze({
    'thought-stream': 'awaiting a Fleet server that serves recent turns — the bridge in hand carries no fleetRecentTurns verb',
    lane            : 'awaiting the roster row\'s lane stamp — the latest lane claim per seat lands on the roster read',
    repo            : 'awaiting the roster read — the repository pane reads the roster row'
});

/**
 * The SSOT drill-in panes (design §B3: "thought-stream, lane, repo, and PRs"), each with the honest
 * live cadence its freshness is judged against. `freshnessTtl` is the default window a pane's ledger
 * may override once its feed stamps one; the values are tunable, not contractual. A pane whose body
 * is more than its text names its own `body` config: the repository pane's is its own container, and the
 * pull requests pane holds the sentence an answer holding nothing renders, its Store-backed list joining
 * on the first resident shown; the thought stream pane's body is its own container too, its TTL twice the
 * 60 s cadence that reads it, so the pill never reads stale between two reads that landed.
 * @type {ReadonlyArray<Object>}
 */
const PANES = Object.freeze([
    Object.freeze({key: 'thought-stream', title: 'Thought stream', freshnessTtl: 120_000, body: {module: ThoughtStreamBodyContainer}}),
    Object.freeze({key: 'lane',           title: 'Current lane',   freshnessTtl: 300_000}),
    Object.freeze({key: 'repo',           title: 'Repository',     freshnessTtl: 300_000, body: {module: RepositoryBodyContainer}}),
    Object.freeze({key: 'prs',            title: 'Pull requests',  freshnessTtl: 300_000, body: {
        ntype: 'container',
        items: [{
            ntype    : 'component',
            cls      : ['fm-detail-prs-none'],
            hidden   : true,
            reference: 'prs-none',
            text     : OpenWorkSeat.PANE_WORDS.none
        }]
    }})
]);

/**
 * @summary Agent Detail's Status tab container hosting runtime, sleep, and the four SSOT drill-in panes.
 *
 * Renders the seat's runtime section ({@link AgentOS.view.fleet.detail.SeatRuntimeContainer}),
 * intentional sleep section ({@link AgentOS.view.fleet.detail.SeatSleepContainer}), window-place
 * section ({@link AgentOS.view.fleet.detail.SeatWindowTargetContainer}), and the four
 * freshness-labeled SSOT panes (thought-stream · current lane · repository · pull requests) with
 * their headers, provenance pills, and record-driven bodies.
 *
 * Exposes declarative keyed `items` and `[mergeFrom]` child hooks (`seatRuntimeConfig`,
 * `seatSleepConfig`, `seatWindowTargetConfig`) so subclasses and consumers can customize child
 * sections without copying layout or rendering methods.
 *
 * @class AgentOS.view.fleet.detail.StatusPanesContainer
 * @extends Neo.container.Base
 */
class StatusPanesContainer extends Container {
    /**
     * Awaiting-producer fallback titles keyed by pane key, exposed for subclasses and tests.
     * @member {Readonly<Object<String, String>>} AWAITING
     * @static
     */
    static AWAITING = AWAITING
    /**
     * SSOT drill-in pane descriptors, exposed for subclasses and tests.
     * @member {ReadonlyArray<Object>} PANES
     * @static
     */
    static PANES = PANES

    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.detail.StatusPanesContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.detail.StatusPanesContainer',
        /**
         * @member {String} ntype='fm-detail-status-panes'
         * @protected
         */
        ntype: 'fm-detail-status-panes',
        /**
         * @member {String[]} baseCls=['fm-detail-panes','neo-container']
         */
        baseCls: ['fm-detail-panes', 'neo-container'],
        /**
         * Keyed Status tab items: runtime, sleep, and the four SSOT panes built from {@link PANES}.
         * @member {Object} items
         * @reactive
         */
        items: {
            [isDescriptor]: true,
            clone         : 'deep',
            merge         : 'deep',
            value         : {
                'seat-runtime': {
                    module     : SeatRuntimeContainer,
                    [mergeFrom]: 'seatRuntimeConfig',
                    flex       : 'none',
                    weight     : 10
                },
                'seat-sleep': {
                    module     : SeatSleepContainer,
                    [mergeFrom]: 'seatSleepConfig',
                    flex       : 'none',
                    weight     : 20
                },
                'seat-window-target': {
                    module     : SeatWindowTargetContainer,
                    [mergeFrom]: 'seatWindowTargetConfig',
                    flex       : 'none',
                    weight     : 25
                },
                ...StatusPanesContainer.buildPaneItems()
            }
        },
        /**
         * Injected wall-clock (ms) for freshness classification; `null` reads the live `Date.now()`.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * Per-pane freshness ledgers keyed by pane `key` — `{observedAt, freshnessTtl, lost, stale}`.
         * @member {Object|null} paneLedgers_=null
         * @reactive
         */
        paneLedgers_: null,
        /**
         * The shown seat's recent turns (`fleetRecentTurns` envelope), or `null` while unanswered.
         * @member {Object|null} recentTurns_=null
         * @reactive
         */
        recentTurns_: null,
        /**
         * The drilled-in resident: an {@link AgentOS.model.FleetAgent} record or plain field bag.
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * Reader clock (epoch ms) at the last roster admission, or `null` before any roster read.
         * @member {Number|null} rosterObservedAt_=null
         * @reactive
         */
        rosterObservedAt_: null,
        /**
         * Same-profile roster freshness (`'cold'|'live'|'stale'`) relayed to runtime and sleep sections.
         * @member {String|null} rosterState_=null
         * @reactive
         */
        rosterState_: null,
        /**
         * Optional config overrides merged into the `seat-runtime` child container.
         * @member {Object|null} seatRuntimeConfig_=null
         * @reactive
         */
        seatRuntimeConfig_: {
            [isDescriptor]: true,
            merge         : 'deep',
            value         : null
        },
        /**
         * Optional config overrides merged into the `seat-sleep` child container.
         * @member {Object|null} seatSleepConfig_=null
         * @reactive
         */
        seatSleepConfig_: {
            [isDescriptor]: true,
            merge         : 'deep',
            value         : null
        },
        /**
         * Optional config overrides merged into the `seat-window-target` child container.
         * @member {Object|null} seatWindowTargetConfig_=null
         * @reactive
         */
        seatWindowTargetConfig_: {
            [isDescriptor]: true,
            merge         : 'deep',
            value         : null
        }
    }

    /**
     * @summary Builds one pane's config: a header (title + referenced freshness chip) over a referenced body.
     * Built from a {@link PANES} descriptor so reference ids derive from the pane key.
     * @param {Object} pane   A {@link PANES} descriptor entry.
     * @param {Number} weight Item sort weight inside the Status tab container.
     * @returns {Object}
     * @protected
     * @static
     */
    static buildPaneConfig(pane, weight) {
        let body = pane.body ? {...pane.body} : {ntype: 'component'};

        return {
            ntype : 'container',
            cls   : ['fm-detail-pane', `fm-detail-pane-${pane.key}`],
            flex  : 'none',
            weight,

            items: [{
                ntype : 'container',
                cls   : ['fm-pane-head', 'fm-detail-pane-head'],
                // The vbox stretch default otherwise gives this head `flex: 1 1 0%`, pinning its height
                // below wrapped title/provenance content. The body owns the remaining vertical space.
                flex  : 'none',
                layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},

                items: [{
                    ntype: 'component',
                    cls  : ['fm-pane-title', 'fm-detail-pane-title'],
                    html : pane.title
                }, {
                    ntype    : 'component',
                    flex     : 'none',
                    reference: `pane-${pane.key}-freshness`
                }]
            }, {
                ...body,
                cls      : ['fm-detail-pane-body'],
                reference: `pane-${pane.key}-body`
            }, ...(pane.key === 'repo' ? StatusPanesContainer.buildRepoPathAction() : [])]
        }
    }

    /**
     * @summary Builds the keyed map of the four SSOT panes for declarative `static config.items`.
     * @returns {Object<String, Object>}
     * @protected
     * @static
     */
    static buildPaneItems() {
        let items = {};

        PANES.forEach((pane, index) => {
            items[`pane-${pane.key}`] = StatusPanesContainer.buildPaneConfig(pane, 30 + index * 10)
        });

        return items
    }

    /**
     * @summary Builds the Repository pane's `Copy path` button and unseen copy-source field.
     * The action stays hidden until the roster row reports a clone path.
     * @returns {Object[]}
     * @protected
     * @static
     */
    static buildRepoPathAction() {
        return [{
            module   : Button,
            cls      : ['fm-detail-repo-copy'],
            handler  : 'up.onCopyRepoPath',
            hidden   : true,
            reference: 'detail-repo-copy',
            text     : 'Copy path',
            tooltip  : 'Copy the clone path',
            ui       : 'ghost'
        }, {
            // the copy source: an inert field the Copy action selects, unseen and unfocusable
            ntype    : 'component',
            cls      : ['fm-detail-repo-field'],
            reference: 'detail-repo-field',
            vdom     : {tag: 'input', 'aria-hidden': true, readonly: true, tabIndex: -1, type: 'text', value: ''}
        }]
    }

    /**
     * @summary Re-evaluates time-relative freshness and runtime/sleep displays when the clock moves.
     * @param {Number|null} value    New injected wall-clock timestamp in epoch ms, or `null`.
     * @param {Number|null} oldValue Previous injected wall-clock timestamp.
     * @protected
     */
    afterSetNow(value, oldValue) {
        let me = this;

        if (oldValue !== undefined && me.isConstructed && me.record) {
            me.getReference('seat-runtime').now       = value;
            me.getReference('seat-sleep').now         = value;
            me.getReference('seat-window-target').now = value;
            me.applyPaneFreshness()
        }
    }

    /**
     * @summary Re-labels pane freshness chips when explicit per-pane ledgers change.
     * @param {Object|null} value    New per-pane freshness ledgers map.
     * @param {Object|null} oldValue Previous per-pane freshness ledgers map.
     * @protected
     */
    afterSetPaneLedgers(value, oldValue) {
        let me = this;

        oldValue !== undefined && me.isConstructed && me.record && me.applyPaneFreshness()
    }

    /**
     * @summary Re-renders the Thought stream rows and pill when the recent-turns answer changes.
     * @param {Object|null} value    New recent-turns envelope.
     * @param {Object|null} oldValue Previous recent-turns envelope.
     * @protected
     */
    afterSetRecentTurns(value, oldValue) {
        let me = this;

        oldValue !== undefined && me.isConstructed && me.record && me.applyPaneFreshness()
    }

    /**
     * @summary Re-renders runtime, sleep, and status panes when the selected record changes.
     * @param {Object|null} value    New drilled-in FleetAgent record, or `null`.
     * @param {Object|null} oldValue Previous drilled-in FleetAgent record.
     * @protected
     */
    afterSetRecord(value, oldValue) {
        oldValue !== undefined && this.isConstructed && this.applyRecord()
    }

    /**
     * @summary Re-ages roster-backed panes when the roster admission instant changes.
     * @param {Number|null} value    New roster observation epoch ms, or `null`.
     * @param {Number|null} oldValue Previous roster observation epoch ms.
     * @protected
     */
    afterSetRosterObservedAt(value, oldValue) {
        let me = this;

        oldValue !== undefined && me.isConstructed && me.record && me.applyPaneFreshness()
    }

    /**
     * @summary Relays same-profile roster freshness (`'cold'|'live'|'stale'`) to runtime and sleep sections.
     * @param {String|null} value    New roster freshness state.
     * @param {String|null} oldValue Previous roster freshness state.
     * @protected
     */
    afterSetRosterState(value, oldValue) {
        let me = this;

        if (oldValue !== undefined && me.isConstructed) {
            me.getReference('seat-runtime').rosterState       = value;
            me.getReference('seat-sleep').rosterState         = value;
            me.getReference('seat-window-target').rosterState = value
        }
    }

    /**
     * @summary Renders each pane's freshness chip and body content honestly.
     *
     * Every pane header shows its observation freshness — timestamped `fresh`/`stale`/`lost` from
     * its source's ledger — or the source's own answer when it did not observe: `<state> — <reason>`
     * in the producer's words (never a generic "source not wired" once a reason exists), or
     * `unobserved` with what the pane waits for on the pill's title while no source has answered
     * at all. Never a silently-current claim.
     * @protected
     */
    applyPaneFreshness() {
        let me      = this,
            record  = me.record,
            ledgers = me.paneLedgers ?? {},
            now     = me.now ?? Date.now();

        if (!record) {
            return
        }

        PANES.forEach(pane => {
            let {descriptor, ledger} = me.resolvePaneSource({
                    explicitLedger: ledgers[pane.key] ?? null,
                    key           : pane.key,
                    record
                }),
                merged               = ledger ? {freshnessTtl: pane.freshnessTtl, ...ledger} : null,
                answered             = !ledger && descriptor,
                {cls, label}         = answered
                    ? {
                        cls  : ['fm-freshness', descriptor.state === 'degraded' ? 'is-stale' : 'is-unobserved'],
                        label: `${descriptor.state} — ${descriptor.reason || 'no reason given'}`
                    }
                    : AgentFreshness.describePaneFreshness(AgentFreshness.classifyPaneFreshness(merged, now)),
                // .text (never .html): reasons cross a process boundary before they reach here, so
                // they must be escaped text, never interpreted markup — no injection surface
                freshnessChip        = me.getReference(`pane-${pane.key}-freshness`);

            freshnessChip.set({cls, text: label});
            // the pill's title carries what the pill cannot show in full: the awaiting truth while
            // no source answered, the whole answer when a producer's reason elides at rail width
            // (one provenance pill per section); an attribute string is inert, like every text node
            freshnessChip.vdom.title = ledger ? null : answered ? label : AWAITING[pane.key];
            freshnessChip.update();

            me.renderPaneBody(pane.key, record)
        })
    }

    /**
     * @summary Synchronizes the runtime section, sleep section, and four SSOT panes from `record`.
     * Idle instances (`record === null`) skip pane body rendering so lazy lists stay uncreated.
     * @protected
     */
    applyRecord() {
        let me     = this,
            record = me.record;

        me.getReference('seat-runtime').updateRecord(record, me.now, me.rosterState);
        me.getReference('seat-sleep').updateRecord(record, me.now, me.rosterState);
        me.getReference('seat-window-target').updateRecord(record, me.now, me.rosterState);

        record && me.applyPaneFreshness()
    }

    /**
     * @summary Populates child sections once the container anatomy exists.
     * @param {...*} args Arguments forwarded to `super.onConstructed`.
     */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.applyRecord()
    }

    /**
     * @summary Copies the clone path through the main thread's selection of the unseen field and
     * restores focus to the `Copy path` button.
     * @param {Object} [data] Click event payload; `detail` is 0 for keyboard activation.
     * @returns {Promise<void>}
     */
    async onCopyRepoPath(data) {
        let me         = this,
            copy       = me.getReference('detail-repo-copy'),
            field      = me.getReference('detail-repo-field'),
            {windowId} = me;

        if (field.vdom.value) {
            await Neo.main.DomAccess.selectNode({id: field.id, windowId});
            await Neo.main.DomAccess.execCommand({command: 'copy', windowId});
            copy.focus({
                id           : copy.id,
                modality     : data?.detail ? 'pointer' : 'keyboard',
                preventScroll: true
            })
        }
    }

    /**
     * @summary Renders the honest body content for one pane from the record's known facts.
     *
     * The lane pane renders the lane line with its claim age when its source is wired, plus the
     * independent open-lane count. The repository pane hands the record to its
     * {@link AgentOS.view.fleet.detail.RepositoryBodyContainer} and shows the path's Copy action
     * only while a path is reported. The pull requests pane loads the seat's held pull requests,
     * worst first, into its list's Store, or says it holds none; without an answer it renders
     * nothing, since its pill says so. The thought-stream pane hands the record, the cockpit's
     * recent-turns answer, and the clock to its body.
     * @param {String} key    Pane key (`'thought-stream'|'lane'|'repo'|'prs'`).
     * @param {Object} record The drilled-in FleetAgent record (never null here).
     * @protected
     */
    renderPaneBody(key, record) {
        let me   = this,
            body = me.getReference(`pane-${key}-body`);

        if (key === 'repo') {
            let repoPath = typeof record.repoPath === 'string' && record.repoPath ? record.repoPath : null,
                field    = me.getReference('detail-repo-field');

            // a roster read changes the record's fields without changing its identity
            body.record === record ? body.refresh() : body.record = record;

            me.getReference('detail-repo-copy').hidden = repoPath === null;

            if (field.vdom.value !== (repoPath ?? '')) {
                field.vdom.value = repoPath ?? '';
                field.update()
            }
            return
        }

        if (key === 'lane') {
            let laneSource = SourceHealth.normalizeFleetSources(record.sources).lane,
                wired      = laneSource.state === 'wired',
                claimedMs  = typeof record.laneClaimedAt === 'string' ? Date.parse(record.laneClaimedAt) : NaN,
                claimAge   = Number.isFinite(claimedMs)
                    ? AgentFreshness.formatAge((me.now ?? Date.now()) - claimedMs)
                    : null,
                laneLine   = record.laneLine || 'no current lane reported',
                laneCount  = Number.isInteger(record.openLaneCount) && record.openLaneCount > 0 ? record.openLaneCount : null,
                countText  = laneCount === null ? '' : ` · ${laneCount} open ${laneCount === 1 ? 'lane' : 'lanes'}`,
                lineText   = wired
                    ? record.laneLine ? `${record.laneLine}${claimAge ? ` · claimed ${claimAge}` : ''}` : 'no lane claimed'
                    : laneLine;

            body.text = `${lineText}${countText}`;
            return
        }

        if (key === 'prs') {
            let {openWorkHeld} = record,
                holds          = openWorkHeld?.rows.length > 0,
                // built for the first resident shown, so an idle cockpit carries no list
                list           = me.getReference('pr-list') ?? body.insert(0, {
                    module   : PullRequestList,
                    hidden   : !holds,
                    reference: 'pr-list',
                    store    : {module: HeldPullRequests}
                });

            list.store.data = openWorkHeld?.rows ?? [];
            list.set({
                hidden: !holds,
                now   : me.now ?? Date.now()
            });

            me.getReference('prs-none').hidden = !openWorkHeld || holds;
            return
        }

        if (key === 'thought-stream') {
            body.set({
                answer: me.recentTurns,
                now   : me.now ?? Date.now(),
                record
            })
        }
    }

    /**
     * @summary Resolves what one pane's pill speaks for: its observation ledger and the descriptor
     * of the source that answered, or did not.
     *
     * An explicit `paneLedgers` entry wins (a feed stamping the pane directly). Otherwise the pane's
     * owning producer decides. The lane and repository panes read their roster-row source facts;
     * wired facts observe at the roster admission instant, any other fact is the descriptor in the
     * roster's own words, and a mount no roster read has reached says so. The pull-request pane reads
     * the record's held open work: an answer observes at its own `observedAt` and stays stale while
     * the producer says so, however recent; no answer says so in the resolver's words. The
     * thought-stream pane's body resolves the cockpit's recent-turns answer for the seat shown.
     * @param {Object}      [data={}]                Pane resolution parameters.
     * @param {Object|null} [data.explicitLedger]    The `paneLedgers` entry for this pane, if any.
     * @param {String}      data.key                 Pane key (`'thought-stream'|'lane'|'repo'|'prs'`).
     * @param {Object}      [data.record=this.record] The drilled-in FleetAgent record.
     * @returns {{descriptor: (Object|null), ledger: (Object|null)}}
     * @protected
     */
    resolvePaneSource({explicitLedger=null, key, record=this.record}={}) {
        let me = this;

        if (explicitLedger) {
            return {descriptor: null, ledger: explicitLedger}
        }

        if (key === 'prs') {
            let {openWorkHeld} = record;

            return openWorkHeld
                ? {descriptor: null, ledger: {observedAt: openWorkHeld.observedAt, stale: openWorkHeld.stale}}
                : {descriptor: {state: 'not observed', reason: OpenWorkSeat.PANE_WORDS.unanswered}, ledger: null}
        }

        if (key === 'thought-stream') {
            return ThoughtStreamBodyContainer.resolveSource(record, me.recentTurns)
        }

        if (key !== 'repo' && key !== 'lane') {
            return {descriptor: null, ledger: null}
        }

        let fact = SourceHealth.normalizeFleetSources(record.sources)[key === 'lane' ? 'lane' : 'repoStatus'],
            axis = key === 'lane' ? 'lane claim' : 'repository';

        if (fact.state !== 'wired') {
            // the roster's own words when it carried any; a row with no fact is normalized to
            // not-wired without one, and that absence is the reason
            return {descriptor: {state: fact.state.replace(/-/g, ' '), reason: fact.reason || `the roster row carried no ${axis} fact`}, ledger: null}
        }

        return Number.isFinite(me.rosterObservedAt)
            ? {descriptor: fact, ledger: {observedAt: new Date(me.rosterObservedAt).toISOString()}}
            : {descriptor: {state: 'unobserved', reason: 'no roster read has landed in this mount'}, ledger: null}
    }

    /**
     * @summary Repaints same-record Store mutations in place as well as seat switches.
     * @param {Object|null} record Drilled-in FleetAgent record, or `null`.
     */
    updateRecord(record) {
        let me = this;

        if (me.record === record) {
            me.applyRecord()
        } else {
            me.record = record
        }
    }
}

export default Neo.setupClass(StatusPanesContainer);
