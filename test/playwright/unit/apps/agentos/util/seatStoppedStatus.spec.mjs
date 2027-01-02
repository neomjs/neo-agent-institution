import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'SeatStoppedStatusTest'
    }
});

import {test, expect}    from '@playwright/test';
import Neo               from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core         from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import SeatStoppedStatus from '../../../../../../apps/agentos/util/SeatStoppedStatus.mjs';

const fixedNow = Date.parse('2027-01-01T16:00:00.000Z');

test.describe('AgentOS.util.SeatStoppedStatus', () => {
    test('provides one canonical isStopped predicate for FleetAgent records', () => {
        expect(SeatStoppedStatus.isStopped({state: 'off'})).toBe(true);
        expect(SeatStoppedStatus.isStopped({state: 'stopped'})).toBe(true);
        expect(SeatStoppedStatus.isStopped({state: 'ok'})).toBe(false);
        expect(SeatStoppedStatus.isStopped({state: 'idle'})).toBe(false);
        expect(SeatStoppedStatus.isStopped(null)).toBe(false)
    });

    test('shows only real stop or exit times and never falls back to lastActivityAt or old message timestamps', () => {
        const observedStop = SeatStoppedStatus.describe({
            agentId       : 'delta',
            displayName   : 'Delta',
            lastActivityAt: '2027-01-01T08:06:00.000Z',
            state         : 'off'
        }, {
            locale   : 'en-GB',
            now      : fixedNow,
            stoppedAt: '2027-01-01T11:09:00.000Z',
            timeZone : 'UTC'
        });

        expect(observedStop.endedByItself).toBe(false);
        expect(observedStop.badgeLabel).toBe('Stopped');
        expect(observedStop.sinceText).toBe('off since 11:09');
        expect(observedStop.sinceTitle).toBe('2027-01-01T11:09:00.000Z');
        expect(observedStop.reason).toBeNull();
        expect(observedStop.startDisabled).toBe(false);
        expect(observedStop.startError).toBeNull();

        // When only lastActivityAt or an old transcript timestamp exists, no time is fabricated
        const coldStoppedWithOldActivity = SeatStoppedStatus.describe({
            agentId       : 'delta',
            displayName   : 'Delta',
            lastActivityAt: '2027-01-01T08:06:00.000Z',
            state         : 'off'
        }, {
            fallbackSince: '2027-01-01T08:06:00.000Z',
            locale       : 'en-GB',
            now          : fixedNow,
            timeZone     : 'UTC'
        });

        expect(coldStoppedWithOldActivity.sinceText).toBeNull();
        expect(coldStoppedWithOldActivity.sinceTitle).toBeNull();
        expect(coldStoppedWithOldActivity.reason).toBeNull()
    });

    test('detects ended-by-itself seats from real exitReason and real Brain ACP exit controlReason', () => {
        const acpExited = SeatStoppedStatus.describe({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'failed',
                reason: 'the agent closed its output; it ended with code 3'
            },
            displayName  : 'Delta',
            state        : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(acpExited.endedByItself).toBe(true);
        expect(acpExited.badgeLabel).toBe('Ended by itself');
        expect(acpExited.reason).toBe('the agent closed its output; it ended with code 3');
        expect(acpExited.sinceText).toBeNull();
        expect(acpExited.startError).toBeNull();
        expect(acpExited.startDisabled).toBe(false);

        const harnessUpdate = SeatStoppedStatus.describe({
            agentId    : 'delta',
            displayName: 'Delta',
            exitReason : {
                exitedAt   : '2027-01-01T15:10:00.000Z',
                matchedLine: '[stealth-update] Triggering stealth update',
                state      : 'harness-update'
            },
            state      : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(harnessUpdate.endedByItself).toBe(true);
        expect(harnessUpdate.badgeLabel).toBe('Ended by itself');
        expect(harnessUpdate.sinceText).toBe('off since 15:10');
        expect(harnessUpdate.reason).toBe('Harness update');
        expect(harnessUpdate.reasonTitle).toContain('stealth update');

        const legacyExited = SeatStoppedStatus.describe({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'exited',
                reason: 'the harness exited on its own'
            },
            displayName  : 'Delta',
            state        : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(legacyExited.endedByItself).toBe(true);
        expect(legacyExited.badgeLabel).toBe('Ended by itself');
        expect(legacyExited.reason).toBe('the harness exited on its own');
        expect(legacyExited.startError).toBeNull()
    });

    test('reports a failed Start as a start failure with its reason rather than Ended by itself', () => {
        const failedStart = SeatStoppedStatus.describe({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'failed',
                reason: 'the ACP agent failed to start'
            },
            displayName  : 'Delta',
            state        : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(failedStart.endedByItself).toBe(false);
        expect(failedStart.badgeLabel).toBe('Stopped');
        expect(failedStart.reason).toBeNull();
        expect(failedStart.startError).toBe('Start failed: the ACP agent failed to start');
        expect(failedStart.startDisabled).toBe(false);

        const failedInit = SeatStoppedStatus.describe({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'failed',
                reason: 'initialize: the agent closed its output; it ended with code 4'
            },
            displayName  : 'Delta',
            state        : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(failedInit.endedByItself).toBe(false);
        expect(failedInit.badgeLabel).toBe('Stopped');
        expect(failedInit.startError).toBe('Start failed: initialize: the agent closed its output; it ended with code 4');

        // Even when Brain reports an exit string right after a Stop -> Start attempt failed, startFailed keeps it honest
        const failedAfterStopThenStart = SeatStoppedStatus.describe({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'failed',
                reason: 'the agent closed its output; it ended with code 3'
            },
            displayName  : 'Delta',
            state        : 'off'
        }, {locale: 'en-GB', now: fixedNow, startFailed: true, timeZone: 'UTC'});

        expect(failedAfterStopThenStart.endedByItself).toBe(false);
        expect(failedAfterStopThenStart.badgeLabel).toBe('Stopped');
        expect(failedAfterStopThenStart.reason).toBeNull();
        expect(failedAfterStopThenStart.startError).toBe('Start failed: the agent closed its output; it ended with code 3')
    });

    test('formats operator-benched seats without shifting date-only participationSince', () => {
        const benched = SeatStoppedStatus.describe({
            agentId            : 'delta',
            displayName        : 'Delta',
            launchRefusal      : 'Seat is benched by the operator',
            participationReason: 'Rotating credentials',
            participationSince : '2027-01-01',
            participationStatus: 'operator_benched',
            state              : 'off'
        }, {locale: 'en-US', now: fixedNow, timeZone: 'America/Los_Angeles'});

        expect(benched.endedByItself).toBe(false);
        expect(benched.badgeLabel).toBe('Stopped');
        expect(benched.sinceText).toBe('benched since 2027-01-01');
        expect(benched.sinceTitle).toBe('2027-01-01');
        expect(benched.reason).toBe('Benched: Rotating credentials');
        expect(benched.startDisabled).toBe(true);
        expect(benched.startError).toBe('Seat is benched by the operator')
    });

    test('separates pending/rejected Start feedback and unwired runtime gating', () => {
        const starting = SeatStoppedStatus.describe({
            agentId      : 'delta',
            pendingAction: 'start',
            state        : 'off'
        });

        expect(starting.starting).toBe(true);
        expect(starting.startDisabled).toBe(true);
        expect(starting.startError).toBeNull();

        const rejected = SeatStoppedStatus.describe({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'rejected',
                reason: 'no GitHub PAT stored'
            },
            state        : 'off'
        });

        expect(rejected.endedByItself).toBe(false);
        expect(rejected.startDisabled).toBe(false);
        expect(rejected.startError).toBe('no GitHub PAT stored');

        const unwired = SeatStoppedStatus.describe({
            agentId: 'delta',
            sources: {
                runtime: {confidence: 'none', reason: 'daemon offline', source: 'fleet:runtimeStatus', state: 'missing'}
            },
            state  : 'off'
        });

        expect(unwired.startDisabled).toBe(true);
        expect(unwired.startTitle).toBe('daemon offline')
    });

    test('builds honest empty-card copy for deliberate stops, failed starts, and ended-by-itself seats', () => {
        const deliberate = SeatStoppedStatus.buildEmptyCardCopy({
            agentId    : 'delta',
            displayName: 'Delta',
            state      : 'off'
        });

        expect(deliberate.badge).toBe('Seat stopped');
        expect(deliberate.headline).toBe('Delta is stopped');
        expect(deliberate.nextStep.toLowerCase()).toContain('start delta');

        const failedStart = SeatStoppedStatus.buildEmptyCardCopy({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'failed',
                reason: 'the ACP agent failed to start'
            },
            displayName  : 'Delta',
            state        : 'off'
        });

        expect(failedStart.badge).toBe('Seat stopped');
        expect(failedStart.headline).toBe('Delta is stopped');
        expect(failedStart.detail).toContain('Start failed: the ACP agent failed to start');

        const unexpected = SeatStoppedStatus.buildEmptyCardCopy({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'failed',
                reason: 'the agent closed its output; it ended with code 3'
            },
            displayName  : 'Delta',
            state        : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(unexpected.badge).toBe('Ended by itself');
        expect(unexpected.headline).toBe('Delta ended by itself');
        expect(unexpected.detail).toContain('the agent closed its output; it ended with code 3')
    })
});
