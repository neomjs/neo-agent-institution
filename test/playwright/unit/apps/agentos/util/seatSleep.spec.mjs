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

import {execFileSync} from 'node:child_process';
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
    });

    test('morning preset always targets the next local calendar day at 08:00 across early mornings and DST transitions', () => {
        const
            morningPreset = SeatSleep.PRESETS.find(item => item.id === 'morning'),
            moduleUrl     = new URL('../../../../../../apps/agentos/util/SeatSleep.mjs', import.meta.url).href,
            neoUrl        = new URL('../../../../../../node_modules/neo.mjs/src/Neo.mjs', import.meta.url).href,
            coreUrl       = new URL('../../../../../../node_modules/neo.mjs/src/core/_export.mjs', import.meta.url).href,
            probe         = `
                globalThis.Neo = {config: {unitTestMode: true}};
                await import(${JSON.stringify(neoUrl)});
                await import(${JSON.stringify(coreUrl)});
                const SeatSleep = (await import(${JSON.stringify(moduleUrl)})).default;
                const morning = SeatSleep.PRESETS.find(item => item.id === 'morning');
                console.log(JSON.stringify({
                    earlyMorning: SeatSleep.presetWakeAt(morning, Date.parse('2026-12-14T04:00:00.000Z')),
                    evening     : SeatSleep.presetWakeAt(morning, Date.parse('2026-12-14T21:00:00.000Z')),
                    springDst   : SeatSleep.presetWakeAt(morning, Date.parse('2026-03-28T21:00:00.000Z')),
                    fallDst     : SeatSleep.presetWakeAt(morning, Date.parse('2026-10-24T20:00:00.000Z'))
                }));
            `,
            out           = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', probe], {
                encoding: 'utf8',
                env     : {...process.env, TZ: 'Europe/Berlin'}
            }).trim());

        // 05:00 CET on Dec 14 -> 08:00 CET on Dec 15 (07:00Z), never same-day Dec 14
        expect(out.earlyMorning).toBe('2026-12-15T07:00:00.000Z');
        // 22:00 CET on Dec 14 -> 08:00 CET on Dec 15 (07:00Z)
        expect(out.evening).toBe('2026-12-15T07:00:00.000Z');
        // 22:00 CET on Mar 28 -> 08:00 CEST on Mar 29 (06:00Z, spring-forward)
        expect(out.springDst).toBe('2026-03-29T06:00:00.000Z');
        // 22:00 CEST on Oct 24 -> 08:00 CET on Oct 25 (07:00Z, fall-back)
        expect(out.fallDst).toBe('2026-10-25T07:00:00.000Z');

        // Also assert direct in-process behavior against the local wall clock
        const localNow    = Date.parse('2026-12-14T04:00:00.000Z'),
              localBase   = new Date(localNow),
              expectedIso = new Date(localBase.getFullYear(), localBase.getMonth(), localBase.getDate() + 1, 8, 0, 0, 0).toISOString();

        expect(SeatSleep.presetWakeAt(morningPreset, localNow)).toBe(expectedIso)
    });

    test('parseCustomWakeAt requires explicit timezone on ISO timestamps and rejects zone-free or invalid dates', () => {
        expect(SeatSleep.parseCustomWakeAt('operator')).toBe('operator');
        expect(SeatSleep.parseCustomWakeAt('  2026-12-15T08:00:00Z  ')).toBe('2026-12-15T08:00:00.000Z');
        expect(SeatSleep.parseCustomWakeAt('2026-12-15T09:00:00+01:00')).toBe('2026-12-15T08:00:00.000Z');
        expect(SeatSleep.parseCustomWakeAt('2026-12-15T08:00-0500')).toBe('2026-12-15T13:00:00.000Z');

        expect(SeatSleep.parseCustomWakeAt('2026-12-15T08:00:00')).toBeNull();
        expect(SeatSleep.parseCustomWakeAt('2026-12-15 08:00:00')).toBeNull();
        expect(SeatSleep.parseCustomWakeAt('2026-02-30T08:00:00Z')).toBeNull();
        expect(SeatSleep.parseCustomWakeAt('2026-12-15T08:00:00+25:00')).toBeNull();
        expect(SeatSleep.parseCustomWakeAt('not-a-timestamp')).toBeNull();
        expect(SeatSleep.parseCustomWakeAt('')).toBeNull();
        expect(SeatSleep.parseCustomWakeAt(null)).toBeNull()
    })
});
