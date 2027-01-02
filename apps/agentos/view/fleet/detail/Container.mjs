import AgentConfigCard                      from './AgentConfigComponent.mjs';
import Button                               from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Container                            from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import Controller                           from './Controller.mjs';
import FamilyRail                           from '../shared/FamilyRailComponent.mjs';
import FamilyTokens                         from '../../../util/FamilyTokens.mjs';
import GitIdentityContainer                 from '../shared/GitIdentityContainer.mjs';
import HarnessChoice                        from '../../../util/HarnessChoice.mjs';
import Image                                from '../../../../../node_modules/neo.mjs/src/component/Image.mjs';
import Participation                        from '../../../util/Participation.mjs';
import ParticipationContainer               from './ParticipationContainer.mjs';
import PublishSwitchComponent               from './PublishSwitchComponent.mjs';
import SeatCredentialContainer              from './SeatCredentialContainer.mjs';
import SeatExitReason                       from '../../../util/SeatExitReason.mjs';
import SeatFamilyContainer                  from './SeatFamilyContainer.mjs';
import SeatModelContainer                   from './SeatModelContainer.mjs';
import SeatRenameContainer                  from './SeatRenameContainer.mjs';
import SeatSessionFolder                    from '../../../util/SeatSessionFolder.mjs';
import SeatSleep                            from '../../../util/SeatSleep.mjs';
import SourceHealth                         from '../../../util/SourceHealth.mjs';
import StateDot, {stateLabel, stateMeaning} from '../shared/StateDotComponent.mjs';
import StatusPanesContainer                 from './StatusPanesContainer.mjs';
import TabContainer                         from '../../../../../node_modules/neo.mjs/src/tab/Container.mjs';
import Telltale                             from '../../../util/Telltale.mjs';

/**
 * The cockpit drill-in surface: one resident's detail — the identity header over the four SSOT
 * panes (thought-stream · current lane · repository · pull requests).
 *
 * **Data-driven from its `record`** — one {@link AgentOS.model.FleetAgent} record (or a plain
 * field-bag of the same keys). The owning cockpit's roster Store is the reactive layer, and a
 * re-seat onto a different record re-renders in place via {@link #applyRecord}.
 *
 * **Identity-header render rules:** the social **displayName** and **engineTag**
 * are mutable DISPLAY STATE / session-metadata over the durable `agentId` (§2.3.2/§2.3.3) — the id
 * is rendered too, subordinate, as the durable anchor changed only through a Fleet transition that
 * carries the seat; a family swap rebinds the rail in place and never reads as a different resident.
 * **No role-typing anywhere** (§2.3.1); every claim is witness, not authority (§2.4).
 *
 * @class AgentOS.view.fleet.detail.Container
 * @extends Neo.container.Base
 */
class AgentDetail extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.detail.Container'
         * @protected
         */
        className: 'AgentOS.view.fleet.detail.Container',
        /**
         * @member {Neo.controller.Component} controller
         * @reactive
         */
        controller: Controller,
        /**
         * @member {String} ntype='fm-agent-detail'
         * @protected
         */
        ntype: 'fm-agent-detail',
        /**
         * @member {String[]} baseCls=['fm-agent-detail','fm-pane']
         */
        baseCls: ['fm-agent-detail', 'fm-pane'],
        /**
         * Optional SHELL-supplied tool configs appended to the identity header. The pane stays
         * layout-blind: it places these controls at its header's trailing edge and never inspects
         * what they do — ownership, handlers and state sync remain with the supplying shell.
         * @member {Object[]|null} shellTools=null
         */
        shellTools: null,
        /**
         * The provider-hosted `AgentDefinitions` Store, resolved via the standard bind (the same
         * instance Accounts writes into) — the configuration tab's data surface. The JOIN is the
         * Fleet Registry key: `FleetAgent.agentId` IS the roster row's `id`, which IS
         * `AgentDefinition.id`. `null` (no store seated, e.g. a bare unit mount) renders the
         * tab's honest no-definition state — never a fabricated config. The bind lives in the
         * COMPOSITION (the cockpit's resolver), not here — this view stays provider-agnostic, so
         * bare mounts and vessel reparents never require a provider chain.
         * @member {Neo.data.Store|null} agentDefinitions_=null
         * @reactive
         */
        agentDefinitions_: null,
        /**
         * The provider-hosted public tenant Store, seated by FleetCockpit composition alongside the
         * definitions Store. The configuration card owns its Store listeners; this view only keeps
         * the exact shared instance stable across dock and vessel reparents.
         * @member {Neo.data.Store|null} fleetTenants_=null
         * @reactive
         */
        fleetTenants_: null,
        /**
         * The shell's current profile identity, mirrored from the bound bridge.
         * @member {String|null} boundProfileId_=null
         * @reactive
         */
        boundProfileId_: null,
        /**
         * The provider-hosted instance roster used to resolve the bound plane endpoint.
         * @member {Neo.data.Store|null} instanceStore_=null
         * @reactive
         */
        instanceStore_: null,
        /**
         * Whether the installed shell owns the current plane binding.
         * @member {Boolean} shellCustody_=false
         * @reactive
         */
        shellCustody_: false,
        /**
         * The plane endpoint attached by the installed shell, or null for this machine.
         * @member {String|null} shellPlaneBase_=null
         * @reactive
         */
        shellPlaneBase_: null,
        /**
         * The drilled-in resident: an {@link AgentOS.model.FleetAgent} record (store-backed, live)
         * or a plain field bag with the same keys. `null` renders the honest "no agent selected"
         * empty state — never a blank inspector masquerading as a loaded one.
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * Per-pane freshness ledgers keyed by pane `key` — `{observedAt, freshnessTtl, lost, stale}` the
         * Lane-C / memory-surface feed leaves stamp as they land. `null` (today's reality) → every
         * pane degrades to the honest `unobserved`; the view sharpens to timestamped freshness with
         * no change the moment a feed wires a ledger.
         * @member {Object|null} paneLedgers_=null
         * @reactive
         */
        paneLedgers_: null,
        /**
         * The shown seat's recent turns as the cockpit's read answered them — one `fleetRecentTurns`
         * envelope, pushed by the owner on every admission and seeded on rematerialization, or `null`
         * while no read has landed; the Thought stream pane's body renders it for the seat it shows
         * ({@link AgentOS.view.fleet.detail.ThoughtStreamBodyContainer}).
         * @member {Object|null} recentTurns_=null
         * @reactive
         */
        recentTurns_: null,
        /**
         * The reader's clock (epoch ms) at the last roster admission — the repository pane's
         * observation instant, since that pane reads the roster row and nothing else. `null` = no
         * roster read has landed (a bare mount): the pane says so.
         * @member {Number|null} rosterObservedAt_=null
         * @reactive
         */
        rosterObservedAt_: null,
        /**
         * Same-profile roster freshness (`'cold'|'live'|'stale'`).
         * @member {String|null} rosterState_=null
         * @reactive
         */
        rosterState_: null,
        /**
         * Injected wall-clock (ms) for freshness classification; `null` → the live `Date.now()`.
         * Tests pin it so the freshness contract renders deterministically.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * How often (ms) the freshness labels re-age off the wall clock while a record is shown —
         * a `fresh` pane must decay to `stale` / `lost` over time even with no new data. Tunable.
         * @member {Number} freshnessRefreshMs=30000
         */
        freshnessRefreshMs: 30000,
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * The empty state, the identity header, and the tabbed Status + Configuration body.
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            ntype    : 'component',
            cls      : ['fm-detail-empty'],
            html     : 'Select an agent to inspect',
            reference: 'detail-empty'
        }, {
            ntype    : 'container',
            cls      : ['fm-detail-header'],
            flex     : 'none',
            hidden   : true,
            reference: 'detail-header',
            layout   : {ntype: 'hbox', align: 'stretch'},

            items: [{
                module   : FamilyRail,
                flex     : 'none',
                reference: 'family-rail'
            }, {
                module   : Image,
                cls      : ['fm-detail-avatar'],
                flex     : 'none',
                reference: 'detail-avatar'
            }, {
                ntype : 'container',
                cls   : ['fm-detail-identity'],
                flex  : 1,
                layout: {ntype: 'vbox', align: 'stretch'},

                items: [{
                    ntype : 'container',
                    cls   : ['fm-detail-name-row'],
                    layout: {ntype: 'hbox', align: 'center'},

                    items: [{
                        module   : StateDot,
                        flex     : 'none',
                        reference: 'state-dot'
                    }, {
                        ntype    : 'component',
                        cls      : ['fm-detail-name'],
                        flex     : 1,
                        reference: 'detail-name'
                    }, {
                        // engine is session-metadata, not identity — rendered
                        // subordinate to the name, never as a role
                        ntype    : 'component',
                        cls      : ['fm-detail-engine'],
                        flex     : 'none',
                        reference: 'detail-engine'
                    }]
                }, {
                    // the durable anchor, rendered small beneath the display name — changed only
                    // through a Fleet transition that carries the seat
                    ntype : 'container',
                    cls   : ['fm-detail-id-row'],
                    layout: {ntype: 'hbox', align: 'center'},

                    items: [{
                        ntype    : 'component',
                        cls      : ['fm-detail-id'],
                        flex     : 1,
                        reference: 'detail-id'
                    }, {
                        module   : Button,
                        cls      : ['fm-chip', 'fm-detail-change-id'],
                        flex     : 'none',
                        handler  : 'up.onOpenSeatRename',
                        reference: 'change-seat-id-button',
                        text     : 'Change id…'
                    }]
                }, {
                    // the seat, read deliberately here and never on the roster card: its harness
                    // family in words, and for a Claude Desktop seat the one step its first launch
                    // needs. The folder itself is the Repository pane's line, never repeated here
                    ntype    : 'container',
                    cls      : ['fm-detail-seat'],
                    hidden   : true,
                    layout   : {ntype: 'vbox', align: 'stretch'},
                    reference: 'detail-seat',

                    items: [{
                        ntype    : 'component',
                        cls      : ['fm-detail-seat-family'],
                        reference: 'detail-seat-family'
                    }, {
                        ntype    : 'component',
                        cls      : ['fm-detail-seat-launch'],
                        hidden   : true,
                        reference: 'detail-seat-launch',
                        text     : 'Open the repository folder below in Claude\'s Code tab, then Start on the card.'
                    }, {
                        // after a Start, a session outside the seat's folder: its state word only;
                        // the Repository pane says where it opened and what to do
                        ntype    : 'component',
                        cls      : ['fm-detail-seat-folder'],
                        hidden   : true,
                        reference: 'detail-seat-folder'
                    }]
                }]
            }]
        }, {
            module   : SeatRenameContainer,
            flex     : 'none',
            hidden   : true,
            reference: 'seat-rename-section'
        }, {
            // ONE state ledger in the pane's own freshness-pill vocabulary — the identity
            // block above stays pure identity (name is the only display-tier line). Every
            // liveness/wiring axis renders exactly once as an `axis · pill` row: availability,
            // the wake telltale, capacity (SOURCE-GATED: the axis renders only when a producer
            // reported it — a permanently-unobservable row is furniture, not honesty), and the
            // three data sources. Nominal states render too — this is ONE resident, and an
            // operator who drilled in needs "wake on" confirmed, not omitted (the card stays
            // exception-based). Provenance (producer literal, consumer reason) rides each pill's
            // title attribute — inert by construction, like every text node here.
            ntype    : 'component',
            cls      : ['fm-detail-ledger'],
            flex     : 'none',
            hidden   : true,
            reference: 'detail-ledger'
        }, {
            // the drill-in's tabbed body: Status panes + the Configuration card — the a11y region
            // + identity header stay above. Mail is NOT a detail concern: the south pane is the
            // cockpit's one mailbox surface, and a per-agent subject scope re-enters THERE when
            // the S5 Fleet grants/admission layer lands (viewer ingress is already live; the
            // policy ledger holds the mirror read at awaiting-s5).
            module     : TabContainer,
            cls        : ['fm-detail-tabs'],
            flex       : 1,
            hidden     : true,
            reference  : 'detail-tabs',
            activeIndex: 0,

            items: [{
                module   : StatusPanesContainer,
                header   : {text: 'Status'},
                reference: 'detail-panes'
            }, {
                // object permanence (the S5 fork-1 ruling): per-agent CONFIGURATION belongs to the
                // agent object, so it rides the detail as a tab. The card fires `configIntent`; THIS view owns the bridge
                // round-trip through the shared runner (which arbitrates supersession per shared
                // record, across every owner), with the card as this owner's status sink.
                ntype    : 'container',
                cls      : ['fm-detail-config'],
                header   : {text: 'Configuration'},
                layout   : {ntype: 'vbox', align: 'stretch'},
                reference: 'config-tab',

                items: [{
                    module   : AgentConfigCard,
                    emptyText: 'This agent has no stored definition yet — add it via the rail\'s Add agent zone.',
                    flex     : 'none',
                    reference: 'config-pane'
                }, {
                    module   : SeatCredentialContainer,
                    flex     : 'none',
                    hidden   : true,
                    reference: 'seat-credential'
                }, {
                    // the seat's commit identity with its one repair action, where Start's identity
                    // refusal points
                    module   : GitIdentityContainer,
                    flex     : 'none',
                    hidden   : true,
                    reference: 'identity-row'
                }, {
                    // the model and reasoning effort declared for the seat's harness, beside what its
                    // config is set to, where Start's model refusal points
                    module   : SeatModelContainer,
                    flex     : 'none',
                    hidden   : true,
                    reference: 'seat-model'
                }, {
                    module   : SeatFamilyContainer,
                    flex     : 'none',
                    hidden   : true,
                    reference: 'seat-family'
                }, {
                    // the seat's participation, as its identity node records it, and the plane-host command that changes it
                    module   : ParticipationContainer,
                    flex     : 'none',
                    hidden   : true,
                    reference: 'participation'
                }, {
                    module   : PublishSwitchComponent,
                    flex     : 'none',
                    reference: 'publish-switches'
                }]
            }]
        }]
    }

    /** @summary Populate the header + panes once the anatomy exists (content is record-derived). */
    onConstructed(...args) {
        super.onConstructed(...args);

        let me         = this,
            configPane = me.getReference('config-pane'),
            panes      = me.getReference('detail-panes');

        Object.assign(me.vdom, {role: 'region', 'aria-label': 'Agent detail'});
        me.shellTools?.length && (me.getReference('detail-tabs').headerActions = me.shellTools);
        me.getReference('seat-sleep')?.on({sleepChanged: data => me.fire('seatSleepChanged', data)});
        me.getReference('seat-window-target')?.on({windowTargetChanged: data => me.fire('seatWindowTargetChanged', data)});

        configPane?.set({
            agentDefinitionsStore: me.agentDefinitions,
            boundProfileId       : me.boundProfileId,
            instanceStore        : me.instanceStore,
            shellCustody         : me.shellCustody,
            shellPlaneBase       : me.shellPlaneBase,
            tenantStore          : me.fleetTenants
        });

        panes?.set({
            now             : me.now,
            paneLedgers     : me.paneLedgers,
            recentTurns     : me.recentTurns,
            rosterObservedAt: me.rosterObservedAt,
            rosterState     : me.rosterState
        });

        me.applyRecord()
    }

    /**
     * Triggered after the composition-seated public tenant Store changes.
     * @param {Neo.data.Store|null} value
     * @param {Neo.data.Store|null} oldValue
     * @protected
     */
    afterSetFleetTenants(value, oldValue) {
        this.getReference?.('config-pane')?.set({tenantStore: value})
    }

    /** @summary Forward the current bound profile to the configuration card. @protected */
    afterSetBoundProfileId(value) {
        this.getReference?.('config-pane')?.set({boundProfileId: value});
        this.isConstructed && this.controller?.syncSeatFamily()
    }
    /** @summary Forward instance roster changes to the configuration card. @protected */
    afterSetInstanceStore(value) {
        this.getReference?.('config-pane')?.set({instanceStore: value})
    }
    /** @summary Forward shell custody changes to the configuration card. @protected */
    afterSetShellCustody(value) {
        this.getReference?.('config-pane')?.set({shellCustody: value})
    }
    /** @summary Forward bound plane endpoint changes to the configuration card and the Participation group. @protected */
    afterSetShellPlaneBase(value) {
        this.getReference?.('config-pane')?.set({shellPlaneBase: value});
        this.getReference?.('participation')?.set({planeBase: value});
        this.isConstructed && this.controller?.syncSeatFamily()
    }

    /**
     * Triggered after the record config changed — a re-seat onto a different resident (or a null
     * clear back to the empty state) re-renders in place.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetRecord(value, oldValue) {
        this.isConstructed && this.applyRecord()
    }

    /**
     * Triggered after the per-pane ledgers changed — re-render just the freshness chips (a feed
     * stamping a new `observedAt` must re-label the pane without a full record re-seat).
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetPaneLedgers(value, oldValue) {
        if (this.isConstructed) {
            this.getReference('detail-panes').paneLedgers = value
        }
    }

    /**
     * @summary Triggered after the recent-turns answer changed — the Thought stream re-renders its
     * rows and its pill from the new observation without a record re-seat.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetRecentTurns(value, oldValue) {
        if (this.isConstructed) {
            this.getReference('detail-panes').recentTurns = value
        }
    }

    /**
     * @summary Triggered after the roster admission instant changed — the repository pane re-ages
     * from the new observation without a record re-seat.
     * @param {Number|null} value
     * @param {Number|null} oldValue
     * @protected
     */
    afterSetRosterObservedAt(value, oldValue) {
        if (this.isConstructed) {
            this.getReference('detail-panes').rosterObservedAt = value
        }
    }

    /**
     * @summary Relays same-profile roster freshness (`'stale'|'live'`) to the Status tab container.
     * @param {String|null} value
     * @param {String|null} oldValue
     * @protected
     */
    afterSetRosterState(value, oldValue) {
        if (this.isConstructed) {
            this.getReference('detail-panes').rosterState = value
        }
    }

    /**
     * Triggered after the injected clock changed — freshness is time-relative, so a new `now`
     * re-classifies every pane.
     * @param {Number|null} value
     * @param {Number|null} oldValue
     * @protected
     */
    afterSetNow(value, oldValue) {
        let me = this;

        if (me.isConstructed) {
            me.getReference('detail-panes').now = value;
            if (me.record) {
                me.getReference('seat-credential').now = value
            }
        }
    }

    /**
     * @summary Relay a definitions-Store switch to the lifecycle owner. Initial config assignment
     * precedes the constructed hook; that hook attaches the current Store once references exist.
     * @param {Neo.data.Store|null} value
     * @param {Neo.data.Store|null} oldValue
     * @protected
     */
    afterSetAgentDefinitions(value, oldValue) {
        this.getReference?.('config-pane')?.set({agentDefinitionsStore: value});
        this.isConstructed && this.controller.onDefinitionsStoreChange(value, oldValue)
    }

    /**
     * @summary Seat the configuration tab from the definitions store — the Fleet-Registry-key join
     * (`record.agentId` === `AgentDefinition.id`). No resident or no store → `null` → the card's
     * honest empty line.
     */
    applyConfigRecord() {
        const
            me   = this,
            card = me.getReference('config-pane');

        if (card) {
            card.record = (me.record?.agentId && me.agentDefinitions?.get(me.record.agentId)) || null
        }

        me.controller?.syncSeatConfiguration()
    }

    /**
     * @summary Seat the Participation group from the roster record, a fresh object per read so a re-read in place
     * re-renders it, and the plane the shell is attached to for where its command runs. No participation known (no
     * identity node, or a Brain that reports no read), no group.
     * @param {Object} record The drilled-in FleetAgent record.
     */
    applyParticipation(record) {
        this.getReference('participation').set({
            facts    : {
                githubUsername     : record.githubUsername ?? null,
                participationRead  : record.participationRead ?? null,
                participationReason: record.participationReason ?? null,
                participationSince : record.participationSince ?? null,
                participationStatus: record.participationStatus ?? null
            },
            hidden   : Participation.stateOf(record) === null,
            planeBase: this.shellPlaneBase
        })
    }

    /**
     * @summary Render the record onto the header, or fall back to the honest empty state.
     *
     * The identity header: displayName is mutable display state (falling back
     * through the durable id, never blank), engineTag is subordinate session-metadata, the id is
     * always shown as the anchor, participationStatus renders as availability (not a role), and the
     * family rail + state dot mirror {@link AgentOS.view.fleet.roster.card.Container} (state gated on a wired
     * runtime source so missing evidence never renders as live).
     * @protected
     */
    applyRecord() {
        let me     = this,
            record = me.record,
            empty  = me.getReference('detail-empty'),
            header = me.getReference('detail-header'),
            ledger = me.getReference('detail-ledger'),
            tabs   = me.getReference('detail-tabs');

        empty.hidden  = !!record;
        header.hidden = !record;
        ledger.hidden = !record;
        tabs.hidden   = !record;

        // the configuration tab joins on the Fleet Registry key; a roster resident with no stored
        // definition renders the card's honest no-definition line, never a fabricated config
        me.applyConfigRecord();
        me.getReference('detail-panes').updateRecord(record);
        me.controller.syncSeatRename(record);

        if (!record) {
            return
        }

        const
            sources = SourceHealth.normalizeFleetSources(record.sources),
            runtime = sources.runtime,
            display = SourceHealth.resolveFleetDisplayState(record),
            agentId = record.agentId ?? '';

        me.getReference('family-rail').family = FamilyTokens.resolveDisplayFamily(record.family, record.harnessType);

        me.getReference('state-dot').set({
            live : display.state === 'ok' && runtime.confidence === 'observed',
            state: display.state
        });

        me.getReference('detail-name').text   = record.displayName || agentId || '—';
        me.getReference('detail-engine').text = record.engineTag ?? '';
        me.getReference('detail-id').text     = agentId;

        me.applySeatRow(record);
        me.renderStateLedger(record, sources, display);
        me.applyParticipation(record);

        me.getReference('detail-avatar').set({
            alt: record.displayName ?? agentId,
            src: record.avatarUrl ?? null
        })
    }

    /**
     * @summary The Seat row: the harness family in words, only for a REPORTED family (none renders no
     * row and no placeholder). A Claude Desktop seat with a reported folder adds the one step its first
     * launch needs, pointing at the Repository pane's path, since that Desktop cannot be launched into
     * a folder. After a Start, a session that is not in that folder replaces the step with its state
     * word, pointing at the Repository pane, which says where it opened and the next step
     * ({@link AgentOS.util.SeatSessionFolder}). Every value is an inert `text` node.
     * @param {Object} record The drilled-in FleetAgent record.
     * @protected
     */
    applySeatRow(record) {
        const
            me          = this,
            harnessType = typeof record.harnessType === 'string' && record.harnessType ? record.harnessType : null,
            state       = SeatSessionFolder.stateWord(record.sessionFolder),
            tone        = SeatSessionFolder.tone(record.sessionFolder),
            line        = me.getReference('detail-seat-folder');

        me.getReference('detail-seat').hidden = harnessType === null;

        if (harnessType === null) return;

        me.getReference('detail-seat-family').text   = HarnessChoice.describe(harnessType) ?? harnessType;
        me.getReference('detail-seat-launch').hidden = state !== null || !(harnessType === 'claude-desktop' && typeof record.repoPath === 'string' && record.repoPath);

        line.hidden = state === null;
        line.vdom.cn = state ? [
            {tag: 'span', cls: ['fm-detail-seat-folder-state', `is-${tone}`], text: state},
            {tag: 'span', text: ' · see Repository'}
        ] : [];
        line.update()
    }

    /**
     * @summary Copies the clone path via {@link AgentOS.view.fleet.detail.StatusPanesContainer#onCopyRepoPath}.
     * @param {Object} [data] Click event payload; `detail` is 0 where the keyboard pressed the action.
     * @returns {Promise<void>}
     */
    onCopyRepoPath(data) {
        return this.getReference('detail-panes').onCopyRepoPath(data)
    }

    /**
     * @summary Opens the inline seat-rename section for the selected stopped seat.
     */
    onOpenSeatRename() {
        const me = this;
        if (!me.record || me.getReference('change-seat-id-button')?.disabled) return;
        me.getReference('seat-rename-section')?.openForSeat(me.record.agentId)
    }

    /**
     * @summary Render the ONE state ledger — every liveness/wiring axis once, as `axis · pill`
     * rows in the pane's own freshness-pill vocabulary. Built as `text` VDOM nodes with `title`
     * attributes, never an `html` string.
     * @param {Object} record The drilled-in FleetAgent record (never null here).
     * @param {Object} sources `SourceHealth.normalizeFleetSources` output.
     * @param {Object} display `SourceHealth.resolveFleetDisplayState` output `{reason, state}`.
     * @protected
     */
    renderStateLedger(record, sources, display) {
        const
            me       = this,
            ledger   = me.getReference('detail-ledger'),
            exitLine = display.reason === 'stopped'
                ? SeatExitReason.cardLine(record.exitReason, {now: Number.isFinite(me.now) ? me.now : Date.now()})
                : null,
            rows     = [],
            row      = (axis, word, tone, title) => rows.push(
                {tag: 'span', cls: ['fm-ledger-axis'], text: axis},
                {tag: 'span', cls: ['fm-freshness', tone], text: word, ...(title ? {title} : {})}
            );

        row('session', exitLine?.head ?? stateLabel(display.state, display.reason),
            display.state === 'sleeping' ? 'is-sleeping'
                : display.state === 'ok' || display.state === 'idle' ? 'is-fresh'
                    : display.reason === 'unobserved' ? 'is-unobserved' : 'is-stale',
            exitLine?.title ?? stateMeaning(display.state, display.reason));

        const participation = Participation.stateOf(record);

        participation !== null && row('status', participation.replace(/_/g, ' '),
            participation === 'active' ? 'is-fresh' : participation === 'unobserved' ? 'is-unobserved' : 'is-stale',
            Participation.detailOf(record, me.rosterObservedAt));

        const sleepView = SeatSleep.describe(record.sleep, {now: Number.isFinite(me.now) ? me.now : Date.now()});

        sleepView && row('sleep', sleepView.ledgerText, 'is-sleeping', sleepView.title);

        Telltale.describeTelltaleReadout({throttle: record.throttle, wake: record.wake})
            .forEach(({axis, reason, reported, state}) => {
                // capacity (the renamed throttle axis) is source-gated; wake states itself always
                if (axis === 'throttle' && !reported) {
                    return
                }

                const
                    label = axis === 'throttle' ? 'capacity' : axis,
                    word  = reported ? state : 'not reported',
                    tone  = !reported || state === 'unknown' ? 'is-unobserved'
                          : (state === 'on' || state === 'none') ? 'is-fresh' : 'is-stale';

                row(label, word, tone, reason || null)
            });

        const
            sourceLabels = {runtime: 'runtime', repoStatus: 'repository', roster: 'roster'},
            sourceOrder  = ['runtime', 'repoStatus', 'roster'];

        sourceOrder.forEach(key => {
            const
                fact  = sources[key],
                wired = fact.state === 'wired',
                word  = wired ? `wired · ${fact.confidence}` : fact.state.replace(/-/g, ' ');

            row(sourceLabels[key], word, wired ? 'is-fresh' : 'is-unobserved', fact.source || null)
        });

        ledger.vdom.cn = rows;
        ledger.update()
    }

    /**
     * @summary Resolves one pane's freshness source via {@link AgentOS.view.fleet.detail.StatusPanesContainer#resolvePaneSource}.
     * @param {String|Object} key              Pane key or options object `{key, explicitLedger, record}`.
     * @param {Object|null}   [explicitLedger] The `paneLedgers` entry, if any.
     * @param {Object}        [record]         The drilled-in FleetAgent record.
     * @returns {{descriptor: (Object|null), ledger: (Object|null)}}
     * @protected
     */
    resolvePaneSource(key, explicitLedger, record) {
        return this.getReference('detail-panes').resolvePaneSource(
            Neo.isObject(key) ? key : {explicitLedger, key, record}
        )
    }

    /**
     * @summary Renders each pane's freshness chip and body via {@link AgentOS.view.fleet.detail.StatusPanesContainer#applyPaneFreshness}.
     * @protected
     */
    applyPaneFreshness() {
        return this.getReference('detail-panes').applyPaneFreshness()
    }

    /**
     * @summary Renders one pane's body via {@link AgentOS.view.fleet.detail.StatusPanesContainer#renderPaneBody}.
     * @param {String} key    Pane key.
     * @param {Object} record The drilled-in FleetAgent record (never null here).
     * @protected
     */
    renderPaneBody(key, record) {
        return this.getReference('detail-panes').renderPaneBody(key, record)
    }
}

export default Neo.setupClass(AgentDetail);
