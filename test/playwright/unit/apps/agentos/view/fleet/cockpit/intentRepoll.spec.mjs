import {setup} from '../../../../../../setup.mjs';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: 'FleetCockpitIntentRepollTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
// the spec file stands in for the thread ENTRYPOINT (src/worker/App.mjs in production), which is
// the one place that imports the instance manager — real Store/Record paths resolve Neo.get here
import                                                                             '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import {makeControllerFake, makeProviderFake, wireDetailRecord, wiredSources} from './cockpitFakes.mjs';
import {shippedDockDocument} from './shippedDockDocument.mjs';

const deferred = () => {
    let resolve, reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject  = rejectPromise
    });

    return {promise, resolve, reject}
};

const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve()
};

/**
 * Covers the observe half of define→start→observe: after a lifecycle intent SETTLES, the
 * cockpit re-polls the roster so runtime truth re-materializes — `loadRoster` otherwise only fires
 * once at construct, leaving a started resident's card at its stale pre-start state until a reload.
 * `loadRoster` is a spied collaborator here; that it correctly reconciles the Store is covered above.
 */
test.describe('Fleet cockpit — controller re-polls the roster on a settled lifecycle intent (#14978)', () => {
    let FleetCockpitController, FleetCockpit, FleetAgent, FleetLifecycleIntentAdapter, Store, TargetBinding;

    const settlingBridge  = () => ({startAgent: async () => ({}), stopAgent: async () => ({}), restartAgent: async () => ({})});
    const rejectingBridge = () => ({startAgent: async () => { throw new Error('harness offline') }});

    const setBridge   = bridge => { (globalThis.AgentOS ??= {}).fleet = {registryBridge: bridge} };
    const clearBridge = () => { delete globalThis.AgentOS?.fleet };

    // a controller with a spied loadRoster — count the re-polls without a real Store/grid.
    const makeController = calls => {
        const controller = Object.create(FleetCockpitController.prototype);
        controller.loadRoster = () => { calls.push(1) };
        controller.getReference = () => null;
        return controller
    };

    test.beforeAll(async () => {
        FleetCockpitController = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs')).default;
        FleetCockpit          = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs')).default;
        FleetAgent            = (await import('../../../../../../../../apps/agentos/model/FleetAgent.mjs')).default;
        FleetLifecycleIntentAdapter = (await import('../../../../../../../../apps/agentos/util/FleetLifecycleIntentAdapter.mjs')).default;
        TargetBinding         = (await import('../../../../../../../../apps/agentos/util/TargetBinding.mjs')).default;
        Store                 = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    test.afterEach(() => clearBridge());

    const makeLiveRoster = async bridge => {
        setBridge(bridge);

        const
            store    = Neo.create(Store, {keyProperty: 'agentId', model: FleetAgent}),
            provider = makeProviderFake(),
            grid     = {adapterState: 'cold', store},
            view     = {
                detailRecord          : null,
                getCatchUpPane        : () => null,
                getMemoriesPane       : () => null,
                getOperatorMailboxPane: () => null,
                getStateProvider      : () => provider,
                livenessReadTimeout   : 4000
            },
            controller = makeControllerFake(FleetCockpitController, {
                component              : view,
                getReference           : reference => reference === 'fleet-grid' ? grid : null,
                resolveFleetRosterStore: () => store
            });

        await controller.loadRoster();

        return {controller, grid, provider, store}
    };

    const withFastLifecycleDeadline = async callback => {
        const
            original = FleetLifecycleIntentAdapter.handleFleetLifecycleIntent,
            calls    = [];

        FleetLifecycleIntentAdapter.handleFleetLifecycleIntent = function(intent, record, options={}) {
            const timer = {callback: null, cleared: false};

            const promise = original.call(this, intent, record, {
                ...options,
                clearTimeoutFn: () => { timer.cleared = true },
                setTimeoutFn  : fn => {
                    timer.callback = fn;
                    return timer
                },
                timeoutMs: 1
            });

            calls.push({promise, timer});

            return promise
        };

        try {
            await callback({
                calls,
                async fire(index) {
                    for (let attempt = 0; attempt < 8 && !calls[index]?.timer.callback; attempt++) {
                        await Promise.resolve()
                    }

                    expect(calls[index]?.timer.callback, 'the lifecycle deadline was registered').toBeTruthy();
                    calls[index].timer.callback()
                }
            })
        } finally {
            FleetLifecycleIntentAdapter.handleFleetLifecycleIntent = original
        }
    };

    test('refreshRosterOnSettle re-polls only when the settle says the roster can read something new', async () => {
        const calls      = [],
              controller = makeController(calls);

        await controller.refreshRosterOnSettle(Promise.resolve(true));
        expect(calls.length).toBe(1);   // a change, or a Fleet-answered refusal → one re-poll

        await controller.refreshRosterOnSettle(Promise.resolve(false));
        expect(calls.length).toBe(1)    // a timeout or a local rejection → no re-poll
    });

    test('onAgentLifecycleIntent re-polls the roster once a start settles successfully', async () => {
        setBridge(settlingBridge());

        const calls      = [],
              controller = makeController(calls),
              card       = {record: {agentId: 'vega'}},
              origGet    = Neo.getComponent;

        Neo.getComponent = id => id === 'fm-card-x' ? card : null;

        try {
            await controller.onAgentLifecycleIntent({action: 'start', agentId: 'vega', source: 'fm-card-x'})
        } finally {
            Neo.getComponent = origGet
        }

        expect(calls.length).toBe(1)
    });

    test('a refusal the Fleet answered re-polls, since it may have recorded its cause on the seat; a rejection that never left the cockpit does not', async () => {
        setBridge(rejectingBridge());

        const calls      = [],
              controller = makeController(calls),
              card       = {record: {agentId: 'vega'}},
              origGet    = Neo.getComponent;

        Neo.getComponent = id => id === 'fm-card-x' ? card : null;

        try {
            await controller.onAgentLifecycleIntent({action: 'start', agentId: 'vega', source: 'fm-card-x'});
            expect(calls.length).toBe(1);

            // no agent id: refused locally, nothing reached the Fleet, nothing to read
            await controller.onAgentLifecycleIntent({action: 'start', source: 'fm-card-x'});
            expect(calls.length).toBe(1)
        } finally {
            Neo.getComponent = origGet
        }
    });

    test('the re-poll rule: a change or a Fleet-answered refusal, never a timeout or an unauthorized bridge', async () => {
        const {default: Adapter} = await import('../../../../../../../../apps/agentos/util/FleetLifecycleIntentAdapter.mjs');

        expect([
            {accepted: true, ok: true, status: 'settled'},
            {accepted: true, ok: false, status: 'rejected'},
            {accepted: false, ok: false, status: 'rejected'},
            {accepted: true, ok: false, status: 'timeout'},
            {accepted: false, ok: false, status: 'unauthorized'},
            null
        ].map(Adapter.rosterMayRead)).toEqual([true, true, false, false, false, false])
    });

    test('onStartFleet fans out N starts but re-polls the roster EXACTLY ONCE after the batch settles', async () => {
        setBridge(settlingBridge());

        const calls      = [],
              controller = makeController(calls),
              cards      = [
                  {ntype: 'fm-agent-card', record: {agentId: 'vega',  sources: wiredSources(), state: 'off'}},
                  {ntype: 'fm-agent-card', record: {agentId: 'ada',   sources: wiredSources(), state: 'off'}},
                  {ntype: 'fm-agent-card', record: {agentId: 'grace', sources: wiredSources(), state: 'off'}}
              ];

        controller.getReference = name => name === 'fleet-cards' ? {items: cards} : null;

        await controller.onStartFleet();

        expect(calls.length).toBe(1)   // three residents started, ONE roster re-poll — never N polls
    });

    test('onAgentSelect: a card select holds the owner-side detailRecord + reveals the railed inspector over the layout, never through a document operation', () => {
        const
            record   = {agentId: 'vega', displayName: 'Vega', githubUsername: 'neo-opus-vega'},
            detail   = {record: null, set(cfg) { Object.assign(this, cfg) }},
            applied  = [],
            revealed = [],
            cockpit  = {
                detailRecord  : null,
                dockModel     : shippedDockDocument(),
                selectionState: {},
                applyDockZoneOperation(op) { applied.push(op); return {document: {}, errors: []} },
                dismissRailReveal(itemId) { revealed.push(`-${itemId}`) },
                // the controller drill routes through the OWNER accessor (docked pane here;
                // the vessel-held handle while detached — the pop-out suite covers that phase)
                getAgentDetailPane() { return detail },
                getMemoriesPane() { return null },
                isVesselOwned() { return false },
                onDockZoneDocumentChange({document}) { this.committed = document },
                resolveFleetRosterStore() { return {get: id => id === 'vega' ? record : null} },
                revealRailItem(itemId) { revealed.push(itemId) },
                setState(values) { Object.assign(this.selectionState, values) }
            },
            controller = Object.create(FleetCockpitController.prototype);

        wireDetailRecord(cockpit, FleetCockpit);

        controller.component               = cockpit;
        controller.resolveFleetRosterStore = () => cockpit.resolveFleetRosterStore();
        cockpit.getController              = () => controller;

        controller.onAgentSelect({agentId: 'vega'});

        // owner-held selection (a pane created later reopens on it — the seeds read it) + the
        // live pane updated in place
        expect(cockpit.detailRecord).toBe(record);
        expect(detail.record).toBe(record);
        expect(cockpit.selectionState).toEqual({
            selectedAgentId      : 'vega',
            selectedAgentIdentity: '@neo-opus-vega'
        });
        // the railed inspector is held revealed over the layout: no operation, no re-projection
        expect(revealed).toEqual(['detail']);
        expect(applied).toEqual([]);
        expect(cockpit.committed).toBeUndefined()
    });

    test('onAgentSelect: an already-revealed inspector updates in place (no re-projection); an unknown agent is a fail-closed no-op', () => {
        const
            record  = {agentId: 'ada', githubUsername: 'neo-opus-ada'},
            detail  = {record: null, set(cfg) { Object.assign(this, cfg) }},
            applied = [],
            cockpit = {
                detailRecord  : null,
                dockModel     : {items: {detail: {autoHidden: false}}},   // already revealed
                selectionState: {},
                applyDockZoneOperation(op) { applied.push(op); return {document: {}, errors: []} },
                getAgentDetailPane() { return detail },
                getMemoriesPane() { return null },
                onDockZoneDocumentChange() { this.reprojected = true },
                resolveFleetRosterStore() { return {get: id => id === 'ada' ? record : null} },
                setState(values) { Object.assign(this.selectionState, values) }
            },
            controller = Object.create(FleetCockpitController.prototype);

        wireDetailRecord(cockpit, FleetCockpit);

        controller.component               = cockpit;
        controller.resolveFleetRosterStore = () => cockpit.resolveFleetRosterStore();
        cockpit.getController              = () => controller;

        controller.onAgentSelect({agentId: 'ada'});
        expect(cockpit.detailRecord).toBe(record);
        expect(detail.record).toBe(record);
        expect(cockpit.selectionState).toEqual({
            selectedAgentId      : 'ada',
            selectedAgentIdentity: '@neo-opus-ada'
        });
        expect(applied).toEqual([]);                  // already revealed → no reveal op...
        expect(cockpit.reprojected).toBeUndefined();  // ...and no full re-projection

        // unknown agentId → fail-closed no-op, the selection stands
        controller.onAgentSelect({agentId: 'ghost'});
        expect(cockpit.detailRecord).toBe(record)
    });

    // The composition-root binding witness: not "loadRoster was called" (the spy tests above) but
    // "reconciliation reaches the RECORD". Assembles the REAL path end to end — the real controller
    // onAgentLifecycleIntent, the real C2 adapter, a stateful bridge whose `fleetRoster` reflects the
    // start, the real FleetCockpit.loadRoster, and a REAL Store — and asserts the SAME record advances
    // off -> running, so post-settle reconciliation is proven to update the card's data surface.
    test('composition-root witness: a settled card Start reconciles the REAL roster record off -> running via the re-poll (#14978)', async () => {
        let running = false;

        const wired     = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'});
        const rosterRow = () => ({
            id         : 'vega',
            displayName: 'Vega',
            family     : 'claude',
            engineTag  : 'opus-4.8',
            // lifecycle 'stopped' -> derived card state 'off'; 'running' -> 'ok' (mapFleetSessionHealth)
            lifecycle: {source: 'fleet:runtimeStatus', state: running ? 'running' : 'stopped', confidence: 'observed'},
            sources  : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
        });

        setBridge({
            startAgent : async () => { running = true; return {ok: true, result: {id: 'vega', state: 'running'}} },
            fleetRoster: async () => ({rows: [rosterRow()]})
        });

        // a REAL store the REAL loadRoster reconciles into — the record is the card's data surface
        const store = Neo.create(Store, {keyProperty: 'agentId', model: FleetAgent});
        // `gridReadGeneration` mirrors the class default because the async-ingress fence reads it: a
        // fake omitting it makes `++undefined` NaN, so the read's generation never matches the
        // owner's and EVERY read silently drops itself — a green suite over state nobody wrote.
        const provider = makeProviderFake(),
              view     = {
                  detailRecord          : null,
                  getCatchUpPane        : () => null,
                  getMemoriesPane       : () => null,
                  getOperatorMailboxPane: () => null,
                  getStateProvider      : () => provider,
                  livenessReadTimeout   : 4000
              },
              controller = makeControllerFake(FleetCockpitController, {
                  component   : view,
                  getReference: reference => reference === 'fleet-grid' ? {adapterState: 'cold', store} : null,
                  lastLiveRows: null,
                  // the provider-owned roster authority — the same REAL store the grid binds
                  resolveFleetRosterStore: () => store
              });

        // boot: the real loadRoster reads the bridge — the agent is stopped, so the record resolves to 'off'
        await controller.loadRoster();
        expect(store.get('vega').state).toBe('off');
        // success-state proof: the load COMPLETED (reached the post-reconcile provider write), not
        // merely mutated the record before a swallowed missing-reconcileSelection error (Euclid's falsifier)
        expect(provider.data.gridAdapterState).toBe('live');

        // drive the REAL controller path for that record — real onAgentLifecycleIntent -> real adapter ->
        // bridge.startAgent -> refreshRosterOnSettle -> real loadRoster -> reconcile
        const origGet = Neo.getComponent;

        Neo.getComponent = id => id === 'card-vega' ? {record: store.get('vega')} : null;

        try {
            await controller.onAgentLifecycleIntent({action: 'start', agentId: 'vega', source: 'card-vega'})
        } finally {
            Neo.getComponent = origGet
        }

        // the binding witness: the SAME real record advanced off -> ok through reconciliation, no reload/rebuild
        expect(store.get('vega').state).toBe('ok');
        // and the re-poll load COMPLETED too (reconcile phase reached success state, not a swallowed error)
        expect(provider.data.gridAdapterState).toBe('live');

        store.destroy()
    });

    test('a rejected card Start on a seat with unresolved cleanup keeps the rejected controlReason across post-settle and subsequent roster re-polls (#742)', async () => {
        let cleanupUnresolved = true,
            shouldStart       = false;

        const
            cleanupReason  = '1 helper(s) still alive: pid 4242',
            rejectedReason = "Codex Desktop's launch command is missing from the fleet record.",
            wired          = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'}),
            rosterRow      = () => ({
                id         : 'neo-gpt-emmy',
                displayName: 'Emmy',
                family     : 'gpt',
                cleanupUnresolved,
                failureReason: cleanupUnresolved ? cleanupReason : null,
                lifecycle    : {source: 'fleet:runtimeStatus', state: shouldStart ? 'running' : cleanupUnresolved ? 'failed' : 'stopped', confidence: 'observed'},
                sources      : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
            }),
            {controller, store} = await makeLiveRoster({
                startAgent : async () => {
                    if (!shouldStart) throw new Error(rejectedReason);
                    cleanupUnresolved = false;
                    return {ok: true, result: {id: 'neo-gpt-emmy', state: 'running'}}
                },
                fleetRoster: async () => ({rows: [rosterRow()]})
            }),
            record  = store.get('neo-gpt-emmy'),
            origGet = Neo.getComponent;

        // Boot snapshot: the seat's unresolved stop cleanup renders as a cleanup controlReason
        expect(record.state).toBe('off');
        expect(record.cleanupUnresolved).toBe(true);
        expect(record.controlReason).toEqual({action: 'stop', kind: 'cleanup', reason: cleanupReason});

        Neo.getComponent = id => id === 'card-emmy' ? {record} : null;

        try {
            await controller.onAgentLifecycleIntent({action: 'start', agentId: 'neo-gpt-emmy', source: 'card-emmy'});

            // The post-settle roster re-poll (and any later poll while cleanupUnresolved remains true)
            // must NOT clobber the rejected Start's reason with the older stop-cleanup reason
            expect(record.pendingAction).toBeNull();
            expect(record.cleanupUnresolved).toBe(true);
            expect(record.controlReason).toEqual({action: 'start', kind: 'rejected', reason: rejectedReason});

            await controller.loadRoster();
            expect(record.controlReason).toEqual({action: 'start', kind: 'rejected', reason: rejectedReason});

            // A subsequent Start that settles cleanly clears the rejected reason and transitions off -> ok
            shouldStart = true;
            await controller.onAgentLifecycleIntent({action: 'start', agentId: 'neo-gpt-emmy', source: 'card-emmy'});
            expect(record.state).toBe('ok');
            expect(record.cleanupUnresolved).toBe(false);
            expect(record.controlReason).toBeNull()
        } finally {
            Neo.getComponent = origGet
        }

        store.destroy()
    });

    test('a timed-out card Start reconciles the same real roster record off -> ok when its actual reply arrives', async () => {
        let running = false, rosterReads = 0;

        const response = deferred(),
              wired    = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'}),
              row      = () => ({
                  id         : 'vega',
                  displayName: 'Vega',
                  lifecycle  : {source: 'fleet:runtimeStatus', state: running ? 'running' : 'stopped', confidence: 'observed'},
                  sources    : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
              }),
              bridge   = {
                  profileId  : 'profile-a',
                  startAgent : () => response.promise,
                  fleetRoster: async () => { rosterReads++; return {rows: [row()]} }
              },
              {controller, store} = await makeLiveRoster(bridge),
              record = store.get('vega'),
              origGet = Neo.getComponent;

        expect(record.state).toBe('off');

        await withFastLifecycleDeadline(async ({calls, fire}) => {
            Neo.getComponent = id => id === 'card-vega' ? {record} : null;

            try {
                const action = controller.onAgentLifecycleIntent({action: 'start', agentId: 'vega', source: 'card-vega'});

                await flushMicrotasks();
                await fire(0);
                await action;

                expect(record.state).toBe('off');
                expect(record.controlReason.kind).toBe('timeout');
                expect(rosterReads).toBe(1);

                running = true;
                response.resolve({state: 'running'});

                const result = await calls[0].promise;
                await result.settlement;

                expect(store.get('vega')).toBe(record);
                expect(record.state).toBe('ok');
                expect(record.controlReason).toBeNull();
                expect(rosterReads).toBe(2)
            } finally {
                Neo.getComponent = origGet
            }
        });

        store.destroy()
    });

    test('Start All refreshes the real roster once when its timed-out member later answers', async () => {
        let running = false, rosterReads = 0;

        const response = deferred(), summaries = [],
              wired    = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'}),
              row      = () => ({
                  id         : 'vega',
                  displayName: 'Vega',
                  lifecycle  : {source: 'fleet:runtimeStatus', state: running ? 'running' : 'stopped', confidence: 'observed'},
                  sources    : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
              }),
              bridge   = {
                  profileId  : 'profile-a',
                  startAgent : () => response.promise,
                  fleetRoster: async () => { rosterReads++; return {rows: [row()]} }
              },
              {controller, store} = await makeLiveRoster(bridge);

        const lines = [], originalRender = controller.renderStartSummary.bind(controller);

        controller.renderStartSummary = summary => { summaries.push(summary); originalRender(summary) };
        controller.renderSummarySlot = line => lines.push(line);

        await withFastLifecycleDeadline(async ({calls, fire}) => {
            const batch = controller.onStartFleet();

            await flushMicrotasks();
            await fire(0);

            const summary = await batch;

            expect(summary.unknown).toHaveLength(1);
            expect(summaries.at(-1).unknown).toHaveLength(1);
            expect(lines.at(-1).text).toContain('1\u00a0UNKNOWN');
            expect(store.get('vega').state).toBe('off');
            expect(rosterReads).toBe(1);

            running = true;
            response.resolve({state: 'running'});

            const result = await calls[0].promise;
            await result.settlement;

            expect(store.get('vega').state).toBe('ok');
            expect(lines.at(-1).text).toBe('1\u00a0started');
            expect(summary.unknown).toHaveLength(1);
            expect(rosterReads).toBe(2)
        });

        store.destroy()
    });

    test('a newer Start All batch owns the summary after an older timed-out start later answers', async () => {
        const response = deferred(), summaries = [],
              wired    = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'}),
              row      = () => ({
                  id       : 'vega',
                  lifecycle: {source: 'fleet:runtimeStatus', state: 'stopped', confidence: 'observed'},
                  sources  : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
              }),
              bridge   = {
                  profileId  : 'profile-a',
                  startAgent : () => response.promise,
                  fleetRoster: async () => ({rows: [row()]})
              },
              {controller, store} = await makeLiveRoster(bridge);

        controller.renderStartSummary = summary => summaries.push(summary);

        await withFastLifecycleDeadline(async ({calls, fire}) => {
            const oldBatch = controller.onStartFleet();

            await flushMicrotasks();
            await fire(0);
            await oldBatch;

            expect(summaries.at(-1).unknown).toHaveLength(1);

            const newBatch = await controller.onStartFleet();

            expect(newBatch.excluded).toHaveLength(1);
            expect(summaries.at(-1).excluded).toHaveLength(1);

            response.resolve({state: 'running'});

            const result = await calls[0].promise;
            await result.settlement;
            await flushMicrotasks();

            expect(summaries.at(-1).excluded).toHaveLength(1);
            expect(summaries.at(-1).started).toBe(0)
        });

        store.destroy()
    });

    test('a late reply after profile replacement neither writes the retired record nor refreshes the new profile', async () => {
        const response = deferred(),
              wired    = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'}),
              row      = displayName => ({
                  id       : 'vega',
                  displayName,
                  lifecycle: {source: 'fleet:runtimeStatus', state: 'stopped', confidence: 'observed'},
                  sources  : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
              }),
              store = Neo.create(Store, {keyProperty: 'agentId', model: FleetAgent}),
              provider = makeProviderFake(),
              grid = {adapterState: 'live', store},
              view = {
                  detailRecord          : null,
                  getCatchUpPane        : () => null,
                  getMemoriesPane       : () => null,
                  getOperatorMailboxPane: () => null,
                  getStateProvider      : () => provider,
                  livenessReadTimeout   : 4000
              },
              controller = makeControllerFake(FleetCockpitController, {
                  component              : view,
                  getReference           : reference => reference === 'fleet-grid' ? grid : null,
                  resolveFleetRosterStore: () => store,
                  rosterWired            : true,
                  rosterProfileId        : 'profile-a'
              }),
              origGet = Neo.getComponent;

        setBridge({profileId: 'profile-a', startAgent: () => response.promise});
        store.add([controller.mapRosterRow(row('Profile A'))]);

        const retired       = store.get('vega'), retiredSet = retired.set.bind(retired);
        let   retiredWrites = 0, readsB = 0;

        retired.set = values => { retiredWrites++; return retiredSet(values) };

        await withFastLifecycleDeadline(async ({calls, fire}) => {
            Neo.getComponent = id => id === 'card-vega' ? {record: retired} : null;

            try {
                const action = controller.onAgentLifecycleIntent({action: 'start', agentId: 'vega', source: 'card-vega'});

                await flushMicrotasks();
                await fire(0);
                await action;

                const writesAtTimeout = retiredWrites;

                setBridge({
                    profileId  : 'profile-b',
                    fleetRoster: async () => { readsB++; return {rows: [row('Profile B')]} }
                });

                // The new profile gets a cold retirement then a fresh same-key admission; the old
                // request still owns only A's record object.
                TargetBinding.retireRoster(controller, {store, grid, profileId: 'profile-b'});
                controller.admitRoster({profileId: 'profile-b', rows: [controller.mapRosterRow(row('Profile B'))]});

                const current = store.get('vega');

                expect(current).not.toBe(retired);
                expect(current.displayName).toBe('Profile B');
                expect(current.pendingAction).toBeNull();
                expect(current.controlReason).toBeNull();

                response.resolve({state: 'running'});

                const result = await calls[0].promise;
                await result.settlement;

                expect(retiredWrites).toBe(writesAtTimeout);
                expect(store.get('vega')).toBe(current);
                expect(current.state).toBe('off');
                expect(readsB).toBe(0)
            } finally {
                Neo.getComponent = origGet
            }
        });

        store.destroy()
    });

    test('a same-profile bridge replacement accepts the late reply against the retained record', async () => {
        let running = false, readsA = 0, readsReplacement = 0;

        const response = deferred(),
              wired    = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'}),
              row      = () => ({
                  id       : 'vega',
                  lifecycle: {source: 'fleet:runtimeStatus', state: running ? 'running' : 'stopped', confidence: 'observed'},
                  sources  : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
              }),
              bridgeA  = {
                  profileId  : 'profile-a',
                  startAgent : () => response.promise,
                  fleetRoster: async () => { readsA++; return {rows: [row()]} }
              },
              {controller, store} = await makeLiveRoster(bridgeA),
              record = store.get('vega'),
              origGet = Neo.getComponent;

        await withFastLifecycleDeadline(async ({calls, fire}) => {
            Neo.getComponent = id => id === 'card-vega' ? {record} : null;

            try {
                const action = controller.onAgentLifecycleIntent({action: 'start', agentId: 'vega', source: 'card-vega'});

                await flushMicrotasks();
                await fire(0);
                await action;

                const replacement = {
                    profileId  : 'profile-a',
                    fleetRoster: async () => { readsReplacement++; return {rows: [row()]} }
                };

                setBridge(replacement);
                running = true;
                response.resolve({state: 'running'});

                const result = await calls[0].promise;
                await result.settlement;

                expect(store.get('vega')).toBe(record);
                expect(record.state).toBe('ok');
                expect(readsA).toBe(1);
                expect(readsReplacement).toBe(1)
            } finally {
                Neo.getComponent = origGet
            }
        });

        store.destroy()
    });

    test('late replies after the record is removed or cockpit destroyed do not write or refresh', async () => {
        for (const destroyed of [false, true]) {
            let reads = 0;

            const response = deferred(),
                  wired    = channel => ({source: `fleet:${channel}`, state: 'wired', confidence: 'observed'}),
                  bridge   = {
                      profileId  : 'profile-a',
                      startAgent : () => response.promise,
                      fleetRoster: async () => {
                          reads++;
                          return {rows: [{
                              id       : 'vega',
                              lifecycle: {source: 'fleet:runtimeStatus', state: 'stopped', confidence: 'observed'},
                              sources  : {roster: wired('listAgents'), repoStatus: wired('fleetStatus'), runtime: wired('runtimeStatus')}
                          }]}
                      }
                  },
                  {controller, store} = await makeLiveRoster(bridge),
                  record = store.get('vega'),
                  origGet = Neo.getComponent;

            await withFastLifecycleDeadline(async ({calls, fire}) => {
                Neo.getComponent = id => id === 'card-vega' ? {record} : null;

                try {
                    const action = controller.onAgentLifecycleIntent({action: 'start', agentId: 'vega', source: 'card-vega'});

                    await flushMicrotasks();
                    await fire(0);
                    await action;

                    const writesAtTimeout = record.controlReason;

                    if (destroyed) {
                        controller.isDestroyed = true
                    } else {
                        store.remove(['vega'])
                    }

                    response.resolve({state: 'running'});

                    const result = await calls[0].promise;
                    await result.settlement;

                    expect(record.controlReason).toBe(writesAtTimeout);
                    expect(reads).toBe(1);
                    expect(store.get('vega')).toBe(destroyed ? record : null);

                    if (destroyed) {
                        const reloaded = await makeLiveRoster(bridge);
                        const fresh    = reloaded.store.get('vega');

                        expect(fresh).not.toBe(record);
                        expect(fresh.pendingAction).toBeNull();
                        expect(fresh.controlReason).toBeNull();
                        reloaded.store.destroy()
                    }
                } finally {
                    Neo.getComponent = origGet
                }
            });

            store.destroy()
        }
    })
});
