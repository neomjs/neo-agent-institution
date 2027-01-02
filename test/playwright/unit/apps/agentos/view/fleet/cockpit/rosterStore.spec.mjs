import {setup} from '../../../../../../setup.mjs';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: 'FleetCockpitRosterStoreTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
// the spec file stands in for the thread ENTRYPOINT (src/worker/App.mjs in production), which is
// the one place that imports the instance manager — real Store/Record paths resolve Neo.get here
import                                                                         '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import {makeControllerFake, makeProviderFake, seedRows, wireDetailRecord} from './cockpitFakes.mjs';

/**
 * Covers the Store-backed roster data path: the shared `FleetRoster` singleton contract
 * and the fail-closed routing matrix for `FleetCockpit.loadRoster()` — the app-side consumption of
 * the read-observe `fleetRoster` bridge verb. Like `loadActivity`, the unit is the ROUTING decision;
 * the grid + store are collaborators, mocked with spies that record what `loadRoster` does to them.
 */
test.describe('Fleet cockpit — Store-backed roster (loadRoster)', () => {
    let FleetAgent, FleetCockpit, FleetCockpitController, FleetRoster;

    // reason: null on every fact — the fixture doubles as DTO input AND expected normalized
    // output, and normalization now carries the producer's retained cause (null when absent)
    const liveSources = (runtimeConfidence = 'observed') => ({
        roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed', reason: null},
        repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed', reason: null},
        runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: runtimeConfidence, reason: null},
        lane      : {source: 'memory-core:mailbox', state: 'not-wired', confidence: 'none', reason: null}
    });

    // the presence envelope an answer without one admits: leaf-complete, every leaf null
    const blankPresence = {capturedAt: null, confidence: null, reason: null, reasonCode: null, source: null, state: null};

    // scope the mock to the `fleet` subkey ONLY: `globalThis.AgentOS` is the app's Neo NAMESPACE
    // root — replacing or deleting it wipes every `AgentOS.*` class registration for all later
    // spec files in the shared worker (order-dependent cross-file bleed).
    const clearBridge = () => { delete globalThis.AgentOS?.fleet };

    // a spy store + grid: `loadRoster` clears/adds on the first snapshot, reconciles after (upsert +
    // remove-absent), flips adapterState. `items` feeds the reconciliation's absence sweep.
    const makeGrid = (known = {}, items = []) => {
        const store = {
            added  : [],
            cleared: 0,
            loads  : 0,
            removed: [],
            items,
            clear() { this.cleared++ },
            load() { this.loads++ },
            add(rows) { this.added.push(...[].concat(rows)) },
            get(id) { return known[id] ?? null },
            remove(ids) { this.removed.push(...[].concat(ids)) }
        };

        return {adapterState: 'cold', store}
    };

    // the controller drives; the slim view fake carries only what loadRoster READS from its
    // component: the resident-pane accessors (unmaterialized → null, the same silence contract
    // as getReference) and the provider seat
    const makeRosterHost = (grid, {provider = makeProviderFake(), rosterWired = false} = {}) => {
        const view     = {
                  detailRecord          : null,
                  getCatchUpPane        : () => null,
                  getMemoriesPane       : () => null,
                  getOperatorMailboxPane: () => null,
                  getStateProvider      : () => provider,
                  livenessReadTimeout   : 4000
              },
              controller = makeControllerFake(FleetCockpitController, {
                  component   : view,
                  getReference: reference => reference === 'fleet-grid' ? grid : null,
                  lastLiveRows: null,
                  // the provider-owned roster authority: in this fixture the grid's bound store IS
                  // the provider store, so the write path and the selection re-seat read one truth
                  resolveFleetRosterStore: () => grid?.store ?? null,
                  rosterWired
              });

        return {controller, grid, provider, view}
    };

    const routeLoadRoster = async (bridge, {known, items, rosterWired} = {}) => {
        bridge ? ((globalThis.AgentOS ??= {}).fleet = {registryBridge: bridge}) : clearBridge();

        const host = makeRosterHost(makeGrid(known, items), {rosterWired});

        await host.controller.loadRoster();

        return host
    };

    test.beforeAll(async () => {
        FleetAgent            = (await import('../../../../../../../../apps/agentos/model/FleetAgent.mjs')).default;
        FleetCockpit          = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs')).default;
        FleetCockpitController = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs')).default;
        FleetRoster           = (await import('../../../../../../../../apps/agentos/store/FleetRoster.mjs')).default
    });

    test.afterEach(() => clearBridge());

    test('FleetRoster is a provider-hosted Store CLASS — starts EMPTY (no url, no seed), durable agentId keying', () => {
        // no singleton: the cockpit provider hosts the ONE shared instance (the Portal.store.* house
        // pattern); nothing is fetched at boot — the fleet's answer, or a test's landing, fills it
        expect(FleetRoster.isClass).toBe(true);
        expect(FleetRoster.config.singleton).toBeFalsy();
        expect(FleetRoster.config.url ?? null).toBeNull();
        expect(FleetRoster.config.autoLoad ?? false).toBe(false);

        // the tests' sample roster: the eleven REAL maintainer identities, registry-derived — no invented agents
        const seed = seedRows;
        expect(seed).toHaveLength(11);
        const knownHandles = ['neo-fable', 'neo-fable-clio', 'neo-gemini-pro', 'neo-gpt', 'neo-gpt-emmy', 'neo-kimi-iris', 'neo-kimi-phoebe', 'neo-opus-ada', 'neo-opus-grace', 'neo-opus-vega', 'neo-preview'];
        expect(seed.map(row => row.agentId).sort()).toEqual(knownHandles);

        // engine tags pinned to the registry designations at seed time — this front-door surface
        // must not silently reintroduce a stale model designation
        const engineTags = Object.fromEntries(seed.map(row => [row.agentId, row.engineTag]));
        expect(engineTags).toEqual({
            'neo-fable'      : 'fable-5',
            'neo-fable-clio' : 'fable-5',
            'neo-gemini-pro' : '3.1-pro',
            'neo-gpt'        : 'gpt-5.6-sol',
            'neo-gpt-emmy'   : 'gpt-5.6-sol',
            'neo-kimi-iris'  : 'kimi-k3',
            'neo-kimi-phoebe': 'kimi-k3',
            'neo-opus-ada'   : 'opus-5',
            'neo-opus-grace' : 'opus-5',
            // rotating seat (weekly Fable/Opus) -> honest absence, never a half-week-stale literal
            'neo-opus-vega'  : null,
            // guest seat, provisioned ahead of first boot -> engine facts are observation-owned and
            // land from the live harness, so a designation here would be a prediction
            'neo-preview'    : null
        });

        // seed rows hydrate as records exposing the model fields — incl the B4/C2 control seam defaults
        const store = Neo.create(FleetRoster, {data: seed});
        expect(store.getKeyProperty()).toBe('agentId');
        expect(store.model.className).toBe('AgentOS.model.FleetAgent');

        const euclid = store.get('neo-gpt');
        expect(euclid.isRecord).toBe(true);
        expect(euclid.displayName).toBe('Euclid');
        expect(euclid.pendingAction).toBeNull();
        expect(euclid.controlReason).toBeNull();

        store.destroy()
    });

    test('no bridge / no verb / malformed rows / thrown → keeps the last-known roster (fail-closed, no crash)', async () => {
        for (const bridge of [
            null,
            {},
            {fleetRoster: async () => ({rows: null})},
            {fleetRoster: async () => { throw new Error('bridge boom') }}
        ]) {
            const {grid, provider} = await routeLoadRoster(bridge);

            expect(grid.adapterState).toBe('cold');
            expect(provider.data.gridAdapterState).toBe('cold');
            expect(grid.store.cleared).toBe(0);
            expect(grid.store.added).toEqual([])
        }
    });

    test('the presence-capability envelope rides every admitted snapshot onto the grid chip config', async () => {
        // the operator falsifier this plumbs for: the plane's who_is_online read failed, every
        // card's band correctly vanished (absence of signal), and the unnamed absence read as
        // "no one is online" — a verdict. The producer's degraded envelope was already on the
        // wire; loadRoster previously dropped it at the destructure.
        const degraded = {
            source    : 'fleet:presenceState',
            state     : 'degraded',
            confidence: 'none',
            capturedAt: '2026-08-10T21:45:00.000Z',
            reason    : 'plane who_is_online read failed'
        };

        const {provider} = await routeLoadRoster({fleetRoster: async () => ({
            capabilities: {presence: degraded},
            rows        : [{id: 'a1', displayName: 'A1'}]
        })});

        expect(provider.data.presenceCapability).toEqual({...degraded, reasonCode: null});

        // a recovered producer (or an assembler omitting the envelope) plumbs every leaf null — the
        // chip must claim nothing on the next poll
        const {provider: recovered} = await routeLoadRoster({fleetRoster: async () => ({
            rows: [{id: 'a1', displayName: 'A1'}]
        })});

        expect(recovered.data.presenceCapability).toEqual(blankPresence)
    });

    test('#917: the presence envelope reaches the REAL cockpit provider whole with its typed code, and every leaf clears on an answer without it and on retirement', async () => {
        // the provider fake assigns whole objects; the real provider drills them into leaf paths, so this arm runs on it
        const
            {createShellProvider} = await import('./shellProvider.mjs'),
            CockpitStateProvider  = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/StateProvider.mjs')).default,
            shell                 = createShellProvider(),
            provider              = Neo.create(CockpitStateProvider, {parent: shell}),
            host                  = makeRosterHost(makeGrid(), {provider}),
            rows                  = [{id: 'a1', displayName: 'A1'}],
            answering             = (profileId, capabilities) => ({profileId, selected: true, fleetRoster: async () => ({capabilities, rows})}),
            // the producer's refused presence read: a typed code beside the readable reason
            refusedRead           = {
                capturedAt: '2026-08-10T21:45:00.000Z',
                confidence: 'none',
                reason    : 'plane who_is_online read failed',
                reasonCode: 'viewer-binding-unavailable',
                source    : 'fleet:presenceState',
                state     : 'degraded'
            };

        try {
            (globalThis.AgentOS ??= {}).fleet = {registryBridge: answering('a', {presence: refusedRead})};
            await host.controller.loadRoster();

            expect(provider.getData('presenceCapability')).toEqual(refusedRead);

            // an answer without the envelope clears every leaf, the code included
            globalThis.AgentOS.fleet = {registryBridge: answering('a', undefined)};
            await host.controller.loadRoster();

            expect(provider.getData('presenceCapability')).toEqual(blankPresence);

            // so does the retirement a switch to a refusing profile performs
            globalThis.AgentOS.fleet = {registryBridge: answering('a', {presence: refusedRead})};
            await host.controller.loadRoster();
            expect(provider.getData('presenceCapability.reasonCode')).toBe('viewer-binding-unavailable');

            globalThis.AgentOS.fleet = {registryBridge: {profileId: 'b', selected: true, fleetRoster: async () => {
                throw Object.assign(new Error('connection refused'), {fleetConnectionState: 'refused'})
            }}};
            await host.controller.loadRoster();

            expect(host.controller.rosterWired).toBe(false);
            expect(provider.getData('presenceCapability')).toEqual(blankPresence)
        } finally {
            provider.destroy();
            shell.destroy()
        }
    });

    test('a resolved EMPTY first snapshot is authoritative — nothing is seeded that it could erase', async () => {
        const {controller, grid, provider} = await routeLoadRoster({fleetRoster: async () => ({rows: []})});

        // the store empties through the ordinary first-admission path and the surface goes live:
        // the registry has no agents, and the roster's own CTA is the empty state's word — no
        // retained "registry empty" cause, the banner keeps to transport verdicts
        expect(grid.store.cleared).toBe(1);
        expect(grid.store.added).toEqual([]);
        expect(grid.adapterState).toBe('live');
        expect(provider.data.gridAdapterState).toBe('live');
        expect(provider.data.gridDegradedReason).toBeNull();
        expect(controller.rosterWired).toBe(true);
        expect(controller.lastLiveRows).toEqual([])
    });

    test('an empty live answer followed by a transport loss degrades to stale — the empty roster is the last-known truth', async () => {
        const {controller, grid, provider} = await routeLoadRoster({fleetRoster: async () => ({rows: []})});

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => { throw new Error('transport lost') }}};
        await controller.loadRoster();

        expect(provider.data.gridAdapterState).toBe('stale');
        expect(grid.adapterState).toBe('stale');
        expect(typeof provider.data.gridDegradedReason).toBe('string');
        // never blanked, never back to cold: the answer happened
        expect(grid.store.cleared).toBe(1);
        expect(controller.rosterWired).toBe(true)
    });

    test('a failed read after a live one, thrown or malformed, keeps the working rows as stale, with the reason; a well-formed answer on the same profile stays live', async () => {
        const working = {id: 'neo-gpt', lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'}, sources: liveSources()};

        for (const [failedRead, reason] of [
            [async () => { throw new Error('transport lost') }, 'transport lost'],
            [async () => ({rows: {id: 'neo-gpt'}}),               'Roster answer was malformed']
        ]) {
            const {controller, grid, provider} = await routeLoadRoster({fleetRoster: async () => ({rows: [working]})});

            // control: a second well-formed read on the same profile is not what degrades the grid
            await controller.loadRoster();

            expect(provider.data.gridAdapterState).toBe('live');
            expect(grid.adapterState).toBe('live');
            expect(provider.data.gridDegradedReason).toBeNull();

            const {added, removed} = grid.store,
                  addedBefore      = added.length;

            (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: failedRead}};
            await controller.loadRoster();

            expect(provider.data.gridAdapterState).toBe('stale');
            expect(grid.adapterState).toBe('stale');
            expect(provider.data.gridDegradedReason).toBe(reason);
            // the working row is still the last-known truth: nothing cleared, removed or re-added
            expect(grid.store.cleared).toBe(1);
            expect(removed).toEqual([]);
            expect(added).toHaveLength(addedBefore);
            expect(added.at(-1)).toMatchObject({agentId: 'neo-gpt', state: 'ok'})
        }
    });

    test('density: openLaneCount survives the FIRST authoritative load — a stamped live count is stored, a missing stamp degrades to null, an earlier number never outlives the replacement (#14598)', async () => {
        const {grid} = await routeLoadRoster({fleetRoster: async () => ({rows: [
            {id: 'neo-gpt',   openLaneCount: 23, lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'}, sources: liveSources()},
            {id: 'neo-fable', lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'}, sources: liveSources()}
        ]})});

        // the first authoritative snapshot REPLACES what the store holds (clear + add through the
        // real loadRoster) — the roster DTO owns the field, so what lands is the DTO's truth:
        expect(grid.store.cleared).toBe(1);
        // a live stamped count is stored (the badge renders it) …
        expect(grid.store.added.find(row => row.agentId === 'neo-gpt').openLaneCount).toBe(23);
        // … and an un-stamped row degrades to an explicit null (the badge hides) — the seeded
        // sample's number must never pose as live truth past this replacement
        expect(grid.store.added.find(row => row.agentId === 'neo-fable').openLaneCount).toBeNull()
    });

    test('mapRosterRow maps a DTO row onto the FleetAgent contract — durable id, identity facts, honest state vocabulary', () => {
        const mapped = FleetCockpitController.prototype.mapRosterRow({
            id         : 'neo-gpt',
            displayName: 'Neo GPT',
            avatarUrl  : 'https://github.com/neo-gpt.png?size=80',
            family     : 'gpt',
            engineTag  : 'GPT-5.6 Sol',
            lifecycle  : {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
            sources    : liveSources()
        });

        expect(mapped).toEqual({
            agentId    : 'neo-gpt',
            authMode   : null,   // tri-state launch facts: absent on the row → honest null, never guessed
            avatarUrl  : 'https://github.com/neo-gpt.png?size=80',
            displayName: 'Neo GPT',
            engineTag  : 'GPT-5.6 Sol',
            family     : 'gpt',
            // the mailbox identity authority: absent on this row → honest null (unverifiable), never
            // silently substituted with the registry key, which is a different id space entirely
            githubUsername: null,
            // the launch-side facts: a row without a harness key or a repo status → honest null, and
            // the card renders no clone-path line for it
            harnessType   : null,
            lastActivityAt: null,
            launchable    : null,
            openLaneCount               : null,   // roster-DTO-owned tri-state: un-stamped → honest null (no badge)
            openWork                    : null,   // no open-work answer held, and no login to claim it by → no chip
            openWorkCredentialObservedAt: null,   // same open-work answer: no credential observation instant
            openWorkCredentialRefusal   : null,   // same open-work answer: no forge credential refusal observed
            openWorkHeld                : null,   // the same: the detail's pane reads no answer, not an empty one
            tokenExpiresAt              : null,   // same open-work answer: no PAT expiry timestamp observed
            laneLine      : null,
            laneClaimedAt : null,
            // the authoritative participation fact: absent on the row → honest null, never guessed;
            // nor its reason, date or read, nor a Start refusal
            participationStatus: null,
            participationReason: null,
            participationSince : null,
            participationRead  : null,
            launchRefusal      : null,
            cleanupUnresolved  : false,
            // the presence axis rides the same passthrough contract as wake/throttle below
            presence: null,
            sleep   : null,
            // no start has reported its other repositories' outcome, its checkouts' dependencies, the
            // identity it resolved, nor where its session opened
            repoOutcomes      : null,
            dependencyOutcomes: null,
            gitIdentity       : null,
            // nor what it found of a declared model, nor what a Codex config is set to
            seatModel            : null,
            harnessSettings      : null,
            sessionFolder        : null,
            launchAdmission      : null,
            exitReason           : null,
            nativeWakeSetup      : null,
            runtimeGeneration        : null,
            nextRuntimeGeneration    : null,
            installedGeneration      : null,
            harnessGeneration        : null,
            selectedHarnessGeneration: null,
            harnessUpdateAvailable   : false,
            windowPlacement          : null,
            windowTarget             : null,
            mcpSettings              : null,
            repoPath             : null,
            repoSlug             : null,
            repoStatus           : null,
            sources              : liveSources(),
            state                : 'ok',
            // the S2 telltale axes: absent on this row → honest null, never a synthesized 'unknown'.
            // The view must not manufacture the taxonomy's unknown — that value means the PRODUCER
            // looked and could not see, which is a different fact from "this row carried no axis".
            throttle: null,
            wake    : null
        });

        expect(mapped.sources.lane).toEqual(liveSources().lane)
    });

    test('mapRosterRow passes exitReason through whole when a seat exited without a Stop, and null otherwise (#683)', () => {
        const exitReason = {
            state      : 'harness-update',
            exitedAt   : '2026-10-16T08:00:00.000Z',
            logPath    : '/Users/ada/Library/Logs/Claude/main.log',
            matchedLine: '2026-10-16 07:59:58 [info] AutoUpdater: quitAndInstall'
        };

        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-opus-ada', exitReason, lifecycle: {state: 'stopped'}, sources: liveSources()}).exitReason)
            .toEqual(exitReason);
        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-opus-ada', lifecycle: {state: 'stopped'}, sources: liveSources()}).exitReason)
            .toBeNull()
    });

    test('mapRosterRow passes windowTarget and windowPlacement through whole, and null otherwise', () => {
        const
            windowTarget    = {displayUuid: 'uuid-studio', rect: {x: 80, y: 40, width: 1200, height: 800}, setAt: '2027-01-02T03:00:00.000Z'},
            windowPlacement = {state: 'applied', reason: null, source: 'target', rect: windowTarget.rect, at: '2027-01-02T03:01:00.000Z', displayUuid: 'uuid-studio'},
            mapped          = FleetCockpitController.prototype.mapRosterRow({
                id: 'neo-opus-ada', windowTarget, windowPlacement, lifecycle: {state: 'running'}, sources: liveSources()
            }),
            empty           = FleetCockpitController.prototype.mapRosterRow({
                id: 'neo-opus-ada', lifecycle: {state: 'running'}, sources: liveSources()
            });

        expect(mapped.windowTarget).toEqual(windowTarget);
        expect(mapped.windowPlacement).toEqual(windowPlacement);
        expect(empty.windowTarget).toBeNull();
        expect(empty.windowPlacement).toBeNull()
    });

    test('mapRosterRow carries the lane claim and its independent source fact; a wired page without a claim stays empty', () => {
        const
            claimedAt = '2026-10-02T15:30:00.000Z',
            lane      = {source: 'memory-core:mailbox', state: 'wired', confidence: 'observed', reason: null},
            mapped    = FleetCockpitController.prototype.mapRosterRow({
                id      : 'resident-key', githubUsername: 'neo-gpt-sophie',
                laneLine: 'Review the current lane stamp', laneClaimedAt: claimedAt,
                sources : {...liveSources(), lane}
            }),
            empty     = FleetCockpitController.prototype.mapRosterRow({
                id: 'resident-without-claim', sources: {...liveSources(), lane}
            });

        expect(mapped).toMatchObject({
            agentId : 'resident-key', githubUsername: 'neo-gpt-sophie',
            laneLine: 'Review the current lane stamp', laneClaimedAt: claimedAt,
            sources : {lane}
        });
        expect(empty).toMatchObject({laneLine: null, laneClaimedAt: null, sources: {lane}});
    });

    test('mapRosterRow carries the harness key and the working repository the Fleet derived — the clone-path line\'s facts', () => {
        const mapped = FleetCockpitController.prototype.mapRosterRow({
            id         : 'neo-opus-ada',
            harnessType: 'claude-desktop',
            lifecycle  : {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
            // the repo producer's row as `inspectFleetRepos` shapes it: the path exists before any launch
            repoStatus: {configured: true, repoSlug: 'neomjs/neo', repoPath: '/Users/Shared/agents/neo-opus-ada/neomjs/neo', exists: true, isCheckout: true, state: 'ready', provisioningAction: null},
            sources   : liveSources()
        });

        expect(mapped).toMatchObject({
            agentId    : 'neo-opus-ada',
            harnessType: 'claude-desktop',
            repoSlug   : 'neomjs/neo',
            repoPath   : '/Users/Shared/agents/neo-opus-ada/neomjs/neo'
        });

        // a row the repo producer did not cover: null facts, never a guessed path or slug
        const bare = FleetCockpitController.prototype.mapRosterRow({id: 'neo-gpt', repoStatus: null, sources: liveSources()});

        expect(bare).toMatchObject({harnessType: null, repoPath: null, repoSlug: null})
    });

    test('mapRosterRow passes the participation facts and the Fleet\'s Start refusal through whole (#568)', () => {
        const
            facts  = {
                participationStatus: 'operator_benched',
                participationReason: 'the preview model behind this chair ended',
                participationSince : '2026-10-01T00:00:00.000Z',
                participationRead  : {state: 'read'},
                launchRefusal      : 'the seat is benched by the operator'
            },
            mapped = FleetCockpitController.prototype.mapRosterRow({id: 'neo-preview', ...facts, sources: liveSources()});

        expect(Object.fromEntries(Object.keys(facts).map(key => [key, mapped[key]]))).toEqual(facts);
        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-gpt', participationRead: {state: 'unread', reason: 'presence unreadable'}, sources: liveSources()}).participationRead)
            .toEqual({state: 'unread', reason: 'presence unreadable'})
    });

    test('mapRosterRow passes the last start\'s per-repository outcome through whole — null on a row without one', () => {
        const repoOutcomes = [
            {repoSlug: 'neomjs/neo-agent-brain',  state: 'prepared'},
            {repoSlug: 'neomjs/neo-agent-skills', state: 'failed', reason: 'git clone exited 128: remote: Repository not found.'}
        ];

        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-opus-ada', repoOutcomes, sources: liveSources()}).repoOutcomes).toEqual(repoOutcomes);
        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-gpt', sources: liveSources()}).repoOutcomes).toBeNull()
    });

    test('mapRosterRow passes each checkout\'s dependency row through whole — null on a row without one, which is unknown, never ready (#610)', () => {
        const dependencyOutcomes = [
            {repoSlug: 'neomjs/neo',             state: 'installing'},
            {repoSlug: 'neomjs/neo-agent-brain', state: 'skipped', reason: 'skipped during the install'}
        ];

        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-opus-ada', dependencyOutcomes, sources: liveSources()}).dependencyOutcomes).toEqual(dependencyOutcomes);
        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-gpt', sources: liveSources()}).dependencyOutcomes).toBeNull()
    });

    test('mapRosterRow passes where a desktop seat\'s session opened through whole — null on a row without one (#522)', () => {
        const sessionFolder = {state: 'wrong', expected: '/seats/ada/neomjs/neo', observed: '/Users/ada/elsewhere'};

        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-opus-ada', sessionFolder, sources: liveSources()}).sessionFolder).toEqual(sessionFolder);
        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-gpt', sources: liveSources()}).sessionFolder).toBeNull()
    });

    test('mapRosterRow passes the commit identity the last start resolved through whole — null before a start (#524)', () => {
        const gitIdentity = {state: 'mismatch', found: 'other', reason: "its PAT belongs to the forge account 'other', not to the seat's 'ada'"};

        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-opus-ada', gitIdentity, sources: liveSources()}).gitIdentity).toEqual(gitIdentity);
        expect(FleetCockpitController.prototype.mapRosterRow({id: 'neo-gpt', sources: liveSources()}).gitIdentity).toBeNull()
    });

    test('mapRosterRow passes the S2 axes through WHOLE — the view never re-derives a produced fact', () => {
        const
            wake     = {source: 'fleet:wakeState', state: 'suppressed', confidence: 'observed'},
            throttle = {source: 'fleet:throttleState', state: 'rate-limited', confidence: 'observed', reason: 'session cap'},
            mapped   = FleetCockpitController.prototype.mapRosterRow({
                id       : 'neo-gpt',
                lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
                sources  : liveSources(),
                throttle,
                wake
            });

        // Whole objects, not re-derived states: `confidence` and `reason` are the producer's evidence
        // that it actually looked, and a view that rebuilt {state} alone would strip exactly the
        // fields that distinguish an observed fact from a guess.
        expect(mapped.wake).toEqual(wake);
        expect(mapped.throttle).toEqual(throttle);

        // The incident this answers had BOTH at once — orthogonal axes, never collapsed to one enum.
        expect(mapped.wake.state).toBe('suppressed');
        expect(mapped.throttle.state).toBe('rate-limited')
    });

    test('mapRosterRow state vocabulary — running is healthy only behind wired runtime provenance', () => {
        const map = (state, sources = liveSources(), confidence = 'observed') => FleetCockpitController.prototype.mapRosterRow({
            id       : 'x',
            lifecycle: {source: 'fleet:runtimeStatus', state, confidence},
            sources
        }).state;

        expect(map('running')).toBe('ok');
        expect(map('stopped')).toBe('off');
        expect(map('not-wired')).toBe('off');
        expect(map(undefined)).toBe('off');
        expect(map('running', {runtime: {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none'}})).toBe('off');
        expect(map('running', {runtime: {source: 'fleet:runtimeStatus', state: 'missing', confidence: 'none'}})).toBe('off');
        expect(map('running', {})).toBe('off');
        expect(map('running', liveSources('inferred'), 'observed')).toBe('off');

        const
            contradictory = FleetCockpitController.prototype.mapRosterRow({
                id       : 'x',
                lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'inferred'},
                sources  : liveSources()
            }),
            stopped       = FleetCockpitController.prototype.mapRosterRow({
                id       : 'x',
                lifecycle: {source: 'fleet:runtimeStatus', state: 'stopped', confidence: 'observed'},
                sources  : liveSources()
            });

        // a lifecycle/runtime confidence contradiction is rejected evidence — the downgrade reads
        // `invalid` with the contradiction named, never a silently calm not-wired
        expect(contradictory).toMatchObject({
            state  : 'off',
            sources: {runtime: {source: 'fleet:runtimeStatus', state: 'invalid', confidence: 'none', reason: 'lifecycle and runtime facts contradict'}}
        });
        expect(stopped).toMatchObject({
            state  : 'off',
            sources: {runtime: {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}}
        });

        // un-enriched identity facts flow as nulls (unclassified / tagless)
        const bare = FleetCockpitController.prototype.mapRosterRow({id: 'x'});
        expect(bare.family).toBeNull();
        expect(bare.engineTag).toBeNull()
    });

    test('the FIRST non-empty snapshot populates the Store (replaces what it holds) and goes live — rows without a durable id are dropped', async () => {
        const {controller, grid, provider} = await routeLoadRoster({fleetRoster: async () => ({rows: [
            {id: 'vega', lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'}, sources: liveSources()},
            {noId: true},
            {id: 'ada', lifecycle: {state: 'stopped'}}
        ]})});

        expect(grid.store.cleared).toBe(1);
        // rows arrive MAPPED onto the record contract — durable id → agentId, runtime → session state
        expect(grid.store.added.map(row => [row.agentId, row.state])).toEqual([['vega', 'ok'], ['ada', 'off']]);
        expect(grid.adapterState).toBe('live');
        expect(provider.data.gridAdapterState).toBe('live');
        expect(controller.rosterWired).toBe(true)
    });

    test('later snapshots RECONCILE — record.set per known agentId, add for a joiner, REMOVE for a resident absent from the snapshot (no ghost card)', async () => {
        const writes = [],
              vega   = {agentId: 'vega', set(row) { writes.push(row) }},
              ghost  = {agentId: 'removed-agent'};

        const {grid} = await routeLoadRoster({fleetRoster: async () => ({rows: [
            {id: 'vega', family: 'claude', lifecycle: {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'}, sources: liveSources()},
            {id: 'joiner', lifecycle: {state: 'stopped'}}
        ]})}, {known: {vega}, items: [vega, ghost], rosterWired: true});

        // known resident → runtime status reconciled onto ITS record (the store re-renders just that card)
        expect(writes).toEqual([{
            agentId    : 'vega',
            authMode   : null,
            avatarUrl  : null,
            displayName: null,
            engineTag  : null,
            family     : 'claude',
            // the mailbox identity authority rides the reconcile like every other DTO fact —
            // absent on this row → honest null (unverifiable), never the registry key substituted
            githubUsername       : null,
            harnessType          : null,
            lastActivityAt       : null,
            launchable           : null,
            openLaneCount               : null,
            openWork                    : null,
            openWorkCredentialObservedAt: null,
            openWorkCredentialRefusal   : null,
            openWorkHeld                : null,
            tokenExpiresAt              : null,
            laneLine             : null,
            laneClaimedAt        : null,
            launchRefusal        : null,
            cleanupUnresolved    : false,
            participationRead    : null,
            participationReason  : null,
            participationSince   : null,
            participationStatus  : null,
            presence             : null,
            sleep                : null,
            repoOutcomes         : null,
            dependencyOutcomes   : null,
            gitIdentity          : null,
            seatModel            : null,
            harnessSettings      : null,
            sessionFolder        : null,
            launchAdmission      : null,
            exitReason           : null,
            nativeWakeSetup      : null,
            runtimeGeneration        : null,
            nextRuntimeGeneration    : null,
            installedGeneration      : null,
            harnessGeneration        : null,
            selectedHarnessGeneration: null,
            harnessUpdateAvailable   : false,
            windowPlacement          : null,
            windowTarget             : null,
            mcpSettings              : null,
            repoPath             : null,
            repoSlug             : null,
            repoStatus           : null,
            sources              : liveSources(),
            state                : 'ok',
            throttle             : null,
            wake                 : null
        }]);

        // a resident ABSENT from the authoritative snapshot is removed — define → remove → no ghost card
        expect(grid.store.removed).toEqual(['removed-agent']);
        // new resident → joins the roster; the seed is never re-cleared on a merge
        expect(grid.store.added.map(row => row.agentId)).toEqual(['joiner']);
        expect(grid.store.cleared).toBe(0);
        expect(grid.adapterState).toBe('live')
    });

    test('reconcileRoster preserves an active round-trip controlReason or in-flight pendingAction over a snapshot row\'s cleanup reason, and clears cleanup once resolved (#742)', async () => {
        const
            store        = Neo.create(FleetRoster, {data: []}),
            {controller} = makeLiveHost(store, 23),
            cleanupRow   = (cleanupUnresolved = true, gitIdentity = null) => ({
                id               : 'neo-gpt-emmy',
                displayName      : 'Emmy',
                cleanupUnresolved,
                failureReason    : cleanupUnresolved ? '1 helper(s) still alive: pid 4242' : null,
                gitIdentity,
                lifecycle        : {source: 'fleet:runtimeStatus', state: cleanupUnresolved ? 'failed' : 'stopped', confidence: 'observed'},
                sources          : liveSources()
            });

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows: [cleanupRow(true)]})}};

        // Cold admission: cleanup controlReason lands on the record
        await controller.loadRoster();
        const record = store.get('neo-gpt-emmy');
        expect(record.cleanupUnresolved).toBe(true);
        expect(record.controlReason).toEqual({action: 'stop', kind: 'cleanup', reason: '1 helper(s) still alive: pid 4242'});

        // Round-trip controlReason (rejected / timeout / unauthorized / superseded) survives a cleanup re-poll while other fields update
        for (const kind of ['rejected', 'timeout', 'unauthorized', 'superseded']) {
            const c2Reason = {action: 'start', kind, reason: `start ${kind}`};
            record.set({controlReason: c2Reason, pendingAction: null});

            (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows: [cleanupRow(true, {state: 'verified', found: kind})]})}};
            await controller.loadRoster();

            expect(record.controlReason).toEqual(c2Reason);
            expect(record.gitIdentity).toEqual({state: 'verified', found: kind})
        }

        // An in-flight pendingAction with controlReason cleared to null does not re-admit the cleanup reason mid-flight
        record.set({controlReason: null, pendingAction: 'start'});
        await controller.loadRoster();
        expect(record.pendingAction).toBe('start');
        expect(record.controlReason).toBeNull();

        // Idle record with no round-trip reason re-admits the cleanup reason, and clears it to null once cleanupUnresolved clears
        record.set({controlReason: null, pendingAction: null});
        await controller.loadRoster();
        expect(record.controlReason).toEqual({action: 'stop', kind: 'cleanup', reason: '1 helper(s) still alive: pid 4242'});

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows: [cleanupRow(false)]})}};
        await controller.loadRoster();
        expect(record.cleanupUnresolved).toBe(false);
        expect(record.controlReason).toBeNull();

        store.destroy()
    });

    test('reconcileRoster clears and defers all row-mapped controlReason kinds (cleanup, pending, failed, unavailable, exited) across snapshot transitions (#769)', () => {
        const
            store        = Neo.create(FleetRoster, {data: []}),
            {controller} = makeLiveHost(store, 24),
            rowFor       = (controlReason, state = 'off') => ({
                agentId: 'neo-gpt-emmy',
                ...(controlReason ? {controlReason} : {}),
                sources: liveSources(),
                state
            }),
            rowReasons   = [
                {action: 'stop',  kind: 'cleanup',     reason: '1 helper(s) still alive: pid 4242'},
                {action: 'stop',  kind: 'pending',     reason: 'stopping'},
                {action: 'start', kind: 'failed',      reason: 'spawn ENOENT'},
                {action: 'start', kind: 'unavailable', reason: 'bundled CLI missing'},
                {action: 'start', kind: 'exited',      reason: 'the harness exited on its own'}
            ];

        for (const rowReason of rowReasons) {
            controller.reconcileRoster(store, [rowFor(rowReason, rowReason.kind === 'pending' ? 'ok' : 'off')]);
            const record = store.get('neo-gpt-emmy');
            expect(record.controlReason, rowReason.kind).toEqual(rowReason);

            for (const c2Kind of ['rejected', 'timeout', 'unauthorized', 'superseded']) {
                const c2Reason = {action: 'start', kind: c2Kind, reason: `start ${c2Kind}`};
                record.set({controlReason: c2Reason, pendingAction: null});
                controller.reconcileRoster(store, [rowFor(rowReason)]);
                expect(record.controlReason, `${rowReason.kind}:${c2Kind}`).toEqual(c2Reason)
            }

            record.set({controlReason: null, pendingAction: 'start'});
            controller.reconcileRoster(store, [rowFor(rowReason)]);
            expect(record.pendingAction, rowReason.kind).toBe('start');
            expect(record.controlReason, rowReason.kind).toBeNull();

            record.set({controlReason: null, pendingAction: null});
            controller.reconcileRoster(store, [rowFor(rowReason)]);
            expect(record.controlReason, rowReason.kind).toEqual(rowReason);

            controller.reconcileRoster(store, [rowFor(undefined, 'ok')]);
            expect(record.controlReason, `${rowReason.kind}:cleared`).toBeNull()
        }

        const
            pendingReason = {action: 'stop',  kind: 'pending', reason: 'stopping'},
            failedReason  = {action: 'start', kind: 'failed',  reason: 'spawn ENOENT'};

        controller.reconcileRoster(store, [rowFor(pendingReason, 'ok')]);
        expect(store.get('neo-gpt-emmy').controlReason).toEqual(pendingReason);
        controller.reconcileRoster(store, [rowFor(failedReason, 'off')]);
        expect(store.get('neo-gpt-emmy').controlReason).toEqual(failedReason);

        store.destroy()
    });

    // Source precedence: any later store `load` (a raw possession, a retirement's clear) races live
    // truth. These run against a REAL isolated FleetRoster instance with the REAL load
    // listener attached (the store fires `load` for its own mutations, so the guard's recursion
    // behavior is only observable through the live listener path — a manual handler call is a
    // mock-hole).
    const makeLiveHost = (store, index, detail = null) => {
        const
            grid         = {adapterState: 'cold', store},
            provider     = makeProviderFake(),
            getReference = reference => reference === 'fleet-grid' ? grid : reference === 'agent-detail' ? detail : null,
            // Real selection hooks and store reconciliation; this fixture supplies the pane seam.
            // The declaration spec covers managed-instance resolution with a real cockpit.
            view         = wireDetailRecord({
                // no vessel on this fake; the other accessors find no resident pane
                vesselPane            : () => null,
                detailRecord          : null,
                getAgentDetailPane    : () => detail,
                getCatchUpPane        : () => null,
                getMemoriesPane       : FleetCockpit.prototype.getMemoriesPane,
                getOperatorMailboxPane: () => null,
                getReference,
                getStateProvider      : () => provider,
                id                    : `fake-fleet-cockpit-${index}`,
                livenessReadTimeout   : 4000,
                selectionState        : {},
                setState(values) { Object.assign(this.selectionState, values) }
            }, FleetCockpit),
            controller = makeControllerFake(FleetCockpitController, {
                component        : view,
                getReference,
                lastLiveRows     : null,
                memoriesTarget   : null,
                reconcilingRoster: false,
                // the provider-owned roster authority — the SAME store the grid fake binds, so the
                // write path, the listener latch and the selection re-seat all read one truth
                resolveFleetRosterStore: () => store
            });

        view.getController = () => controller;

        // Observable.fire's scope-liveness probe reads `scope.id` — a config GETTER on the real
        // prototype; the fake shadows it with an own data property (assignment would run the
        // setter into unconstructed private config state)
        Object.defineProperty(controller, 'id', {configurable: true, enumerable: true, value: `fake-cockpit-controller-${index}`, writable: true});

        store.on({load: controller.onRosterStoreLoad, scope: controller});

        return {controller, grid, provider, view}
    };

    test('rows landing AFTER live truth cannot overwrite the roster (fail-closed toward live)', async () => {
        const store        = Neo.create(FleetRoster, {data: []}),
              {controller} = makeLiveHost(store, 1);

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows: [
            {id: 'ada',  family: 'claude', lifecycle: {state: 'running'}},
            {id: 'vega', family: 'claude', lifecycle: {state: 'stopped'}}
        ]})}};

        // the bridge wins the race: live truth lands first
        await controller.loadRoster();

        expect(controller.rosterWired).toBe(true);
        expect(controller.lastLiveRows.map(row => row.agentId)).toEqual(['ada', 'vega']);
        expect(store.getCount()).toBe(2);

        // now the slower JSON seed lands: replace the items — the store fires `load` itself,
        // reaching the guard through the REAL listener
        store.clear();
        store.add([{agentId: 'sample-1'}, {agentId: 'sample-2'}, {agentId: 'sample-3'}]);

        // live truth is re-asserted: sample rows evicted, live residents restored
        expect(store.getCount()).toBe(2);
        expect(store.get('ada')).toBeTruthy();
        expect(store.get('vega')).toBeTruthy();
        expect(store.get('sample-1')).toBeFalsy();

        store.destroy()
    });

    test('a seed load BEFORE live truth passes through untouched (the normal boot path)', () => {
        const store = Neo.create(FleetRoster, {data: []});

        makeLiveHost(store, 2);

        // the seed lands while nothing live exists yet — the store's own load fires the guard
        store.add([{agentId: 'sample-1'}, {agentId: 'sample-2'}]);

        expect(store.getCount()).toBe(2);
        expect(store.get('sample-1')).toBeTruthy();

        store.destroy()
    });

    test('guard re-entry is latched: reconciling a large snapshot through the live listener cannot overflow the stack', async () => {
        const store        = Neo.create(FleetRoster, {data: []}),
              {controller} = makeLiveHost(store, 3);

        // 1,000 authoritative rows — the unlatched recursion overflowed at ~524 nested frames
        const rows = Array.from({length: 1000}, (item, index) => ({
            id: `agent-${index}`, lifecycle: {state: 'running'}
        }));

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows})}};

        await controller.loadRoster();

        expect(controller.rosterWired).toBe(true);
        expect(store.getCount()).toBe(1000);

        // a late seed load now triggers reconciliation of all 1,000 rows THROUGH the listener:
        // every joiner add fires `load` back at the guard — the latch must hold
        store.clear();
        store.add([{agentId: 'sample-1'}]);

        expect(store.getCount()).toBe(1000);
        expect(store.get('agent-0')).toBeTruthy();
        expect(store.get('agent-999')).toBeTruthy();
        expect(store.get('sample-1')).toBeFalsy();

        store.destroy()
    });

    test('reconcileSelection (real Store): first-live clear/add re-seats a surviving selection onto the new instance', async () => {
        const store    = Neo.create(FleetRoster, {data: []}),
              setCalls = [],
              // the fake holds its configs like the reactive pane: a paired write leaves the clock behind
              detail             = {set(config) { setCalls.push(config); Object.assign(this, config) }},
              {controller, view} = makeLiveHost(store, 4, detail);

        // a sample 'vega' is open in the inspector before live truth resolves
        store.add([{agentId: 'vega'}, {agentId: 'sample-x'}]);
        view.detailRecord = store.get('vega');
        const sampleInstance = view.detailRecord;

        setCalls.length = 0;   // the SETUP write ran the hook too — the assertion owns the re-seat only

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows: [
            {id: 'vega', family: 'claude', lifecycle: {state: 'running'}},
            {id: 'ada',  family: 'claude', lifecycle: {state: 'stopped'}}
        ]})}};

        await controller.loadRoster();                           // first-live clear+add replaces the seed

        const liveInstance = store.get('vega');
        expect(liveInstance).toBeTruthy();
        expect(liveInstance).not.toBe(sampleInstance);           // a genuinely new record instance
        expect(view.detailRecord).toBe(liveInstance);            // re-seated onto the live instance
        expect(view.selectionState).toEqual({selectedAgentId: 'vega', selectedAgentIdentity: null});
        // the inspector re-rendered in ONE write carrying the record and the admission's clock (the
        // repository pane's observation) — a re-seat never lands a record against the previous
        // roster's instant, and the admission adds no second write
        expect(setCalls).toEqual([{record: liveInstance, rosterObservedAt: expect.any(Number)}]);
        expect(controller.rosterObservedAt).toBe(setCalls[0].rosterObservedAt);

        store.destroy()
    });

    test('reconcileSelection (real Store): a later empty snapshot clears a removed resident to the honest empty state', async () => {
        const store    = Neo.create(FleetRoster, {data: []}),
              setCalls = [],
              // the fake holds its configs like the reactive pane: a paired write leaves the clock behind
              detail             = {set(config) { setCalls.push(config); Object.assign(this, config) }},
              {controller, view} = makeLiveHost(store, 5, detail);

        controller.rosterWired = true;                           // past the first-live replacement
        store.add([{agentId: 'vega'}, {agentId: 'ada'}]);
        view.detailRecord = store.get('vega');
        setCalls.length = 0;   // the SETUP write ran the hook too

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows: []})}};

        await controller.loadRoster();                           // authoritative empty snapshot → real Store.remove

        expect(store.get('vega')).toBeFalsy();                   // removed via the real Store path
        expect(view.detailRecord).toBeNull();                   // selection cleared
        expect(view.selectionState).toEqual({selectedAgentId: null, selectedAgentIdentity: null});
        // AgentDetail → honest empty state, paired with the admission's clock in the one write
        expect(setCalls).toEqual([{record: null, rosterObservedAt: expect.any(Number)}]);

        store.destroy()
    });

    test('reconcileSelection (real Store): a surviving same-instance reconcile is a no-op (mutation path owns it)', async () => {
        const store    = Neo.create(FleetRoster, {data: []}),
              setCalls = [],
              // the fake holds its configs like the reactive pane: a paired write leaves the clock behind
              detail             = {set(config) { setCalls.push(config); Object.assign(this, config) }},
              {controller, view} = makeLiveHost(store, 6, detail);

        controller.rosterWired = true;
        store.add([{agentId: 'vega'}, {agentId: 'ada'}]);
        view.detailRecord = store.get('vega');
        const instance = view.detailRecord;

        setCalls.length = 0;   // the SETUP write ran the hook too

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: async () => ({rows: [
            {id: 'vega', family: 'claude', lifecycle: {state: 'running'}},
            {id: 'ada',  family: 'claude', lifecycle: {state: 'stopped'}}
        ]})}};

        await controller.loadRoster();                           // reconcile: record.set mutates in place (same object)

        expect(store.get('vega')).toBe(instance);               // same instance, mutated in place
        expect(view.detailRecord).toBe(instance);               // selection unchanged
        // no re-seat — recordChange owns mutation; the unchanged record gets the admission's clock
        // alone, so the repository pane re-ages in place
        expect(setCalls).toEqual([{rosterObservedAt: expect.any(Number)}]);

        store.destroy()
    });

    // The density fold hides the idle tier through a store filter, so a folded resident lives only in
    // the unfiltered twin: the reconcile has to count and find residents there, not in the view.
    test('a fleet that shrinks under the idle fold loses its departed idle residents; a folded resident still in the snapshot updates in place', () => {
        const
            store        = Neo.create(FleetRoster, {data: []}),
            {controller} = makeLiveHost(store, 21),
            fleet        = [
                ...Array.from({length: 6},  (_, i) => ({agentId: `busy-${i}`, state: 'ok'})),
                ...Array.from({length: 14}, (_, i) => ({agentId: `idle-${i}`, state: 'idle'}))
            ];

        store.add(fleet);
        // the roster Controller's fold preset, armed
        store.filters = [{property: 'tierRank', filterBy: ({item}) => FleetAgent.tierRankFor(item.state) === 1}];

        expect(store.count, 'the fold hides the idle tier').toBe(6);
        expect(store.allItems.count).toBe(20);

        const folded = store.allItems.get('idle-0');

        controller.reconcileRoster(store, [...fleet.slice(0, 6), {agentId: 'idle-0', state: 'idle', lastActivityAt: '2026-09-27T10:00:00.000Z'}]);

        expect(store.allItems.count, 'the departed idle residents leave the unfiltered twin').toBe(7);
        expect(store.allItems.get('idle-0'), 'a folded resident still in the snapshot keeps its record').toBe(folded);
        expect(folded.lastActivityAt, 'and takes its row in place, never re-added as a joiner').toBe('2026-09-27T10:00:00.000Z');
        expect(store.count, 'the view still folds it').toBe(6);

        store.destroy()
    });

    test('a live answer lands as one load per batched mutation and one reconcile, never re-entering itself', async () => {
        const
            store        = Neo.create(FleetRoster, {data: []}),
            {controller} = makeLiveHost(store, 22),
            answer       = ids => async () => ({rows: ids.map(id => ({id, family: 'claude', lifecycle: {state: 'running'}}))}),
            busy         = Array.from({length: 6},  (_, i) => `busy-${i}`),
            idle         = Array.from({length: 14}, (_, i) => `idle-${i}`),
            counts       = {loads: 0, reconciles: 0};

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetRoster: answer([...busy, ...idle])}};

        await controller.loadRoster();
        // a view filter hides the idle residents, the way the density fold does
        store.filters = [{property: 'agentId', filterBy: ({item}) => !item.agentId.startsWith('idle-')}];

        expect(store.allItems.count).toBe(20);

        store.on({load: () => counts.loads++});
        controller.reconcileRoster = function(...args) {
            counts.reconciles++;
            return FleetCockpitController.prototype.reconcileRoster.apply(this, args)
        };

        globalThis.AgentOS.fleet.registryBridge.fleetRoster = answer(busy);
        await controller.loadRoster();

        expect(store.allItems.count, 'the 14 hidden residents depart').toBe(6);
        expect(counts, 'one removal for all of them').toEqual({loads: 1, reconciles: 1});

        counts.loads = counts.reconciles = 0;
        globalThis.AgentOS.fleet.registryBridge.fleetRoster = answer([...busy.slice(1), 'new-0']);
        await controller.loadRoster();

        expect(store.allItems.count).toBe(6);
        expect(counts, 'one add and one removal').toEqual({loads: 2, reconciles: 1});

        store.destroy()
    });

    test('onDetailRecordChange routes a roster mutation of the inspected agent to the detail — reactive to record MUTATION, not just a re-seat', () => {
        const
            record  = {agentId: 'vega'},
            applied = [],
            detail  = {applyRecord() { applied.push(true) }},
            host    = Object.create(FleetCockpit.prototype);

        Object.defineProperty(host, 'detailRecord', {configurable: true, value: record, writable: true});
        host.getAgentDetailPane = () => detail;

        // a recordChange for the INSPECTED record re-renders the detail in place — a roster re-poll
        // mutating state/lane/sources on the open agent must never leave a stale inspector
        FleetCockpitController.prototype.onDetailRecordChange.call({component: host}, {record});
        expect(applied).toEqual([true]);

        // a recordChange for a DIFFERENT record is ignored — no needless re-render
        FleetCockpitController.prototype.onDetailRecordChange.call({component: host}, {record: {agentId: 'ada'}});
        expect(applied).toEqual([true]);

        // detail has never materialized → there is no pane to update yet
        host.getAgentDetailPane = () => null;
        FleetCockpitController.prototype.onDetailRecordChange.call({component: host}, {record});
        expect(applied).toEqual([true])
    });

    test('reconcileSelection re-seats or clears the owner-held selection on authoritative membership changes', () => {
        const
            setCalls = [],
            detail   = {set(config) { setCalls.push(config) }},
            makeHost = (detailRecord, storeGet) => {
                const view = wireDetailRecord({
                          vesselPane        : () => null,
                          detailRecord,
                          getAgentDetailPane: () => detail,
                          getMemoriesPane   : () => null,
                          getReference      : name => name === 'agent-detail' ? detail : null,
                          selectionState    : {},
                          setState(values) { Object.assign(this.selectionState, values) }
                      }, FleetCockpit),
                      host = makeControllerFake(FleetCockpitController, {
                          component              : view,
                          memoriesTarget         : null,
                          resolveFleetRosterStore: () => ({get: storeGet})
                      });

                view.getController = () => host;
                host.view          = view;

                return host
            };

        // (1) the inspected resident is REMOVED (absent from the authoritative snapshot / empty
        //     snapshot) → clear the selection to the honest empty state (Store.remove fires no recordChange)
        setCalls.length = 0;
        const removedHost = makeHost({agentId: 'vega'}, () => undefined);
        removedHost.reconcileSelection();
        expect(removedHost.view.detailRecord).toBeNull();
        expect(removedHost.view.selectionState).toEqual({selectedAgentId: null, selectedAgentIdentity: null});
        // the pane write pairs the record with the owner's clock — null here: no roster has landed
        expect(setCalls).toEqual([{record: null, rosterObservedAt: null}]);

        // (2) the resident survives as the SAME instance (in-place record.set reconcile) → no re-seat;
        //     the mutation path (recordChange → applyRecord) already keeps the inspector truthful
        setCalls.length = 0;
        const same     = {agentId: 'vega'};
        const sameHost = makeHost(same, id => id === 'vega' ? same : undefined);
        sameHost.reconcileSelection();
        expect(sameHost.view.detailRecord).toBe(same);
        expect(setCalls).toEqual([]);

        // (3) the durable agentId survives as a NEW instance (first-live clear+add replace of the sample
        //     seed) → re-seat detailRecord onto the live instance and re-render
        setCalls.length = 0;
        const stale      = {agentId: 'vega'}, fresh = {agentId: 'vega'};
        const reseatHost = makeHost(stale, id => id === 'vega' ? fresh : undefined);
        reseatHost.reconcileSelection();
        expect(reseatHost.view.detailRecord).toBe(fresh);
        expect(reseatHost.view.selectionState).toEqual({selectedAgentId: 'vega', selectedAgentIdentity: null});
        expect(setCalls).toEqual([{record: fresh, rosterObservedAt: null}]);

        // (4) nothing selected → no-op, and the Store is never touched
        setCalls.length = 0;
        const noneHost = makeHost(null, () => { throw new Error('store must not be touched when nothing is selected') });
        noneHost.reconcileSelection();
        expect(setCalls).toEqual([])
    });

    test.describe('target binding — retained rows belong to the profile that answered (#181)', () => {
        // one host, two profiles: `bridge` resolves fresh per call, so an instance switch is the next
        // read finding a registryBridge with another profileId (what the custody path installs)
        const installBridge = bridge => { (globalThis.AgentOS ??= {}).fleet = {registryBridge: bridge} };
        const rowsOf        = (...ids) => ids.map(id => ({id, displayName: id.toUpperCase()}));
        const answering     = (profileId, rows) => ({profileId, selected: true, fleetRoster: async () => ({rows, capabilities: {presence: {state: 'wired'}}})});
        const refused       = profileId => ({profileId, selected: true, fleetRoster: async () => {
            throw Object.assign(new Error('connection refused'), {fleetConnectionState: 'refused'})
        }});

        // profile A's two residents admitted: the seed cleared once, the store bound to 'a'
        const admittedA = async () => {
            installBridge(answering('a', rowsOf('ada', 'vega')));

            const host = makeRosterHost(makeGrid());

            await host.controller.loadRoster();
            expect(host.grid.store.cleared).toBe(1);
            expect(host.grid.store.added).toHaveLength(2);
            expect(host.controller.rosterProfileId).toBe('a');
            expect(host.provider.data.presenceCapability).toEqual({...blankPresence, state: 'wired'});

            return host
        };

        // the retirement, asserted once: A's rows leave through a clear (no seed to reload), the
        // surface returns to cold, nothing of A survives for a re-apply
        const expectRetired = host => {
            expect(host.grid.store.cleared).toBe(2);
            expect(host.grid.store.loads).toBe(0);
            expect(host.controller.rosterWired).toBe(false);
            expect(host.controller.lastLiveRows).toBeNull();
            expect(host.controller.rosterProfileId).toBeNull();
            expect(host.provider.data.gridAdapterState).toBe('cold');
            expect(host.provider.data.gridDegradedReason).toBeNull();
            expect(host.provider.data.presenceCapability).toEqual(blankPresence);
            expect(host.grid.adapterState).toBe('cold')
        };

        test('a switch to a profile whose read fails retires the previous residents — never `stale` over another instance', async () => {
            const host = await admittedA();

            installBridge(refused('b'));
            await host.controller.loadRoster();

            expectRetired(host);
            // B's failure is B's own cold truth: the typed observation names it, no rows claim anything
            expect(host.provider.data.gridConnection).toEqual({state: 'refused', reason: 'connection refused'})
        });

        test('a malformed answer from the new profile retires the previous residents the same way', async () => {
            const host = await admittedA();

            installBridge(answering('b', 'not an array'));
            await host.controller.loadRoster();

            expectRetired(host)
        });

        test('a reachable new profile is admitted as a FIRST snapshot — cleared and added, never reconciled onto the previous residents', async () => {
            const host = await admittedA(), {store} = host.grid;

            installBridge(answering('b', rowsOf('emmy')));
            await host.controller.loadRoster();

            // retirement clear + first-admission clear; the reconcile path never clears, nothing reloads
            expect(store.cleared).toBe(3);
            expect(store.loads).toBe(0);
            expect(store.added).toHaveLength(3);
            expect(host.controller.rosterWired).toBe(true);
            expect(host.controller.lastLiveRows).toHaveLength(1);
            expect(host.controller.rosterProfileId).toBe('b');
            expect(host.provider.data.gridAdapterState).toBe('live')
        });

        test('control: the same profile keeps its semantics — a transient failure keeps last-known rows as `stale`', async () => {
            const host = await admittedA(), {store} = host.grid;

            installBridge(refused('a'));
            await host.controller.loadRoster();

            expect(store.cleared).toBe(1);
            expect(store.loads).toBe(0);
            expect(host.controller.rosterWired).toBe(true);
            expect(host.controller.lastLiveRows).toHaveLength(2);
            expect(host.controller.rosterProfileId).toBe('a');
            expect(host.provider.data.gridAdapterState).toBe('stale');
            expect(host.grid.adapterState).toBe('stale')
        })
    })
});
