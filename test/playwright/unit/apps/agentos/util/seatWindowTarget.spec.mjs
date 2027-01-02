import {setup} from '../../../../setup.mjs';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: 'FleetSeatWindowTargetUtilTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

test.describe('AgentOS.util.SeatWindowTarget', () => {
    let SeatWindowTarget;

    const
        studioDisplay = {
            displayUuid: 'uuid-studio-display',
            displayId  : 2,
            name       : 'Studio Display',
            isPrimary  : false,
            bounds     : {x: 1728, y: 0, width: 2560, height: 1440},
            workArea   : {x: 1728, y: 25, width: 2560, height: 1415}
        },
        builtInDisplay = {
            displayUuid: 'uuid-builtin-display',
            displayId  : 1,
            name       : 'Built-in Retina Display',
            isPrimary  : true,
            bounds     : {x: 0, y: 0, width: 1728, height: 1117},
            workArea   : {x: 0, y: 38, width: 1728, height: 1030}
        },
        sampleTarget = {
            displayUuid: 'uuid-studio-display',
            rect       : {x: 120, y: 40, width: 1200, height: 820},
            setAt      : '2027-01-02T03:00:00.000Z'
        };

    test.beforeAll(async () => {
        SeatWindowTarget = (await import('../../../../../../apps/agentos/util/SeatWindowTarget.mjs')).default
    });

    test('identifies managed desktop-app harnesses vs CLI and unknown harnesses', () => {
        expect(SeatWindowTarget.isDesktopHarness('claude-desktop')).toBe(true);
        expect(SeatWindowTarget.isDesktopHarness('codex-desktop')).toBe(true);
        expect(SeatWindowTarget.isDesktopHarness('antigravity')).toBe(true);
        expect(SeatWindowTarget.isDesktopHarness('claude-code')).toBe(false);
        expect(SeatWindowTarget.isDesktopHarness('codex')).toBe(false);
        expect(SeatWindowTarget.isDesktopHarness('gemini')).toBe(false);
        expect(SeatWindowTarget.isDesktopHarness(null)).toBe(false);
        expect(SeatWindowTarget.isDesktopHarness('unknown-harness')).toBe(false)
    });

    test('normalizes monitor-anchored targets, displays, placement status, and full state snapshots', () => {
        expect(SeatWindowTarget.normalizeTarget(sampleTarget)).toEqual(sampleTarget);
        expect(SeatWindowTarget.normalizeTarget({displayUuid: '', rect: sampleTarget.rect})).toBeNull();
        expect(SeatWindowTarget.normalizeTarget({displayUuid: 'uuid-1', rect: {x: 0, y: 0, width: 0, height: 400}})).toBeNull();
        expect(SeatWindowTarget.normalizeTarget(null)).toBeNull();

        expect(SeatWindowTarget.normalizePlacement({
            state      : 'refused',
            reason     : 'The target display is not currently connected.',
            source     : 'target',
            rect       : {x: 10.4, y: 20.6, width: 800, height: 600},
            at         : '2027-01-02T03:05:00.000Z',
            displayUuid: 'uuid-studio-display'
        })).toEqual({
            state      : 'refused',
            reason     : 'The target display is not currently connected.',
            source     : 'target',
            rect       : {x: 10, y: 21, width: 800, height: 600},
            at         : '2027-01-02T03:05:00.000Z',
            displayUuid: 'uuid-studio-display'
        });

        const state = SeatWindowTarget.normalizeState({
            agentId        : 'ada',
            supported      : true,
            displays       : [builtInDisplay, studioDisplay, {invalid: true}],
            target         : sampleTarget,
            windowPlacement: {state: 'applied', source: 'target', displayUuid: 'uuid-studio-display'}
        });

        expect(state).toMatchObject({
            agentId  : 'ada',
            supported: true,
            degraded : false,
            target   : sampleTarget
        });
        expect(state.displays).toHaveLength(2)
    });

    test('plainReason translates host refusals into plain words and never emits OS permission-override guidance or paths', () => {
        const forbidden = /accessibility|assistive|system\s*&\s*app\s*protection|system\s+settings|privacy\s*&\s*security|osascript|-25211|-1743|-10004|\/Users\//i;

        const cases = [
            'osascript is not allowed assistive access (-25211)',
            'osascript is not authorized to send Apple events to System Events (-1743)',
            'osascript privilege violation querying System Events (-10004)',
            'Grant Accessibility or System & App Protection Override in System Settings',
            'macOS scripting tool (osascript) is unavailable.',
            'The target display is not currently connected.',
            'The seat is not running.',
            'No visible window was found for this seat.',
            'Could not match the window to a connected display.',
            'The target rectangle cannot fit on the matched display.',
            'The window did not take the requested frame (the display may have clamped or rejected it).',
            'Window placement is not supported on linux.',
            'Host display list is unavailable.',
            'This seat does not have a managed desktop window.',
            'Failed reading /Users/operator/.neo-ai/agents/ada/.neo-fleet-window.json while moving window'
        ];

        for (const raw of cases) {
            const plain = SeatWindowTarget.plainReason(raw);

            expect(plain, raw).toBeTruthy();
            expect(plain, `safety guard failed for: ${raw}`).not.toMatch(forbidden)
        }

        expect(SeatWindowTarget.plainReason('osascript is not allowed assistive access (-25211)'))
            .toBe('This computer refused window control for this seat.');
        expect(SeatWindowTarget.plainReason('The target display is not currently connected.'))
            .toBe('The saved monitor is not connected right now. Your saved place is kept until it returns.');
        expect(SeatWindowTarget.plainReason('The seat is not running.'))
            .toBe('This seat is not running right now.');
        expect(SeatWindowTarget.plainReason('No visible window was found for this seat.'))
            .toBe('No open window was found for this seat.');
        expect(SeatWindowTarget.plainReason('Window placement is not supported on linux.'))
            .toBe('Window placement is not supported on this platform.')
    });

    test('describe builds plain-word status for matched display, disconnected display, no target, refusal, and older Fleet', () => {
        const matched = SeatWindowTarget.describe({
            now        : Date.parse('2027-01-02T04:00:00.000Z'),
            windowState: {
                agentId  : 'ada',
                supported: true,
                displays : [builtInDisplay, studioDisplay],
                target   : sampleTarget
            }
        });

        expect(matched).toMatchObject({
            detailReason  : null,
            displayMissing: false,
            hasTarget     : true,
            statusText    : 'Saved on Studio Display',
            statusTone    : 'saved'
        });

        const missing = SeatWindowTarget.describe({
            windowState: {
                agentId  : 'ada',
                supported: true,
                displays : [builtInDisplay],
                target   : sampleTarget
            }
        });

        expect(missing).toMatchObject({
            displayMissing: true,
            hasTarget     : true,
            statusText    : 'Saved place · monitor disconnected',
            statusTone    : 'missing'
        });
        expect(missing.detailReason).toContain('not connected');

        const empty = SeatWindowTarget.describe({
            record     : {agentId: 'ada', windowTarget: null},
            windowState: {agentId: 'ada', supported: true, displays: [builtInDisplay], target: null}
        });

        expect(empty).toMatchObject({
            detailReason: null,
            hasTarget   : false,
            statusText  : 'No saved place yet.',
            statusTone  : 'empty'
        });

        const older = SeatWindowTarget.describe({
            record     : {agentId: 'ada', windowTarget: null},
            unsupported: true
        });

        expect(older).toMatchObject({
            hasTarget : false,
            statusText: 'This Fleet does not offer window placement controls yet.',
            statusTone: 'unsupported'
        });

        const refused = SeatWindowTarget.describe({
            record: {
                agentId        : 'ada',
                windowTarget   : sampleTarget,
                windowPlacement: {
                    state      : 'refused',
                    reason     : 'osascript is not allowed assistive access (-25211)',
                    source     : 'target',
                    displayUuid: sampleTarget.displayUuid
                }
            }
        });

        expect(refused.hasTarget).toBe(true);
        expect(refused.detailReason).toBe('This computer refused window control for this seat.')
    });

    test('readState, adopt, apply, and forget wrap all four wire verbs safely without throwing', async () => {
        const unsupportedErr = Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'});

        expect(await SeatWindowTarget.readState(null, 'ada')).toMatchObject({ok: false, unsupported: true});
        expect(await SeatWindowTarget.readState({getSeatWindowState: async () => { throw unsupportedErr }}, 'ada'))
            .toMatchObject({ok: false, unsupported: true});

        const adopted = await SeatWindowTarget.adopt({
            adoptSeatWindowTarget: async ({agentId}) => ({
                status   : 'adopted',
                agentId,
                supported: true,
                displays : [studioDisplay],
                target   : sampleTarget
            })
        }, 'ada');

        expect(adopted).toMatchObject({ok: true, status: 'adopted', target: sampleTarget});

        const refusedAdopt = await SeatWindowTarget.adopt({
            adoptSeatWindowTarget: async () => ({
                status : 'refused',
                reason : 'The seat is not running.',
                agentId: 'ada',
                target : sampleTarget
            })
        }, 'ada');

        expect(refusedAdopt).toMatchObject({
            ok    : false,
            reason: 'This seat is not running right now.',
            target: sampleTarget
        });

        const applied = await SeatWindowTarget.apply({
            applySeatWindowTarget: async () => ({
                state      : 'applied',
                source     : 'target',
                reason     : null,
                displayUuid: sampleTarget.displayUuid,
                target     : sampleTarget,
                rect       : sampleTarget.rect,
                at         : '2027-01-02T03:05:00.000Z'
            })
        }, 'ada');

        expect(applied).toMatchObject({ok: true, state: 'applied', target: sampleTarget});

        const refusedApply = await SeatWindowTarget.apply({
            applySeatWindowTarget: async () => ({
                state      : 'refused',
                source     : 'target',
                reason     : 'The target display is not currently connected.',
                displayUuid: sampleTarget.displayUuid,
                target     : sampleTarget,
                rect       : null,
                at         : '2027-01-02T03:06:00.000Z'
            })
        }, 'ada');

        expect(refusedApply).toMatchObject({
            ok    : false,
            state : 'refused',
            target: sampleTarget
        });
        expect(refusedApply.reason).toContain('not connected');

        const forgotten = await SeatWindowTarget.forget({
            setSeatWindowTarget: async params => {
                expect(params).toEqual({agentId: 'ada', target: null});
                return {
                    status   : 'accepted',
                    agentId  : 'ada',
                    supported: true,
                    displays : [studioDisplay],
                    target   : null
                }
            }
        }, 'ada');

        expect(forgotten).toMatchObject({ok: true, target: null})
    })
});
