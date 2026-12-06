import {setup} from '../../../../../../setup.mjs';

const appName = 'FleetCockpitViewerWakeTest';

setup({
    neoConfig: {
        unitTestMode: true
    },
    appConfig: {
        name             : appName,
        isMounted        : () => true,
        vnodeInitialising: false
    }
});

import {test, expect}  from '@playwright/test';
import Neo             from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core       from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import ViewerWakeFeed  from '../../../../../../../../apps/agentos/store/ViewerWakeFeed.mjs';
import LivenessCadence from '../../../../../../../../apps/agentos/util/LivenessCadence.mjs';
import WakeRoutePane   from '../../../../../../../../apps/agentos/view/fleet/wake/Container.mjs';

/**
 * The viewer-wake wiring: `ensureViewerWakeStream` keeps the per-viewer wake stream bound to the
 * CURRENT bridge capability, and every observation lands in the provider VERBATIM for the Wake
 * routes diagnostics line (`WakeRoutePane.describeViewerWake`). The unit here is the composition
 * root's routing decision — capability honesty (no capability → the not-wired stamp, never a
 * fabricated stream), custody-heal rebuild (a REPLACED bridge object retires the consumer built
 * from the old closure), and the observation path (wake frame → bounded feed + stamp). The
 * consumer itself is pinned by `fleetWakeStreamConsumer.spec.mjs`; here it is a spy.
 */
test.describe('FleetCockpit — viewer wake stream wiring (#17130 leg 2)', () => {
    let CockpitStateProvider, ComponentContainer, FleetCockpitController;

    // scope the mock to the `fleet` subkey ONLY — `globalThis.AgentOS` is the app's Neo namespace
    // root; replacing it wipes class registrations for later spec files (cross-file bleed).
    const clearBridge = () => { delete globalThis.AgentOS?.fleet };

    const setBridge = bridge => { (globalThis.AgentOS ??= {}).fleet = {registryBridge: bridge} };

    /** A capability-side consumer spy: records lifecycle + captures the observational options. */
    const makeConsumerFactory = () => {
        const factory = {
            created: [],
            openWakeStream(opts) {
                const consumer = {
                    opts,
                    connected       : true,
                    consecutiveDrops: 0,
                    started         : 0,
                    stopped         : 0,
                    liveness        : {alive: true, reason: 'composed wake stream connected · armed for this viewer'},
                    lastCatchUp     : null,
                    lastState       : {armedForViewer: true, subscriptionId: 'sub-1'},
                    start() { this.started++ },
                    stop()  { this.stopped++ },
                    resolveDeliveryLiveness() { return this.liveness },
                    describe() {
                        return {
                            connected       : this.connected,
                            consecutiveDrops: this.consecutiveDrops,
                            lastCatchUp     : this.lastCatchUp,
                            lastState       : this.lastState
                        }
                    }
                };

                factory.created.push(consumer);
                return consumer
            }
        };

        return factory
    };

    /** A controller host carrying exactly the fields + component seams the wiring touches. */
    const makeCockpit = () => {
        const
            feed = Neo.create(ViewerWakeFeed, {}),
            data = {};

        const provider = {
            setDataCalls: [],
            setData(key, value) {
                this.setDataCalls.push({key, value});
                data[key] = value
            },
            getData : key => data[key],
            getStore: name => name === 'viewerWakeFeed' ? feed : null
        };

        const cockpit = Object.assign(Object.create(FleetCockpitController.prototype), {
            component         : {getStateProvider: () => provider, wakePollDigest: null},
            feed,
            isDestroyed       : false,
            provider,
            viewerWakeBridge  : null,
            viewerWakeConsumer: null
        });

        return cockpit
    };

    const renderLine = cockpit => WakeRoutePane.describeViewerWake(cockpit.provider.getData('viewerWake'));

    test.beforeAll(async () => {
        [
            CockpitStateProvider,
            ComponentContainer,
            FleetCockpitController,
        ] = await Promise.all([
            import('../../../../../../../../apps/agentos/view/fleet/cockpit/StateProvider.mjs').then(module => module.default),
            import('../../../../../../../../node_modules/neo.mjs/src/container/Base.mjs').then(module => module.default),
            import('../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs').then(module => module.default)
        ])
    });

    test.afterEach(() => clearBridge());

    test('StateProvider defaults viewerWake.armed to null so pre-stamp diagnostics read off, never not armed', () => {
        const initial = CockpitStateProvider.config.data.viewerWake;

        expect(initial.armed).toBe(null);
        expect('everAlive' in initial).toBe(false);
        expect(Object.hasOwn(CockpitStateProvider.config.data, 'viewerWakeTelltale')).toBe(false);
        expect(Object.hasOwn(CockpitStateProvider.config.formulas, 'viewerWakeTelltale')).toBe(false);
        expect(WakeRoutePane.describeViewerWake(initial)).toMatchObject({
            hidden: false,
            state : 'off',
            text  : 'viewer push: off — wake stream not started'
        })
    });

    test('no bridge at all → the honest not-wired stamp, no consumer, no fabricated stream', () => {
        clearBridge();

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();

        expect(cockpit.viewerWakeConsumer).toBe(null);

        const stamped = cockpit.provider.getData('viewerWake');

        expect(stamped.armed).toBe(false);
        expect(stamped.stream.alive).toBe('unknown');
        expect(stamped.stream.reason).toContain('wake push not wired');
        expect(stamped.catchUp).toEqual({state: null, at: null, pending: null});

        const line = renderLine(cockpit);
        expect(line.hidden).toBe(false);
        expect(line.state).toBe('not armed');
        expect(line.text).toContain('viewer push: not armed — wake push not wired');
        expect(line.title).toContain('wake push not wired');

        cockpit.feed.destroy()
    });

    test('a bridge WITHOUT the capability (packaged shell) → armed: false from missing capability', () => {
        setBridge({fleetRoster: async () => ({})});

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();

        expect(cockpit.viewerWakeConsumer).toBe(null);
        expect(cockpit.provider.getData('viewerWake').armed).toBe(false);
        expect(cockpit.provider.getData('viewerWake').stream.reason).toContain('no direct-browser wake capability');
        expect(renderLine(cockpit).state).toBe('not armed');

        cockpit.feed.destroy()
    });

    test('capability present → opened ONCE, started, and the consumer liveness passes through verbatim', () => {
        const factory = makeConsumerFactory();

        setBridge(factory);

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();
        cockpit.ensureViewerWakeStream(); // the liveness tick re-entry: same bridge, no rebuild

        expect(factory.created).toHaveLength(1);
        expect(factory.created[0].started).toBe(1);
        expect(typeof factory.created[0].opts.onWake).toBe('function');
        expect(factory.created[0].opts.pollDigest, 'no injected seam → the option must stay absent').toBe(undefined);

        const stamped = cockpit.provider.getData('viewerWake');

        expect(stamped.armed).toBe(true);
        expect(stamped.stream.alive).toBe(true);
        expect(stamped.stream.reason).toBe('composed wake stream connected · armed for this viewer');

        const line = renderLine(cockpit);
        expect(line.hidden).toBe(false);
        expect(line.state).toBe('live');
        expect(line.text).toBe('viewer push: live — composed wake stream connected · armed for this viewer');

        cockpit.feed.destroy()
    });

    test('a wake frame lands in the bounded feed newest-first; an envelope-less frame stamps but never fabricates a row', () => {
        const factory = makeConsumerFactory();

        setBridge(factory);

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();

        const onWake = factory.created[0].opts.onWake;

        onWake({subscriptionId: 'sub-9', envelope: {eventId: '01H-1', eventType: 'wake/digest', logId: 5, emittedAt: '2026-08-16T19:00:00.000Z'}, receivedAt: 111});
        onWake({subscriptionId: 'sub-9', envelope: {eventId: '01H-2', eventType: 'wake/digest', logId: 6, emittedAt: '2026-08-16T19:00:01.000Z'}, receivedAt: 222});
        onWake({subscriptionId: 'sub-9', envelope: null, receivedAt: 333});

        expect(cockpit.feed.getCount()).toBe(2);
        expect(cockpit.feed.items.map(record => record.eventId)).toEqual(['01H-2', '01H-1']);
        expect(cockpit.feed.getAt(0).kind).toBe('wake/digest');
        expect(renderLine(cockpit).title).toContain('last signals: wake/digest | wake/digest');

        cockpit.feed.destroy()
    });

    test('custody heal: a REPLACED bridge object retires the old consumer and opens through the new closure', () => {
        const
            factoryA = makeConsumerFactory(),
            factoryB = makeConsumerFactory();

        setBridge(factoryA);

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();
        expect(factoryA.created[0].started).toBe(1);

        setBridge(factoryB);
        cockpit.ensureViewerWakeStream();

        expect(factoryA.created[0].stopped, 'the consumer must never outlive the closure custody it rode').toBe(1);
        expect(factoryB.created).toHaveLength(1);
        expect(factoryB.created[0].started).toBe(1);
        expect(cockpit.viewerWakeBridge).toBe(globalThis.AgentOS.fleet.registryBridge);

        cockpit.feed.destroy()
    });

    test('a capability that VANISHES (bridge downgrade) stops the consumer and stamps absence', () => {
        const factory = makeConsumerFactory();

        setBridge(factory);

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();
        expect(factory.created).toHaveLength(1);

        setBridge({fleetRoster: async () => ({})});
        cockpit.ensureViewerWakeStream();

        expect(factory.created[0].stopped).toBe(1);
        expect(cockpit.viewerWakeConsumer).toBe(null);
        expect(cockpit.provider.getData('viewerWake').armed).toBe(false);
        expect(cockpit.provider.getData('viewerWake').stream.reason).toContain('wake push not wired');

        cockpit.feed.destroy()
    });

    test('the real controller keeps its stream across a liveness stop and releases it on component destroy', () => {
        const factory = makeConsumerFactory();

        setBridge(factory);

        const component = Neo.create(ComponentContainer, {
            appName,
            controller: FleetCockpitController,
            livenessCadence: LivenessCadence.DEFAULT_INTERVALS,
            livenessPollInterval: LivenessCadence.DEFAULT_PASS,
            stateProvider: {
                module: CockpitStateProvider,
                stores: {
                    viewerWakeFeed: {module: ViewerWakeFeed}
                }
            }
        });

        try {
            const controller = component.getController();

            // This witness owns polling/stream lifetime; read admission has its own coverage.
            controller.loadBrainHealth = () => {};
            controller.loadDeploymentState = () => {};

            controller.startLiveness();
            controller.ensureViewerWakeStream();
            const consumer = factory.created[0];

            expect(factory.created).toHaveLength(1);
            expect(consumer.started).toBe(1);
            expect(controller.livenessTimerId).not.toBeNull();

            controller.stopLiveness();

            expect(controller.livenessTimerId).toBe(null);
            expect(consumer.stopped, 'stopping the liveness cadence must leave the view-owned stream running').toBe(0);

            component.destroy();

            expect(consumer.stopped, 'destroying the final component controller must release its consumer').toBe(1);
            expect(controller.isDestroyed).toBe(true)
        } finally {
            component.destroy()
        }
    });

    test('an injected wakePollDigest seam projects through as the pollDigest option', () => {
        const
            factory = makeConsumerFactory(),
            seam    = async () => ({counts: {pending: 0}});

        setBridge(factory);

        const cockpit = makeCockpit();

        cockpit.component.wakePollDigest = seam;
        cockpit.ensureViewerWakeStream();

        expect(factory.created[0].opts.pollDigest).toBe(seam);

        cockpit.feed.destroy()
    });

    test("the consumer's lastCatchUp observation stamps into the provider verbatim", () => {
        const factory = makeConsumerFactory();

        setBridge(factory);

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();

        factory.created[0].lastCatchUp = {state: 'fresh', at: 5000, pending: 3};
        cockpit.stampViewerWake();

        expect(cockpit.provider.getData('viewerWake').catchUp).toEqual({state: 'fresh', at: 5000, pending: 3});
        expect(renderLine(cockpit).title).toContain('catch-up: fresh (3 pending drained)');

        cockpit.feed.destroy()
    });

    test('before handshake armed is null (off); an unarmed handshake stamps armed: false on the liveness pass with no poll timer', () => {
        const stateConsumer = {
            connected       : false,
            consecutiveDrops: 0,
            lastCatchUp     : null,
            lastState       : null,
            liveness        : {alive: 'unknown', reason: 'wake stream disconnected — poll remains the truth lane'},
            start() {},
            stop() {},
            resolveDeliveryLiveness() { return this.liveness },
            describe() {
                return {
                    connected       : this.connected,
                    consecutiveDrops: this.consecutiveDrops,
                    lastCatchUp     : this.lastCatchUp,
                    lastState       : this.lastState
                }
            }
        };

        setBridge({openWakeStream: () => stateConsumer});

        const cockpit = makeCockpit();

        cockpit.ensureViewerWakeStream();

        expect(cockpit.provider.getData('viewerWake').armed).toBe(null);
        expect(renderLine(cockpit)).toMatchObject({
            state: 'off',
            text : 'viewer push: off — wake stream disconnected — poll remains the truth lane'
        });

        stateConsumer.connected = true;
        stateConsumer.lastState = {armedForViewer: false, reason: 'missing class-3 mint'};
        stateConsumer.liveness  = {
            alive : true,
            reason: 'composed wake stream connected · not armed for this viewer (missing class-3 mint)'
        };

        cockpit.ensureViewerWakeStream();

        const stamped = cockpit.provider.getData('viewerWake');

        expect(stamped.armed).toBe(false);
        expect(stamped.stream.reason).toContain('not armed for this viewer (missing class-3 mint)');
        expect(renderLine(cockpit)).toMatchObject({
            state: 'not armed',
            text : 'viewer push: not armed — composed wake stream connected · not armed for this viewer (missing class-3 mint)'
        });

        cockpit.feed.destroy()
    });

    test('an armed stream dropping transport transitions Wake routes from live to off without inferring arming from alive', () => {
        const factory = makeConsumerFactory();

        setBridge(factory);

        const cockpit  = makeCockpit(),
              consumer = (() => { cockpit.ensureViewerWakeStream(); return factory.created[0] })();

        expect(renderLine(cockpit).state).toBe('live');

        consumer.connected        = false;
        consumer.consecutiveDrops = 1;
        consumer.liveness         = {alive: 'unknown', reason: 'wake stream disconnected — poll remains the truth lane'};
        cockpit.ensureViewerWakeStream();

        expect(cockpit.provider.getData('viewerWake').armed).toBe(true);
        expect(renderLine(cockpit)).toMatchObject({
            state: 'off',
            text : 'viewer push: off — wake stream disconnected — poll remains the truth lane'
        });

        cockpit.feed.destroy()
    });

    test('push topics coalesce bursts into targeted surface reads, defer while hidden and flush on unhide, and restore polling on disconnect', async () => {
        const
            factory = makeConsumerFactory(),
            called  = [];

        setBridge(factory);

        const cockpit = Object.assign(makeCockpit(), {
            component: {
                getStateProvider    : () => makeCockpit().provider,
                livenessCadence     : LivenessCadence.DEFAULT_INTERVALS,
                livenessPollInterval: LivenessCadence.DEFAULT_PASS,
                maxReadsInFlight    : 2,
                wakePollDigest      : null
            },
            livenessHidden      : false,
            livenessSchedule    : LivenessCadence.create(Date.now(), LivenessCadence.DEFAULT_INTERVALS),
            pushDebounceMs      : 20,
            pushDirtyReads      : new Set(),
            pushFlushTimer      : null,
            pushStreamLive      : false,
            loadOpenWork        : () => called.push('openWork'),
            loadRoster          : () => called.push('roster'),
            loadPlaneAdmission  : () => called.push('planeAdmission'),
            loadActivity        : () => called.push('activity'),
            refreshOperatorInbox: () => called.push('operatorInbox'),
            loadBrainHealth     : () => called.push('brainHealth'),
            loadDeploymentState : () => called.push('deploymentState'),
            loadRecentTurns     : () => called.push('recentTurns')
        });

        cockpit.ensureViewerWakeStream();

        const {onStateChange, onTopic} = factory.created[0].opts;

        // 1. connecting widens schedule and performs one catch-up pass
        onStateChange({alive: true, connected: true, reason: 'live'});
        expect(cockpit.pushStreamLive).toBe(true);
        expect(cockpit.livenessSchedule.openWork).toBeGreaterThanOrEqual(Date.now() + LivenessCadence.PUSH_LIVE_SWEEP_MS - 1000);

        await expect.poll(() => called.length).toBeGreaterThan(0);
        called.length = 0;

        // 2. burst of topics coalesces into targeted surface refreshes (open-work also refreshes
        // activity because fleetActivity's pr-lane slot reads openWork.producer.getState(), #919)
        onTopic({topic: 'open-work', revision: 1});
        onTopic({topic: 'open-work', revision: 2});
        onTopic({topic: 'roster', revision: 3});

        await expect.poll(() => called.length).toBe(4);
        expect(called).toEqual(['openWork', 'activity', 'roster', 'planeAdmission']);
        called.length = 0;

        // 3. hidden window suppresses all push HTTP reads and flushes buffered dirty topics once on unhide
        cockpit.livenessHidden = true;
        cockpit.onPushVisibilityChange(true);
        onTopic({topic: 'questions', revision: 4});
        onTopic({topic: 'activity', revision: 5});

        await new Promise(resolve => setTimeout(resolve, 60));
        expect(called, 'zero reads while window is hidden').toEqual([]);
        expect([...cockpit.pushDirtyReads].sort()).toEqual(['activity', 'openWork', 'operatorInbox', 'recentTurns']);

        cockpit.livenessHidden = false;
        cockpit.onPushVisibilityChange(false);
        expect(called).toEqual(['operatorInbox', 'openWork', 'activity', 'recentTurns']);
        expect(cockpit.pushDirtyReads.size).toBe(0);

        // 4. stream disconnect restores default polling schedule immediately
        const beforeDisconnect = Date.now();

        onStateChange({alive: 'unknown', connected: false, reason: 'disconnected'});
        expect(cockpit.pushStreamLive).toBe(false);
        expect(cockpit.livenessSchedule.openWork).toBeLessThanOrEqual(beforeDisconnect + LivenessCadence.DEFAULT_INTERVALS.openWork + 500);

        cockpit.clearPushFlushTimer();
        cockpit.feed.destroy()
    });

    test('retains a trailing refresh when a capped read is still in flight through a second debounce and maps production topics to AC-3 surfaces', async () => {
        const
            factory     = makeConsumerFactory(),
            inboxReads  = [],
            otherReads  = [];

        let
            resolveFirstInbox,
            inboxCalls = 0;

        setBridge(factory);

        const cockpit = Object.assign(makeCockpit(), {
            component: {
                getStateProvider    : () => makeCockpit().provider,
                livenessCadence     : LivenessCadence.DEFAULT_INTERVALS,
                livenessPollInterval: LivenessCadence.DEFAULT_PASS,
                maxReadsInFlight    : 2,
                wakePollDigest      : null
            },
            livenessHidden          : false,
            livenessSchedule        : LivenessCadence.create(Date.now(), LivenessCadence.DEFAULT_INTERVALS),
            operatorInbox           : {readInFlight: 0},
            pushDebounceMs          : 20,
            pushDirtyReads          : new Set(),
            pushFlushTimer          : null,
            pushStreamLive          : true,
            loadOpenWork            : () => otherReads.push('openWork'),
            loadActivity            : () => otherReads.push('activity'),
            loadRecentTurns         : () => otherReads.push('recentTurns'),
            loadBrainHealth         : () => otherReads.push('brainHealth'),
            loadDeploymentState     : () => otherReads.push('deploymentState'),
            async refreshOperatorInbox() {
                const call = ++inboxCalls;

                inboxReads.push(`start-${call}`);
                this.operatorInbox.readInFlight++;

                try {
                    if (call === 1) {
                        await new Promise(resolve => { resolveFirstInbox = resolve })
                    }
                } finally {
                    this.operatorInbox.readInFlight--;
                    inboxReads.push(`end-${call}`)
                }
            }
        });

        cockpit.ensureViewerWakeStream();

        const {onTopic} = factory.created[0].opts;

        // First questions revision launches the initial read (held open at cap = 1)
        onTopic({topic: 'questions', revision: 1});
        await expect.poll(() => inboxReads).toEqual(['start-1']);
        expect(cockpit.operatorInboxReadInFlight).toBe(1);

        // Second questions revision arrives and its debounce elapses while the initial read is still in flight
        onTopic({topic: 'questions', revision: 2});
        await new Promise(resolve => setTimeout(resolve, 60));

        expect(inboxCalls, 'cap prevents overlapping inbox read while initial read is open').toBe(1);
        expect(cockpit.pushDirtyReads.has('operatorInbox'), 'dirty key retained until a trailing read can start').toBe(true);

        // Settling the initial read automatically launches the trailing read and drains the dirty set
        resolveFirstInbox();
        await expect.poll(() => inboxReads).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
        expect(cockpit.pushDirtyReads.has('operatorInbox')).toBe(false);

        // Production-emitted activity and health topics refresh recentTurns and deploymentState
        otherReads.length = 0;
        onTopic({topic: 'activity', revision: 3});
        onTopic({topic: 'health', revision: 4});

        await expect.poll(() => otherReads.length).toBe(4);
        expect(otherReads).toEqual(['activity', 'recentTurns', 'brainHealth', 'deploymentState']);

        cockpit.clearPushFlushTimer();
        cockpit.feed.destroy()
    })
});
