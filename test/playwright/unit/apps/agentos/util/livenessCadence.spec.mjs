import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'LivenessCadenceTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

import LivenessCadence             from '../../../../../../apps/agentos/util/LivenessCadence.mjs';
import {ROSTER_CROSSING_WINDOW_MS} from '../../../../../../harness/adapterWitness.mjs';

/**
 * @summary The cadence's contract: every read comes due on its own interval, a due read is
 * rescheduled whether or not it launches, and it launches unless its unsettled wires fill the cap.
 */
test.describe('AgentOS.util.LivenessCadence', () => {
    const
        intervals = LivenessCadence.DEFAULT_INTERVALS,
        idle      = () => 0;

    test('a fresh schedule puts every read one interval out: the mount reads have just run', () => {
        const dueAt = LivenessCadence.create(1000, intervals);

        expect(Object.keys(dueAt)).toEqual(Object.keys(LivenessCadence.READS));
        Object.keys(dueAt).forEach(key => expect(dueAt[key]).toBe(1000 + intervals[key]))
    });

    test('a read launches only once it is due, and then comes due one interval later', () => {
        let dueAt = LivenessCadence.create(0, intervals);

        const early = LivenessCadence.plan(dueAt, {cap: 2, inFlight: idle, intervals, now: 59999});

        expect(early.launch).toEqual([]);
        expect(early.dueAt).toEqual(dueAt);

        const minute = LivenessCadence.plan(dueAt, {cap: 2, inFlight: idle, intervals, now: 60000});

        expect(minute.launch).toEqual(['activity', 'roster', 'openWork', 'operatorInbox', 'recentTurns']);
        expect(minute.dueAt.roster).toBe(120000);
        expect(minute.dueAt.tasks, 'a read not yet due keeps its turn').toBe(120000);

        dueAt = minute.dueAt;

        expect(LivenessCadence.plan(dueAt, {cap: 2, inFlight: idle, intervals, now: 120000}).launch)
            .toEqual(['activity', 'roster', 'brainHealth', 'tasks', 'deploymentState', 'openWork', 'operatorInbox', 'recentTurns', 'goldenPath', 'externalPeers'])
    });

    test('a due read whose wires fill the cap does not launch, and still waits a whole interval', () => {
        const {launch, dueAt: next} = LivenessCadence.plan(LivenessCadence.create(0, intervals), {
            cap     : 2,
            inFlight: key => key === 'roster' ? 2 : 0,
            intervals,
            now     : 60000
        });

        expect(launch).toEqual(['activity', 'openWork', 'operatorInbox', 'recentTurns']);
        expect(next.roster).toBe(120000)
    });

    test('a hung wire below the cap does not suppress the probe that would notice recovery', () => {
        const {launch} = LivenessCadence.plan(LivenessCadence.create(0, intervals), {
            cap     : 2,
            inFlight: key => key === 'roster' ? 1 : 0,
            intervals,
            now     : 60000
        });

        expect(launch).toContain('roster')
    });

    test('one inbox wire fills its own cap while a sibling may probe below the shared cap of two', () => {
        const {launch, dueAt} = LivenessCadence.plan(LivenessCadence.create(0, intervals), {
            cap     : 2,
            inFlight: key => ['operatorInbox', 'roster'].includes(key) ? 1 : 0,
            intervals,
            now     : 60000
        });

        expect(launch).not.toContain('operatorInbox');
        expect(launch).toContain('roster');
        expect(dueAt.operatorInbox).toBe(120000);

        const recovered = LivenessCadence.plan(dueAt, {cap: 2, inFlight: idle, intervals, now: 120000});

        expect(recovered.launch).toContain('operatorInbox')
    });

    test('ten minutes of default passes with no current route launch 50 Memory Core reads plus 10 open-work reads, 10 recent-turns passes that ask nothing without a seat shown, and 5 external-peer passes that read the plane once per declared peer', () => {
        let dueAt    = LivenessCadence.create(0, intervals),
            launched = Object.fromEntries(Object.keys(LivenessCadence.READS).map(key => [key, 0]));

        for (let now = 15000; now <= 600000; now += 15000) {
            const pass = LivenessCadence.plan(dueAt, {cap: 2, inFlight: idle, intervals, now});

            pass.launch.forEach(key => launched[key]++);
            dueAt     = pass.dueAt
        }

        // the Golden Path's five are its retries while no route is current; a current route moves its read to the route's expiry
        expect(launched).toEqual({
            activity: 10, roster: 10, brainHealth: 5, tasks: 5, deploymentState: 5, openWork: 10, operatorInbox: 10, recentTurns: 10, goldenPath: 5, externalPeers: 5
        });
        expect(Object.values(launched).reduce((sum, count) => sum + count, 0) - launched.openWork - launched.recentTurns - launched.externalPeers).toBe(50)
    });

    test('reschedule sets one read\'s due time later or earlier; the Golden Path read holds one wire at most', () => {
        const
            dueAt = LivenessCadence.create(0, intervals),
            later = LivenessCadence.reschedule(dueAt, 'goldenPath', 3600000);

        expect(later).toEqual({...dueAt, goldenPath: 3600000});
        expect(later).not.toBe(dueAt);
        expect(LivenessCadence.reschedule(later, 'goldenPath', 5000).goldenPath, 'unlike expedite, it moves both ways').toBe(5000);

        const capped = LivenessCadence.plan(LivenessCadence.create(0, intervals), {
            cap: 2, inFlight: key => key === 'goldenPath' ? 1 : 0, intervals, now: 120000
        });

        expect(capped.launch).not.toContain('goldenPath');
        expect(capped.launch).toContain('tasks')
    });

    test('the next roster read lands inside the window the packaged smoke waits after a popup closes', () => {
        // A roster read comes due one interval after the last and launches on the first pass after
        // that: a popup that closes just after a launch sees the next one at most interval + pass later.
        expect(intervals.roster + LivenessCadence.DEFAULT_PASS).toBeLessThanOrEqual(ROSTER_CROSSING_WINDOW_MS)
    });

    test('expedite brings one read forward and never postpones it; a booting start gate puts the roster on every pass', () => {
        const
            pass    = LivenessCadence.DEFAULT_PASS,
            booting = {state: 'booting', reason: 'the Fleet is verifying its runtime: Start opens when it finishes'},
            dueAt   = LivenessCadence.create(0, intervals),
            early   = LivenessCadence.expedite(dueAt, 'roster', 4000);

        expect(early).toEqual({...dueAt, roster: 4000});
        expect(early).not.toBe(dueAt);
        expect(LivenessCadence.expedite(early, 'roster', 90000).roster).toBe(4000);

        expect(LivenessCadence.intervalsFor(intervals, {pass, startGate: booting})).toEqual({...intervals, roster: pass});
        expect(LivenessCadence.intervalsFor(intervals, {pass, startGate: {state: 'refused', reason: 'x'}})).toBe(intervals);
        expect(LivenessCadence.intervalsFor(intervals, {pass, startGate: null})).toBe(intervals);

        // the gate answered at 4 s: the pass at 15 s re-reads the roster, and the next read is a pass out
        const first = LivenessCadence.plan(early, {
            cap: 2, inFlight: idle, intervals: LivenessCadence.intervalsFor(intervals, {pass, startGate: booting}), now: pass
        });

        expect(first.launch).toContain('roster');
        expect(first.dueAt.roster).toBe(2 * pass)
    });

    test('push-live widens only production push-invalidated reads while retaining configured cadence for pull-only reads, and disconnect clamps back immediately', () => {
        const
            pass    = LivenessCadence.DEFAULT_PASS,
            booting = {state: 'booting', reason: 'verifying runtime'},
            widened = LivenessCadence.intervalsFor(intervals, {pass, pushLive: true, startGate: null});

        // Push-invalidated AC-3 surfaces widen to the 5-minute reconciliation sweep
        expect(widened.openWork).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(widened.roster).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(widened.activity).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(widened.recentTurns).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(widened.operatorInbox).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(widened.brainHealth).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(widened.deploymentState).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);

        // Pull-only reads without a production Brain topic keep their configured polling intervals
        expect(widened.tasks).toBe(intervals.tasks);
        expect(widened.goldenPath).toBe(intervals.goldenPath);

        const bootingWidened = LivenessCadence.intervalsFor(intervals, {pass, pushLive: true, startGate: booting});

        expect(bootingWidened.roster).toBe(pass);
        expect(bootingWidened.openWork).toBe(LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(bootingWidened.tasks).toBe(intervals.tasks);

        // connecting widens future non-due push reads only; pull-only reads stay on configured cadence;
        // disconnecting clamps widened reads back to standard intervals immediately
        const
            initial      = LivenessCadence.create(0, intervals),
            afterConnect = LivenessCadence.retargetSchedule(initial, {intervals: widened, now: 10000, widen: true}),
            afterDrop    = LivenessCadence.retargetSchedule(afterConnect, {intervals, now: 20000, widen: false});

        expect(afterConnect.openWork).toBe(10000 + LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(afterConnect.tasks).toBe(10000 + intervals.tasks);
        expect(afterConnect.goldenPath).toBe(10000 + intervals.goldenPath);
        expect(afterDrop.openWork).toBe(20000 + intervals.openWork);
        expect(afterDrop.brainHealth).toBe(20000 + intervals.brainHealth);

        // Topic mapping matches Brain's 5 production-emitted topics exactly (open-work transitions
        // and cold-start coverage recovery also feed fleetActivity's pr-lane slot)
        expect(LivenessCadence.readsForTopic('open-work')).toEqual(['openWork', 'activity']);
        expect(LivenessCadence.readsForTopic('questions')).toEqual(['operatorInbox', 'openWork']);
        expect(LivenessCadence.readsForTopic('roster')).toEqual(['roster']);
        expect(LivenessCadence.readsForTopic('activity')).toEqual(['activity', 'recentTurns']);
        expect(LivenessCadence.readsForTopic('health')).toEqual(['brainHealth', 'deploymentState']);
        expect(LivenessCadence.readsForTopic('recent-turns')).toEqual([]);
        expect(LivenessCadence.readsForTopic('deployment')).toEqual([]);
        expect(LivenessCadence.readsForTopic('unknown-topic')).toEqual([])
    });

    test('when the start gate leaves booting, every read comes due within one pass — including under push-live safety sweep (#919)', () => {
        const
            pass    = LivenessCadence.DEFAULT_PASS,
            booting = {state: 'booting', reason: 'the Fleet is verifying its runtime: Start opens when it finishes'},
            widened = LivenessCadence.intervalsFor(intervals, {pass, pushLive: true, startGate: null}),
            initial = LivenessCadence.retargetSchedule(LivenessCadence.create(0, intervals), {
                intervals: widened,
                now      : 1000,
                widen    : true
            });

        // While booting, only roster is brought forward; activity stays widened at 5 min
        const duringBoot = LivenessCadence.reconcileStartGate(initial, {previous: null, current: booting, at: 4000});

        expect(duringBoot.roster).toBe(4000);
        expect(duringBoot.activity).toBe(1000 + LivenessCadence.PUSH_LIVE_SWEEP_MS);
        expect(duringBoot.tasks).toBe(1000 + intervals.tasks);

        // Once the start gate leaves booting, every read comes due at or before the transition instant
        // without postponing any read that was already due earlier
        const withEarlierTask = {...duringBoot, tasks: 2000};
        const afterBoot       = LivenessCadence.reconcileStartGate(withEarlierTask, {previous: booting, current: null, at: 16000});

        expect(afterBoot).not.toBe(withEarlierTask);
        expect(afterBoot.tasks, 'expediteAll never postpones an already-earlier due time').toBe(2000);
        Object.keys(LivenessCadence.READS).forEach(key => {
            expect(afterBoot[key], `${key} must be due by the boot-exit transition`).toBeLessThanOrEqual(16000)
        });

        // The very next cadence pass launches every read even while push-live widening is active
        const nextPass = LivenessCadence.plan(afterBoot, {
            cap      : 2,
            inFlight : idle,
            intervals: widened,
            now      : 2 * pass
        });

        expect(nextPass.launch).toEqual(Object.keys(LivenessCadence.READS));

        // Steady-state open -> open leaves the schedule untouched (no extra reads)
        const steady = LivenessCadence.reconcileStartGate(nextPass.dueAt, {previous: null, current: null, at: 45000});

        expect(steady).toBe(nextPass.dueAt)
    })
});
