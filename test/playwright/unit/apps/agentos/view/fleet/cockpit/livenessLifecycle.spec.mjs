import {setup} from '../../../../../../setup.mjs';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: 'FleetCockpitLivenessLifecycleTest'
    }
});

import {test, expect}             from '@playwright/test';
import Neo                        from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core                  from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
// the spec file stands in for the thread ENTRYPOINT (src/worker/App.mjs in production), which is
// the one place that imports the instance manager — real Store/Record paths resolve Neo.get here
import                                 '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import {makeActivityStoreHarness, makeProviderFake} from './cockpitFakes.mjs';
import {installFleetBridge} from '../../../../../../../../apps/agentos/fleet/installFleetBridge.mjs';
import DeploymentStateRead  from '../../../../../../../../apps/agentos/util/DeploymentStateRead.mjs';
import LivenessCadence      from '../../../../../../../../apps/agentos/util/LivenessCadence.mjs';
import SpineBanner          from '../../../../../../../../apps/agentos/util/SpineBanner.mjs';
import ViewportController   from '../../../../../../../../apps/agentos/view/ViewportController.mjs';
import {deriveFleetProfileId} from '../../../../../../../../apps/agentos/fleet/connectionProfiles.mjs';
import {projectDeploymentStateForFleet} from '../../../../../../../../node_modules/neo-agent-brain/ai/services/fleet/projectDeploymentStateForFleet.mjs';
import {
    createFleetWireResponse,
    FLEET_WIRE_RESPONSE_STATES
} from 'neo-agent-brain/fleet-contract';

const EVERY_PASS = Object.freeze({activity: 0, roster: 0, brainHealth: 0, tasks: 0, deploymentState: 0, openWork: 0, operatorInbox: 0});

/**
 * The liveness owner's LIFECYCLE witness. A transition matrix proves the owner tells the truth while
 * it runs; this proves it stops running. A leaked interval would keep re-polling the bridge on behalf
 * of a destroyed cockpit and write states onto detached children — a timer that outlives its owner is
 * a liar with no one left to correct it.
 *
 * The destroy that matters is the ordinary one, the shell tearing this view down. NOT pop-out: that
 * path reparents the AgentDetail into a vessel and leaves the cockpit alive as its holder
 * (reparent-never-recreate), so the timer must SURVIVE it — stopping there would strand the surface
 * it still speaks for. Start-idempotence is the guard for that direction: a reattach that re-ran
 * start on a live cockpit would silently double the poll rate against the bridge.
 */
test.describe('Fleet cockpit — the liveness owner lifecycle (start/stop, #15293)', () => {
    let FleetCockpitController, FleetRoster;

    test.beforeAll(async () => {
        FleetCockpitController = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs')).default;
        FleetRoster = (await import('../../../../../../../../apps/agentos/store/FleetRoster.mjs')).default
    });

    /**
     * @summary A host wired to the REAL start/stop with counting timer primitives — the leak is
     * observable as a set/clear imbalance, not inferred from reading the source.
     */
    const makeTimerHost = () => {
        const cleared = [];
        let   nextId  = 0;

        // `loadActivity` / `loadRoster` return PROMISES because the real ones are `async` and
        // `startLiveness` chains `.finally()` to release the overlap latch — a void fake would throw
        // on the first tick. The `*ReadInFlight` pair mirrors the class defaults the latch reads.
        return Object.assign(Object.create(FleetCockpitController.prototype), {
            cleared,
            polls                  : 0,
            brainReads             : 0,
            // the target-binding pair mirrors the class defaults too: an unbound surface reads null
            activityProfileId      : null,
            rosterProfileId        : null,
            brainHealthReadGeneration: 0,
            brainHealthReadInFlight: 0,
            deploymentStateReadGeneration: 0,
            deploymentStateReadInFlight: 0,
            // the view-owned cadence configs live on the component seat now; a zero interval makes
            // every read due on every pass, so these balance fixtures drive each seam per tick
            component              : {livenessCadence: EVERY_PASS, livenessPollInterval: 50, maxReadsInFlight: 2,
                getGoldenPathPane: () => null, getOperatorMailboxPane: () => null, getStateProvider: () => null},
            gridReadGeneration     : 0,
            gridReadInFlight       : 0,
            isDestroyed            : false,
            livenessGeneration     : 0,
            livenessTimerId        : null,
            streamReadGeneration   : 0,
            streamReadInFlight     : 0,
            tasksReadGeneration    : 0,
            tasksReadInFlight      : 0,
            openWorkReadInFlight   : 0,
            loadActivity() { this.polls++; return Promise.resolve() },
            // the third seam counts separately: the wire-read expectations stay untouched by it
            loadBrainHealth() { this.brainReads++; return Promise.resolve() },
            loadRoster()   { this.polls++; return Promise.resolve() },
            // the tasks, deployment-state and Golden Path seams launch no counted wire read in these balance fixtures
            loadTasks()    { return Promise.resolve() },
            loadDeploymentState() { return Promise.resolve() },
            loadGoldenPath() { return Promise.resolve() },
            loadOpenWork() { return Promise.resolve() },
            refreshOperatorInbox() { return Promise.resolve() },
            // the wake rebind seam launches no wire read — modeled as a plain no-op so the
            // wire-read balance assertions stay exact
            ensureViewerWakeStream() {},
            // counting stand-ins: the real ones are globals, and the assertion is about balance
            _setInterval  : () => ++nextId,
            _clearInterval: id => cleared.push(id)
        })
    };

    test.describe('roster connection observations through the real bridge and loader', () => {
        let previousFleet, stores, hosts;

        test.beforeEach(() => {
            previousFleet = globalThis.AgentOS?.fleet;
            stores = [];
            hosts = []
        });

        test.afterEach(() => {
            hosts.forEach(host => host.stopLiveness());
            stores.forEach(store => store.destroy());
            if (previousFleet === undefined) {
                delete globalThis.AgentOS.fleet
            } else {
                globalThis.AgentOS.fleet = previousFleet
            }
        });

        /**
         * @summary Keeps the real roster loader, mapping and Store; only unrelated view seams
         * are absent. Every capacity change comes from a real wire settlement, never a counter edit.
         */
        const makeRosterHost = ({state = 'cold', timeout = 2000} = {}) => {
            const provider = makeProviderFake({
                gridAdapterState: state,
                gridConnection: {state: null, reason: null},
                streamConnection: {state: 'failed-upstream', reason: 'activity source unavailable'}
            });
            const store = Neo.create(FleetRoster, {
                autoLoad: false,
                data: [{agentId: 'resident', displayName: 'Retained resident'}]
            });
            const grid = {adapterState: state};
            const host = Object.assign(makeTimerHost(), {
                getReference: reference => reference === 'fleet-grid' ? grid : null,
                resolveFleetRosterStore: () => store,
                rosterWired: state === 'live'
            });

            Object.assign(host.component, {
                getCatchUpPane: () => null,
                getGoldenPathPane: () => null,
                getMemoriesPane: () => null,
                getOperatorMailboxPane: () => null,
                getStateProvider: () => provider,
                getWakeRoutesPane: () => null,
                livenessReadTimeout: timeout
            });
            delete host.loadRoster;
            stores.push(store);
            hosts.push(host);

            return {grid, host, provider, store}
        };

        /** @summary Install the production proxy against a controllable envelope-producing wire. */
        const installWire = send => installFleetBridge({credentialIngress: 'shell', send, target: globalThis});
        const rosterReply = id => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
            result: {rows: [{id, displayName: id}]}
        });
        const refusedReply = error => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.refused, {error});

        test('a cold roster read publishes connecting, retains a safe refusal, and clears on real recovery', async () => {
            const {host, provider, store} = makeRosterHost();
            const wire = Promise.withResolvers();
            let calls = 0;

            installWire(() => ++calls === 1 ? wire.promise : rosterReply('recovered'));
            const read = host.loadRoster();

            expect(provider.data.gridConnection).toEqual({state: 'connecting', reason: null});
            await expect.poll(() => calls).toBe(1);
            wire.resolve(refusedReply('Authorization: Bearer secret-value; request refused'));
            await read;

            expect(provider.data.gridConnection.state).toBe('refused');
            expect(provider.data.gridConnection.reason).toContain('[redacted]');
            expect(provider.data.gridConnection.reason).not.toContain('secret-value');
            expect(provider.data.gridAdapterState).toBe('cold');
            expect(store.get('resident')).toBeTruthy();
            expect(host.gridReadInFlight).toBe(0);

            await host.loadRoster();

            expect(provider.data.gridConnection).toEqual({state: null, reason: null});
            expect(provider.data.gridAdapterState).toBe('live');
            expect(store.get('recovered')).toBeTruthy();
            expect(store.get('resident')).toBeFalsy();
            expect(provider.data.streamConnection).toEqual({state: 'failed-upstream', reason: 'activity source unavailable'})
        });

        test('a relaunch while the Fleet boots names the boot phase, re-reads on the next pass and clears once Start opens, never timed out (#841)', async () => {
            const {host, provider} = makeRosterHost();
            const reason = 'the Fleet is verifying its runtime: Start opens when it finishes';
            const banner = () => SpineBanner.deriveSpineBanner({
                daemon: {}, plane: {}, stream: {state: 'live'},
                grid  : {state: provider.data.gridAdapterState, connection: provider.data.gridConnection, startGate: provider.data.fleetStartGate}
            });
            let booting = true;

            installWire(() => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                result: {rows: [{id: 'seat', displayName: 'Seat'}], startGate: booting ? {state: 'booting', reason} : null}
            }));
            host.livenessSchedule = LivenessCadence.create(Date.now(), LivenessCadence.DEFAULT_INTERVALS);

            // the window's first roster read answers while the Fleet still verifies its runtime
            await host.loadRoster();

            expect(provider.data.gridAdapterState).toBe('live');
            expect(provider.data.fleetStartGate).toEqual({state: 'booting', reason});
            expect(banner()).toMatchObject({hidden: false, text: 'fleet starting'});
            expect(banner().title).not.toContain('timed out');
            // the next pass re-reads: a gate that opens in seconds never waits out a full roster interval
            expect(host.livenessSchedule.roster).toBeLessThanOrEqual(Date.now());

            booting = false;
            await host.loadRoster();

            expect(provider.data.fleetStartGate).toEqual({state: null, reason: null});
            expect(host.fleetStartGate).toBeNull();
            expect(banner().hidden).toBe(true);
            // Leaving booting brings every liveness read forward so a read that timed out during boot
            // retries on the very next pass instead of waiting out a full 60 s / 300 s cadence (#919)
            Object.keys(LivenessCadence.READS).forEach(key => {
                expect(host.livenessSchedule[key], `${key} must come due on boot exit`).toBeLessThanOrEqual(host.rosterObservedAt)
            });

            // Once boot has exited, a subsequent steady-state roster admission does not re-expedite future reads
            const steadySchedule = LivenessCadence.create(host.rosterObservedAt, LivenessCadence.DEFAULT_INTERVALS);

            host.livenessSchedule = steadySchedule;
            await host.loadRoster();
            expect(host.livenessSchedule).toBe(steadySchedule)
        });

        test('the roster carries the operator\'s presence to the product bar: unknown until answered, kept through a failed read, retired with its endpoint (#929)', async () => {
            const {host, provider} = makeRosterHost();
            const
                bearerToken = 'A'.repeat(43),
                since       = '2026-11-12T06:02:00.000Z',
                until       = '2026-11-12T14:02:00.000Z',
                blank       = {expired: false, mode: null, since: null, until: null},
                away        = {expired: false, mode: 'away', since, until},
                answering   = result => async () => ({json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                    result: {rows: [{id: 'seat', displayName: 'Seat'}], ...result}
                })}),
                refusing    = async () => { throw new Error('connection refused') },
                wire        = (url, fetchImpl) => ViewportController.prototype.wireFleetBridge.call({}, {url, bearerToken, fetchImpl});

            wire('http://127.0.0.1:8095/fleet', answering({operatorPresence: {mode: 'away', since, until, setBy: 'AGENT:@tobiu'}}));
            await host.loadRoster();

            expect(provider.data.operatorPresence).toEqual(away);

            // the presence read did not answer, and a Fleet older than the record omits it: both unknown, never present
            wire('http://127.0.0.1:8095/fleet', answering({operatorPresence: null}));
            await host.loadRoster();
            expect(provider.data.operatorPresence).toEqual(blank);

            wire('http://127.0.0.1:8095/fleet', answering({}));
            await host.loadRoster();
            expect(provider.data.operatorPresence).toEqual(blank);

            // a failed read keeps the last record, like the roster's own rows
            wire('http://127.0.0.1:8095/fleet', answering({operatorPresence: {mode: 'away', since, until}}));
            await host.loadRoster();
            wire('http://127.0.0.1:8095/fleet', refusing);
            await host.loadRoster();

            expect(provider.data.gridAdapterState).toBe('stale');
            expect(provider.data.operatorPresence).toEqual(away);

            // another endpoint's operator is not this one's: the switch retires the record before B is read
            wire('http://127.0.0.1:8096/fleet', refusing);
            await host.loadRoster();

            expect(provider.data.gridAdapterState).toBe('cold');
            expect(provider.data.operatorPresence).toEqual(blank)
        });

        test('a roster read that fails upstream asks the shell about the launched PAT once, and a read that answers ends the episode with one more ask, leaving the cause to the shell', async () => {
            const
                {host, provider} = makeRosterHost({state: 'live'}),
                previousMain     = globalThis.Neo.main,
                asked            = [],
                failed           = () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.operationFailed, {error: "fleet: 'fleetRoster' failed"});
            let calls = 0;

            globalThis.Neo.main = {addon: {ShellPlane: {verifyPlane: args => { asked.push(args); return Promise.resolve({cause: 'plane-credential-refused'}) }}}};
            installWire(() => ++calls <= 2 || calls === 4 ? failed() : rosterReply('recovered'));

            try {
                await host.loadRoster();
                await expect.poll(() => provider.data.planeCause).toBe('plane-credential-refused');

                await host.loadRoster();
                expect(asked.length, 'one ask per failure episode').toBe(1);

                await host.loadRoster();
                expect(asked.length, 'the answered read ends the episode with one more ask').toBe(2);
                expect(provider.data.planeCause, 'an answered read proves the transport, never the credential').toBe('plane-credential-refused');

                await host.loadRoster();
                expect(asked.length, 'so the next failure asks again').toBe(3)
            } finally {
                globalThis.Neo.main = previousMain
            }
        });

        test('a roster answer whose plane presence read degraded asks the shell, the shape a PAT revoked mid-session takes, and the wired answer after its restore clears it', async () => {
            const
                {host, provider} = makeRosterHost({state: 'live'}),
                previousMain     = globalThis.Neo.main,
                asked            = [];
            let cause    = 'plane-credential-refused',
                presence = {state: 'degraded', reason: 'plane who_is_online failed'};

            globalThis.Neo.main = {addon: {ShellPlane: {verifyPlane: args => { asked.push(args); return Promise.resolve({cause}) }}}};
            installWire(() => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                result: {capabilities: {presence}, rows: [{id: 'resident', displayName: 'resident'}]}
            }));

            try {
                await host.loadRoster();
                await expect.poll(() => provider.data.planeCause).toBe('plane-credential-refused');

                await host.loadRoster();
                expect(asked.length, 'one ask per degraded episode').toBe(1);
                expect(provider.data.gridAdapterState, 'the roster itself stays live').toBe('live');

                cause    = null;
                presence = {state: 'wired'};

                await host.loadRoster();
                await expect.poll(() => provider.data.planeCause, 'on the shell\'s answer, not the next re-check').toBe(null);
                expect(asked.length).toBe(2)
            } finally {
                globalThis.Neo.main = previousMain
            }
        });

        test('a roster timeout preserves last-known data and wire capacity until its late reply settles', async () => {
            const {host, provider, store} = makeRosterHost({state: 'live', timeout: 20});
            const wire = Promise.withResolvers();

            installWire(() => wire.promise);
            const read = host.loadRoster();

            expect(provider.data.gridConnection.state).toBe('connecting');
            await read;

            expect(provider.data.gridConnection).toEqual({state: 'timeout', reason: 'fleet read exceeded 20ms'});
            expect(provider.data.gridAdapterState).toBe('stale');
            expect(host.gridReadInFlight, 'the deadline did not settle the wire').toBe(1);
            expect(store.get('resident')).toBeTruthy();

            wire.resolve(rosterReply('late'));
            await expect.poll(() => host.gridReadInFlight).toBe(0);

            expect(provider.data.gridConnection.state).toBe('timeout');
            expect(store.get('resident')).toBeTruthy();
            expect(store.get('late')).toBeFalsy()
        });

        /** @summary Preserve mount ordering while keeping the ordinary cadence out of these recovery controls. */
        const startInitialRead = host => {
            Object.assign(host.component, {
                livenessCadence: LivenessCadence.DEFAULT_INTERVALS,
                livenessPollInterval: 60000
            });
            const read = host.loadRoster();
            host.startLiveness();
            return read
        };

        test('a late initial shell success wakes one fresh read and discards the expired rows', async () => {
            const {host, provider, store} = makeRosterHost({timeout: 20});
            const late = Promise.withResolvers();
            let calls = 0;
            installWire(() => ++calls === 1 ? late.promise : rosterReply('fresh'));

            await startInitialRead(host);
            expect(provider.data.gridConnection.state).toBe('timeout');
            expect(host.gridReadInFlight).toBe(1);
            expect(host.livenessGeneration).toBe(1);
            late.resolve(rosterReply('discarded'));
            await expect.poll(() => store.get('fresh')?.agentId).toBe('fresh');

            expect(calls).toBe(2);
            expect(store.get('discarded')).toBeFalsy();
            expect(provider.data.gridAdapterState).toBe('live');
            expect(host.gridReadInFlight).toBe(0)
        });

        test('a joining shell window does not retire the primary roster recovery', async () => {
            const {onStart} = await import('../../../../../../../../apps/agentos/app.mjs');
            const {host, store} = makeRosterHost({timeout: 20});
            const late = Promise.withResolvers();
            const previous = {app: Neo.app, url: Neo.config.url, boot: Neo.bootingWindowId, request: Neo.Main.fleetRequest};
            let calls = 0;

            try {
                Neo.config.url = {href: 'app://neo/apps/agentos/index.html', search: ''};
                Neo.bootingWindowId = 'startup-primary';
                Neo.apps['startup-primary'] = {};
                Neo.app = () => {};
                Neo.Main.fleetRequest = () => ++calls === 1 ? late.promise : rosterReply('fresh-primary');
                onStart();
                const bridge = host.bridge;
                await startInitialRead(host);
                Neo.bootingWindowId = 'startup-popup';
                Neo.apps['startup-popup'] = {};
                onStart();
                expect(host.bridge).toBe(bridge);
                late.resolve(rosterReply('expired-primary'));
                await expect.poll(() => store.get('fresh-primary')?.agentId).toBe('fresh-primary');
                expect(calls).toBe(2);
                expect(store.get('expired-primary')).toBeFalsy()
            } finally {
                delete Neo.apps['startup-primary'];
                delete Neo.apps['startup-popup'];
                Neo.app = previous.app;
                Neo.config.url = previous.url;
                Neo.bootingWindowId = previous.boot;
                Neo.Main.fleetRequest = previous.request
            }
        });

        test('an already-ready initial shell read does not issue a recovery read', async () => {
            const {host, store} = makeRosterHost();
            let calls = 0;
            installWire(() => { calls++; return rosterReply('ready') });
            await startInitialRead(host);
            expect(store.get('ready')).toBeTruthy();
            expect(calls).toBe(1)
        });

        for (const outcome of ['rejected', 'malformed']) {
            test(`a late ${outcome} initial shell answer cannot trigger recovery`, async () => {
                const {host, provider} = makeRosterHost({timeout: 20});
                const late = Promise.withResolvers();
                let calls = 0;
                installWire(() => { calls++; return late.promise });
                await startInitialRead(host);
                outcome === 'rejected' ? late.reject(new Error('unavailable'))
                    : late.resolve(createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {rows: null}}));
                await expect.poll(() => host.gridReadInFlight).toBe(0);
                expect(calls).toBe(1);
                expect(provider.data.gridAdapterState).toBe('cold')
            });
        }

        for (const change of ['newer-read', 'bridge', 'admitted', 'stop', 'restart', 'destroy', 'hidden', 'cap', 'not-started']) {
            test(`a ${change} fences a timed-out initial shell recovery`, async () => {
                const {host, provider, store} = makeRosterHost({timeout: 20});
                const late = Promise.withResolvers();
                let calls = 0;
                installWire(() => ++calls === 1 ? late.promise : rosterReply('newer'));
                await (change === 'not-started' ? host.loadRoster() : startInitialRead(host));

                if (change === 'newer-read') await host.loadRoster();
                if (change === 'bridge') installWire(() => { calls++; return rosterReply('replacement') });
                if (change === 'admitted') host.admitRoster({rows: [{agentId: 'other', displayName: 'Other'}]});
                if (change === 'stop' || change === 'restart') host.stopLiveness();
                if (change === 'restart') host.startLiveness();
                if (change === 'destroy') host.isDestroyed = true;
                if (change === 'hidden') host.livenessHidden = true;
                if (change === 'cap') host.component.maxReadsInFlight = 0;

                late.resolve(rosterReply('discarded'));
                await expect.poll(() => host.gridReadInFlight).toBe(0);
                expect(calls).toBe(change === 'newer-read' ? 2 : 1);
                expect(store.get('discarded')).toBeFalsy();
                expect(provider.data.gridAdapterState).toBe(['newer-read', 'admitted'].includes(change) ? 'live' : 'cold')
            });
        }

        test('a late initial browser read retains the ordinary cadence fallback', async () => {
            const {host, provider} = makeRosterHost({timeout: 20});
            const late = Promise.withResolvers();
            let calls = 0;
            globalThis.AgentOS.fleet = {registryBridge: {
                credentialIngress: 'worker', profileId: null,
                fleetRoster: () => { calls++; return late.promise }
            }};
            await startInitialRead(host);
            late.resolve({rows: [{id: 'discarded'}]});
            await expect.poll(() => host.gridReadInFlight).toBe(0);
            expect(calls).toBe(1);
            expect(provider.data.gridAdapterState).toBe('cold')
        });

        test('a second timeout cannot turn initial shell recovery into a retry loop', async () => {
            const {host, provider, store} = makeRosterHost({timeout: 20});
            const first = Promise.withResolvers(), second = Promise.withResolvers();
            let calls = 0;
            installWire(() => ++calls === 1 ? first.promise : second.promise);
            await startInitialRead(host);
            first.resolve(rosterReply('expired-first'));
            await expect.poll(() => calls).toBe(2);
            await expect.poll(() => provider.data.gridConnection.state).toBe('timeout');
            second.resolve(rosterReply('expired-second'));
            await expect.poll(() => host.gridReadInFlight).toBe(0);
            expect(calls).toBe(2);
            expect(provider.data.gridAdapterState).toBe('cold');
            expect(store.get('expired-first')).toBeFalsy();
            expect(store.get('expired-second')).toBeFalsy()
        });

        test('a failed recovery read returns to the ordinary cadence without another retry', async () => {
            const {host, provider} = makeRosterHost({timeout: 20});
            const late = Promise.withResolvers();
            let calls = 0;
            installWire(() => ++calls === 1 ? late.promise : Promise.reject(new Error('unavailable')));
            await startInitialRead(host);
            late.resolve(rosterReply('discarded'));
            await expect.poll(() => calls).toBe(2);
            await expect.poll(() => host.gridReadInFlight).toBe(0);
            expect(provider.data.gridAdapterState).toBe('cold');
            expect(calls).toBe(2)
        });

        for (const newerState of ['connecting', 'refused']) {
            test(`an older roster success cannot clear the newer ${newerState} observation`, async () => {
                const {host, provider, store} = makeRosterHost();
                const wires = [Promise.withResolvers(), Promise.withResolvers()];
                let calls = 0;

                installWire(() => wires[calls++].promise);
                const older = host.loadRoster(), newer = host.loadRoster();

                await expect.poll(() => calls).toBe(2);

                if (newerState === 'refused') {
                    wires[1].resolve(refusedReply('newer request refused'));
                    await newer
                }

                wires[0].resolve(rosterReply('obsolete'));
                await older;

                expect(provider.data.gridConnection.state).toBe(newerState);
                expect(store.get('resident')).toBeTruthy();
                expect(store.get('obsolete')).toBeFalsy();

                if (newerState === 'connecting') {
                    expect(host.gridReadInFlight).toBe(1);
                    wires[1].resolve(rosterReply('current'));
                    await newer;
                    expect(provider.data.gridConnection).toEqual({state: null, reason: null});
                    expect(store.get('current')).toBeTruthy()
                }

                expect(host.gridReadInFlight).toBe(0)
            })
        }

        test('an endpoint wired through the product injector carries its canonical identity: a switch to another endpoint retires the roster, the same endpoint keeps it', async () => {
            const {host, provider, store} = makeRosterHost();
            const
                bearerToken = 'A'.repeat(43),
                endpointA   = 'http://127.0.0.1:8095/fleet',
                endpointB   = 'http://127.0.0.1:8096/fleet',
                // the browser transport's own reply shape: a Response whose json() is the wire envelope
                answering   = rows => async () => ({json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {rows}})}),
                refusing    = async () => { throw new Error('connection refused') },
                // the REAL injector (Neural Link, tests and dev tooling wire here) over the REAL installer;
                // only the network is a stub
                wire        = (url, fetchImpl) => ViewportController.prototype.wireFleetBridge.call({}, {url, bearerToken, fetchImpl});
            let seedReloads = 0;

            // NEGATIVE control: nothing is seeded, so a retirement is a clear and never asks the
            // store's url pipeline for anything — the stub counts what must stay at zero
            store.load = async () => { seedReloads++ };

            wire(endpointA, answering([{id: 'a1', displayName: 'A1'}]));
            await host.loadRoster();

            expect(globalThis.AgentOS.fleet.registryBridge.profileId).toBe(deriveFleetProfileId(endpointA));
            expect(host.rosterProfileId, 'the roster is bound to the endpoint that answered').toBe(deriveFleetProfileId(endpointA));
            expect(store.get('a1')).toBeTruthy();
            expect(provider.data.gridAdapterState).toBe('live');

            // the same endpoint, wired again, failing: last-known rows stay as stale — no retirement
            wire(endpointA, refusing);
            await host.loadRoster();

            expect(store.get('a1')).toBeTruthy();
            expect(provider.data.gridAdapterState).toBe('stale');
            expect(seedReloads).toBe(0);

            // another endpoint through the same injector: A's rows retire BEFORE B is read
            wire(endpointB, refusing);
            await host.loadRoster();

            expect(globalThis.AgentOS.fleet.registryBridge.profileId).toBe(deriveFleetProfileId(endpointB));
            expect(store.get('a1'), 'the previous endpoint\'s resident is gone').toBeFalsy();
            expect(store.getCount()).toBe(0);
            expect(seedReloads, 'no seed exists to reload — the retirement is a clear').toBe(0);
            expect(host.rosterWired).toBe(false);
            expect(host.rosterProfileId).toBeNull();
            expect(provider.data.gridAdapterState, 'B\'s failure is B\'s own cold truth').toBe('cold');
            expect(provider.data.gridConnection.state).toBe('unreachable')
        });

        test('bridge absence clears a pending roster observation without releasing or admitting its old wire', async () => {
            const {host, provider, store} = makeRosterHost();
            const wire = Promise.withResolvers();

            installWire(() => wire.promise);
            const pending = host.loadRoster();

            expect(provider.data.gridConnection.state).toBe('connecting');
            delete globalThis.AgentOS.fleet.registryBridge;
            await host.loadRoster();

            expect(provider.data.gridConnection).toEqual({state: null, reason: null});
            expect(host.gridReadInFlight).toBe(1);

            wire.resolve(rosterReply('obsolete'));
            await pending;

            expect(host.gridReadInFlight).toBe(0);
            expect(provider.data.gridConnection).toEqual({state: null, reason: null});
            expect(store.get('resident')).toBeTruthy();
            expect(store.get('obsolete')).toBeFalsy()
        });

        test('Reconnect admits the new bridge while an old refusal can only release its own capacity', async () => {
            const {host, provider, store} = makeRosterHost();
            const oldWire = Promise.withResolvers();

            installWire(() => oldWire.promise);
            const older = host.loadRoster();

            expect(provider.data.gridConnection.state).toBe('connecting');
            installWire(() => rosterReply('reconnected'));
            host.reconnectFleet();

            await expect.poll(() => provider.data.gridAdapterState).toBe('live');
            expect(provider.data.gridConnection).toEqual({state: null, reason: null});
            expect(store.get('reconnected')).toBeTruthy();
            expect(host.gridReadInFlight, 'the prior bridge still owns an unsettled request').toBe(1);

            oldWire.resolve(refusedReply('obsolete bridge refused'));
            await older;

            expect(host.gridReadInFlight).toBe(0);
            expect(provider.data.gridConnection).toEqual({state: null, reason: null});
            expect(provider.data.gridAdapterState).toBe('live');
            expect(store.get('reconnected')).toBeTruthy()
        })
    });

    test('start is idempotent: a second call never stacks a second timer', () => {
        const host     = makeTimerHost(),
              original = globalThis.setInterval;

        globalThis.setInterval = host._setInterval;

        try {
            host.startLiveness();
            const first = host.livenessTimerId;

            host.startLiveness();
            host.startLiveness();

            // a stacked timer would double the poll rate against the bridge for the same cockpit
            expect(host.livenessTimerId).toBe(first)
        } finally {
            globalThis.setInterval = original
        }
    });

    test('a SYNCHRONOUS bridge throw releases the wire slot — @neo-gpt\'s sync-throw falsifier', async () => {
        // The leak I built inside the fix for the leak. `Promise.resolve(bridge.fleetActivity())`
        // evaluates the CALL first, so a synchronous throw reaches loadActivity's catch before
        // `boundedRead` attaches its settle hook — the counter goes up and never comes down. Two
        // throws consume the cap and this surface never probes again.
        //
        // His numbers at 2313675141: wireReads 2 (expected 3), streamReadInFlight 2 (expected 0).
        // The repair invokes INSIDE the chain, so a sync throw rejects the tracked promise and the
        // reject path owns the release.
        const stream  = {adapterState: 'live', set() {}},
              harness = makeActivityStoreHarness(),
              host    = Object.assign(makeTimerHost(), harness, {
                  getReference: reference => reference === 'activity-stream' ? stream : null
              });

        // the provider seat carries this surface's live starting truth; the REAL loss edge and
        // redaction run inherited from the prototype
        host.component.getStateProvider = () => harness.activityProvider;
        harness.activityProvider.data.streamAdapterState = 'live';

        let tick, wireReads = 0;

        host.component.livenessReadTimeout = 5;
        delete host.loadActivity;                    // the REAL inherited read drives the wire
        host.loadRoster = () => Promise.resolve();

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetActivity() {
            wireReads++;
            throw new Error('sync boom')            // SYNCHRONOUS, never a rejected promise
        }}};

        const originalSetInterval = globalThis.setInterval;
        globalThis.setInterval = fn => { tick = fn; return 1 };

        try {
            host.startLiveness();

            for (let i = 0; i < 3; i++) {
                tick();
                await new Promise(resolve => setTimeout(resolve, 10))
            }

            expect(host.streamReadInFlight, 'a sync throw must not strand its slot').toBe(0);
            expect(wireReads, 'and the surface must keep probing, not seize after two throws').toBe(3);
            expect(harness.activityProvider.data.streamAdapterState, 'the throw still degrades honestly').toBe('stale')
        } finally {
            globalThis.setInterval = originalSetInterval;
            delete globalThis.AgentOS.fleet
        }
    });

    test('five ticks against a hung WIRE launch a BOUNDED number of reads — @neo-gpt\'s 5-tick falsifier', async () => {
        // His probe, and it falsified a claim I had made to him in writing: I said max-in-flight was
        // "1 per surface by construction". It was 1 per WRAPPER. `boundedRead`'s race settles its own
        // promise on timeout, so the slot freed while the underlying read kept hanging — 5 ticks, 5
        // hung reads, 0 settled. I closed the freeze and re-opened the accumulation, then asserted
        // the opposite.
        //
        // The count now tracks the WIRE (`onWireSettled`), so a timed-out wrapper does not pretend
        // the socket came back. Capped above 1 because with no abort seam a single slot cannot both
        // bound accumulation AND survive a permanent hang: one hang would hold the only slot forever.
        const stream  = {adapterState: 'live', set() {}},
              harness = makeActivityStoreHarness(),
              host    = Object.assign(makeTimerHost(), harness, {
                  getReference: reference => reference === 'activity-stream' ? stream : null
              });

        // the provider seat carries this surface's live starting truth; the REAL loss edge and
        // redaction run inherited from the prototype
        host.component.getStateProvider = () => harness.activityProvider;
        harness.activityProvider.data.streamAdapterState = 'live';

        let tick, wireReads = 0;   // 5-tick

        host.component.livenessReadTimeout = 5;
        delete host.loadActivity;                    // the REAL inherited read drives the wire
        host.loadRoster = () => Promise.resolve();

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetActivity: () => {
            wireReads++;
            return new Promise(() => {})            // EVERY read hangs forever — nothing settles
        }}};

        const originalSetInterval = globalThis.setInterval;
        globalThis.setInterval = fn => { tick = fn; return 1 };

        try {
            host.startLiveness();

            for (let i = 0; i < 5; i++) {
                tick();
                await new Promise(resolve => setTimeout(resolve, 15))   // outlive the bounded window
            }

            // the wrapper timing out must NOT be mistaken for the wire returning
            expect(wireReads, 'five ticks against a hung wire must not launch five reads').toBeLessThanOrEqual(host.component.maxReadsInFlight);
            expect(host.streamReadInFlight, 'the cap must never grow').toBeLessThanOrEqual(host.component.maxReadsInFlight);
            // and the surface still told the truth while the wire hung
            expect(harness.activityProvider.data.streamAdapterState).toBe('stale')
        } finally {
            globalThis.setInterval = originalSetInterval;
            delete globalThis.AgentOS.fleet
        }
    });

    test('a read that NEVER settles must not freeze the surface — @neo-gpt\'s latch falsifier', async () => {
        // I fixed unbounded accumulation and introduced permanent freeze. His words, and they're
        // exact: "the surface can stay last-known live forever, which recreates the original defect."
        //
        // The latch releases in a `.finally()`. A promise that never settles never runs it, so the
        // slot is held FOREVER and every later tick is suppressed — including the one that would
        // have noticed the transport recovering. A liveness owner that stops polling is the precise
        // thing this ticket exists to prevent, rebuilt from the other side by its own guard.
        //
        // The bound is what makes the latch safe to hold: a read may fail, it may never hang — the
        // same contract `detailVesselConnectWindowMs` already states for the vessel admission.
        // drives the REAL loadActivity against a REAL hanging bridge — the fake read of an earlier
        // draft would have replaced the very `boundedRead` under test with a stub of my own optimism
        const stream  = {adapterState: 'live', set() {}},
              harness = makeActivityStoreHarness(),
              host    = Object.assign(makeTimerHost(), harness, {
                  getReference: reference => reference === 'activity-stream' ? stream : null
              });

        // the provider seat carries this surface's live starting truth; the REAL loss edge and
        // redaction run inherited from the prototype
        host.component.getStateProvider = () => harness.activityProvider;
        harness.activityProvider.data.streamAdapterState = 'live';

        let tick, calls = 0;

        host.component.livenessReadTimeout = 5;       // short window; the spec pins it, never sleeps on prod
        delete host.loadActivity;                     // the REAL inherited read drives the wire
        host.loadRoster = () => Promise.resolve();

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetActivity: () => {
            calls++;
            // read 1 hangs FOREVER; later reads answer at once — the recovery this must find
            return calls === 1 ? new Promise(() => {}) : Promise.resolve({capability: {state: 'wired'}, events: []})
        }}};

        const originalSetInterval = globalThis.setInterval;
        globalThis.setInterval = fn => { tick = fn; return 1 };

        try {
            host.startLiveness();

            tick();                                            // read 1 — hangs forever
            // the bridge is now invoked INSIDE the promise chain (so a sync throw rejects rather
            // than escaping), which means the call lands a microtask after the tick. Asserting
            // synchronously here read 0 and blamed the code for my own timing assumption.
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(calls).toBe(1);

            await new Promise(resolve => setTimeout(resolve, 40));   // outlive the bounded window

            tick();                                            // the transport recovered; this MUST probe
            await new Promise(resolve => setTimeout(resolve, 0));   // the bridge call is a microtask in
            expect(calls, 'a hung read must not suppress the probe that would notice recovery').toBe(2);

            await new Promise(resolve => setTimeout(resolve, 40));

            tick();
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(calls, 'and liveness must keep running, not limp once').toBe(3)
        } finally {
            globalThis.setInterval = originalSetInterval;
            delete globalThis.AgentOS.fleet
        }
    });

    test('a tick never launches past the cap for that surface (pinned at 1 here)', async () => {
        // @neo-gpt's fourth finding, and the one the generation fence does NOT reach: the fence makes
        // a late read HARMLESS, not ABSENT. A transport slower than the 15s cadence would have every
        // tick launch another pair regardless of the unresolved prior one — unbounded in-flight reads
        // against a bridge already failing to answer, which is exactly when piling on is worst.
        // Skipping a tick costs nothing: the next reads the same live truth, only later.
        const host     = makeTimerHost(),
              original = globalThis.setInterval;

        let tick, releaseActivity;

        // pinned at 1 so the cap's edge is the assertion. Production runs 2 — a single slot cannot
        // both bound accumulation and survive a permanent hang, which is the whole reason the cap
        // exists rather than a boolean. The RULE is the cap; this pins its boundary at its tightest.
        host.component.maxReadsInFlight = 1;
        host.loadActivity     = function() {
            this.polls++;
            this.streamReadInFlight++;                                     // the launcher counts the WIRE
            return new Promise(resolve => { releaseActivity = () => { this.streamReadInFlight--; resolve() } })
        };
        globalThis.setInterval = fn => { tick = fn; return 1 };

        try {
            // the latch releases in a `.finally()`, i.e. on a MICROTASK — so a tick must be given a
            // drain before the next, exactly as the real 15s cadence does. My first version fired
            // both ticks synchronously and saw the ROSTER suppressed too: correct behaviour (its
            // latch had not released yet) against a specimen that modelled no time passing at all.
            const drain = async () => { await Promise.resolve(); await Promise.resolve() };

            host.startLiveness();

            tick();                                   // tick 1 launches both; activity hangs
            expect(host.polls).toBe(2);
            await drain();                            // roster resolved; its latch releases

            tick();                                   // tick 2 — activity is STILL unresolved
            expect(host.polls, 'a second activity read must not stack on an unresolved one').toBe(3); // roster only
            await drain();

            releaseActivity();
            await drain();                            // activity finally settles; its latch releases

            tick();                                   // tick 3 — the surface is free again
            expect(host.polls, 'suppression must not be permanent — it is a skip, not a stop').toBe(5)
        } finally {
            globalThis.setInterval = original
        }
    });

    test('stop clears the timer exactly once and is safe on a never-started cockpit', () => {
        const host          = makeTimerHost(),
              originalSet   = globalThis.setInterval,
              originalClear = globalThis.clearInterval;

        globalThis.setInterval   = host._setInterval;
        globalThis.clearInterval = host._clearInterval;

        try {
            // never started → nothing to clear, and no throw
            expect(() => host.stopLiveness()).not.toThrow();
            expect(host.cleared).toHaveLength(0);

            host.startLiveness();
            const id = host.livenessTimerId;

            host.stopLiveness();
            expect(host.cleared).toEqual([id]);
            expect(host.livenessTimerId, 'a stale id would make a later stop clear a stranger timer').toBe(null);

            // exact-once: a second stop is a no-op, never a double-clear
            host.stopLiveness();
            expect(host.cleared).toEqual([id]);

            // and the cockpit can start again cleanly after a stop (the reattach path)
            host.startLiveness();
            expect(host.livenessTimerId).not.toBe(null)
        } finally {
            globalThis.setInterval   = originalSet;
            globalThis.clearInterval = originalClear
        }
    });

    test('the owner actually re-drives the real seams on the cadence', async () => {
        const host = makeTimerHost();

        host.component.livenessPollInterval = 10;
        host.startLiveness();

        try {
            // the daemon surface has no other first load — arming the owner IS its first read
            expect(host.brainReads, 'the immediate first Brain read must not wait a full cadence').toBe(1);

            await new Promise(resolve => setTimeout(resolve, 45));

            // both wire seams, every tick: re-driving the real verbs IS the mechanism
            expect(host.polls, 'the owner must poll, not just hold a timer id').toBeGreaterThanOrEqual(4);

            // the third seam rides the same cadence: immediate read plus tick re-reads. Overlap and
            // hang behavior are witnessed by the never-settle tests below against REAL promises —
            // never by assigning the in-flight field here.
            expect(host.brainReads, 'the Brain read must re-drive on the cadence, not just once').toBeGreaterThanOrEqual(2)
        } finally {
            host.stopLiveness()
        }
    });

    /**
     * @summary A host on the production cadence whose passes run at chosen instants: the timer is
     * captured, never run, and every seam counts its launches.
     */
    const makeCadenceHost = () => {
        const
            host     = makeTimerHost(),
            launched = {activity: 0, roster: 0, brainHealth: 0, tasks: 0, deploymentState: 0, openWork: 0, operatorInbox: 0, goldenPath: 0},
            ticks    = [],
            mailboxTicks = [],
            mailbox = {set({now}) { mailboxTicks.push(now) }},
            goldenPathTicks = [],
            goldenPath = {set({now}) { goldenPathTicks.push(now) }};

        host.component.livenessCadence  = LivenessCadence.DEFAULT_INTERVALS;
        host.component.windowId         = 7;
        host.component.getStateProvider = () => ({setData: ({systemTickAt}) => ticks.push(systemTickAt)});
        host.component.getOperatorMailboxPane = () => mailbox;
        host.component.getGoldenPathPane      = () => goldenPath;

        Object.keys(launched).forEach(key => {
            host[LivenessCadence.READS[key].load] = () => { launched[key]++; return Promise.resolve() }
        });

        return {host, launched, ticks, mailboxTicks, goldenPathTicks}
    };

    test('each read comes due on its own interval, never on the shared pass', () => {
        const
            {host, launched, ticks, mailboxTicks, goldenPathTicks} = makeCadenceHost(),
            originalSetInterval     = globalThis.setInterval;

        globalThis.setInterval = () => 1;

        try {
            host.startLiveness();

            const start = Date.now();

            expect(launched, 'arming the owner is the Brain and plane pictures\' first read')
                .toEqual({activity: 0, roster: 0, brainHealth: 1, tasks: 0, deploymentState: 1, openWork: 0, operatorInbox: 0, goldenPath: 0});

            host.onLivenessTick(start + 15000);

            expect(launched.activity + launched.roster + launched.tasks, 'a 15 s pass issues nothing a minute-scale read owns').toBe(0);
            expect(ticks, 'a pass that launches no deployment read still ages the retained picture').toHaveLength(1);
            expect(mailboxTicks, 'the inbox clock advances before its first poll is due').toEqual([start + 15000]);

            host.onLivenessTick(start + 60000);

            expect(launched).toEqual({activity: 1, roster: 1, brainHealth: 1, tasks: 0, deploymentState: 1, openWork: 1, operatorInbox: 1, goldenPath: 0});

            host.onLivenessTick(start + 120000);

            expect(launched).toEqual({activity: 2, roster: 2, brainHealth: 2, tasks: 1, deploymentState: 2, openWork: 2, operatorInbox: 2, goldenPath: 1});
            expect(mailboxTicks).toEqual([start + 15000, start + 60000, start + 120000]);
            expect(goldenPathTicks, 'the Golden Path pane ages on every pass, a new envelope or not').toEqual([start + 15000, start + 60000, start + 120000])
        } finally {
            globalThis.setInterval = originalSetInterval;
            host.livenessTimerId   = null
        }
    });

    test('a hidden cockpit launches nothing; visibility returning launches what fell due, once', () => {
        const
            {host, launched, mailboxTicks} = makeCadenceHost(),
            originalSetInterval = globalThis.setInterval,
            originalNow         = Date.now;

        let now = 2_000_000_000_000;

        globalThis.setInterval = () => 1;
        Date.now = () => now;

        try {
            host.startLiveness();

            const start = now;

            host.onLivenessVisibility({hidden: true, windowId: 8});
            host.onLivenessTick(start + 60000);

            expect(launched.roster, 'another window hiding pauses nothing here').toBe(1);
            expect(mailboxTicks).toEqual([start + 60000]);

            host.onLivenessVisibility({hidden: true, windowId: 7});
            host.onLivenessTick(start + 120000);
            host.onLivenessTick(start + 180000);

            expect(launched.roster, 'hidden, the owner issues no read').toBe(1);
            expect(mailboxTicks, 'hidden passes do not publish to the mailbox').toEqual([start + 60000]);

            // everything fell due while hidden
            host.livenessSchedule = LivenessCadence.create(start - 120000, LivenessCadence.DEFAULT_INTERVALS);
            now = start + 180000;
            host.onLivenessVisibility({hidden: false, windowId: 7});

            expect(launched).toEqual({activity: 2, roster: 2, brainHealth: 2, tasks: 1, deploymentState: 2, openWork: 2, operatorInbox: 2, goldenPath: 1});
            expect(mailboxTicks, 'resume immediately publishes the current clock').toEqual([start + 60000, now]);

            host.onLivenessVisibility({hidden: false, windowId: 7});
            expect(launched.operatorInbox, 'a repeated visible event does not repeat the due read').toBe(2)
        } finally {
            globalThis.setInterval = originalSetInterval;
            Date.now              = originalNow;
            host.livenessTimerId   = null
        }
    });

    test('a capped inbox still ages on each visible pass; a destroyed owner neither reads nor clocks', () => {
        const {host, launched, mailboxTicks} = makeCadenceHost(),
              now = Date.now();

        host.livenessSchedule = LivenessCadence.create(now - 60000, LivenessCadence.DEFAULT_INTERVALS);
        host.operatorInbox = {readInFlight: 1};
        host.streamReadInFlight = 1;

        host.onLivenessTick(now);
        host.onLivenessTick(now + 15000);

        expect(launched.operatorInbox, 'one wire fills the inbox cap').toBe(0);
        expect(launched.activity, 'the sibling still has its second slot').toBe(1);
        expect(mailboxTicks, 'a held wire cannot freeze the freshness clock').toEqual([now, now + 15000]);

        host.isDestroyed = true;
        host.onLivenessTick(now + 120000);

        expect(launched.operatorInbox).toBe(0);
        expect(launched.activity).toBe(1);
        expect(mailboxTicks).toEqual([now, now + 15000])
    });

    /**
     * @summary Builds a host wired to the REAL loadBrainHealth with a controllable Neo.Main mock.
     * Returns the host, the recorded apply calls, and the hung wires' resolvers — so the tests can
     * settle a wire deliberately instead of ever assigning the in-flight field.
     */
    const makeBrainReadHost = ({timeout}) => {
        const
            applied = [],
            wires   = [],
            host    = Object.assign(Object.create(FleetCockpitController.prototype), {
                applied,
                wires,
                brainHealthReadGeneration: 0,
                brainHealthReadInFlight  : 0,
                component                : {livenessReadTimeout: timeout, maxReadsInFlight: 2},
                isDestroyed              : false,
                applyBrainHealth(response) { applied.push(response) }
            });

        return host
    };

    const withMainMock = async (host, run) => {
        const hadNeo   = Boolean(globalThis.Neo),
              original = globalThis.Neo?.Main;

        (globalThis.Neo ??= {}).Main = {brainHealth: () => new Promise(resolve => host.wires.push(resolve))};

        try {
            await run()
        } finally {
            if (original === undefined) { delete globalThis.Neo.Main } else { globalThis.Neo.Main = original }
            if (!hadNeo) { delete globalThis.Neo }
        }
    };

    test('a Brain read that NEVER settles must not freeze the surface — bounded slot, capped wires', async () => {
        const host = makeBrainReadHost({timeout: 20});

        await withMainMock(host, async () => {
            // the first read hangs: the bounded race frees the CALLER on the timeout…
            const first = host.loadBrainHealth();

            expect(host.brainHealthReadInFlight).toBe(1);
            await first;

            expect(host.applied, 'the timed-out read lands as transport truth').toEqual([null]);
            // …while the WIRE never settled, so its slot stays counted — the accumulation bound
            expect(host.brainHealthReadInFlight).toBe(1);

            // the surface is NOT frozen: a second read launches under the cap and hangs too
            await host.loadBrainHealth();
            expect(host.brainHealthReadInFlight).toBe(2);

            // two hung wires reach the cap: the tick guard now suppresses — bounded, never a stop
            expect(host.brainHealthReadInFlight < host.maxReadsInFlight).toBe(false);

            // a hung wire finally answering releases its slot but its answer goes nowhere
            host.applied.length = 0;
            host.wires[0]({cause: null, state: 'running'});
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(host.applied, 'a wire the race already dropped never writes').toEqual([]);
            expect(host.brainHealthReadInFlight, 'its settle still frees the slot').toBe(1)
        })
    });

    test('a slow Brain answer landing after a newer read never writes — the generation fence', async () => {
        const host = makeBrainReadHost({timeout: 500});

        await withMainMock(host, async () => {
            const slow = host.loadBrainHealth(),
                  fast = host.loadBrainHealth();

            // the mock's invoke sits one microtask deep (the sync-throw guard wraps it in a
            // resolved-promise chain), so the wires materialize only after a flush
            await expect.poll(() => host.wires.length).toBe(2);

            // the NEWER read answers first with current truth
            host.wires[1]({cause: null, state: 'running'});
            await fast;
            expect(host.applied).toEqual([{cause: null, state: 'running'}]);

            // the STALE wire answers late — inside its timeout window, but past its generation
            host.wires[0]({cause: {detail: 'stale news', observedAt: 1, source: 'owned-child-termination'}, state: 'degraded'});
            await slow;

            expect(host.applied, 'older news never overwrites newer truth').toEqual([{cause: null, state: 'running'}]);
            expect(host.brainHealthReadInFlight, 'both wires settled, both slots free').toBe(0)
        })
    })

    test.describe('deployment-state read owner through the real bridge and loader', () => {
        let previousFleet;

        test.beforeEach(() => {
            previousFleet = globalThis.AgentOS?.fleet
        });

        test.afterEach(() => {
            if (previousFleet === undefined) {
                delete globalThis.AgentOS.fleet
            } else {
                globalThis.AgentOS.fleet = previousFleet
            }
        });

        // the provider leaf is declared leaf-complete (a `null` block would stop the leaf bubble), so
        // the wire's partial blocks land padded to the declared shape: `picture()` is what the wire
        // sends, `landed()` what the provider holds afterwards
        const blankPicture = () => DeploymentStateRead.blank();
        const picture      = () => ({
            state      : 'ok',
            reason     : null,
            generatedAt: 1_700_000_000_000,
            ageMs      : 12_000,
            services   : [{serviceKey: 'mc-server', status: 'available', memoryPressure: {disposition: 'below', reason: null}}],
            maintenance: {backup: {phase: 'exhausted', health: {status: 'degraded', reasonCodes: ['backup-never-succeeded']}}, starvation: {posture: 'degraded', breachCount: 5}}
        });
        const landed = () => {
            const blank = blankPicture().maintenance;

            return {
                ...picture(),
                // the reader's stamp: the answering bridge (none configured here) and the landing clock
                profileId  : null,
                observedAt : expect.any(Number),
                maintenance: {
                    backup    : {...blank.backup, phase: 'exhausted', health: {status: 'degraded', reasonCodes: ['backup-never-succeeded']}},
                    starvation: {posture: 'degraded', breachCount: 5}
                }
            }
        };

        /** @summary The real loader over the real bridge; the roster surface stands beside it as a witness. */
        const makeSystemHost = ({timeout = 2000} = {}) => {
            const provider = makeProviderFake({
                deploymentState : blankPicture(),
                systemConnection: {state: null, reason: null},
                systemTickAt    : null,
                gridConnection  : {state: 'connecting', reason: null}
            });
            const host = makeTimerHost();

            Object.assign(host.component, {getStateProvider: () => provider, livenessReadTimeout: timeout});
            delete host.loadDeploymentState;

            return {host, provider}
        };
        const installWire = send => installFleetBridge({credentialIngress: 'shell', send, target: globalThis});
        const okReply     = result => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result});

        test('a cold read publishes connecting; a validated answer lands the picture and clears only its own observation', async () => {
            const {host, provider} = makeSystemHost();
            const wire = Promise.withResolvers();

            installWire(() => wire.promise);
            const read = host.loadDeploymentState();

            expect(provider.data.systemConnection).toEqual({state: 'connecting', reason: null});
            wire.resolve(okReply(picture()));
            await read;

            expect(provider.data.systemConnection).toEqual({state: null, reason: null});
            expect(provider.data.deploymentState).toEqual(landed());
            expect(provider.data.gridConnection, 'the sibling surface is untouched').toEqual({state: 'connecting', reason: null});
            expect(host.deploymentStateReadInFlight).toBe(0)
        });

        test('a refusal keeps the last-known picture and publishes its own sanitized observation', async () => {
            const {host, provider} = makeSystemHost();
            let calls = 0;

            installWire(() => ++calls === 1
                ? okReply(picture())
                : createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.refused, {error: 'Authorization: Bearer secret-value; request refused'}));

            await host.loadDeploymentState();
            await host.loadDeploymentState();

            expect(provider.data.systemConnection.state).toBe('refused');
            expect(provider.data.systemConnection.reason).toContain('[redacted]');
            expect(provider.data.systemConnection.reason).not.toContain('secret-value');
            expect(provider.data.deploymentState, 'the last-known picture survives a transport-class failure').toEqual(landed())
        });

        test('an older build answers unsupported-method: the picture carries the reason, the observation clears', async () => {
            const {host, provider} = makeSystemHost();

            installWire(() => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.unsupportedMethod, {
                error: "fleet: method 'fleetDeploymentState' is not on the control surface"
            }));
            await host.loadDeploymentState();

            expect(provider.data.systemConnection).toEqual({state: null, reason: null});
            // an answer is an answer: the older build's refusal is stamped like any landing
            expect(provider.data.deploymentState).toEqual({...blankPicture(), state: 'unavailable', reason: 'unsupported-method', observedAt: expect.any(Number)})
        });

        test('a timeout publishes the elapsed bound, keeps the picture, and a late reply cannot overwrite a newer answer', async () => {
            const {host, provider} = makeSystemHost({timeout: 20});
            const late = Promise.withResolvers();
            let calls = 0;

            installWire(() => ++calls === 1 ? late.promise : okReply({...picture(), ageMs: 1}));

            await host.loadDeploymentState();
            expect(provider.data.systemConnection).toEqual({state: 'timeout', reason: 'fleet read exceeded 20ms'});
            expect(provider.data.deploymentState).toEqual(blankPicture());

            await host.loadDeploymentState();
            expect(provider.data.deploymentState.ageMs).toBe(1);

            late.resolve(okReply(picture()));
            await new Promise(resolve => setTimeout(resolve, 5));
            expect(provider.data.deploymentState.ageMs, 'the stale wire cannot overwrite the newer answer').toBe(1);
            expect(host.deploymentStateReadInFlight, 'both wires settled, both slots free').toBe(0)
        });

        test('reads hanging at the cap: the cadence tick launches no read and publishes its instant alone; a free slot spends the tick on a read and publishes no instant', async () => {
            const {host, provider} = makeSystemHost({timeout: 20});
            let calls = 0, tick;

            installWire(() => { calls++; return new Promise(() => {}) });   // EVERY read hangs forever

            const originalSetInterval = globalThis.setInterval;
            globalThis.setInterval = fn => { tick = fn; return 1 };

            try {
                host.startLiveness();                                     // the boot read: wire 1 hangs
                await new Promise(resolve => setTimeout(resolve, 30));    // past the bound: timeout published, slot held
                expect(provider.data.systemConnection).toEqual({state: 'timeout', reason: 'fleet read exceeded 20ms'});
                expect(host.deploymentStateReadInFlight).toBe(1);

                tick();                                                   // a free slot: the tick is spent on wire 2, no instant
                await new Promise(resolve => setTimeout(resolve, 30));
                expect(calls).toBe(2);
                expect(provider.data.systemTickAt).toBeNull();
                expect(host.deploymentStateReadInFlight, 'both hung wires hold the cap').toBe(2);

                tick();                                                   // at the cap: no wire 3 — the instant alone
                expect(calls, 'a hung lane launches no third read').toBe(2);
                expect(provider.data.systemTickAt).toEqual(expect.any(Number));
                expect(provider.data.systemConnection, 'the observation is untouched').toEqual({state: 'timeout', reason: 'fleet read exceeded 20ms'});
                expect(provider.data.deploymentState, 'no picture is invented').toEqual(blankPicture());

                const first = provider.data.systemTickAt;

                await new Promise(resolve => setTimeout(resolve, 5));
                tick();
                expect(provider.data.systemTickAt, 'every capped tick moves the instant').toBeGreaterThan(first)
            } finally {
                globalThis.setInterval = originalSetInterval;
                host.livenessTimerId   = null
            }
        });

        test('a torn answer keeps the picture and clears the observation — nothing is invented', async () => {
            const {host, provider} = makeSystemHost();

            installWire(() => okReply({services: 'not a projection'}));
            await host.loadDeploymentState();

            expect(provider.data.systemConnection).toEqual({state: null, reason: null});
            expect(provider.data.deploymentState).toEqual(blankPicture())
        });

        test('an instance switch never lends A\'s picture to B: a picture is stamped by the bridge that answered it, B pending or refused keeps A\'s stamp, B\'s answer replaces it, and late settlements of both older reads are dropped', async () => {
            const {host, provider} = makeSystemHost();
            const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return {promise, resolve} };
            const lateA = deferred(), pendingB = deferred();
            let aCalls = 0, bCalls = 0;

            // instance A: answers once, then hangs — the read that will settle late, after the switch
            installFleetBridge({credentialIngress: 'shell', profileId: 'fleet-profile:v1:a', target: globalThis,
                send: () => ++aCalls === 1 ? okReply(picture()) : lateA.promise});
            await host.loadDeploymentState();
            expect(provider.data.deploymentState).toEqual({...landed(), profileId: 'fleet-profile:v1:a'});

            const lateRead = host.loadDeploymentState();   // A, in flight across the switch
            expect(provider.data.systemConnection.state).toBe('connecting');

            // the switch: B's bridge replaces A's; B hangs, then refuses, then answers a different plane
            installFleetBridge({credentialIngress: 'shell', profileId: 'fleet-profile:v1:b', target: globalThis,
                send: () => ++bCalls === 1
                    ? pendingB.promise
                    : bCalls === 2
                        ? createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.refused, {error: 'B refused'})
                        : okReply({...picture(), services: [{serviceKey: 'kb-server', status: 'available'}]})});

            const pendingRead = host.loadDeploymentState();   // B pending
            expect(provider.data.systemConnection.state).toBe('connecting');
            expect(provider.data.deploymentState.profileId, 'the retained picture keeps A\'s stamp while B is pending — the view hides it under B').toBe('fleet-profile:v1:a');

            await host.loadDeploymentState();   // B refused
            expect(provider.data.systemConnection.state).toBe('refused');
            expect(provider.data.deploymentState.profileId, 'still A\'s — a refusal never re-labels it').toBe('fleet-profile:v1:a');

            await host.loadDeploymentState();   // B answers
            expect(provider.data.systemConnection).toEqual({state: null, reason: null});
            expect(provider.data.deploymentState.profileId).toBe('fleet-profile:v1:b');
            expect(provider.data.deploymentState.services.map(row => row.serviceKey)).toEqual(['kb-server']);

            // the late settlements: A's hung read and B's first read resolve now — older generations, dropped
            lateA.resolve(okReply({...picture(), services: [{serviceKey: 'late-a', status: 'available'}]}));
            pendingB.resolve(okReply({...picture(), services: [{serviceKey: 'late-b', status: 'available'}]}));
            await Promise.all([lateRead, pendingRead]);
            expect(provider.data.deploymentState.services.map(row => row.serviceKey)).toEqual(['kb-server']);
            expect(provider.data.deploymentState.profileId).toBe('fleet-profile:v1:b');
            expect(provider.data.systemConnection).toEqual({state: null, reason: null})
        });

        test('a plane cut <=60s between two deployment-state reads (#844 AC-1, AC-2) publishes planeOutageNote from services[].startedAt projected by projectDeploymentStateForFleet', async () => {
            const
                {host, provider} = makeSystemHost(),
                t1               = Date.parse('2026-10-31T21:59:00.000Z'),
                tCut             = Date.parse('2026-10-31T21:59:03.000Z'),
                tOrchestrator    = tCut + 34_000,
                t2               = Date.parse('2026-10-31T21:59:49.000Z'),
                row              = (serviceKey, startedAtIso, sampleCount) => ({
                    serviceKey,
                    status        : 'available',
                    classification: {sampleCount},
                    inspect       : {currentRun: {startedAt: startedAtIso}}
                });
            let call = 0;

            installFleetBridge({
                credentialIngress: 'shell',
                profileId        : 'fleet-profile:v1:local',
                target           : globalThis,
                send             : () => ++call === 1
                    ? okReply(projectDeploymentStateForFleet({
                        generatedAt: t1,
                        services   : [
                            row('mc-server',    new Date(t1 - 600_000).toISOString(), 12),
                            row('kb-server',    new Date(t1 - 600_000).toISOString(), 12),
                            row('fleet-server', new Date(t1 - 600_000).toISOString(), 12),
                            row('orchestrator', new Date(t1 - 600_000).toISOString(), 12)
                        ]
                    }, {ageMs: 1_000}))
                    : okReply(projectDeploymentStateForFleet({
                        generatedAt: t2,
                        services   : [
                            row('mc-server',    new Date(tCut).toISOString(),          2),
                            row('kb-server',    new Date(tCut).toISOString(),          2),
                            row('fleet-server', new Date(tCut + 11_000).toISOString(), 2),
                            row('orchestrator', new Date(tOrchestrator).toISOString(), 1)
                        ]
                    }, {ageMs: 1_000}))
            });

            await host.loadDeploymentState();
            expect(provider.data.planeOutageNote).toBeUndefined();

            await host.loadDeploymentState();
            expect(provider.data.planeOutageNote).toEqual({
                reason     : 'mc-server, kb-server, fleet-server, orchestrator restarted',
                recoveredAt: tOrchestrator,
                startedAt  : tCut
            })
        });
    })
});
