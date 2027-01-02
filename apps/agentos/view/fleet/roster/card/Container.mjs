import AgentCardController                  from './Controller.mjs';
import AgentCardPresence                    from '../../../../util/AgentCardPresence.mjs';
import AgentFreshness                       from '../../../../util/AgentFreshness.mjs';
import Button                               from '../../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import CardControlStatus                    from '../../../../util/CardControlStatus.mjs';
import Container                            from '../../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import FamilyRail                           from '../../shared/FamilyRailComponent.mjs';
import FamilyTokens                         from '../../../../util/FamilyTokens.mjs';
import Image                                from '../../../../../../node_modules/neo.mjs/src/component/Image.mjs';
import NameSlot                             from '../../../../util/NameSlot.mjs';
import OpenWorkSeat                         from '../../../../util/OpenWorkSeat.mjs';
import Participation                        from '../../../../util/Participation.mjs';
import SeatDependencies                     from '../../../../util/SeatDependencies.mjs';
import SeatExitReason                       from '../../../../util/SeatExitReason.mjs';
import SeatSleep                            from '../../../../util/SeatSleep.mjs';
import SessionRotation                      from '../../../../util/SessionRotation.mjs';
import SourceHealth                         from '../../../../util/SourceHealth.mjs';
import StateDot, {stateLabel, stateMeaning} from '../../shared/StateDotComponent.mjs';
import Telltale                             from '../../../../util/Telltale.mjs';

/**
 * @summary The resident card: the cockpit's atom — the evolved-D/synthesis composition rendering
 * one `FleetAgent` record into a container-query responsive card anatomy.
 *
 * Composes the class-based fleet primitives (`FamilyRail` + `StateDot`) with a profile avatar (or
 * family-inked monogram via {@link AgentOS.util.AgentCardPresence}), a two-line identity column,
 * contextual actions, a current-lane row, sleep/rotation lines, an exception-only source strip,
 * and the control-status surface ({@link AgentOS.util.CardControlStatus}). Responsive to the
 * card's own width via CSS `@container`, layout-blind to docking.
 *
 * **Data-driven from its `record`** — one {@link AgentOS.model.FleetAgent} record (a row of the
 * shared {@link AgentOS.store.FleetRoster} Store) is the card's single data surface. Live field
 * changes flow `record.set()` → the store's `recordChange` → {@link AgentOS.view.fleet.roster.List}
 * → {@link #applyRecord}, updating child components in place without re-keying.
 *
 * @class AgentOS.view.fleet.roster.card.Container
 * @extends Neo.container.Base
 */
class AgentCard extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.card.Container'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.card.Container',
        /**
         * @member {String} ntype='fm-agent-card'
         * @protected
         */
        ntype: 'fm-agent-card',
        /**
         * @member {String[]} baseCls=['fm-agent-card']
         */
        baseCls: ['fm-agent-card'],
        /**
         * Turns the actions-slot buttons into a single `lifecycleIntent` event (the B4 emit) and
         * owns the card's aging timers. See {@link AgentOS.view.fleet.roster.card.Controller}.
         * @member {Neo.controller.Component} controller=AgentCardController
         * @reactive
         */
        controller: AgentCardController,
        /**
         * The anatomy — head (avatar · identity[name-line · state-line] · actions) · work-row (lane) ·
         * sleep · rotation · source strip · control status. Each referenced child is fed from the
         * record by {@link #applyRecord}; FamilyRail is positioned by CSS as a 3px left accent rail.
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            module   : FamilyRail,
            flex     : 'none',
            reference: 'family-rail'
        }, {
            ntype : 'container',
            cls   : ['fm-card-head'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'center'},

            items: [{
                module   : Image,
                cls      : ['fm-card-avatar'],
                flex     : 'none',
                reference: 'card-avatar'
            }, {
                // the avatar keeper's other half: a record without a face shows the name's initials
                // on the family ink in the SAME slot (the width modes size both alike), so the
                // browser's broken-image glyph can never stand in for a resident
                ntype    : 'component',
                cls      : ['fm-card-monogram'],
                flex     : 'none',
                hidden   : true,
                reference: 'card-monogram',
                role     : 'img'
            }, {
                ntype    : 'container',
                cls      : ['fm-card-identity'],
                flex     : 1,
                reference: 'identity',
                layout   : {ntype: 'vbox', align: 'stretch'},

                items: [{
                    // ONE row, the state line's policy: the line wraps and the CSS shows its first
                    // row only, so the chip and the engine tag stay where they fit beside the name
                    // and leave WHOLE where they do not. Item order = priority.
                    ntype    : 'container',
                    cls      : ['fm-card-name-line'],
                    flex     : 'none',
                    reference: 'name-line',
                    layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},

                    items: [{
                        // the resident's name — plain identity text. The card's host list item (`li`)
                        // is the selection/drill target; `flex: '0 1 auto'` keeps CSS ellipsis intact.
                        ntype    : 'component',
                        cls      : ['fm-card-name'],
                        flex     : '0 1 auto',
                        reference: 'card-name'
                    }, {
                        // the name-slot provenance chip, density-calibrated (applyRecord writes it)
                        ntype    : 'component',
                        flex     : 'none',
                        reference: 'name-provenance'
                    }, {
                        // the engine tag — lives beside the name at regular+, hides at narrow (CSS)
                        ntype    : 'component',
                        cls      : ['fm-card-engine'],
                        flex     : 'none',
                        reference: 'card-engine'
                    }]
                }, {
                    // ONE row at every width: the line wraps, and the CSS shows its first row only — a
                    // member the row cannot hold leaves WHOLE, from the end, never under the verbs.
                    // Item order below is the line's priority order.
                    ntype    : 'container',
                    cls      : ['fm-card-state-line'],
                    flex     : 'none',
                    reference: 'state-line',
                    layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},

                    items: [{
                        module   : StateDot,
                        flex     : 'none',
                        reference: 'state-dot'
                    }, {
                        // visible State line (WCAG 1.4.1) via the same closed-set stateLabel as the dot;
                        // severity adds weight via `fm-state-hot`, never a hue on the word.
                        ntype    : 'component',
                        cls      : ['fm-card-state'],
                        flex     : 'none',
                        reference: 'card-state'
                    }, {
                        // open ACP permission-question indicator: hidden when count is 0/null;
                        // clicking jumps straight to this seat's conversation pane.
                        module   : Button,
                        cls      : ['fm-card-asking'],
                        flex     : 'none',
                        handler  : 'onAskingClick',
                        hidden   : true,
                        iconCls  : 'fa-solid fa-circle-question',
                        reference: 'card-asking',
                        ui       : 'secondary'
                    }, {
                        // S2 telltale: ONE compound chip for both axes, hidden while nominal.
                        ntype    : 'component',
                        cls      : ['fm-card-telltale'],
                        flex     : 'none',
                        hidden   : true,
                        reference: 'card-telltale'
                    }, {
                        // open-work chip: held PR count + worst named (OpenWorkSeat), hidden when none/unknown.
                        ntype    : 'component',
                        cls      : ['fm-card-open-work'],
                        flex     : 'none',
                        hidden   : true,
                        reference: 'card-open-work'
                    }, {
                        // presence band (AgentCardPresence): observed who_is_online band, hidden otherwise.
                        ntype    : 'component',
                        cls      : ['fm-card-presence'],
                        flex     : 'none',
                        hidden   : true,
                        reference: 'card-presence'
                    }, {
                        // presentational beacon words (AgentCardPresence): band glyph + aria speak the facet.
                        ntype    : 'component',
                        cls      : ['fm-card-beacon'],
                        flex     : 'none',
                        hidden   : true,
                        reference: 'card-beacon',
                        vdom     : {'aria-hidden': 'true'}
                    }, {
                        // open-lane count badge (right-pinned via CSS); null count = no badge.
                        ntype    : 'component',
                        cls      : ['fm-card-lane-count'],
                        flex     : 'none',
                        hidden   : true,
                        reference: 'card-lane-count'
                    }]
                }]
            }, {
                ntype    : 'container',
                cls      : ['fm-card-control-verbs'],
                flex     : 'none',
                reference: 'control-verbs',
                layout   : {ntype: 'hbox', align: 'center'},

                items: [{
                    // ONE power toggle — start when off, stop when running or canceling a preparing Start.
                    module   : Button,
                    cls      : ['fm-card-action'],
                    handler  : 'onToggleLifecycle',
                    reference: 'control-toggle'
                }, {
                    // restart is meaningful only while running — a stopped resident starts via the toggle.
                    module   : Button,
                    action   : 'restart',
                    cls      : ['fm-card-action', 'fm-card-action-restart'],
                    handler  : 'onLifecycleIntent',
                    hidden   : true,
                    iconCls  : 'fa-solid fa-rotate',
                    reference: 'control-restart'
                }]
            }]
        }, {
            ntype : 'container',
            cls   : ['fm-card-work-row'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'start'},

            items: [{
                // current lane — leading claim age + verbatim subject inside CSS clamp.
                ntype    : 'component',
                cls      : ['fm-card-lane'],
                flex     : 1,
                reference: 'card-lane'
            }]
        }, {
            // intentional sleep: calm resting badge/line when asleep; hidden when awake (zero pixels).
            ntype    : 'component',
            cls      : ['fm-card-sleep'],
            flex     : 'none',
            hidden   : true,
            reference: 'card-sleep'
        }, {
            // seat's session rotation (renderRotationLine): hidden for a quiet seat.
            ntype    : 'component',
            cls      : ['fm-card-rotation'],
            hidden   : true,
            reference: 'card-rotation'
        }, {
            // ONE honest source word-line: exception-only (nominal earns zero pixels).
            ntype    : 'component',
            cls      : ['fm-card-strip'],
            reference: 'source-strip',
            role     : 'status',
            vdom     : {'aria-label': 'Source health'}
        }, {
            // honest control round-trip surface (CardControlStatus): hidden until active.
            ntype    : 'component',
            cls      : ['fm-card-control-status'],
            reference: 'control-status',
            role     : 'status',
            hidden   : true
        }],
        /**
         * Injected wall clock for relative lane-age rendering; `null` uses `Date.now()`.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * The card's data surface: an {@link AgentOS.model.FleetAgent} record (store-backed, live) or a
         * plain field bag with the same keys (dock-blueprint snapshot). `agentId` is the DURABLE
         * identity; every other field is display state over it.
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * The shared roster read's state; a retained row cannot prove current launch admission.
         * @member {String|null} rosterState_=null
         * @reactive
         */
        rosterState_: null
    }

    /**
     * @summary Delegates to {@link AgentOS.util.AgentCardPresence.monogramFor}.
     * @param {String|null} name The resolved name-slot text.
     * @returns {String}
     */
    static monogramFor(name) {
        return AgentCardPresence.monogramFor(name)
    }

    /**
     * Triggered when the injected wall clock advances; the lane and the admission words age without a
     * roster record change.
     * @param {Number|null} value    The new injected wall-clock timestamp.
     * @param {Number|null} oldValue The previous injected wall-clock timestamp.
     * @protected
     */
    afterSetNow(value, oldValue) {
        this.isConstructed && this.applyRecord()
    }

    /**
     * Triggered after the record config changed — a card re-seated onto a different record (or a
     * dock-restored snapshot bag) re-renders in place.
     * @param {Object|null} value    The new FleetAgent record or snapshot bag.
     * @param {Object|null} oldValue The previous record.
     * @protected
     */
    afterSetRecord(value, oldValue) {
        this.isConstructed && this.applyRecord()
    }

    /**
     * @summary Withdraw admission guidance when the shared roster read loses freshness.
     * @param {String|null} value    The new roster state.
     * @param {String|null} oldValue The previous roster state.
     * @protected
     */
    afterSetRosterState(value, oldValue) {
        this.isConstructed && this.applyRecord()
    }

    /**
     * @summary Render the record onto the card's referenced children, in place.
     *
     * Projects display state onto rail, avatar/monogram, identity, presence/beacon
     * ({@link AgentOS.util.AgentCardPresence}), lane/sleep/rotation, telltale, open-work chip,
     * answered-abnormal source strip ({@link AgentOS.util.SourceHealth}), and control-status row
     * ({@link AgentOS.util.CardControlStatus}).
     */
    applyRecord() {
        let me     = this,
            record = me.record;

        if (!record) {
            me.controller?.stopLaneAging();
            me.controller?.stopAdmissionAging();
            return
        }

        let controlReason      = record.controlReason ?? null,
            pendingAction      = record.pendingAction ?? null,
            sources            = SourceHealth.normalizeFleetSources(record.sources),
            summary            = SourceHealth.summarizeAnsweredAbnormal(record.sources),
            runtimeWired       = sources.runtime.state === 'wired',
            recordState        = record.state ?? 'off',
            resolved           = SourceHealth.resolveFleetDisplayState(record),
            preparation        = SeatDependencies.liveLine(record.dependencyOutcomes),
            cancel             = SeatDependencies.cancelState(record),
            displayState       = pendingAction === 'stop' || cancel
                ? 'stopping'
                : pendingAction || preparation
                    ? 'starting'
                    : resolved.state,
            reason             = pendingAction || preparation ? null : resolved.reason,
            now                = Number.isFinite(me.now) ? me.now : Date.now(),
            exitLine           = reason === 'stopped' ? SeatExitReason.cardLine(record.exitReason, {now}) : null,
            hot                = displayState === 'wedged' || displayState === 'limited',
            disabled           = (Boolean(pendingAction) && !(preparation && pendingAction !== 'stop')) || !runtimeWired || controlReason?.kind === 'unauthorized',
            displayFamily      = FamilyTokens.resolveDisplayFamily(record.family, record.harnessType),
            cardState          = me.getReference('card-state'),
            presenceBand       = me.getReference('card-presence'),
            beaconChip         = me.getReference('card-beacon'),
            {band, beacon}     = AgentCardPresence.describe(record.presence),
            nameSlot           = NameSlot.resolveNameSlot(record),
            nameEl             = me.getReference('card-name'),
            provenance         = me.getReference('name-provenance'),
            chip               = NameSlot.describeNameProvenance(nameSlot.provenance.state),
            laneCount          = Number.isInteger(record.openLaneCount) && record.openLaneCount > 0 ? record.openLaneCount : null,
            lanePhrase         = laneCount === null ? null : `${laneCount} open ${laneCount === 1 ? 'lane' : 'lanes'}`,
            laneBadge          = me.getReference('card-lane-count'),
            telltale           = me.getReference('card-telltale'),
            telltaleDesc       = Telltale.describeTelltale({throttle: record.throttle, wake: record.wake}),
            askingChip         = me.getReference('card-asking'),
            askingCount        = Number.isInteger(record.pendingPermissionCount) && record.pendingPermissionCount > 0 ? record.pendingPermissionCount : 0,
            openWorkChip       = me.getReference('card-open-work'),
            openWork           = OpenWorkSeat.describe(record.openWork),
            strip              = me.getReference('source-strip'),
            face               = record.avatarUrl || null,
            monogram           = me.getReference('card-monogram'),
            familyClass        = FamilyTokens.familyClass(displayFamily) ?? 'fm-family-unclassified',
            toggle             = me.getReference('control-toggle'),
            restart            = me.getReference('control-restart'),
            cancelStart        = Boolean(preparation) && pendingAction !== 'stop',
            refusal            = recordState === 'off' && !preparation ? record.launchRefusal ?? null : null,
            controlStatus      = me.getReference('control-status'),
            statusLine         = CardControlStatus.resolve({
                record,
                recordState,
                resolved,
                sources,
                rosterState: me.rosterState,
                disabled,
                pendingAction,
                controlReason,
                preparation,
                cancel,
                exitLine,
                now
            });

        me.getReference('family-rail').family = displayFamily;

        me.getReference('state-dot').set({
            // a pulse means a first-hand observation: an ok state pulses only when the runtime fact is
            // OBSERVED, never when merely inferred (state-honesty — the dot never overclaims liveness)
            live : displayState === 'ok' && sources.runtime.confidence === 'observed',
            state: displayState
        });

        cardState.set({
            cls : hot ? ['fm-card-state', 'fm-state-hot'] : ['fm-card-state'],
            text: stateLabel(displayState)
        });
        cardState.changeVdomRootKey('title', [exitLine?.head ?? stateMeaning(displayState, reason), reason === 'benched' ? Participation.detailOf(record) : null].filter(Boolean).join(' · ') || null);

        presenceBand.set({
            cls   : band.cls,
            hidden: band.hidden,
            text  : band.text
        });
        presenceBand.changeVdomRootKey('aria-label', band.ariaLabel);
        presenceBand.changeVdomRootKey('title', band.title);

        beaconChip.set({
            cls   : beacon.cls,
            hidden: beacon.hidden,
            text  : beacon.text
        });
        beaconChip.changeVdomRootKey('title', beacon.title);

        // the name slot: the folded display name as MUTABLE DISPLAY STATE over the durable id
        nameEl.text = nameSlot.text;
        nameEl[nameSlot.isFallback ? 'addCls' : 'removeCls']('fm-card-name-id');
        nameEl.changeVdomRootKey('title', nameSlot.text);

        provenance.set({cls: chip.cls, hidden: chip.hidden, text: chip.text});

        if (!chip.hidden) {
            provenance.changeVdomRootKey('title', nameSlot.provenance.label);
            provenance.changeVdomRootKey('aria-label', nameSlot.provenance.label)
        }

        me.getReference('card-engine').text = record.engineTag ?? '';

        me.refreshLaneLine(record, sources.lane);
        me.renderSleepLine(record, now);
        me.renderRotationLine(record, now);

        laneBadge.set({
            hidden: laneCount === null,
            text  : laneCount === null ? '' : `${laneCount} ${laneCount === 1 ? 'lane' : 'lanes'}`
        });
        laneBadge.changeVdomRootKey('aria-label', lanePhrase);
        laneBadge.changeVdomRootKey('data-count', laneCount);
        laneBadge.changeVdomRootKey('title', lanePhrase);

        telltale.set({hidden: telltaleDesc.hidden, text: telltaleDesc.text});
        telltale.changeVdomRootKey('aria-label', telltaleDesc.ariaLabel);
        telltale.changeVdomRootKey('data-mark', telltaleDesc.hidden ? null : telltaleDesc.mark);
        telltale.changeVdomRootKey('title', telltaleDesc.title);

        if (askingChip) {
            let askingText  = askingCount === 1 ? 'Asking' : `Asking (${askingCount})`,
                askingLabel = askingCount > 0
                    ? `Open ${nameSlot.text} conversation — ${askingCount === 1 ? '1 permission question waiting' : `${askingCount} permission questions waiting`}`
                    : null;

            askingChip.set({
                hidden: askingCount === 0,
                text  : askingCount > 0 ? askingText : ''
            });
            askingChip.changeVdomRootKey('aria-label', askingLabel);
            askingChip.changeVdomRootKey('data-count', askingCount > 0 ? askingCount : null);
            askingChip.changeVdomRootKey('title', askingLabel)
        }

        openWorkChip.set({
            cls   : ['fm-card-open-work', ...(openWork.stale ? ['is-stale'] : [])],
            hidden: openWork.hidden,
            text  : openWork.text
        });
        openWorkChip.changeVdomRootKey('aria-label', openWork.ariaLabel);
        openWorkChip.changeVdomRootKey('title', openWork.title);

        strip.set({
            cls   : ['fm-card-strip', `fm-strip-${summary.level}`],
            hidden: summary.level === 'ok',
            text  : summary.level === 'ok' ? '' : summary.text
        });
        strip.changeVdomRootKey('aria-label', summary.ariaLabel);

        // avatar keeper: face renders the image; faceless hides it (removeDom) and renders the monogram
        me.getReference('card-avatar').set({
            alt   : record.displayName ?? '',
            hidden: !face,
            src   : face
        });

        monogram.set({
            cls   : ['fm-card-monogram', familyClass],
            hidden: Boolean(face)
        });
        monogram.changeVdomRootKey('data-initials', AgentCardPresence.monogramFor(nameSlot.text));
        monogram.changeVdomRootKey('aria-label', nameSlot.text);

        toggle.set({disabled: disabled || Boolean(refusal), iconCls: recordState === 'off' && !preparation ? 'fa-solid fa-play' : 'fa-solid fa-stop'});
        restart.set({disabled, hidden: recordState === 'off'});

        // accessible names must reach the DOM via the vdom root (`ariaLabel` is not a Neo config)
        toggle.changeVdomRootKey('aria-label', `${cancelStart ? 'Cancel start' : recordState === 'off' && !preparation ? 'Start' : 'Stop'} ${nameSlot.text}`);
        restart.changeVdomRootKey('aria-label', `Restart ${nameSlot.text}`);
        toggle.changeVdomRootKey('title', cancelStart
            ? cancel === 'unanswered'
                ? 'Cancel this Start again: the Fleet has not answered the first request.'
                : 'Cancel this Start: the Fleet stops its installs and does not launch the seat.'
            : refusal ?? (!runtimeWired || sources.runtime.confidence === 'inferred' ? sources.runtime.reason : null));

        // admission words that change on their own name their instant; the controller re-applies then
        me.controller?.scheduleAdmissionAging(statusLine.admissionUntil, now);
        restart.changeVdomRootKey('title', statusLine.restartTitle);
        me[statusLine.live ? 'addCls' : 'removeCls']('fm-control-live');

        controlStatus.set({
            cls   : statusLine.cls,
            hidden: statusLine.hidden,
            text  : statusLine.text
        });
        controlStatus.changeVdomRootKey('title', statusLine.title);

        me.update()
    }

    /**
     * @summary Populate the referenced child surfaces once constructed (the anatomy exists from static
     * config; its content is record-derived).
     * @param {...*} args Arguments forwarded to `super.onConstructed`.
     */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.applyRecord()
    }

    /**
     * @summary Re-renders only the lane child and starts or stops its age ticker from the current
     * record's source and claim facts.
     * @param {Object|null} [record=this.record] The FleetAgent record to project.
     * @param {Object|null} [laneSource=null]    Optional pre-normalized `sources.lane` fact.
     * @returns {Boolean} true when the current record has a wired, valid lane claim to age.
     * @protected
     */
    refreshLaneLine(record=this.record, laneSource=null) {
        let me = this,
            active, source;

        if (!record) {
            me.controller?.stopLaneAging();
            return false
        }

        source = laneSource ?? SourceHealth.normalizeFleetSources(record.sources).lane;
        active = me.renderLaneLine(record, source);

        if (active) {
            me.controller?.startLaneAging()
        } else {
            me.controller?.stopLaneAging()
        }

        return active
    }

    /**
     * @summary Renders the claim as inert text (no disclosure affordance on a non-interactive node),
     * with the claim age leading in dim ink and the subject reading verbatim inside the CSS clamp.
     * @param {Object} record     The FleetAgent record.
     * @param {Object} laneSource Normalized `sources.lane` fact.
     * @returns {Boolean} true when this wired subject has a parseable claim instant.
     * @protected
     */
    renderLaneLine(record, laneSource) {
        let me         = this,
            laneLine   = typeof record.laneLine === 'string' ? record.laneLine : null,
            claimedMs  = typeof record.laneClaimedAt === 'string' ? Date.parse(record.laneClaimedAt) : NaN,
            hasSubject = laneSource?.state === 'wired' && Boolean(laneLine?.trim()),
            active     = hasSubject && Number.isFinite(claimedMs),
            now        = Number.isFinite(me.now) ? me.now : Date.now(),
            ageMs      = active ? now - claimedMs : NaN,
            claimAge   = Number.isFinite(ageMs) ? AgentFreshness.formatAge(ageMs) : null,
            laneText   = laneSource?.state === 'wired' ? laneLine?.trim() ? laneLine : 'no lane claimed' : laneLine,
            suffix     = active && claimAge ? ` · claimed ${claimAge}` : '',
            lane       = me.getReference('card-lane');

        lane.vdom.cn = active && claimAge
            ? [
                {tag: 'span', cls: ['fm-lane-age'], text: `${claimAge} · `},
                {tag: 'span', text: laneText}
            ]
            : [{tag: 'span', text: laneText}];
        lane.changeVdomRootKey('title', hasSubject ? `${laneLine}${suffix}` : null);
        lane.update();

        return active
    }

    /**
     * @summary Renders the seat's rotation line from `record.rotation` in the words
     * {@link AgentOS.util.SessionRotation#describe} gives the journal too. The state rides the cls
     * (`fm-rotation-<state>`), and a rotation without words hides the line.
     * @param {Object} record The FleetAgent record.
     * @param {Number} now    The card's wall clock, for the viewer-time words.
     * @protected
     */
    renderRotationLine(record, now) {
        let line  = this.getReference('card-rotation'),
            words = SessionRotation.describe(record.rotation, {now});

        line.set({
            cls   : ['fm-card-rotation', ...(words ? [`fm-rotation-${words.state}`] : [])],
            hidden: !words,
            text  : words?.text ?? null
        });
        line.changeVdomRootKey('title', words?.title ?? null)
    }

    /**
     * @summary Renders the seat's calm sleeping badge/line from `record.sleep`, or hides it when awake.
     * @param {Object} record The FleetAgent record.
     * @param {Number} now    The card's wall clock, for viewer-time formatting.
     * @protected
     */
    renderSleepLine(record, now) {
        let badge = this.getReference('card-sleep'),
            words = SeatSleep.describe(record.sleep, {now});

        badge.set({
            hidden: !words,
            text  : words ? `☾ ${words.cardText}` : ''
        });
        badge.changeVdomRootKey('aria-label', words?.ariaLabel ?? null);
        badge.changeVdomRootKey('title', words?.title ?? null)
    }

    /**
     * @summary Cancels the card's active lane-age wait via its controller.
     * @protected
     */
    stopLaneAging() {
        this.controller?.stopLaneAging()
    }
}

export default Neo.setupClass(AgentCard);
