import {setup} from '../../../../setup.mjs';

const appName = 'AgentOSSeatSleepTest';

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

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

test.describe('AgentOS.util.SeatSleep (#1239)', () => {
    let RosterRow, SeatSleep;

    test.beforeAll(async () => {
        RosterRow = (await import('../../../../../../apps/agentos/util/RosterRow.mjs')).default;
        SeatSleep = (await import('../../../../../../apps/agentos/util/SeatSleep.mjs')).default
    });

    test('normalizes structured sleep payloads, legacy ISO/operator strings, and rejects invalid/awake entries', () => {
        expect(SeatSleep.normalize({
            wakeAt   : '2026-12-14T08:00:00.000Z',
            wakeEarly: false,
            since    : '2026-12-14T01:00:00.000Z',
            reason   : '  budget  ',
            source   : 'seat_sleep'
        })).toEqual({
            wakeAt   : '2026-12-14T08:00:00.000Z',
            wakeEarly: false,
            since    : '2026-12-14T01:00:00.000Z',
            reason   : 'budget',
            source   : 'seat_sleep'
        });

        expect(SeatSleep.normalize('2026-12-14T09:30:00.000Z')).toEqual({
            wakeAt   : '2026-12-14T09:30:00.000Z',
            wakeEarly: null,
            since    : null,
            reason   : null,
            source   : null
        });

        expect(SeatSleep.normalize('operator')).toEqual({
            wakeAt   : 'operator',
            wakeEarly: false,
            since    : null,
            reason   : null,
            source   : null
        });

        expect(SeatSleep.normalize({state: 'awake', wakeAt: null})).toBeNull();
        expect(SeatSleep.normalize('not-a-timestamp')).toBeNull();
        expect(SeatSleep.normalize(null)).toBeNull()
    });

    test('RosterRow.mapRosterRow consumes structured row.sleep and legacy top-level asleep maps', () => {
        const structured = RosterRow.mapRosterRow({
            id            : 'ada',
            githubUsername: 'neo-opus-ada',
            sleep         : {
                wakeAt   : '2026-12-14T08:00:00.000Z',
                wakeEarly: false,
                reason   : 'budget',
                source   : 'seat_sleep'
            }
        });

        expect(structured.sleep).toEqual({
            wakeAt   : '2026-12-14T08:00:00.000Z',
            wakeEarly: false,
            since    : null,
            reason   : 'budget',
            source   : 'seat_sleep'
        });

        const legacyMap = {'@neo-opus-grace': 'operator', '@neo-fable-clio': '2026-12-14T10:00:00.000Z'};

        expect(RosterRow.mapRosterRow({id: 'grace', githubUsername: 'neo-opus-grace'}, legacyMap).sleep).toEqual({
            wakeAt   : 'operator',
            wakeEarly: false,
            since    : null,
            reason   : null,
            source   : null
        });

        expect(RosterRow.mapRosterRow({id: 'clio', githubUsername: 'neo-fable-clio'}, legacyMap).sleep).toEqual({
            wakeAt   : '2026-12-14T10:00:00.000Z',
            wakeEarly: null,
            since    : null,
            reason   : null,
            source   : null
        });

        expect(RosterRow.mapRosterRow({id: 'vega', githubUsername: 'neo-opus-vega'}, legacyMap).sleep).toBeNull()
    });

    test('describe formats calm sleeping badges for timed, muted, reasoned, and operator-only windows', () => {
        const
            opts  = {locale: 'en-GB', timeZone: 'UTC', now: Date.parse('2026-12-14T02:00:00.000Z')},
            timed = SeatSleep.describe({
                wakeAt   : '2026-12-14T08:00:00.000Z',
                wakeEarly: false,
                since    : '2026-12-14T01:30:00.000Z',
                reason   : 'budget',
                source   : 'seat_sleep'
            }, opts);

        expect(timed.cardText).toBe('Sleeping until 08:00 · budget · early wakes muted');
        expect(timed.ledgerText).toBe('until 08:00 · muted');
        expect(timed.detailText).toBe('Sleeping until 08:00 · budget · early high-priority wakes muted');
        expect(timed.earlyMuted).toBe(true);
        expect(timed.operatorOnly).toBe(false);
        expect(timed.title).toContain('reason: budget');
        expect(timed.title).toContain('early high-priority wakes muted');

        const op = SeatSleep.describe('operator', opts);

        expect(op.cardText).toBe('Sleeping until operator');
        expect(op.ledgerText).toBe('until operator');
        expect(op.detailText).toBe('Sleeping until operator wakes it');
        expect(op.operatorOnly).toBe(true);
        expect(op.earlyMuted).toBe(false)
    });

    test('write classifies missing verbs, unsupported-method, not-wired, rejected, and accepted envelopes', async () => {
        expect(await SeatSleep.write(null, {action: 'wake', targetIdentity: '@ada'}))
            .toEqual({ok: false, reason: 'this Fleet does not offer sleep controls yet', unsupported: true});

        const unsupportedErr = Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'});

        expect(await SeatSleep.write({setSeatSleep: async () => { throw unsupportedErr }}, {action: 'wake', targetIdentity: '@ada'}))
            .toEqual({ok: false, reason: 'this Fleet does not offer sleep controls yet', unsupported: true});

        expect(await SeatSleep.write({setSeatSleep: async () => ({status: 'not-wired'})}, {action: 'wake', targetIdentity: '@ada'}))
            .toEqual({ok: false, reason: 'this Fleet does not offer sleep controls yet', unsupported: true});

        expect(await SeatSleep.write({
            setSeatSleep: async () => ({status: 'rejected', code: 'no-wake-route', reason: 'this seat has no active wake route; choose Until I wake it instead'})
        }, {action: 'sleep', targetIdentity: '@ada', wakeAt: '2026-12-14T08:00:00.000Z'}))
            .toEqual({ok: false, reason: 'this seat has no active wake route; choose Until I wake it instead', unsupported: false});

        const seatSleep = {identity: '@ada', state: 'asleep', wakeAt: 'operator', wakeEarly: false, reason: 'budget'};

        expect(await SeatSleep.write({setSeatSleep: async () => ({seatSleep, changed: true})}, {action: 'sleep', targetIdentity: '@ada', wakeAt: 'operator'}))
            .toEqual({ok: true, changed: true, seatSleep})
    })
});
