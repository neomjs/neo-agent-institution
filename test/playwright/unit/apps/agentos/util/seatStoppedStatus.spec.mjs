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
    test('classifies deliberate stop with honest timestamp fallback and omits unknown times', () => {
        const withActivity = SeatStoppedStatus.describe({
            agentId       : 'delta',
            displayName   : 'Delta',
            lastActivityAt: '2027-01-01T14:22:00.000Z',
            state         : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(withActivity.endedByItself).toBe(false);
        expect(withActivity.badgeLabel).toBe('Stopped');
        expect(withActivity.sinceText).toBe('since 14:22');
        expect(withActivity.sinceTitle).toBe('2027-01-01T14:22:00.000Z');
        expect(withActivity.reason).toBeNull();
        expect(withActivity.startDisabled).toBe(false);
        expect(withActivity.startError).toBeNull();

        const fromTranscriptFallback = SeatStoppedStatus.describe({
            agentId    : 'delta',
            displayName: 'Delta',
            state      : 'off'
        }, {
            fallbackSince: '2027-01-01T13:15:00.000Z',
            locale       : 'en-GB',
            now          : fixedNow,
            timeZone     : 'UTC'
        });

        expect(fromTranscriptFallback.sinceText).toBe('since 13:15');
        expect(fromTranscriptFallback.sinceTitle).toBe('2027-01-01T13:15:00.000Z');

        const unknownTime = SeatStoppedStatus.describe({
            agentId    : 'delta',
            displayName: 'Delta',
            state      : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(unknownTime.sinceText).toBeNull();
        expect(unknownTime.sinceTitle).toBeNull();
        expect(unknownTime.reason).toBeNull()
    });

    test('detects ended-by-itself seats from exitReason and ACP failed/exited row controlReason', () => {
        const exitedWithReason = SeatStoppedStatus.describe({
            agentId    : 'delta',
            displayName: 'Delta',
            exitReason : {
                exitedAt: '2027-01-01T15:05:00.000Z',
                reason  : 'Process exited with code 137',
                state   : 'unknown'
            },
            state      : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(exitedWithReason.endedByItself).toBe(true);
        expect(exitedWithReason.badgeLabel).toBe('Ended by itself');
        expect(exitedWithReason.sinceText).toBe('off since 15:05');
        expect(exitedWithReason.reason).toBe('Process exited with code 137');
        expect(exitedWithReason.startDisabled).toBe(false);
        expect(exitedWithReason.startError).toBeNull();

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

        const acpFailedRow = SeatStoppedStatus.describe({
            agentId      : 'delta',
            controlReason: {
                action: 'start',
                kind  : 'failed',
                reason: 'the ACP agent process ended unexpectedly'
            },
            displayName  : 'Delta',
            state        : 'off'
        }, {
            fallbackSince: '2027-01-01T14:40:00.000Z',
            locale       : 'en-GB',
            now          : fixedNow,
            timeZone     : 'UTC'
        });

        expect(acpFailedRow.endedByItself).toBe(true);
        expect(acpFailedRow.badgeLabel).toBe('Ended by itself');
        expect(acpFailedRow.reason).toBe('the ACP agent process ended unexpectedly');
        expect(acpFailedRow.sinceText).toBe('since 14:40');
        // Row-level failed lifecycle is NOT conflated with a Start-button click error
        expect(acpFailedRow.startError).toBeNull();
        expect(acpFailedRow.startDisabled).toBe(false)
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

    test('builds honest empty-card copy for deliberate stops vs ended-by-itself seats', () => {
        const deliberate = SeatStoppedStatus.buildEmptyCardCopy({
            agentId    : 'delta',
            displayName: 'Delta',
            state      : 'off'
        });

        expect(deliberate.badge).toBe('Seat stopped');
        expect(deliberate.headline).toBe('Delta is stopped');
        expect(deliberate.nextStep.toLowerCase()).toContain('start delta');

        const unexpected = SeatStoppedStatus.buildEmptyCardCopy({
            agentId    : 'delta',
            displayName: 'Delta',
            exitReason : {
                exitedAt: '2027-01-01T15:05:00.000Z',
                reason  : 'Out of memory (OOMKilled)',
                state   : 'unknown'
            },
            state      : 'off'
        }, {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'});

        expect(unexpected.badge).toBe('Ended by itself');
        expect(unexpected.headline).toBe('Delta ended by itself');
        expect(unexpected.detail).toContain('Out of memory (OOMKilled)');
        expect(unexpected.detail).toContain('off since 15:05')
    })
});
