import {setup} from '../../../../../../../setup.mjs';

const appName = 'FleetAgentCardTest';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: appName
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import Instance       from '../../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';

test.describe('Fleet cockpit AgentCard — resident card rendering its roster record (#14755)', () => {
    let AgentCard, FleetAgent, Store;

    const
        stores          = [],
        observedSources = {
            roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}
        },
        observedLane = {source: 'memory-core:mailbox', state: 'wired', confidence: 'observed'};

    // a real store-backed record — the production shape (an AgentOS.store.FleetRoster row). The
    // store mirrors FleetRoster's keyProperty (the collection default 'id' would shadow the model's).
    const makeRecord = data => {
        const row   = {...data, sources: data.sources === undefined ? observedSources : data.sources},
              store = Neo.create(Store, {keyProperty: 'agentId', model: FleetAgent, data: [row]});

        stores.push(store);

        return store.get(data.agentId)
    };

    const createCard = data => Neo.create(AgentCard, {appName, record: makeRecord(data), rosterState: 'live'});

    // in the cockpit composition the GRID routes the store's recordChange to the card; standalone
    // card units drive the same seam directly: mutate the record, then apply it.
    const applySet = (card, values) => {
        card.record.set(values);
        card.applyRecord()
    };

    test.beforeAll(async () => {
        AgentCard  = (await import('../../../../../../../../../apps/agentos/view/fleet/roster/card/Container.mjs')).default;
        FleetAgent = (await import('../../../../../../../../../apps/agentos/model/FleetAgent.mjs')).default;
        Store      = (await import('../../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    test.afterAll(() => {
        stores.forEach(store => store.destroy());
        stores.length = 0
    });

    test('is a data-driven card composing the class primitives + the avatar — one record surface, zero providers', () => {
        const card = createCard({
            agentId: 'vega', avatarUrl: 'vega.png', displayName: 'Vega', family: 'claude', engineTag: 'opus-4.8', state: 'wedged'
        });

        // the roster record is the single data surface (no per-card state.Provider)
        expect(card.record.agentId).toBe('vega');
        expect(card.stateProvider ?? null).toBeNull();

        // composes the class primitives (FamilyRail + StateDot) and the avatar Image, fed from the record
        expect(card.down({ntype: 'fm-family-rail'}).family).toBe('claude');
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('wedged');
        expect(card.down({ntype: 'image'}).src).toBe('vega.png');
        expect(card.down({reference: 'card-name'}).text).toBe('Vega');
        expect(card.down({reference: 'card-engine'}).text).toBe('opus-4.8');

        card.destroy()
    });

    test('a plain field-bag record renders the same snapshot — the dock-blueprint restore shape', () => {
        const card = Neo.create(AgentCard, {appName, record: {agentId: 'ghost', displayName: 'Ghost', sources: observedSources, state: 'ok'}});

        expect(card.down({reference: 'card-name'}).text).toBe('Ghost');
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('ok');

        card.destroy()
    });

    test('the roster card names no filesystem path, for any harness family: seat facts live on the Agent Detail', () => {
        const
            repoPath = '/Users/Shared/agents/neo-opus-ada/neomjs/neo',
            card     = createCard({agentId: 'ada', displayName: 'Ada', harnessType: 'claude-desktop', repoPath, repoSlug: 'neomjs/neo', state: 'ok'}),
            rendered = () => JSON.stringify(card.vdom);

        expect(card.getReference('card-repo')).toBeFalsy();

        for (const harnessType of ['claude-desktop', 'codex-desktop', 'codex', 'claude-code']) {
            applySet(card, {harnessType});
            expect(rendered(), harnessType).not.toContain(repoPath);
            expect(rendered(), harnessType).not.toContain('Open in the Code tab')
        }

        card.destroy()
    });

    test('the presence band renders ONLY an observed band and clears to hidden — absence of signal, never a verdict', () => {
        const card = createCard({
            agentId : 'clio',
            state   : 'off',
            presence: {source: 'fleet:presenceState', state: 'online', confidence: 'observed', lastSeenAt: '2026-08-09T11:00:00.000Z'}
        });

        const band = () => card.down({reference: 'card-presence'});

        // an OBSERVED band renders beside the honest session state — never fused into it
        expect(band().hidden).toBe(false);
        expect(band().text).toBe('◉ online');
        expect(band().cls).toEqual(['fm-card-presence']);
        expect(band().vdom['aria-label']).toBeFalsy();
        expect(band().vdom.title).toBeFalsy();
        expect(card.down({reference: 'card-state'}).text).toBe('offline');

        // the producer degrades to unknown → the band disappears entirely (no fabricated offline)
        applySet(card, {presence: {source: 'fleet:presenceState', state: 'unknown', confidence: 'none', lastSeenAt: null, reason: 'presence read failed'}});
        expect(band().hidden).toBe(true);

        // an out-of-vocabulary band is refused at the render layer too — the closed-set discipline
        applySet(card, {presence: {source: 'fleet:presenceState', state: 'levitating', confidence: 'observed', lastSeenAt: null}});
        expect(band().hidden).toBe(true);

        card.destroy()
    });

    test('the beacon facet: an active band with no beacon or a stale one marks the band and earns ONE word beside it; fresh, unobserved and an older Brain (no field) earn none — the band label untouched (#112)', () => {
        const presenceOf = (state, beacon, extra = {}) => ({source: 'fleet:presenceState', state, confidence: 'observed', lastSeenAt: '2026-08-09T11:00:00.000Z', ...(beacon !== undefined && {beacon}), ...extra}),
              card       = createCard({agentId: 'clio', state: 'ok', presence: presenceOf('fresh', 'absent')}),
              band       = () => card.down({reference: 'card-presence'}),
              chip       = () => card.down({reference: 'card-beacon'});

        // the seat graded fresh from durable activity while no hook ever beaconed: the band's ring
        // hollows out (the carrier at every card width), the band speaks it, the words spell it out
        expect(band().text).toBe('◌ fresh');
        expect(band().cls).toEqual(['fm-card-presence', 'fm-card-presence-beacon-absent']);
        expect(band().vdom['aria-label']).toBe('Presence: fresh. No turn-presence beacon.');
        expect(band().vdom.title).toContain('no turn-presence beacon');
        expect(chip().hidden).toBe(false);
        expect(chip().text).toBe('beacon absent');
        expect(chip().cls).toEqual(['fm-card-beacon', 'fm-card-beacon-absent']);
        expect(chip().vdom.title).toContain('no turn-presence beacon');
        expect(chip().vdom['aria-hidden'], 'the band speaks the facet once; the words are presentational').toBe('true');

        applySet(card, {presence: presenceOf('recent', 'stale')});
        expect(band().text).toBe('◎ recent');
        expect(band().cls).toEqual(['fm-card-presence', 'fm-card-presence-beacon-stale']);
        expect(band().vdom['aria-label']).toBe('Presence: recent. Turn-presence beacon stale.');
        expect(band().vdom.title).toContain('past its horizon');
        expect(chip().text).toBe('beacon stale');
        expect(chip().cls).toEqual(['fm-card-beacon', 'fm-card-beacon-stale']);
        expect(chip().vdom.title).toContain('past its horizon');

        // the raw plane verdicts an older adapter still emits count as active too
        applySet(card, {presence: presenceOf('idle', 'absent')});
        expect(chip().text).toBe('beacon absent');
        expect(band().text).toBe('◌ idle');

        // both presence exceptions at once: one band, one spoken sentence, one title
        const since = Date.parse('2026-08-09T10:55:00.000Z');

        applySet(card, {presence: presenceOf('fresh', 'absent', {validationState: 'stale-validated', since})});
        expect(band().text).toBe('◌ fresh · validation stale');
        expect(band().cls).toEqual(['fm-card-presence', 'fm-card-presence-stale', 'fm-card-presence-beacon-absent']);
        expect(band().vdom['aria-label']).toBe('Presence: fresh. Provider validation stale. No turn-presence beacon.');
        expect(band().vdom.title).toContain(`Provider validation stale since ${new Date(since).toISOString()}`);
        expect(band().vdom.title).toContain('no turn-presence beacon');

        for (const [state, beacon] of [['active-turn', 'fresh'], ['fresh', 'unobserved'], ['fresh', undefined], ['fresh', 'glowing']]) {
            applySet(card, {presence: presenceOf(state, beacon)});
            expect(chip().hidden, `${state} / ${beacon}`).toBe(true);
            expect(chip().text, `${state} / ${beacon}`).toBe('');
            expect(band().hidden, 'the band is untouched by the facet').toBe(false);
            expect(band().text.startsWith('◉ '), `${state} / ${beacon}: the ring stays filled`).toBe(true);
            expect(band().cls, `${state} / ${beacon}`).toEqual(['fm-card-presence']);
            expect(band().vdom['aria-label'], `${state} / ${beacon}`).toBeFalsy();
            expect(band().vdom.title, `${state} / ${beacon}`).toBeFalsy()
        }

        card.destroy()
    });

    test('an inactive seat has no hook to be silent: the word never appears with dark, benched or never-connected, nor under a degraded producer — and a fresh beacon clears it without residue', () => {
        const card = createCard({agentId: 'clio', state: 'off', presence: {source: 'fleet:presenceState', state: 'dark', confidence: 'observed', lastSeenAt: null, beacon: 'absent'}}),
              band = () => card.down({reference: 'card-presence'}),
              chip = () => card.down({reference: 'card-beacon'});

        for (const state of ['dark', 'benched', 'neverConnected']) {
            applySet(card, {presence: {source: 'fleet:presenceState', state, confidence: 'observed', lastSeenAt: null, beacon: 'absent'}});
            expect(chip().hidden, state).toBe(true);
            expect(band().text.startsWith('◉ '), `${state}: the ring stays filled — the facet is never read`).toBe(true);
            expect(band().cls, state).toEqual(['fm-card-presence'])
        }

        // a degraded producer renders no band and no word — the facet is never read past a missing observation
        applySet(card, {presence: {source: 'fleet:presenceState', state: 'unknown', confidence: 'none', lastSeenAt: null, reason: 'presence read failed', beacon: 'unobserved'}});
        expect(chip().hidden).toBe(true);
        expect(band().hidden).toBe(true);

        // the seat comes alive without a beacon, then its hooks beacon: the mark and the word appear and clear
        applySet(card, {presence: {source: 'fleet:presenceState', state: 'fresh', confidence: 'observed', lastSeenAt: null, beacon: 'absent'}});
        expect(chip().hidden).toBe(false);
        expect(band().text).toBe('◌ fresh');
        applySet(card, {presence: {source: 'fleet:presenceState', state: 'active-turn', confidence: 'observed', lastSeenAt: null, beacon: 'fresh'}});
        expect(chip().hidden).toBe(true);
        expect(chip().cls).toEqual(['fm-card-beacon']);
        expect(chip().vdom.title).toBeFalsy();
        expect(band().text).toBe('◉ active turn');
        expect(band().cls).toEqual(['fm-card-presence']);
        expect(band().vdom['aria-label']).toBeFalsy();
        expect(band().vdom.title).toBeFalsy();

        card.destroy()
    });

    test('the pipeline: a fixture DTO row carrying the facet reaches the rendered word through the real roster mapping — nothing re-derived on the way', async () => {
        const {default: FleetCockpitController} = await import('../../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs'),
              mapped = FleetCockpitController.prototype.mapRosterRow({
                  id       : 'clio',
                  lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
                  sources  : observedSources,
                  presence : {source: 'fleet:presenceState', state: 'fresh', confidence: 'observed', lastSeenAt: '2026-09-04T22:00:00.000Z', beacon: 'absent'}
              }),
              card   = createCard(mapped);

        expect(mapped.presence.beacon, 'the mapping passes the facet through untouched').toBe('absent');
        expect(card.down({reference: 'card-beacon'}).text).toBe('beacon absent');
        expect(card.down({reference: 'card-presence'}).text).toBe('◌ fresh');

        card.destroy()
    });

    // the provider-owned validation provenance, projected on the band: words + aria pair, and a
    // fresh observation clears class, text, aria-label AND title in one pass (the validation-provenance contract)
    test('stale validation is a visible presence exception and clears without residue', () => {
        const since = Date.parse('2026-08-09T10:55:00.000Z'),
              card  = createCard({
                  agentId : 'clio',
                  state   : 'off',
                  presence: {
                      source         : 'fleet:presenceState',
                      state          : 'fresh',
                      confidence     : 'observed',
                      lastSeenAt     : '2026-08-09T11:00:00.000Z',
                      validationState: 'stale-validated',
                      since
                  }
              }),
              band = () => card.down({reference: 'card-presence'});

        expect(band().hidden).toBe(false);
        expect(band().text).toBe('◉ fresh · validation stale');
        expect(band().cls).toContain('fm-card-presence-stale');
        expect(band().vdom['aria-label']).toBe('Presence: fresh. Provider validation stale.');
        expect(band().vdom.title).toBe(`Provider validation stale since ${new Date(since).toISOString()}`);

        applySet(card, {presence: {
            source    : 'fleet:presenceState',
            state     : 'fresh',
            confidence: 'observed',
            lastSeenAt: '2026-08-09T11:05:00.000Z'
        }});

        expect(band().text).toBe('◉ fresh');
        expect(band().cls).not.toContain('fm-card-presence-stale');
        expect(band().vdom['aria-label']).toBeFalsy();
        expect(band().vdom.title).toBeFalsy();

        card.destroy()
    });

    test('the chip names every deviating axis and carries the ledger\'s a11y pair — asserted on the RENDERED node', () => {
        const card = createCard({
            agentId : 'vega',
            state   : 'ok',
            wake    : {source: 'fleet:wakeState', state: 'off', confidence: 'observed'},
            throttle: {source: 'fleet:throttleState', state: 'rate-limited', confidence: 'observed'}
        });

        const chip = card.down({reference: 'card-telltale'});

        // ONE chip for two simultaneous exceptions — the incident this answers had both at once, and
        // the density contract buys pixels with exceptions, so two must not cost two chips
        expect(chip.hidden).toBe(false);
        // every deviation names its AXIS: a bare `rate-limited` saves six characters and costs the
        // reader the question the chip exists to answer. Deterministic wake-before-throttle.
        expect(chip.text).toBe('wake off · throttle rate-limited');

        // a screen-reader user gets the chip ONLY through aria-label; the hover answers the axis the
        // chip had no room for, without a drill-in
        expect(chip.vdom['aria-label']).toBe('Telltale: wake off, throttle rate-limited');
        expect(chip.vdom.title).toBe('wake: off · throttle: rate-limited');

        card.destroy()
    });

    test('a recovered agent clears the chip AND its labels — no stale claim on an invisible node', () => {
        const card = createCard({
            agentId: 'vega', state: 'ok',
            wake   : {source: 'fleet:wakeState', state: 'off', confidence: 'observed'}
        });

        expect(card.down({reference: 'card-telltale'}).hidden).toBe(false);

        applySet(card, {wake: {source: 'fleet:wakeState', state: 'on', confidence: 'observed'}});

        const chip = card.down({reference: 'card-telltale'});

        // hiding the node is not enough: a stale aria-label survives on a hidden element and is still
        // read out, so the screen reader would report a wake failure on an agent that is now fine
        expect(chip.hidden).toBe(true);
        expect(chip.vdom['aria-label']).toBeFalsy();
        expect(chip.vdom.title).toBeFalsy();

        card.destroy()
    });

    test('the state line is ONE wrapping row in priority order: the exception follows the word, the badge leaves first', () => {
        const card = createCard({agentId: 'vega', state: 'ok'}),
              line = card.down({reference: 'state-line'});

        // the stylesheet shows the wrapped line's first row only, so a member the row cannot hold
        // leaves whole from the END: the item order IS the priority, and the row's height is the
        // stylesheet's only while the identity column does not stretch the line
        expect(line.layout.wrap).toBe('wrap');
        expect(line.flex).toBe('none');
        expect(line.items.map(item => item.reference)).toEqual([
            'state-dot', 'card-state', 'card-asking', 'card-telltale', 'card-open-work', 'card-presence', 'card-beacon', 'card-lane-count'
        ]);

        card.destroy()
    });

    test('the open-work chip counts the seat\'s held PRs with the worst named, and clears whole when nothing is held', () => {
        const card = createCard({agentId: 'vega', state: 'ok', openWork: {count: 2, worst: 'red', stale: false, observedAt: null}}),
              chip = () => card.down({reference: 'card-open-work'});

        expect(chip().hidden).toBe(false);
        expect(chip().text).toBe('2 PRs · red');
        expect(chip().vdom['aria-label']).toBe('Open work: 2 pull requests on this seat, worst: red.');
        expect(chip().vdom.title).toBe('2 pull requests on this seat · worst: red');
        expect(chip().cls).not.toContain('is-stale');

        // nothing held, or a read that cannot say: no chip and no stale label on the hidden node
        applySet(card, {openWork: null});

        expect(chip().hidden).toBe(true);
        expect(chip().text).toBe('');
        expect(chip().vdom['aria-label']).toBeFalsy();
        expect(chip().vdom.title).toBeFalsy();

        card.destroy()
    });

    test('a stale open-work chip dims its plate and says so in its words', () => {
        const card = createCard({agentId: 'vega', state: 'ok', openWork: {count: 1, worst: 'review-due', stale: true, observedAt: null}}),
              chip = card.down({reference: 'card-open-work'});

        expect(chip.cls).toContain('is-stale');
        expect(chip.text).toBe('1 PR · review due');
        expect(chip.vdom['aria-label']).toBe('Open work: 1 pull request on this seat, worst: review due, stale.');

        card.destroy()
    });

    test('the name line is ONE wrapping row whose first member may shrink: the name ellipsizes, the chip and the tag leave whole', () => {
        const card = createCard({agentId: 'vega', displayName: 'Alexander Constantine Maximilianus', state: 'ok'}),
              line = card.down({reference: 'name-line'}),
              name = () => card.down({reference: 'card-name'});

        expect(line.layout.wrap).toBe('wrap');
        expect(line.flex).toBe('none');
        expect(line.items.map(item => item.reference)).toEqual(['card-name', 'name-provenance', 'card-engine']);

        // a flex config is an inline style: 'none' on the name silenced the stylesheet's ellipsis at
        // every card width, and an ancestor cut the name mid-glyph instead
        expect(name().flex).toBe('0 1 auto');

        // an ellipsized name stays reachable in full, and follows a rename in place
        expect(name().vdom.title).toBe('Alexander Constantine Maximilianus');

        applySet(card, {displayName: 'Alex'});
        expect(name().vdom.title).toBe('Alex');

        card.destroy()
    });

    test('the badge and the chip carry their narrow forms beside the whole text — the stylesheet picks the form, never the card', () => {
        const card = createCard({
            agentId      : 'vega',
            openLaneCount: 23,
            state        : 'ok',
            wake         : {source: 'fleet:wakeState', state: 'suppressed', confidence: 'observed'},
            throttle     : {source: 'fleet:throttleState', state: 'overage', confidence: 'observed'}
        });

        const badge = () => card.down({reference: 'card-lane-count'}),
              chip  = () => card.down({reference: 'card-telltale'});

        // the text stays the whole phrase at every width; the number alone is the narrow form, and
        // the title and aria pair speak the phrase in both
        expect(badge().text).toBe('23 lanes');
        expect(badge().vdom['data-count']).toBe(23);
        expect(badge().vdom['aria-label']).toBe('23 open lanes');
        expect(badge().vdom.title).toBe('23 open lanes');

        expect(chip().text).toBe('wake suppressed · throttle overage');
        expect(chip().vdom['data-mark']).toBe('w·t');

        applySet(card, {openLaneCount: 1, wake: {source: 'fleet:wakeState', state: 'on', confidence: 'observed'}});

        expect(badge().vdom['data-count']).toBe(1);
        expect(badge().vdom.title).toBe('1 open lane');
        expect(chip().vdom['data-mark']).toBe('t');

        // a withdrawn report and a recovered agent leave no residue a narrow form could render
        applySet(card, {openLaneCount: null, throttle: {source: 'fleet:throttleState', state: 'none', confidence: 'observed'}});

        expect(badge().hidden).toBe(true);
        expect(badge().vdom['data-count']).toBeFalsy();
        expect(badge().vdom['aria-label']).toBeFalsy();
        expect(badge().vdom.title).toBeFalsy();
        expect(chip().hidden).toBe(true);
        expect(chip().vdom['data-mark']).toBeFalsy();

        card.destroy()
    });

    test('the source strip summarizes health in place; absent runtime renders the dot offline and never pulses (#15536)', () => {
        const card     = createCard({agentId: 'vega', state: 'ok'}),
              beforeId = card.id,
              strip    = card.down({reference: 'source-strip'}),
              stripId  = strip.id,
              stateDot = card.down({ntype: 'fm-state-dot'});

        // all sources wired + observed → nominal earns ZERO pixels (the exception-only strip: the
        // permanent "all sources nominal" line carried no operator meaning — the operator verdict
        // this partition ships); the dot pulses live
        expect(strip.hidden).toBe(true);
        expect(strip.text).toBe('');
        expect(stateDot.state).toBe('ok');
        expect(stateDot.live).toBe(true);

        // repo ANSWERED-missing with a retained cause + runtime not-wired: only the answered
        // abnormality renders (name + reason — the rendered-exception bar), while the not-wired
        // runtime is expected absence — zero pixels on the strip exactly as it carries zero
        // attention weight (ONE interpretation). The dot resolves offline, its word naming the
        // reason (Fleet supervises nothing here — never a benched verdict), the control cluster
        // disables — in place.
        applySet(card, {sources: {
            roster    : {source: 'fleet:listAgents',    state: 'wired',     confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'missing',   confidence: 'none', reason: 'no repository status answered for this agent'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none', reason: 'runtime probe refused'}
        }});

        expect(card.id).toBe(beforeId);
        expect(card.down({reference: 'source-strip'}).id).toBe(stripId);   // same instance, updated in place
        expect(strip.hidden).toBe(false);   // an ANSWERED abnormality is the exception the strip exists for
        expect(strip.text).toBe('Repository not nominal · no repository status answered for this agent');
        expect(strip.vdom['aria-label']).toBe('Source health: Repository not nominal. Repository: no repository status answered for this agent.');
        expect(strip.cls).toContain('fm-strip-bad');
        expect(stateDot.state).toBe('off');
        expect(card.down({reference: 'card-state'}).text).toBe('offline');
        expect(stateDot.live).toBe(false);
        expect(card.down({reference: 'control-toggle'}).iconCls).toBe('fa-solid fa-stop');
        expect(card.down({reference: 'control-toggle'}).disabled).toBe(true);
        expect(card.down({reference: 'control-restart'}).hidden).toBe(false);
        expect(card.down({reference: 'control-restart'}).disabled).toBe(true);
        // the runtime-source gating is shown by the disabled controls + the strip, NOT duplicated in the
        // control-status line (which is reserved for the control round-trip: pending / timeout / rejected)
        expect(card.down({reference: 'control-status'}).hidden).toBe(true);

        // all wired again (runtime merely INFERRED): the strip recovers to zero pixels and the
        // controls re-enable, but the dot does NOT pulse — an inferred runtime is ok, not a live
        // observation
        applySet(card, {sources: {
            ...observedSources,
            runtime: {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'inferred'}
        }});
        expect(strip.hidden).toBe(true);
        expect(stateDot.state).toBe('ok');
        expect(stateDot.live).toBe(false);
        expect(card.down({reference: 'control-toggle'}).disabled).toBe(false);

        card.destroy()
    });

    test('the toggle states the runtime fact\'s own reason when that fact closes it or infers its state; an observed runtime needs none', () => {
        const
            external = 'no fleet process record: this agent runs outside fleet supervision',
            inferred = 'no fleet process record: this fleet is the seat\'s only launcher, so it is stopped',
            card     = createCard({agentId: 'vega', state: 'off', sources: {
                ...observedSources,
                runtime: {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none', reason: external}
            }}),
            toggle   = card.down({reference: 'control-toggle'});

        expect(toggle.disabled).toBe(true);
        expect(toggle.vdom.title).toBe(external);

        applySet(card, {sources: {
            ...observedSources,
            runtime: {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'inferred', reason: inferred}
        }});
        expect(toggle.disabled).toBe(false);
        expect(toggle.vdom.title).toBe(inferred);

        applySet(card, {sources: observedSources, state: 'ok'});
        expect(toggle.vdom.title).toBeFalsy();

        card.destroy()
    });

    test('a seat the Fleet refuses to start shows Start closed in the Fleet\'s words before the click; a benched seat\'s state names the operator\'s date and reason (#568)', () => {
        const
            refusal = 'the seat is benched by the operator',
            card    = createCard({
                agentId            : 'preview',
                state              : 'off',
                launchRefusal      : refusal,
                participationStatus: 'operator_benched',
                participationReason: 'the preview model behind this chair ended',
                participationSince : '2026-10-01T00:00:00.000Z'
            }),
            toggle  = card.down({reference: 'control-toggle'});

        expect([toggle.disabled, toggle.vdom.title]).toEqual([true, refusal]);
        expect(card.down({reference: 'card-state'}).vdom.title).toBe('benched by the operator · since 2026-10-01 · the preview model behind this chair ended');

        // the refusal gone, Start opens again; a running seat's Stop is never closed by a start refusal
        applySet(card, {launchRefusal: null, participationStatus: 'active', participationReason: null, participationSince: null});
        expect([toggle.disabled, toggle.vdom.title ?? null]).toEqual([false, null]);

        applySet(card, {launchRefusal: refusal, state: 'ok'});
        expect(toggle.disabled).toBe(false);

        card.destroy()
    });

    test('ADR-0032: avatar/name/engine are display state over the durable id — a record write re-renders in place, never a re-key', () => {
        const card     = createCard({agentId: 'vega', displayName: 'Vega', avatarUrl: 'a.png', engineTag: 'opus-4.8', state: 'ok'});
        const beforeId = card.id;

        applySet(card, {displayName: 'Vega (renamed)', avatarUrl: 'b.png', engineTag: 'fable-5'});

        // the SAME instance — identity is the durable agentId, not the presentation
        expect(card.id).toBe(beforeId);
        expect(card.record.agentId).toBe('vega');
        expect(card.down({reference: 'card-name'}).text).toBe('Vega (renamed)');
        expect(card.down({ntype: 'image'}).src).toBe('b.png');
        expect(card.down({reference: 'card-engine'}).text).toBe('fable-5');
        // a display-state change never disturbs the session-state axis
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('ok');

        card.destroy()
    });

    test('family rebind in place (§2.3.3) — a cross-family swap is the SAME resident, not a new self', () => {
        const card     = createCard({agentId: 'vega', family: 'claude', state: 'ok'});
        const beforeId = card.id;

        applySet(card, {family: 'gpt'});

        expect(card.id).toBe(beforeId);
        expect(card.down({ntype: 'fm-family-rail'}).family).toBe('gpt');

        card.destroy()
    });

    test('B4: a control fires one lifecycleIntent {action, agentId} — the forward seam Lane-C (C2) consumes; the card never calls the bridge (#14611)', () => {
        const card  = createCard({agentId: 'vega', state: 'off'});
        const fired = [];

        card.on('lifecycleIntent', data => fired.push(data));

        const verbs   = card.down({reference: 'control-verbs'});
        const toggle  = verbs.items[0];
        const restart = verbs.items[1];
        expect(restart.action).toBe('restart');

        // off → the toggle IS start (▶) and restart is hidden (a stopped resident starts via the toggle;
        // no disabled play beside a redundant restart)
        expect(toggle.iconCls).toBe('fa-solid fa-play');
        expect(restart.hidden).toBe(true);
        card.getController().onToggleLifecycle();
        expect(fired).toMatchObject([{action: 'start', agentId: 'vega'}]);

        // running → the SAME toggle is now stop (■) and restart appears
        fired.length = 0;
        applySet(card, {state: 'ok'});
        expect(toggle.iconCls).toBe('fa-solid fa-stop');
        expect(restart.hidden).toBe(false);
        card.getController().onToggleLifecycle();
        expect(fired).toMatchObject([{action: 'stop', agentId: 'vega'}]);

        // restart fires restart; the card never calls the bridge — that round-trip is Lane-C (B4÷C2)
        fired.length = 0;
        card.getController().onLifecycleIntent({component: restart});
        expect(fired).toMatchObject([{action: 'restart', agentId: 'vega'}]);

        card.destroy()
    });


    test('launch admission follows the real mapper/model/card and existing restart adapter', async () => {
        const {default: RosterRow} = await import('../../../../../../../../../apps/agentos/util/RosterRow.mjs'),
              {default: Adapter} = await import('../../../../../../../../../apps/agentos/util/FleetLifecycleIntentAdapter.mjs'),
              admission = {state: 'stale', reason: 'issuer-replaced', generation: null, since: null, servers: [], recent: []},
              mapped = RosterRow.mapRosterRow({
                  id: 'vega', displayName: 'Vega', sources: observedSources,
                  lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
                  launchAdmission: admission
              }),
              card = createCard(mapped),
              status = card.getReference('control-status'),
              restart = card.getReference('control-restart'),
              calls = [];
        let dispatched;

        expect(card.record.launchAdmission).toEqual(admission);
        expect(card.record.state).toBe('ok');
        expect(status.hidden).toBe(false);
        expect(status.text).toBe("Restart needed: its tools can't reconnect");
        expect(status.cls).toContain('is-restart-needed');
        expect(status.vdom.title).toContain('already-running tools may still work');
        expect(restart.disabled).toBe(false);
        expect(restart.vdom.title).toContain('Restart this seat');
        card.on('lifecycleIntent', intent => {
            dispatched = Adapter.handleFleetLifecycleIntent(intent, card.record, {
                bridge: {restartAgent: async id => { calls.push(id); return {status: 'running'} }}
            })
        });
        card.getController().onLifecycleIntent({component: restart});
        await dispatched;
        expect(calls).toEqual(['vega']);
        expect(card.record.pendingAction).toBeNull();
        expect(card.record.state).toBe('ok');

        applySet(card, {launchAdmission: {...admission, state: 'revoked', reason: 'stop-requested', generation: 'generation-a'}});
        expect(status.text).toBe("Restart needed: its tools can't reconnect");
        expect(status.cls).toContain('is-restart-needed');

        applySet(card, {pendingAction: 'start'});
        expect(status.cls).not.toContain('is-restart-needed');
        applySet(card, {pendingAction: null, controlReason: {action: 'start', kind: 'refused', reason: 'bad token', code: 'token-refused'}});
        expect(status.cls).not.toContain('is-restart-needed');
        applySet(card, {controlReason: null});

        applySet(card, {state: 'off'});
        expect(status.hidden).toBe(true);
        expect(restart.hidden).toBe(true);
        expect(restart.vdom.title).toBeFalsy();
        expect(status.vdom.title).toBeFalsy();
        card.destroy()
    });

    test('active admission names credential owners without turning Restart into a repair', () => {
        const snapshot = {
            state: 'active', reason: null, generation: 'generation-a', since: '2026-10-07T10:00:00Z',
            servers: [{key: 'memory-core', state: 'active', reason: null}], recent: []
        }, card = createCard({agentId: 'vega', state: 'ok', launchAdmission: snapshot}),
           status = card.getReference('control-status'), restart = card.getReference('control-restart');

        expect(status.hidden).toBe(true);
        for (const [code, owner, words] of [
            ['credential-unproven', 'seat-pat', "seat's repository credential"],
            ['credential-missing', 'plane-bearer', "seat's plane credential"]
        ]) {
            const failure = {at: '2026-10-07T10:01:00Z', server: 'memory-core', outcome: 'refused', code, reason: owner};
            applySet(card, {launchAdmission: {...snapshot, recent: [failure]}});
            expect(status.hidden).toBe(false);
            expect(status.text).toContain('Memory Core');
            expect(status.vdom.title).toContain(words);
            expect(status.vdom.title).toContain('restarting will not repair');
            expect(status.vdom.title).not.toMatch(/seat-pat|plane-bearer|credential-unproven/);
            expect(restart.vdom.title).toBeFalsy();
            expect(restart.disabled).toBe(false);
            expect(card.record.state).toBe('ok');

            // Another server's success cannot clear this server's warning.
            applySet(card, {launchAdmission: {...snapshot, recent: [failure, {
                at: '2026-10-07T10:02:00Z', server: 'knowledge-base', outcome: 'admitted', code: null, reason: null
            }]}});
            expect(status.hidden).toBe(false);
            // A later success on this server supersedes its retained failure in the audit.
            applySet(card, {launchAdmission: {...snapshot, recent: [failure, {
                at: '2026-10-07T10:03:00Z', server: 'memory-core', outcome: 'admitted', code: null, reason: null
            }]}});
            expect(status.hidden).toBe(true);
            expect(status.vdom.title).toBeFalsy()
        }
        card.destroy()
    });

    test('a proof the plane did not answer reads as waiting on the card, with the producer\'s diagnostic and no raw code; a later admitted entry clears it (#655)', () => {
        const snapshot = {
            state: 'active', reason: null, generation: 'generation-a', since: '2026-10-07T10:00:00Z',
            servers: [{key: 'memory-core', state: 'active', reason: null}], recent: []
        }, card = createCard({agentId: 'vega', state: 'ok', launchAdmission: snapshot}),
           status = card.getReference('control-status'),
           waiting = {at: new Date().toISOString(), server: 'memory-core', outcome: 'refused', code: 'proof-unavailable', reason: 'plane endpoint unreachable'};

        applySet(card, {launchAdmission: {...snapshot, recent: [waiting]}});
        expect(status.hidden).toBe(false);
        expect(status.text).toBe('New Memory Core connection waiting');
        expect(status.vdom.title).toContain('plane endpoint unreachable');
        expect(status.vdom.title).toContain('retries an unanswered proof');
        expect(status.vdom.title).not.toMatch(/proof-unavailable|plane-bearer/);
        expect(card.record.state).toBe('ok');

        // a reason outside the contract's public diagnostics never reaches the card
        applySet(card, {launchAdmission: {...snapshot, recent: [{...waiting, reason: 'UNRECOGNIZED_PROBE_SENTINEL'}]}});
        expect(status.text).toBe('New Memory Core connection waiting');
        expect(status.vdom.title).not.toMatch(/UNRECOGNIZED|\(/);

        applySet(card, {launchAdmission: {...snapshot, recent: [waiting, {
            at: new Date(Date.now() + 1000).toISOString(), server: 'memory-core', outcome: 'admitted', code: null, reason: null
        }]}});
        expect(status.hidden).toBe(true);
        card.destroy()
    });

    test('the waiting words age on the card\'s own wait: at the launcher\'s budget they turn to still unanswered with no record change; the wait retires with the words and with the card (#655)', async () => {
        const
            first      = Date.parse('2026-10-07T10:00:10.000Z'),
            snapshot   = {
                state: 'active', reason: null, generation: 'generation-a', since: '2026-10-07T10:00:00Z',
                servers: [{key: 'memory-core', state: 'active', reason: null}], recent: []
            },
            unanswered = at => ({at: new Date(at).toISOString(), server: 'memory-core', outcome: 'refused', code: 'proof-unavailable', reason: 'plane endpoint unreachable'}),
            waits      = [],
            originalNow = Date.now;
        let now = first + 59_000;

        Date.now = () => now;
        try {
            const
                card    = createCard({agentId: 'vega', state: 'ok', launchAdmission: snapshot}),
                status  = card.getReference('control-status'),
                restart = card.getReference('control-restart');

            card.timeout = (ms, {signal} = {}) => new Promise((resolve, reject) => {
                const wait = {ms, signal, resolve, reject};
                waits.push(wait);
                signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
            });

            // three answers of one run: the wait is measured from the run's first answer, not its latest
            applySet(card, {launchAdmission: {...snapshot, recent: [unanswered(first), unanswered(first + 30_000), unanswered(first + 59_000)]}});
            expect(status.text).toBe('New Memory Core connection waiting');
            expect(restart.vdom.title).toBeFalsy();
            expect(waits).toHaveLength(1);
            expect(waits[0].ms).toBe(1_000);

            // the same line applied again arms no second wait
            card.applyRecord();
            expect(waits).toHaveLength(1);
            expect(waits[0].signal.aborted).toBe(false);

            const record = card.record;
            now += 1_000;
            waits[0].resolve();
            await Promise.resolve();
            await Promise.resolve();
            expect(card.record).toBe(record);
            expect(status.text).toBe('New Memory Core connection still unanswered');
            expect(status.vdom.title).toContain('Restart this seat');
            expect(restart.vdom.title).toContain('Restart this seat');
            expect(waits).toHaveLength(1);

            // a later admitted entry clears the words; a new run arms its own wait, retired with the card
            applySet(card, {launchAdmission: {...snapshot, recent: [unanswered(first), {
                at: new Date(now).toISOString(), server: 'memory-core', outcome: 'admitted', code: null, reason: null
            }]}});
            expect(status.hidden).toBe(true);
            expect(waits).toHaveLength(1);
            applySet(card, {launchAdmission: {...snapshot, recent: [unanswered(now)]}});
            expect(status.text).toBe('New Memory Core connection waiting');
            expect(waits).toHaveLength(2);
            expect(waits[1].ms).toBe(60_000);
            card.destroy();
            expect(waits[1].signal.aborted).toBe(true)
        } finally {
            Date.now = originalNow
        }
    });

    test('the injected clock ages the admission words too: past the budget they turn to still unanswered with the record unchanged (#655)', () => {
        const
            first  = Date.parse('2026-10-07T10:00:10.000Z'),
            card   = createCard({agentId: 'vega', state: 'ok', launchAdmission: {
                state: 'active', reason: null, generation: 'generation-a', since: '2026-10-07T10:00:00Z',
                servers: [{key: 'memory-core', state: 'active', reason: null}],
                recent: [{at: new Date(first).toISOString(), server: 'memory-core', outcome: 'refused', code: 'proof-unavailable', reason: 'plane endpoint unreachable'}]
            }}),
            status = card.getReference('control-status'),
            record = card.record;

        card.now = first + 59_000;
        expect(status.text).toBe('New Memory Core connection waiting');
        card.now = first + 60_000;
        expect(card.record).toBe(record);
        expect(status.text).toBe('New Memory Core connection still unanswered');
        card.destroy()
    });


    test('enabled per-server revocation is distinct from an intentionally disabled MCP server', async () => {
        const {default: RosterRow} = await import('../../../../../../../../../apps/agentos/util/RosterRow.mjs'),
              snapshot = {
                  state: 'active', reason: null, generation: 'generation-a', since: '2026-10-07T10:00:00Z',
                  servers: [{key: 'memory-core', state: 'revoked', reason: 'server-disabled'}], recent: []
              },
              row = mcpServers => ({
                  id: 'vega', displayName: 'Vega', agent: {id: 'vega', forge: 'github', mcpServers},
                  lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
                  sources: observedSources, launchAdmission: snapshot
              }),
              card = createCard(RosterRow.mapRosterRow(row({'memory-core': false}))),
              status = card.getReference('control-status'), restart = card.getReference('control-restart');
        expect(status.hidden).toBe(true);
        applySet(card, RosterRow.mapRosterRow(row({'memory-core': true})));
        expect(status.hidden).toBe(false);
        expect(status.text).toContain('Memory Core');
        expect(restart.vdom.title).toContain('Restart this seat');
        expect(card.record.state).toBe('ok');

        applySet(card, RosterRow.mapRosterRow({...row(null), launchAdmission: {
            ...snapshot, servers: [{key: 'memory-core', state: 'revoked', reason: 'plan-changed'}]
        }}));
        expect(status.hidden).toBe(false);
        expect(restart.vdom.title).toContain('Restart this seat');
        applySet(card, RosterRow.mapRosterRow({...row(null), launchAdmission: {
            ...snapshot, servers: [{key: 'memory-core', state: 'revoked', reason: 'credential-missing'}]
        }}));
        expect(status.text).toContain('credential');
        expect(status.vdom.title).toContain('cannot repair');
        expect(restart.vdom.title).toBeFalsy();


        const workflowSnapshot = {...snapshot, servers: [{key: 'github-workflow', state: 'revoked', reason: 'server-disabled'}]};
        applySet(card, RosterRow.mapRosterRow({...row(null), agent: {id: 'vega', forge: 'gitlab', mcpServers: null}, launchAdmission: workflowSnapshot}));
        expect(status.hidden).toBe(true);
        applySet(card, RosterRow.mapRosterRow({...row(null), agent: {id: 'vega', forge: 'github', mcpServers: null}, launchAdmission: workflowSnapshot}));
        expect(status.hidden).toBe(false);
        applySet(card, RosterRow.mapRosterRow({...row(null), agent: {id: 'another-seat', forge: 'github', mcpServers: null}}));
        expect(status.hidden).toBe(true);

        applySet(card, RosterRow.mapRosterRow({...row(null), agent: undefined}));
        expect(status.hidden).toBe(true);
        expect(restart.vdom.title).toBeFalsy();
        card.destroy()
    });

    test('admission guidance clears on new snapshots, source loss and seat replacement without overriding existing status', () => {
        const snapshot = {
            state: 'active', reason: null, generation: 'generation-a', since: '2026-10-07T10:00:00Z',
            servers: [{key: 'memory-core', state: 'active', reason: null}],
            recent: [{at: '2026-10-07T10:01:00Z', server: 'memory-core', outcome: 'refused', code: 'credential-unproven', reason: 'seat-pat'}]
        }, card = createCard({agentId: 'vega', state: 'ok', launchAdmission: snapshot}),
           status = card.getReference('control-status'), restart = card.getReference('control-restart');

        for (const launchAdmission of [null, {state: 'unexpected'}, {state: 'none'}, {
            ...snapshot, generation: 'generation-b', since: '2026-10-07T10:02:00Z'
        }, {...snapshot, recent: []}]) {
            applySet(card, {launchAdmission});
            expect(status.hidden).toBe(true);
            expect(restart.vdom.title).toBeFalsy()
        }
        applySet(card, {launchAdmission: {...snapshot, state: 'reserved', recent: []}});
        expect(status.text).toContain('Preparing');
        expect(restart.vdom.title).toBeFalsy();
        applySet(card, {launchAdmission: snapshot});
        expect(status.hidden).toBe(false);
        card.rosterState = 'stale';
        expect(status.hidden).toBe(true);
        card.rosterState = 'live';
        expect(status.hidden).toBe(false);
        applySet(card, {sources: {...observedSources, runtime: {...observedSources.runtime, confidence: 'inferred'}}});
        expect(status.hidden).toBe(true);
        applySet(card, {sources: observedSources, pendingAction: 'restart'});
        expect(status.text).toBe('restart…');
        applySet(card, {pendingAction: null, controlReason: {action: 'restart', kind: 'unauthorized', reason: 'not allowed'}});
        expect(status.text).toContain('not allowed');
        expect(restart.disabled).toBe(true);
        applySet(card, {controlReason: null, sessionFolder: {state: 'wrong', expected: '/seat', observed: '/elsewhere'}});
        expect(status.text).toContain('wrong folder');
        applySet(card, {sessionFolder: {state: 'pending', expected: '/seat'}});
        expect(status.text).toContain('Memory Core');
        card.record = makeRecord({agentId: 'ada', state: 'ok'});
        expect(status.hidden).toBe(true);
        expect(restart.vdom.title).toBeFalsy();
        card.destroy()
    });

    test('RA-2 a11y: the icon-only inline verbs carry a CONTEXTUAL, subject-named aria-label on the vdom ROOT — not the no-op `ariaLabel` config (#15536)', () => {
        // The ⋯ overflow menu was dropped on operator UX direction (2026-07-19): a generic 3-dots trigger
        // read as "no one knows what that means", so the narrow row keeps the REAL Start/Stop + Restart
        // glyphs inline. They are icon-only (`.neo-button-text` is display:none), so the aria-label IS
        // their only accessible name — and it must reach the DOM through the vdom ROOT (changeVdomRootKey),
        // because `ariaLabel` is undeclared in Neo and sets a memory property with ZERO DOM effect (this
        // arm falsifies the memory-only claim). The power verb is CONTEXTUAL, matching the toggle; every
        // verb names its subject (the FM roster names what it acts on).
        const card = createCard({agentId: 'vega', state: 'off'});

        const toggle  = card.down({reference: 'control-toggle'}),
              restart = card.down({reference: 'control-restart'});

        // off → the toggle's DOM name is "Start <subject>"; restart names its subject too. The trailing
        // subject (non-empty after the verb) proves the roster names WHAT it acts on, not a bare verb.
        expect(toggle.vdom['aria-label']).toMatch(/^Start .+/);
        expect(restart.vdom['aria-label']).toMatch(/^Restart .+/);

        // running → the SAME toggle's DOM name flips to "Stop <subject>" — read from the live record, so
        // the accessible name tracks state without a second control (the state itself is shown on the card)
        applySet(card, {state: 'ok'});
        expect(toggle.vdom['aria-label']).toMatch(/^Stop .+/);

        card.destroy()
    });

    test('selection ownership: the resident name is plain identity text, never a second drill control', () => {
        const card = createCard({agentId: 'vega', displayName: 'Vega', state: 'ok'});

        // The host list's real li is the one selection/drill target. Keeping the name as a plain
        // Component prevents two competing keyboard/click seams inside one row; lifecycle verbs
        // remain the card's only native controls.
        const name = card.down({reference: 'card-name'});

        expect(name.ntype).toBe('component');
        expect(name.vdom.tag).toBeUndefined();
        expect(name.text).toBe('Vega');
        expect(card.getController().onCardSelect).toBeUndefined();

        card.destroy()
    });

    test('a11y shape (gate-1): the card is content inside the host li; only lifecycle verbs are native Buttons (#14619)', () => {
        const card = createCard({agentId: 'vega', displayName: 'Vega', state: 'ok'});

        // The List owns semantic HTML (`ul > li`) and selection. The AgentCard is only the li's
        // product surface, so it must not duplicate the implicit listitem role or add a tab stop.
        expect(card.vdom.role).toBeUndefined();
        expect(card.vdom.tabIndex ?? null).toBeNull();
        expect(card.vdom['aria-label'] ?? null).toBeNull();

        const
            name    = card.down({reference: 'card-name'}),
            toggle  = card.down({reference: 'control-toggle'}),
            restart = card.down({reference: 'control-restart'});

        expect(name.ntype).toBe('component');
        expect(name.text).toBe('Vega');
        expect(toggle.vdom.tag).toBe('button');
        expect(restart.vdom.tag).toBe('button');

        // the accessible name is record-derived display state — a rename updates it in place (never a re-key)
        applySet(card, {displayName: 'Vega (renamed)'});
        expect(name.text).toBe('Vega (renamed)');

        card.destroy()
    });

    test('B4 honest state: a pending action disables every verb + renders it pending; a controlReason renders the reason — no optimistic success (#14611)', () => {
        const card   = createCard({agentId: 'vega', state: 'idle'});
        const verbs  = () => card.down({reference: 'control-verbs'}).items;
        const status = () => card.down({reference: 'control-status'});

        // idle + nothing pending: the power toggle is enabled, the status line is hidden
        expect(verbs()[0].disabled).toBe(false);
        expect(status().hidden).toBe(true);

        // Lane-C set a verb in flight → controls disabled (no second intent mid-round-trip); pending rendered
        applySet(card, {pendingAction: 'restart'});
        expect(verbs().every(button => button.disabled)).toBe(true);
        expect(status().hidden).toBe(false);
        expect(status().text).toBe('restart…');

        // Lane-C rejected it → the honest reason renders; never an optimistic success
        applySet(card, {controlReason: {action: 'restart', kind: 'rejected', reason: 'harness offline'}, pendingAction: null});
        expect(status().hidden).toBe(false);
        expect(status().text).toBe('⚠ rejected: harness offline');

        // control-status-priority: a NEW attempt takes visual priority over a stale reason (the
        // clear-on-new-intent nuance, render side)
        applySet(card, {pendingAction: 'start'});
        expect(status().text).toBe('start…');

        card.destroy()
    });

    test('a Start refused by a memory import that did not converge shows the Brain\'s own words, never parsed (#521 AC-4)', () => {
        const
            card   = createCard({agentId: 'mnemosyne', state: 'off'}),
            status = () => card.down({reference: 'control-status'}),
            reason = 'the memory import did not converge: the source holds no memory to copy. The seat does not start.';

        applySet(card, {controlReason: {action: 'start', kind: 'rejected', reason}, pendingAction: null});

        expect(status().hidden).toBe(false);
        expect(status().text).toBe(`⚠ rejected: ${reason}`);
        // the one-line status ellipsizes; its title repeats the whole refusal
        expect(status().vdom.title).toBe(`⚠ rejected: ${reason}`);

        card.destroy()
    });

    test('the status row ends a Start with where its session opened: the wrong folder, not yet, or unknown; never the path (#522)', () => {
        const
            expected = '/seats/vega/neomjs/neo',
            card     = createCard({agentId: 'vega', state: 'ok', harnessType: 'claude-desktop'}),
            status   = () => card.down({reference: 'control-status'});

        // AC-1: one line with one next-action word; the card names no path, not even in its title
        applySet(card, {sessionFolder: {state: 'wrong', expected, observed: '/Users/vega/elsewhere'}});
        expect(status().hidden).toBe(false);
        expect(status().text).toBe('session opened in the wrong folder · reopen');
        expect(status().cls).toContain('is-session-wrong');
        expect(status().vdom.title).not.toContain('/');
        expect(card.cls).toContain('fm-control-live');

        // AC-2: pending and unknown read as themselves
        applySet(card, {sessionFolder: {state: 'pending', expected}});
        expect(status().text).toBe('session not opened yet · open the folder');
        applySet(card, {sessionFolder: {state: 'unknown', expected, reason: 'the session records could not be read'}});
        expect(status().text).toBe('session folder unknown: the session records could not be read');

        // a live round-trip outranks "not yet" and "unknown", which a live seat contradicts...
        applySet(card, {pendingAction: 'restart'});
        expect(status().text).toBe('restart…');
        applySet(card, {pendingAction: null, controlReason: {action: 'start', kind: 'rejected', reason: 'harness offline'}});
        expect(status().text).toBe('⚠ rejected: harness offline');

        // ...but never a confirmed wrong folder: a live seat in the wrong folder is the failure itself
        applySet(card, {controlReason: null, pendingAction: 'restart', sessionFolder: {state: 'wrong', expected, observed: '/Users/vega/elsewhere'}});
        expect(status().text).toBe('session opened in the wrong folder · reopen');
        expect(status().cls).toContain('is-session-wrong');

        // ok adds no line, and AC-3: a row without the fact renders nothing new
        for (const sessionFolder of [{state: 'ok', expected}, {state: 'ok', expected, next: {state: 'ok'}}, null]) {
            applySet(card, {pendingAction: null, sessionFolder});
            expect(status().hidden).toBe(true);
            expect(card.cls).not.toContain('fm-control-live')
        }

        // Hand-moved session (state ok) with next unset or wrong lights up attention styling on the card without a path
        applySet(card, {pendingAction: null, sessionFolder: {state: 'ok', expected, next: {state: 'unset'}}});
        expect(status().hidden).toBe(false);
        expect(status().text).toBe('next session has no folder · pick folder');
        expect(status().cls).toContain('is-session-wrong');
        expect(status().vdom.title).not.toContain('/');

        applySet(card, {pendingAction: null, sessionFolder: {state: 'ok', expected, next: {state: 'wrong', observed: '/Users/vega/elsewhere'}}});
        expect(status().text).toBe('next session: wrong folder · pick folder');
        expect(status().cls).toContain('is-session-wrong');
        expect(status().vdom.title).not.toContain('/');

        // next unknown stays in Detail only (card stays hidden)
        applySet(card, {pendingAction: null, sessionFolder: {state: 'ok', expected, next: {state: 'unknown', reason: 'the seat has no Local Storage store yet'}}});
        expect(status().hidden).toBe(true);
        expect(card.cls).not.toContain('fm-control-live');

        card.destroy()
    });

    test('a Start the Fleet reports installing refines the pending label with its count, the toggle cancels it, and a sent cancel reads canceling (#616)', () => {
        const
            card    = createCard({agentId: 'vega', displayName: 'Vega', state: 'off'}),
            status  = () => card.down({reference: 'control-status'}),
            toggle  = () => card.down({reference: 'control-verbs'}).items[0],
            fired   = [],
            live    = [
                {repoSlug: 'neomjs/neo',             state: 'installing'},
                {repoSlug: 'neomjs/neo-agent-brain', state: 'installed'},
                {repoSlug: 'neomjs/create-app',      state: 'installing'}
            ];

        card.on('lifecycleIntent', data => fired.push(data));

        // this cockpit's Start is pending and the Fleet reports its installs: the count refines `start…`
        applySet(card, {pendingAction: 'start', dependencyOutcomes: live});
        expect(status().text).toBe('start… preparing dependencies (1/3 done)');
        expect(status().vdom.title).toBe('neomjs/neo: installing · neomjs/neo-agent-brain: prepared · neomjs/create-app: installing');
        expect(card.down({reference: 'card-state'}).text).toBe('starting');

        // the power verb cancels the Start: open although a Start is pending, stop icon, its own name, a stop intent
        expect(toggle().disabled).toBe(false);
        expect(toggle().iconCls).toBe('fa-solid fa-stop');
        expect(toggle().vdom['aria-label']).toBe('Cancel start Vega');
        card.getController().onToggleLifecycle();
        expect(fired).toMatchObject([{action: 'stop', agentId: 'vega'}]);

        // live progress lost while the Start is pending: the plain pending label, and the verb closes again
        applySet(card, {dependencyOutcomes: null});
        expect(status().text).toBe('start…');
        expect(toggle().disabled).toBe(true);
        expect(toggle().vdom['aria-label']).toBe('Start Vega');
        applySet(card, {dependencyOutcomes: live});

        // the Fleet's report is an answer: it replaces the local timeout's "no answer yet"
        applySet(card, {pendingAction: null, controlReason: {action: 'start', kind: 'timeout', reason: 'start timed out after 30000ms'}});
        expect(status().text).toBe('start… preparing dependencies (1/3 done)');

        // and without it the local timeout speaks again
        applySet(card, {dependencyOutcomes: null});
        expect(status().text).toBe('start… no answer yet');
        applySet(card, {dependencyOutcomes: live});

        // a sent cancel closes the verb and says so until the Start settles
        applySet(card, {controlReason: null, pendingAction: 'stop'});
        expect(status().text).toBe('canceling start…');
        expect(toggle().disabled).toBe(true);
        expect(card.down({reference: 'card-state'}).text).toBe('stopping');

        // settled: no row installs any more, so nothing reads as live; the card is an ordinary offline seat
        fired.length = 0;
        applySet(card, {pendingAction: null, dependencyOutcomes: live.map(row => ({...row, state: row.state === 'installing' ? 'canceled' : row.state}))});
        expect(status().hidden).toBe(true);
        expect(toggle().iconCls).toBe('fa-solid fa-play');
        expect(toggle().vdom['aria-label']).toBe('Start Vega');
        card.getController().onToggleLifecycle();
        expect(fired).toMatchObject([{action: 'start', agentId: 'vega'}]);

        card.destroy()
    });

    test('a cancel the Fleet has not answered by the cockpit\'s deadline still reads canceling, can be sent again, and settles on the late answer (#616)', async () => {
        const
            {default: Adapter} = await import('../../../../../../../../../apps/agentos/util/FleetLifecycleIntentAdapter.mjs'),
            card    = createCard({agentId: 'vega', displayName: 'Vega', state: 'off'}),
            status  = () => card.down({reference: 'control-status'}),
            toggle  = () => card.down({reference: 'control-verbs'}).items[0],
            timers  = [],
            live    = [{repoSlug: 'neomjs/neo', state: 'installing'}, {repoSlug: 'neomjs/neo-agent-brain', state: 'installed'}];
        let answer;

        applySet(card, {pendingAction: 'start', dependencyOutcomes: live});

        // the cancel goes out through the real adapter; its deadline fires by hand
        const cancel = Adapter.handleFleetLifecycleIntent({action: 'stop', agentId: 'vega'}, card.record, {
            bridge        : {stopAgent: () => new Promise(resolve => answer = resolve)},
            clearTimeoutFn: () => {},
            setTimeoutFn  : fn => timers.push(fn),
            timeoutMs     : 30000
        });

        card.applyRecord();
        expect(status().text).toBe('canceling start…');
        expect(toggle().disabled).toBe(true);

        // the deadline passes while the installs still run: the cancel stays open, never plain preparation
        await new Promise(resolve => setTimeout(resolve, 0));
        timers[0]();
        expect((await cancel).status).toBe('timeout');
        card.applyRecord();
        expect(card.record.pendingAction).toBeNull();
        expect(status().text).toBe('canceling start… no answer yet');
        expect(status().vdom.title).toBe('Cancel requested, and the Fleet has not answered yet while the Start still prepares. Its answer settles the card.');
        expect(card.down({reference: 'card-state'}).text).toBe('stopping');
        // the cancel can be sent again, under its own name
        expect(toggle().disabled).toBe(false);
        expect(toggle().vdom['aria-label']).toBe('Cancel start Vega');
        expect(toggle().vdom.title).toBe('Cancel this Start again: the Fleet has not answered the first request.');

        // the Fleet's late answer settles it, and its canceled installs leave an ordinary offline seat
        answer({id: 'vega', state: 'stopped', canceled: true});
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(card.record.controlReason).toBeNull();
        applySet(card, {dependencyOutcomes: live.map(row => ({...row, state: row.state === 'installing' ? 'canceled' : row.state}))});
        expect(status().hidden).toBe(true);
        expect(card.down({reference: 'card-state'}).text).toBe('offline');
        expect(toggle().vdom['aria-label']).toBe('Start Vega');

        card.destroy()
    });

    test('a running seat whose working checkout the last start did not prepare says skills not verified, below every other line; another repository\'s failure stays off the card (#610)', () => {
        const
            card    = createCard({agentId: 'vega', state: 'ok', harnessType: 'claude-desktop', repoSlug: 'neomjs/neo'}),
            status  = () => card.down({reference: 'control-status'}),
            skipped = [{repoSlug: 'neomjs/neo', state: 'skipped', reason: 'skipped during the install'}];

        applySet(card, {dependencyOutcomes: skipped});
        expect(status().hidden).toBe(false);
        expect(status().text).toBe('skills not verified');
        expect(status().vdom.title).toBe('Skills not verified. The working checkout neomjs/neo reads Skipped after the last start (skipped during the install). Detail › Repositories shows each checkout.');
        expect(card.cls).toContain('fm-control-live');

        // opening the session folder is the first-launch step, so it speaks first
        applySet(card, {sessionFolder: {state: 'pending', expected: '/seats/vega/neomjs/neo'}});
        expect(status().text).toBe('session not opened yet · open the folder');
        applySet(card, {sessionFolder: null});
        expect(status().text).toBe('skills not verified');

        // so do a live round-trip and a refusal
        applySet(card, {pendingAction: 'restart'});
        expect(status().text).toBe('restart…');
        applySet(card, {pendingAction: null, controlReason: {action: 'restart', kind: 'rejected', reason: 'harness offline'}});
        expect(status().text).toBe('⚠ rejected: harness offline');
        applySet(card, {controlReason: null});
        expect(status().text).toBe('skills not verified');

        // a prepared working checkout, another repository's failure, and no rows all say nothing
        for (const dependencyOutcomes of [
            [{repoSlug: 'neomjs/neo', state: 'installed'}],
            [{repoSlug: 'neomjs/neo', state: 'present'}, {repoSlug: 'neomjs/neo-agent-brain', state: 'failed', reason: 'npm ci exited 1'}],
            null
        ]) {
            applySet(card, {dependencyOutcomes});
            expect(status().hidden).toBe(true);
            expect(card.cls).not.toContain('fm-control-live')
        }

        // an offline card says nothing either, whether stopped or unobserved: the Repository pane keeps the
        // last attempt's rows
        applySet(card, {dependencyOutcomes: skipped, state: 'off'});
        expect(status().hidden).toBe(true);
        applySet(card, {state: 'ok', sources: {...observedSources, runtime: {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none'}}});
        expect(card.down({reference: 'card-state'}).text).toBe('offline');
        expect(status().hidden).toBe(true);

        card.destroy()
    });

    test('AC-4 (#524): a refused start keeps the Fleet\'s own words; a last start\'s identity that needs repair rides the title as its own observation, never as the cause', () => {
        const
            card     = createCard({agentId: 'vega', state: 'off'}),
            status   = () => card.down({reference: 'control-status'}),
            missing  = {state: 'missing', reason: 'its forge account offers no email this PAT can read'},
            note     = " · The last start's commit identity: No commit identity: its forge account offers no email this PAT can read. Repair it in Detail › Configuration.",
            identity = "agent 'vega' has no Git identity to commit under: its forge account offers no email this PAT can read. Nothing was changed. Declare the name and email its commits carry (gitName and gitEmail), then start it again.";

        // the identity refusal: the Fleet's words name the next step, the title names the row
        applySet(card, {controlReason: {action: 'start', kind: 'rejected', reason: identity}, gitIdentity: missing});
        expect(status().text).toBe(`⚠ rejected: ${identity}`);
        expect(status().vdom.title).toBe(`⚠ rejected: ${identity}${note}`);

        // an unrelated refusal while an older identity still needs repair: its own words stay the
        // line, and the identity is not claimed as the cause
        applySet(card, {controlReason: {action: 'start', kind: 'rejected', reason: "the seat's home could not be prepared"}});
        expect(status().text).toBe("⚠ rejected: the seat's home could not be prepared");
        expect(status().text).not.toContain('identity');
        expect(status().vdom.title).toBe(`⚠ rejected: the seat's home could not be prepared${note}`);

        // a resolved identity, or a Brain that reports none, adds nothing
        for (const gitIdentity of [{state: 'derived', name: 'Vega', email: 'vega@example.com'}, null]) {
            applySet(card, {gitIdentity});
            expect(status().vdom.title).toBe("⚠ rejected: the seat's home could not be prepared")
        }

        card.destroy()
    });

    test('AC-2 (#559): a Start refused for the declared model reads as its reason, the title says where to change it, and the card says nothing about the model otherwise', () => {
        const
            card     = createCard({agentId: 'vega', state: 'off'}),
            status   = () => card.down({reference: 'control-status'}),
            refused  = {state: 'refused', model: 'gpt-6-astra', reasoningEffort: null, reason: 'model gpt-6-astra is not available'},
            line     = 'start refused: model gpt-6-astra is not available',
            brain    = "agent 'vega' cannot start: model gpt-6-astra is not available. Nothing was changed. Change it in Detail › Configuration, then start it again.";

        // a read that could not say, or nothing read, puts nothing on the card
        for (const seatModel of [{state: 'partial', reason: 'rate limited'}, {state: 'complete', reason: null}, null]) {
            applySet(card, {seatModel});
            expect(status().hidden, JSON.stringify(seatModel)).toBe(true)
        }

        // this cockpit's own Start, refused for the model: the design words replace the Fleet's sentence
        applySet(card, {controlReason: {action: 'start', kind: 'rejected', reason: brain}, seatModel: refused});
        expect(status().hidden).toBe(false);
        expect(status().text).toBe(line);
        expect(status().vdom.title).toBe(`${line} — change it in Detail › Configuration`);
        expect(status().cls).toContain('is-model-refused');
        expect(card.cls).toContain('fm-control-live');

        // another cockpit's Start, or this one reloaded: the recorded refusal stands alone
        applySet(card, {controlReason: null});
        expect(status().text).toBe(line);

        // a new attempt is pending, then refused for another cause before the roster reads the seat again: the
        // earlier model refusal is never claimed as the cause
        applySet(card, {pendingAction: 'start'});
        expect(status().text).toBe('start…');
        applySet(card, {pendingAction: null, controlReason: {action: 'start', kind: 'rejected', reason: 'harness offline'}});
        expect(status().text).toBe('⚠ rejected: harness offline');
        expect(status().cls).not.toContain('is-model-refused');

        card.destroy()
    });

    test('observe: a pending action renders the state dot as a distinct transitional state, never the stale resolved one (#14978)', () => {
        const card = createCard({agentId: 'vega', state: 'off'});
        const dot  = () => card.down({ntype: 'fm-state-dot'});

        // off + nothing pending: the dot is the resolved off state
        expect(dot().state).toBe('off');

        // a start intent is in flight → the primary glyph must read 'starting', not the stale 'off'
        // (which reads as "stopped" and disagrees with the 'start…' status text)
        applySet(card, {pendingAction: 'start'});
        expect(dot().state).toBe('starting');
        expect(dot().live).toBe(false);

        // a stop intent in flight → 'stopping'; restart (transitioning toward running) → 'starting'
        applySet(card, {pendingAction: 'stop'});
        expect(dot().state).toBe('stopping');
        applySet(card, {pendingAction: 'restart'});
        expect(dot().state).toBe('starting');

        // the intent settles: pending clears, the dot returns to the resolved runtime state
        applySet(card, {pendingAction: null, state: 'ok'});
        expect(dot().state).toBe('ok');

        card.destroy()
    });

    test('observe: a transitional state is a first-party fact — it renders even when the runtime source is not wired (#14978)', () => {
        // runtime not-wired resolves the row offline, unobserved (no session evidence, no benched
        // verdict); but a pending action is something WE know (we sent the intent), so it takes
        // precedence over the gate
        const card = createCard({agentId: 'vega', state: 'ok', sources: {
            roster    : {source: 'fleet:listAgents',    state: 'wired',     confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired',     confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none'}
        }});

        // with no pending action the resolved state renders offline
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('off');

        applySet(card, {pendingAction: 'start'});
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('starting');

        card.destroy()
    });

    test('1.4.1 State line: the state renders as text beside the dot, from stateLabel — the colour-independent channel (#15512)', () => {
        const card = createCard({agentId: 'vega', state: 'wedged'});

        // the visible word is the redundant NON-colour carrier WCAG 1.4.1 requires — the dot's hue is no
        // longer the sole signal. In the D-synthesis identity column the state-line pairs the two channels
        // at one glance: [state-dot] [state text] adjacent, beneath the name-line's drill name.
        const stateRefs = card.down({reference: 'state-line'}).items.map(item => item.reference);
        expect(stateRefs.slice(0, 2)).toEqual(['state-dot', 'card-state']);
        expect(card.down({reference: 'name-line'}).items[0].reference).toBe('card-name');

        // the word comes from stateLabel — the SAME closed-set resolver StateDot names ITSELF with, so the
        // card can never introduce a second state vocabulary; colour (dot) and word derive from one state
        expect(card.down({reference: 'card-state'}).text).toBe('stuck');
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('wedged');
        // "stuck" says what it means on its title; a word that says it all carries none
        expect(card.down({reference: 'card-state'}).vdom.title).toBe('running, no progress');
        applySet(card, {state: 'ok'});
        expect(card.down({reference: 'card-state'}).vdom.title).toBeFalsy();

        card.destroy()
    });

    test('1.4.1 State line: the word follows displayState through pending + source-gated transitions — one vocabulary, never stale (#15512)', () => {
        const card      = createCard({agentId: 'vega', state: 'ok'}),
              stateText = () => card.down({reference: 'card-state'}).text;

        expect(stateText()).toBe('working');

        // a pending intent renders the TRANSITIONAL word, matching the dot — never the stale resolved word
        applySet(card, {pendingAction: 'stop'});
        expect(stateText()).toBe('stopping');
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('stopping');

        // missing runtime evidence resolves the row offline, unobserved — the word degrades WITH the
        // dot from the shared vocabulary (never a benched verdict, never fabricated liveness)
        applySet(card, {pendingAction: null, sources: {
            roster    : {source: 'fleet:listAgents',    state: 'wired',     confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired',     confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none'}
        }});
        expect(stateText()).toBe('offline');
        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('off');

        card.destroy()
    });

    test('1.4.1 State line: an unrecognized state still READS via the word even as the dot safely degrades to off (#15512)', () => {
        // stateLabel passes an unknown state through LITERALLY while stateClass degrades the dot to off:
        // a new runtime state the palette can't yet colour is still legible as TEXT — the word rescues the
        // exact case where colour alone would silently show "off" for something that is not off.
        const card = createCard({agentId: 'vega', state: 'quarantined'}),
              dot  = card.down({ntype: 'fm-state-dot'});

        expect(card.down({reference: 'card-state'}).text).toBe('quarantined');
        expect(dot.state).toBe('quarantined');   // the config passes through…
        expect(dot.cls).toContain('fm-state-off'); // …while the dot's own class degrades to the off token

        card.destroy()
    });

    test('state-honesty: a resident Fleet does not run reads offline, unobserved on its title — never working, never benched (#246)', () => {
        // NO runtime source at all: whatever the row's state says, the card must not claim the
        // resident is working (no session evidence) and must not claim they are benched (the bench
        // is the roster's fact) — an un-wired `off` row included: no unmanaged seat reads benched
        for (const state of ['ok', 'off']) {
            const card = createCard({agentId: `phoebe-${state}`, state, sources: {}}),
                  dot  = card.down({ntype: 'fm-state-dot'});

            expect(dot.state).toBe('off');
            expect(card.down({reference: 'card-state'}).text).toBe('offline');
            expect(card.down({reference: 'card-state'}).vdom.title).toBe('Fleet runs no process for it, so it has no session to read');
            // the pulse stays observation-gated — never live
            expect(dot.live).toBe(false);

            card.destroy()
        }
    });

    test('state-honesty: a benched resident reads offline, benched on its title, with or without a runtime Fleet supervises (#246)', () => {
        for (const sources of [{}, observedSources]) {
            const card = createCard({agentId: `gemini-${Object.keys(sources).length}`, participationStatus: 'operator_benched', sources, state: 'ok'});

            expect(card.down({ntype: 'fm-state-dot'}).state).toBe('off');
            expect(card.down({reference: 'card-state'}).text).toBe('offline');
            expect(card.down({reference: 'card-state'}).vdom.title).toBe('benched by the operator');

            card.destroy()
        }
    });

    test('state-honesty: a wired-and-stopped seat reads offline, stopped on its title — the supervision verdict survives where supervision exists', () => {
        // Fleet manages this seat (wired runtime) and knows it stopped
        const card = createCard({agentId: 'vega', state: 'off'});

        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('off');
        expect(card.down({reference: 'card-state'}).text).toBe('offline');
        expect(card.down({reference: 'card-state'}).vdom.title).toBe('Fleet stopped its process');

        card.destroy()
    });

    test('state-honesty: a wired runtime renders the row state as session truth — the resolver leaves the live path untouched (#15625)', () => {
        const card = createCard({agentId: 'vega', state: 'idle'});

        expect(card.down({ntype: 'fm-state-dot'}).state).toBe('idle');
        expect(card.down({reference: 'card-state'}).text).toBe('idle');

        card.destroy()
    });

    test('a wired lane carries its claim age leading the subject; a wired-empty lane says so, with open-lane count orthogonal', () => {
        const
            card = createCard({
                agentId: 'vega',
                laneLine: 'working on #418',
                laneClaimedAt: new Date(Date.now() - 120_000).toISOString(),
                openLaneCount: 17,
                sources: {...observedSources, lane: observedLane},
                state: 'ok'
            }),
            lane = () => card.down({reference: 'card-lane'}),
            text = () => lane().vdom.cn.map(node => node.text).join('');

        expect(lane().vdom.cn).toEqual([
            {tag: 'span', cls: ['fm-lane-age'], text: '2m ago · '},
            {tag: 'span', text: 'working on #418'}
        ]);
        expect(text()).toBe('2m ago · working on #418');
        expect(lane().vdom.title).toBe('working on #418 · claimed 2m ago');
        expect(lane().vdom.cn.every(node => node.html == null)).toBe(true);
        expect(card.down({reference: 'card-lane-count'}).text).toBe('17 lanes');

        // A wired read with no current subject is explicit; a zero open-work count remains unbadged.
        applySet(card, {laneLine: null, laneClaimedAt: null, openLaneCount: 0});
        expect(lane().vdom.cn).toEqual([{tag: 'span', text: 'no lane claimed'}]);
        expect(text()).toBe('no lane claimed');
        expect(lane().vdom.title).toBeFalsy();
        expect(card.down({reference: 'card-lane-count'}).hidden).toBe(true);

        card.destroy()
    });

    test('a non-wired lane source preserves the prior subject without inventing claim age', () => {
        const card = createCard({
            agentId: 'ada',
            laneLine: 'existing lane text',
            laneClaimedAt: new Date(Date.now() - 120_000).toISOString(),
            sources: observedSources,
            state: 'ok'
        });

        expect(card.down({reference: 'card-lane'}).vdom.cn).toEqual([{tag: 'span', text: 'existing lane text'}]);
        expect(card.down({reference: 'card-lane'}).vdom.cn[0].text).not.toContain('claimed');
        expect(card.down({reference: 'card-lane'}).vdom.title).toBeFalsy();

        card.destroy()
    });

    test('a claim age leads long lane subjects verbatim without middle elision', () => {
        const subjects = ['source-alpha', 'source-beta'].map(source =>
            `control-plane state synchronization for ${source} continuation`);
        const rendered = subjects.map(laneLine => {
            const card = createCard({
                agentId: 'ada', laneLine,
                laneClaimedAt: new Date(Date.now() - 120_000).toISOString(),
                sources: {...observedSources, lane: observedLane}, state: 'ok'
            });
            const lane = card.down({reference: 'card-lane'});
            const text = lane.vdom.cn.map(node => node.text).join('');
            const title = lane.vdom.title;

            card.destroy();
            return {text, title}
        });

        expect(rendered[0].text).toBe(`2m ago · ${subjects[0]}`);
        expect(rendered[1].text).toBe(`2m ago · ${subjects[1]}`);
        expect(rendered[0].text).not.toBe(rendered[1].text);
        expect(rendered[0].title).toBe(`${subjects[0]} · claimed 2m ago`);
        expect(rendered[1].title).toBe(`${subjects[1]} · claimed 2m ago`)
    });

    test('a wired claim ages without a record change and its ticker is canceled on reseat and destroy', async () => {
        const
            claimedAt = Date.parse('2026-10-02T10:00:00.000Z'),
            card      = createCard({
                agentId: 'vega', laneLine: 'working on #418', laneClaimedAt: new Date(claimedAt).toISOString(),
                sources: {...observedSources, lane: observedLane}, state: 'ok'
            }),
            waits = [],
            originalNow = Date.now;
        let now = claimedAt + 60_000;

        card.stopLaneAging();
        Date.now = () => now;
        try {
            card.timeout = (ms, {signal} = {}) => new Promise((resolve, reject) => {
                const wait = {ms, signal, resolve, reject};
                waits.push(wait);
                signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
            });
            card.refreshLaneLine();

            const record = card.record;
            expect(card.down({reference: 'card-lane'}).vdom.title).toBe('working on #418 · claimed 1m ago');
            expect(waits[0].ms).toBe(30_000);
            // Only wall time advances: neither the record nor the injected clock config is written.
            now += 60_000;
            waits[0].resolve();
            await Promise.resolve();
            await Promise.resolve();
            expect(card.record).toBe(record);
            expect(card.down({reference: 'card-lane'}).vdom.cn.map(node => node.text).join('')).toBe('2m ago · working on #418');
            expect(card.down({reference: 'card-lane'}).vdom.title).toBe('working on #418 · claimed 2m ago');
            expect(waits).toHaveLength(2);

            card.now = claimedAt + 180_000;
            expect(card.down({reference: 'card-lane'}).vdom.title).toBe('working on #418 · claimed 3m ago');

            // A new wired claim updates the existing ticker in place; loss of the lane source stops it.
            applySet(card, {laneLine: 'working on #419', laneClaimedAt: new Date(claimedAt).toISOString()});
            expect(waits).toHaveLength(2);
            applySet(card, {sources: observedSources});
            expect(waits[1].signal.aborted).toBe(true);
            expect(card.down({reference: 'card-lane'}).vdom.title).toBeFalsy();

            // A subsequent ageable claim starts again, and destruction aborts its owned wait.
            applySet(card, {sources: {...observedSources, lane: observedLane}});
            expect(waits).toHaveLength(3);
            card.destroy();
            expect(waits[2].signal.aborted).toBe(true)
        } finally {
            Date.now = originalNow;
            card.isDestroyed || card.destroy()
        }
    });

    test('density (#14592): the open-lane count badge renders a REPORTED count beside the lane line — in place, pluralized honestly (#14598)', () => {
        const card  = createCard({agentId: 'vega', laneLine: 'harness-UI shell + left-rail nav', openLaneCount: 17, state: 'ok'});
        const badge = () => card.down({reference: 'card-lane-count'});

        // the measured 7–17 open lanes cannot read as one line: the line keeps the CURRENT lane,
        // the badge carries the honest total. A short lane renders whole (one fm-lane-whole span);
        // the head+tail middle elision only engages for a long lane.
        // lane-is-text-node: inert text node (not html/innerHTML) — remote lane strings must never execute
        expect(card.down({reference: 'card-lane'}).vdom.cn[0].text).toBe('harness-UI shell + left-rail nav');
        expect(badge().hidden).toBe(false);
        expect(badge().text).toBe('17 lanes');

        // display state over the durable id — a count change re-renders in place, never a re-key
        const beforeId = card.id;
        applySet(card, {openLaneCount: 1});
        expect(card.id).toBe(beforeId);
        expect(badge().text).toBe('1 lane');

        // the producer withdraws its report → the badge disappears with it
        applySet(card, {openLaneCount: null});
        expect(badge().hidden).toBe(true);

        card.destroy()
    });

    test('density (#14592): an UNREPORTED lane count renders NO badge — unknown never poses as zero (#14598)', () => {
        // store-backed record without the field → the model default (null) → no badge
        const card  = createCard({agentId: 'ada', state: 'ok'});
        const badge = () => card.down({reference: 'card-lane-count'});

        expect(badge().hidden).toBe(true);
        expect(badge().text ?? '').toBe('');

        // zero open lanes is a report of NOTHING open — still no badge: the state axis already
        // reads "free"; a "0 lanes" pill is noise, not glance value
        applySet(card, {openLaneCount: 0});
        expect(badge().hidden).toBe(true);

        // the dock-blueprint field bag (perspective restore) renders its snapshot the same way
        const snapshot = Neo.create(AgentCard, {appName, record: {agentId: 'ghost', openLaneCount: 9, sources: observedSources, state: 'ok'}});
        expect(snapshot.down({reference: 'card-lane-count'}).hidden).toBe(false);
        expect(snapshot.down({reference: 'card-lane-count'}).text).toBe('9 lanes');

        card.destroy();
        snapshot.destroy()
    });

    test('B4 honest state: unauthorized disables the cluster; timeout remains unanswered with retry open (#608)', () => {
        const card   = createCard({agentId: 'vega', state: 'ok'});
        const verbs  = () => card.down({reference: 'control-verbs'}).items;
        const status = () => card.down({reference: 'control-status'});

        // unauthorized (Lane-C denied / bridge unavailable) → the cluster DISABLES with the reason, not a
        // live button beside a warning: you cannot retry into a closed door (the accepted B4/C2 contract)
        applySet(card, {controlReason: {action: 'start', kind: 'unauthorized', reason: 'Fleet Registry bridge unavailable'}, pendingAction: null});
        expect(verbs().every(button => button.disabled)).toBe(true);
        expect(status().text).toBe('⚠ unauthorized: Fleet Registry bridge unavailable');

        // timeout → the outcome is UNKNOWN (the verb may still be running; its answer remains observed):
        // an unfinished "…", NOT a resolved "⚠" failure, and retry stays OPEN (the cluster re-enables)
        applySet(card, {controlReason: {action: 'restart', kind: 'timeout', reason: 'restart timed out after 30000ms'}, pendingAction: null});
        expect(status().text).toBe('restart… no answer yet');
        expect(status().vdom.title).toBe('restart… no answer yet. The outcome is unknown until the Fleet answers.');
        expect(verbs()[0].disabled).toBe(false);

        card.destroy()
    });

    test('name slot: the display name renders with its provenance chip; a rename re-renders IN PLACE — same instance, never a re-key (§2.3.2, #14641)', () => {
        const
            card       = createCard({agentId: 'vega', displayName: 'Vega', state: 'ok'}),
            beforeId   = card.id,
            name       = () => card.down({reference: 'card-name'}),
            provenance = () => card.down({reference: 'name-provenance'});

        expect(name().text).toBe('Vega');
        expect(name().cls).not.toContain('fm-card-name-id');

        // provenance is stated, reachable, and honest: declared display state, trail not yet
        // wired — the quiet glyph on the density surface, the words on title/aria
        expect(provenance().hidden).toBe(false);
        expect(provenance().text).toBe('◇');
        expect(provenance().cls).toContain('is-declared-proxy');
        expect(provenance().vdom.title).toContain('declared display state');
        expect(provenance().vdom.title).toContain('vega');
        expect(provenance().vdom['aria-label']).toBe(provenance().vdom.title);

        // the §2.3.2 fixture: a rename mutates DISPLAY STATE on the SAME card instance
        applySet(card, {displayName: 'Vega Prime'});
        expect(card.id).toBe(beforeId);
        expect(name().text).toBe('Vega Prime');
        expect(provenance().vdom.title).toContain('Vega Prime');

        card.destroy()
    });

    test('name slot: no display name → the durable id renders as the drill target in the mono register, chip says so (#14641)', () => {
        const
            card       = createCard({agentId: 'guest-agent-7', displayName: null, state: 'ok'}),
            name       = () => card.down({reference: 'card-name'}),
            provenance = () => card.down({reference: 'name-provenance'});

        // never a blank drill target: the never-renamed anchor itself renders, register-flagged —
        // and NO chip beside it (the mono register IS the signal; a chip would state it twice)
        expect(name().text).toBe('guest-agent-7');
        expect(name().cls).toContain('fm-card-name-id');
        expect(provenance().hidden).toBe(true);
        expect(provenance().cls).toContain('is-durable-id');

        // a later rename flips the register back — in place, same instance
        const beforeId = card.id;

        applySet(card, {displayName: 'Guest Seven'});
        expect(card.id).toBe(beforeId);
        expect(name().text).toBe('Guest Seven');
        expect(name().cls).not.toContain('fm-card-name-id');
        expect(provenance().hidden).toBe(false);
        expect(provenance().text).toBe('◇');

        card.destroy()
    });

    test('strip-is-status (#15536): the strip is a pure role=status INERT text node — meaning survives colour removal and no innerHTML sink carries the summary', () => {
        const
            card  = createCard({agentId: 'vega', state: 'ok'}),
            strip = () => card.down({reference: 'source-strip'});

        // the role must reach the DOM through the vdom ROOT — a role that only lived in memory would
        // announce nothing, and this strip is the card's source live-region. Nominal renders ZERO
        // pixels (the exception-only contract), so the node exists hidden with no text to announce.
        expect(strip().vdom.role).toBe('status');
        expect(strip().hidden).toBe(true);
        expect(strip().text).toBe('');
        expect(strip().html ?? null).toBeNull();
        expect(strip().vdom.html ?? null).toBeNull();

        // no disclosure affordance on a non-interactive status node — the card-name drill IS the card's
        // one route to full facts. A ▸ expander would need this to become a container or carry a
        // handler; assert neither, so reintroducing one fails here instead of passing quietly.
        expect(strip().ntype).toBe('component');
        expect(strip().handler ?? null).toBeNull();

        // the exception path is where the word renders — an INERT text node, never innerHTML.
        // `html` would make safety a property the summariser must preserve forever (it composes
        // from a frozen label map + a producer-bounded reason today, so there is no live exploit)
        // rather than one the card cannot get wrong. The fixture is an ANSWERED abnormality — the
        // only class that renders under the one-interpretation rule.
        applySet(card, {sources: {
            roster    : {source: 'fleet:listAgents',    state: 'wired',   confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired',   confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'missing', confidence: 'none'}
        }});

        expect(strip().hidden).toBe(false);
        expect(strip().cls).toContain('fm-strip-bad');
        expect(strip().vdom['aria-label']).toBe('Source health: Runtime not nominal.');
        expect(strip().text).toBe('Runtime not nominal');
        // the sink stays closed ACROSS an update, not merely at construct time
        expect(strip().html ?? null).toBeNull();
        expect(strip().vdom.html ?? null).toBeNull();

        // defense in depth, and the reason the historic `html:` was never exploitable: the summariser
        // is CLOSED over adapter data. A hostile `source` literal off the fleet wire is read only for
        // the expected-producer COMPARISON in normalizeSourceFact, so it fails the row closed and can
        // never reach the rendered word. This pins the contract's "controlled literal from the
        // summariser, never adapter prose" as a WITNESS rather than a claim in prose.
        const hostile = '<img src=x onerror="alert(1)">';

        applySet(card, {sources: {
            roster    : {source: 'fleet:listAgents',  state: 'wired', confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus', state: 'wired', confidence: 'observed'},
            runtime   : {source: hostile,             state: 'wired', confidence: 'observed'}
        }});

        // the hostile producer literal fails producer validation → the fact reads `invalid` and
        // RENDERS as an answered abnormality — and the containment is that the rendered words are
        // the summariser's frozen literals: the hostile SOURCE string appears nowhere (only the
        // validation fallback rides the line). The exact match IS the witness.
        expect(strip().hidden).toBe(false);
        expect(strip().text).toBe('Runtime not nominal · source fact failed producer validation');
        expect(strip().html ?? null).toBeNull();

        // the REASON is the one adapter-authored string that now rides a rendered line — pin its
        // containment: a hostile reason on an ANSWERED abnormality renders as an inert text node
        // (the vdom `html` sinks stay null), so escaping is never a property the summariser must
        // remember to preserve.
        applySet(card, {sources: {
            roster    : {source: 'fleet:listAgents',    state: 'wired',   confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired',   confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'missing', confidence: 'none', reason: hostile}
        }});

        expect(strip().hidden).toBe(false);
        expect(strip().text).toBe(`Runtime not nominal · ${hostile}`);
        expect(strip().html ?? null).toBeNull();
        expect(strip().vdom.html ?? null).toBeNull();

        card.destroy()
    });

    test('lane-reads-subject (#801): two real A2A subjects sharing [lane-claim] render different visible text, the age node precedes the subject, and no row renders — … —', () => {
        const
            laneA     = '[lane-claim] Institution #801 — retire middle elision in the roster card lane row · Requested action: none',
            laneB     = '[lane-claim] Stage #353 — native temporal groom capture and fresh worker replay · Requested action: none',
            claimedAt = new Date(Date.now() - 55 * 60_000).toISOString(),
            cardA     = createCard({agentId: 'maryam', laneLine: laneA, laneClaimedAt: claimedAt, openLaneCount: 23, sources: {...observedSources, lane: observedLane}, state: 'ok'}),
            cardB     = createCard({agentId: 'sophie', laneLine: laneB, laneClaimedAt: claimedAt, openLaneCount: 17, sources: {...observedSources, lane: observedLane}, state: 'ok'}),
            laneOf    = card => card.down({reference: 'card-lane'}),
            textOf    = card => laneOf(card).vdom.cn.map(node => node.text).join('');

        expect(AgentCard.elideLaneLine).toBeUndefined();

        // two real A2A subjects sharing [lane-claim] and trailing boilerplate render different visible text,
        // the age node precedes the subject verbatim, and no row renders ` — … — `
        expect(textOf(cardA)).not.toBe(textOf(cardB));
        expect(textOf(cardA)).not.toContain(' — … — ');
        expect(textOf(cardB)).not.toContain(' — … — ');

        expect(laneOf(cardA).vdom.cn).toEqual([
            {tag: 'span', cls: ['fm-lane-age'], text: '55m ago · '},
            {tag: 'span', text: laneA}
        ]);
        expect(laneOf(cardB).vdom.cn).toEqual([
            {tag: 'span', cls: ['fm-lane-age'], text: '55m ago · '},
            {tag: 'span', text: laneB}
        ]);
        expect(laneOf(cardA).vdom.cn.every(node => node.html == null)).toBe(true);
        expect(laneOf(cardB).vdom.cn.every(node => node.html == null)).toBe(true);
        expect(laneOf(cardA).vdom.title).toBe(`${laneA} · claimed 55m ago`);
        expect(laneOf(cardB).vdom.title).toBe(`${laneB} · claimed 55m ago`);

        // re-seating onto the sibling lane keeps the same instance and swaps the verbatim subject
        const laneId = laneOf(cardA).id;

        applySet(cardA, {laneLine: laneB, openLaneCount: 17});
        expect(laneOf(cardA).id).toBe(laneId);
        expect(laneOf(cardA).vdom.cn).toEqual([
            {tag: 'span', cls: ['fm-lane-age'], text: '55m ago · '},
            {tag: 'span', text: laneB}
        ]);
        expect(laneOf(cardA).vdom.title).toBe(`${laneB} · claimed 55m ago`);
        expect(cardA.down({reference: 'card-lane-count'}).text).toBe('17 lanes');

        cardA.destroy();
        cardB.destroy()
    });

    test('avatar-persists (#15536): a null avatarUrl keeps the slot and its accessible name — the monogram holds it, the head row never collapses, and no lifecycle state hides the keeper', () => {
        const
            card     = createCard({agentId: 'vega', displayName: 'Vega', avatarUrl: 'vega.png', family: 'claude', state: 'ok'}),
            avatar   = () => card.down({reference: 'card-avatar'}),
            monogram = () => card.down({reference: 'card-monogram'});

        expect(avatar().src).toBe('vega.png');
        expect(avatar().alt).toBe('Vega');
        expect(avatar().hidden).toBe(false);
        expect(monogram().hidden, 'a faced record shows no monogram').toBe(true);

        // avatarUrl dropped (absent or unreachable picture) → the SLOT SURVIVES, as the monogram: the
        // image withdraws from the DOM (a src-less <img> paints the browser's broken-image glyph — the
        // demotion the operator invariant bans) while the initials take the SAME box on the family
        // ink, so the head row keeps its geometry and the slot still names its resident.
        const avatarId = avatar().id;

        applySet(card, {avatarUrl: null});
        expect(avatar().id).toBe(avatarId);          // same instance — updated in place, never re-keyed
        expect(avatar().src ?? null).toBeNull();
        expect(avatar().hidden).toBe(true);
        expect(monogram().hidden).toBe(false);
        expect(monogram().vdom['data-initials']).toBe('VE');
        expect(monogram().cls).toContain('fm-family-claude');
        expect(monogram().vdom['aria-label']).toBe('Vega');

        // ...and no lifecycle state hides the keeper either: a benched row still shows it, which is the
        // fast-recognition / fleet-individuality anchor the invariant protects
        applySet(card, {state: 'off', sources: null});
        expect(monogram().hidden).toBe(false);
        expect(monogram().vdom['aria-label']).toBe('Vega');

        // ...and the face returns in place on the same instance
        applySet(card, {avatarUrl: 'vega.png'});
        expect(avatar().id).toBe(avatarId);
        expect(avatar().hidden).toBe(false);
        expect(avatar().src).toBe('vega.png');
        expect(monogram().hidden).toBe(true);

        // NOTE: width-mode persistence (narrow 294 / regular 360 / roomy 720, both themes) is NOT a unit
        // concern — those modes are card-owned CSS @container rules, witnessed by the goldens in
        // test/playwright/e2e/agentos/AgentCardSynthesisRenderNL.spec.mjs. This spec owns the
        // data-driven half only; the checklist entry cites both witnesses, not this one alone.
        card.destroy()
    });

    test('verbs-in-flow (#15536): both lifecycle verbs are real always-rendered native Buttons — no overflow trigger, no hover-only reveal, a visible power verb in EVERY state', () => {
        const
            card    = createCard({agentId: 'vega', displayName: 'Vega', state: 'off'}),
            verbs   = () => card.down({reference: 'control-verbs'}),
            toggle  = () => card.down({reference: 'control-toggle'}),
            restart = () => card.down({reference: 'control-restart'});

        // the ⋯ overflow trigger was dropped on operator UX direction (2026-07-19: a generic 3-dots
        // trigger read as "no one knows what that means"). Assert the rail holds EXACTLY the two real
        // verbs, so a later "just tuck them behind a menu" fails here rather than passing quietly.
        expect(verbs().items).toHaveLength(2);
        expect(verbs().items.map(item => item.vdom.tag)).toEqual(['button', 'button']);
        expect(verbs().hidden).toBe(false);

        // native <button>s sit in ordinary Tab order — that is what makes this not a hover-only reveal.
        // A hover-gated control would have to be hidden or aria-hidden at rest; neither is.
        expect(toggle().hidden).toBe(false);
        expect(toggle().vdom['aria-hidden'] ?? null).toBeNull();

        // stopped: the power verb offers the only meaningful action, restart is withheld
        expect(toggle().iconCls).toBe('fa-solid fa-play');
        expect(restart().hidden).toBe(true);

        // the toggle is CONTEXTUAL but never ABSENT — every running-side state keeps a visible power
        // verb whose glyph follows the state, and restart becomes meaningful
        for (const state of ['ok', 'idle', 'wedged', 'limited']) {
            applySet(card, {state});
            expect(toggle().hidden,  `toggle stays visible in ${state}`).toBe(false);
            expect(toggle().iconCls, `toggle glyph follows ${state}`).toBe('fa-solid fa-stop');
            expect(restart().hidden, `restart is offered in ${state}`).toBe(false)
        }

        // back to stopped — the verb is still there, just contextual again (never an empty rail)
        applySet(card, {state: 'off'});
        expect(toggle().hidden).toBe(false);
        expect(toggle().iconCls).toBe('fa-solid fa-play');
        expect(restart().hidden).toBe(true);

        // NOTE: the 44px narrow touch target is a card-owned @container rule; the AgentCardSynthesisRenderNL
        // goldens witness the width modes. This spec owns the structural half — the verbs exist, stay in
        // flow, and stay visible regardless of lifecycle state.
        card.destroy()
    });

    test('a seat that exited without a Stop shows why on the card and its title, and an intentional Stop or subsequent Start clears it (#683)', () => {
        const
            exitedAt      = '2026-10-16T08:00:00.000Z',
            now           = Date.parse('2026-10-16T08:02:00.000Z'),
            harnessUpdate = {
                state      : 'harness-update',
                exitedAt,
                logPath    : '/Users/ada/Library/Logs/Claude/main.log',
                matchedLine: '2026-10-16 07:59:58 [info] AutoUpdater: quitAndInstall'
            },
            unknownNoMatch = {
                state   : 'unknown',
                exitedAt,
                logPath : '/Users/ada/Library/Logs/Claude/main.log'
            },
            unknownUnreadable = {
                state   : 'unknown',
                exitedAt,
                logPath : '/Users/ada/Library/Logs/Claude/main.log',
                reason  : 'ENOENT: no such file or directory'
            },
            unknownNoLog = {
                state: 'unknown',
                exitedAt
            },
            card      = createCard({agentId: 'ada', displayName: 'Ada', state: 'off', exitReason: harnessUpdate}),
            cardState = () => card.down({reference: 'card-state'}),
            status    = () => card.down({reference: 'control-status'});

        card.now = now;

        // AC-1: harness-update names the cause, the viewer-local + UTC time, and the next action;
        // card-state title never claims "Fleet stopped its process", and the single matched line + path ride the title.
        expect(cardState().text).toBe('offline');
        expect(cardState().vdom.title).toBe('stopped · harness update');
        expect(status().hidden).toBe(false);
        expect(status().cls).toContain('is-exit-harness-update');
        expect(card.cls).toContain('fm-control-live');
        expect(status().text).toContain('stopped · harness update — Claude Desktop quit this seat to install its own update (');
        expect(status().text).toContain('08:00:00Z). FM did not stop it, and nothing of its work was stopped on purpose.');
        expect(status().text).toContain('Start the seat again once the update has finished. If Claude keeps quitting, close every Claude window first so the update can complete.');
        expect(status().vdom.title).toContain('2026-10-16 07:59:58 [info] AutoUpdater: quitAndInstall (/Users/ada/Library/Logs/Claude/main.log)');

        // AC-2: unknown with no matched line
        applySet(card, {exitReason: unknownNoMatch});
        expect(cardState().vdom.title).toBe('stopped · reason unknown');
        expect(status().cls).toContain('is-exit-unknown');
        expect(status().text).toContain('stopped · reason unknown — The seat\'s process exited at ');
        expect(status().text).toContain('08:00:00Z without a Stop from FM, and its harness log names no reason. Start the seat. If it exits again, read its harness log before a third Start.');
        expect(status().vdom.title).toContain('/Users/ada/Library/Logs/Claude/main.log');

        // AC-2: unknown when the harness log could not be read
        applySet(card, {exitReason: unknownUnreadable});
        expect(status().text).toContain('without a Stop from FM, and its harness log could not be read: ENOENT: no such file or directory.');

        // AC-2: unknown when no harness log path exists (non-Claude-Desktop harnesses)
        applySet(card, {exitReason: unknownNoLog});
        expect(status().text).toContain('08:00:00Z without a Stop from FM; Fleet Manager reads no harness log for this seat\'s harness yet. Start the seat. If it exits again, read its harness log before a third Start.');
        expect(status().text).not.toContain('its harness log names no reason');
        expect(status().vdom.title).not.toContain('/Users/');

        // AC-3: an intentional Stop (exitReason: null) keeps "Fleet stopped its process" and hides the status row
        applySet(card, {exitReason: null});
        expect(cardState().vdom.title).toBe('Fleet stopped its process');
        expect(status().hidden).toBe(true);
        expect(card.cls).not.toContain('fm-control-live');

        // AC-3: a subsequent Start clears the unplanned-exit wording
        applySet(card, {exitReason: harnessUpdate});
        expect(status().hidden).toBe(false);
        applySet(card, {state: 'ok', exitReason: null});
        expect(status().hidden).toBe(true);

        card.destroy()
    });

    test('unresolved helper cleanup renders Start as the primary verb and names the cleanup reason + Start re-checks it, while stopping keeps Stop (#725)', async () => {
        const
            {default: RosterRow} = await import('../../../../../../../../../apps/agentos/util/RosterRow.mjs'),
            failureReason        = '1 helper(s) still alive: pid 4242',
            mapped               = RosterRow.mapRosterRow({
                id               : 'ada',
                displayName      : 'Ada',
                cleanupUnresolved: true,
                failureReason,
                lifecycle        : {source: 'fleet:runtimeStatus', state: 'failed', confidence: 'observed'},
                sources          : observedSources
            }),
            card      = createCard(mapped),
            cardState = () => card.down({reference: 'card-state'}),
            toggle    = () => card.down({reference: 'control-toggle'}),
            restart   = () => card.down({reference: 'control-restart'}),
            status    = () => card.down({reference: 'control-status'});

        expect(mapped.state).toBe('off');
        expect(mapped.cleanupUnresolved).toBe(true);
        expect(mapped.controlReason).toEqual({action: 'stop', kind: 'cleanup', reason: failureReason});

        expect(cardState().text).toBe('offline');
        expect(toggle().disabled).toBe(false);
        expect(toggle().iconCls).toBe('fa-solid fa-play');
        expect(toggle().vdom['aria-label']).toBe('Start Ada');
        expect(restart().hidden).toBe(true);

        expect(status().hidden).toBe(false);
        expect(status().text).toBe(`⚠ cleanup: ${failureReason} — Start re-checks it`);
        expect(status().vdom.title).toBe(`⚠ cleanup: ${failureReason} — Start re-checks it`);
        expect(card.cls).toContain('fm-control-live');

        // A seat in stopping keeps Stop as the primary verb
        applySet(card, {cleanupUnresolved: false, controlReason: null, pendingAction: 'stop', state: 'ok'});
        expect(cardState().text).toBe('stopping');
        expect(toggle().iconCls).toBe('fa-solid fa-stop');

        card.destroy()
    });

    test('running seat behind its family selected harness generation displays update-ready-on-restart without auto-restarting', async () => {
        const
            {default: RosterRow} = await import('../../../../../../../../../apps/agentos/util/RosterRow.mjs'),
            mapped               = RosterRow.mapRosterRow({
                id                       : 'ada',
                displayName              : 'Ada',
                harnessType              : 'claude-desktop',
                harnessGeneration        : {generationId: 'cd-6', shortVersion: '6.6395.1', buildVersion: '6395'},
                selectedHarnessGeneration: {generationId: 'cd-18', shortVersion: '18.35363.2', buildVersion: '35363'},
                harnessUpdateAvailable   : true,
                lifecycle                : {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
                sources                  : observedSources
            }),
            card    = createCard(mapped),
            restart = () => card.down({reference: 'control-restart'}),
            status  = () => card.down({reference: 'control-status'});

        expect(status().hidden).toBe(false);
        expect(status().text).toBe('running 6.6395.1 · 18.35363.2 ready on restart');
        expect(status().cls).toContain('is-harness-drift');
        expect(status().vdom.title).toContain('Restart this seat when ready to adopt the new generation.');
        expect(restart().vdom.title).toContain('Running 6.6395.1; family selected 18.35363.2.');
        expect(card.cls).toContain('fm-control-live');

        // A higher-priority status (unverified working checkout skills) outranks harness drift
        applySet(card, {
            dependencyOutcomes: [{repoSlug: 'neomjs/neo', state: 'failed', reason: 'npm exit 1'}],
            repoSlug          : 'neomjs/neo'
        });
        expect(status().text).toBe('skills not verified');
        expect(status().cls).not.toContain('is-harness-drift');

        // Clearing skills failure restores drift line; matching generation clears it
        applySet(card, {dependencyOutcomes: null});
        expect(status().text).toBe('running 6.6395.1 · 18.35363.2 ready on restart');

        applySet(card, {
            harnessGeneration     : {generationId: 'cd-18', shortVersion: '18.35363.2'},
            harnessUpdateAvailable: false
        });
        expect(status().hidden).toBe(true);

        // Stopped seat never renders a running drift line
        applySet(card, {
            state                 : 'off',
            harnessGeneration     : null,
            harnessUpdateAvailable: true
        });
        expect(status().hidden).toBe(true);

        card.destroy()
    });

    test('single-vendor harnessType colors FamilyRail and monogram when plane family is unknown, while plane family wins and multi-provider stays unclassified', () => {
        const card     = createCard({agentId: 'outside-seat', displayName: 'Outside Seat', family: 'unknown', harnessType: 'antigravity', state: 'ok'}),
              rail     = () => card.down({ntype: 'fm-family-rail'}),
              monogram = () => card.getReference('card-monogram');

        expect(rail().family).toBe('gemini');
        expect(rail().cls).toContain('fm-family-gemini');
        expect(monogram().cls).toContain('fm-family-gemini');
        expect(card.record.family, 'plane DTO family stays unknown').toBe('unknown');

        // Plane-admitted family always wins over harnessType (era-swap / anti-lock-in)
        applySet(card, {family: 'claude'});
        expect(rail().family).toBe('claude');
        expect(rail().cls).toContain('fm-family-claude');
        expect(monogram().cls).toContain('fm-family-claude');

        // Multi-provider harness with unclassified plane family stays neutral
        applySet(card, {family: 'unknown', harnessType: 'opencode'});
        expect(rail().family).toBeNull();
        expect(rail().cls).toContain('fm-family-unclassified');
        expect(monogram().cls).toContain('fm-family-unclassified');

        card.destroy()
    });

    test('Controller owns abortable lane and admission aging timers and tears down every active wait on destroy (#1334)', async () => {
        const
            claimedAt = Date.parse('2026-10-07T10:00:00.000Z'),
            first     = Date.parse('2026-10-07T10:00:10.000Z'),
            now       = first + 50_000,
            snapshot  = {
                state  : 'active', reason: null, generation: 'generation-a', since: '2026-10-07T10:00:00Z',
                servers: [{key: 'memory-core', state: 'active', reason: null}],
                recent : [{at: new Date(first).toISOString(), server: 'memory-core', outcome: 'refused', code: 'proof-unavailable', reason: 'plane endpoint unreachable'}]
            },
            card       = createCard({agentId: 'vega', state: 'ok'}),
            controller = card.controller,
            waits      = [];

        expect(controller.constructor.LANE_AGE_REFRESH_MS).toBe(30_000);
        expect(card.laneAgeAbortController).toBeUndefined();
        expect(card.admissionAgeAbortController).toBeUndefined();
        expect(card.admissionUntil).toBeUndefined();

        card.timeout = (ms, {signal} = {}) => new Promise((resolve, reject) => {
            const wait = {ms, signal, resolve, reject};
            waits.push(wait);
            signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
        });

        // Arm both lane-age and admission-age waits through the controller
        controller.startLaneAging();
        controller.startLaneAging(); // idempotent while active
        expect(waits).toHaveLength(1);
        expect(waits[0].ms).toBe(30_000);
        expect(controller.laneAgeAbortController).toBeTruthy();

        controller.scheduleAdmissionAging(first + 60_000, now);
        controller.scheduleAdmissionAging(first + 60_000, now); // deduplicated for same instant
        expect(waits).toHaveLength(2);
        expect(waits[1].ms).toBe(10_000);
        expect(controller.admissionAgeAbortController).toBeTruthy();
        expect(controller.admissionUntil).toBe(first + 60_000);

        // Changing admission target aborts the prior wait and arms a fresh one
        controller.scheduleAdmissionAging(first + 75_000, now);
        expect(waits[1].signal.aborted).toBe(true);
        expect(waits).toHaveLength(3);
        expect(waits[2].ms).toBe(25_000);

        // Detaching the controller destroys it, aborts both active waits, and clears all timer handles
        card.controller = null;
        expect(controller.isDestroyed).toBe(true);
        expect(waits[0].signal.aborted).toBe(true);
        expect(waits[2].signal.aborted).toBe(true);
        expect(controller.laneAgeAbortController).toBeFalsy();
        expect(controller.admissionAgeAbortController).toBeFalsy();
        expect(controller.admissionUntil).toBeFalsy();

        // Destroyed controller never arms new timers
        controller.startLaneAging();
        controller.scheduleAdmissionAging(first + 90_000, now);
        expect(waits).toHaveLength(3);

        card.destroy();

        // Destroying a card with BOTH live timers armed tears both down via its controller
        const
            cardWaits = [],
            liveCard  = createCard({agentId: 'ada', state: 'ok'});

        liveCard.timeout = (ms, {signal} = {}) => new Promise((resolve, reject) => {
            const wait = {ms, signal, resolve, reject};
            cardWaits.push(wait);
            signal?.addEventListener('abort', () => reject(signal.reason), {once: true})
        });

        const originalNow = Date.now;
        Date.now = () => now;
        try {
            applySet(liveCard, {
                laneLine       : 'working on #1334',
                laneClaimedAt  : new Date(claimedAt).toISOString(),
                launchAdmission: snapshot,
                sources        : {...observedSources, lane: observedLane}
            });

            expect(cardWaits).toHaveLength(2);
            expect(cardWaits.every(wait => !wait.signal.aborted)).toBe(true);

            liveCard.destroy();
            expect(cardWaits.every(wait => wait.signal.aborted)).toBe(true)
        } finally {
            Date.now = originalNow;
            liveCard.isDestroyed || liveCard.destroy()
        }
    })
});



