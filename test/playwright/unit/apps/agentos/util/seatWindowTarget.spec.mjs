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
            displayId  : '2',
            name       : 'Studio Display',
            isPrimary  : false,
            bounds     : {x: 1728, y: 0, width: 2560, height: 1440},
            workArea   : {x: 1728, y: 25, width: 2560, height: 1415}
        },
        builtInDisplay = {
            displayUuid: 'uuid-builtin-display',
            displayId  : '1',
            name       : 'Built-in Retina Display',
            isPrimary  : true,
            bounds     : {x: 0, y: 0, width: 1728, height: 1117},
            workArea   : {x: 0, y: 38, width: 1728, height: 1030}
        },
        studioTarget = {
            displayUuid: 'uuid-studio-display',
            rect       : {x: 120, y: 40, width: 1200, height: 820},
            setAt      : '2027-01-02T03:00:00.000Z'
        },
        newerBuiltInTarget = {
            displayUuid: 'uuid-builtin-display',
            rect       : {x: 60, y: 30, width: 1100, height: 760},
            setAt      : '2027-01-02T03:06:00.000Z'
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

    test('explainReason translates known host refusals cleanly and keeps unknown server errors strictly in title', () => {
        const forbidden = /accessibility|assistive|system\s*&\s*app\s*protection|system\s+settings|privacy\s*&\s*security|osascript|-25211|-1743|-10004/i;

        const knownCases = [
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
            'This seat does not have a managed desktop window.'
        ];

        for (const raw of knownCases) {
            const explained = SeatWindowTarget.explainReason(raw);

            expect(explained.text, raw).toBeTruthy();
            expect(explained.title, raw).toBeNull();
            expect(explained.text, `safety guard failed for: ${raw}`).not.toMatch(forbidden)
        }

        expect(SeatWindowTarget.explainReason('osascript is not allowed assistive access (-25211)').text)
            .toBe('This computer refused window control for this seat.');
        expect(SeatWindowTarget.explainReason('macOS scripting tool (osascript) is unavailable.').text)
            .toBe('Window placement is not available on this computer.');
        expect(SeatWindowTarget.explainReason('The target display is not currently connected.').text)
            .toBe('The saved monitor is not connected right now. Your saved place is kept until it returns.');

        // Unrecognized server error never reaches visible text; raw string lives only in title tooltip
        const rawFsError = "EACCES: permission denied, open '/etc/secret'",
              unknown    = SeatWindowTarget.explainReason(rawFsError, "The place couldn't be saved on this computer.");

        expect(unknown).toEqual({
            text : "The place couldn't be saved on this computer.",
            title: rawFsError
        });
        expect(unknown.text).not.toContain('EACCES');
        expect(unknown.text).not.toContain('/etc/secret')
    });

    test('describe surfaces a placement refusal only when a target exists, source is target, and placement.at >= target.setAt', () => {
        const olderMissingRefusal = {
            state      : 'refused',
            source     : 'target',
            reason     : 'The target display is not currently connected.',
            displayUuid: studioTarget.displayUuid,
            at         : '2027-01-02T03:05:00.000Z'
        };

        // (a) Put back with monitor gone, then keep a newer place -> no stale refusal alongside the new display
        const afterNewKeep = SeatWindowTarget.describe({
            record     : {agentId: 'ada', state: 'ok', windowTarget: newerBuiltInTarget, windowPlacement: olderMissingRefusal},
            windowState: {
                agentId        : 'ada',
                supported      : true,
                displays       : [builtInDisplay],
                target         : newerBuiltInTarget,
                windowPlacement: olderMissingRefusal
            }
        });

        expect(afterNewKeep).toMatchObject({
            detailReason  : null,
            displayMissing: false,
            hasTarget     : true,
            statusText    : 'Saved on Built-in Retina Display',
            statusTone    : 'saved'
        });

        // (b) Forget place while server retains the earlier refusal -> no stale refusal beside empty state
        const afterForget = SeatWindowTarget.describe({
            record     : {agentId: 'ada', state: 'ok', windowTarget: null, windowPlacement: olderMissingRefusal},
            windowState: {
                agentId        : 'ada',
                supported      : true,
                displays       : [builtInDisplay],
                target         : null,
                windowPlacement: olderMissingRefusal
            }
        });

        expect(afterForget).toMatchObject({
            detailReason  : null,
            displayMissing: false,
            hasTarget     : false,
            statusText    : 'No saved place yet.',
            statusTone    : 'empty'
        });

        // (c) Agent with no target + startup restore refusal -> never shown as a target refusal
        const startupRestoreRefusal = {
            state      : 'refused',
            source     : 'last-captured',
            reason     : 'osascript is not allowed assistive access (-25211)',
            displayUuid: null,
            at         : '2027-01-02T03:07:00.000Z'
        };
        const noTargetStartup = SeatWindowTarget.describe({
            record     : {agentId: 'ada', state: 'ok', windowTarget: null, windowPlacement: startupRestoreRefusal},
            windowState: {
                agentId        : 'ada',
                supported      : true,
                displays       : [builtInDisplay],
                target         : null,
                windowPlacement: startupRestoreRefusal
            }
        });

        expect(noTargetStartup).toMatchObject({
            detailReason: null,
            hasTarget   : false,
            statusText  : 'No saved place yet.',
            statusTone  : 'empty'
        });

        // Even after a target is later set, a last-captured refusal does not belong to it
        const targetWithLastCapturedRefusal = SeatWindowTarget.describe({
            windowState: {
                agentId        : 'ada',
                supported      : true,
                displays       : [builtInDisplay],
                target         : newerBuiltInTarget,
                windowPlacement: startupRestoreRefusal
            }
        });

        expect(targetWithLastCapturedRefusal.detailReason).toBeNull();

        // (d) Active target refusal with at >= target.setAt IS shown
        const activeRefusal = {
            state      : 'refused',
            source     : 'target',
            reason     : 'osascript is not allowed assistive access (-25211)',
            displayUuid: studioTarget.displayUuid,
            at         : '2027-01-02T03:05:00.000Z'
        };
        const shownRefusal = SeatWindowTarget.describe({
            record: {agentId: 'ada', state: 'ok', windowTarget: studioTarget, windowPlacement: activeRefusal}
        });

        expect(shownRefusal.hasTarget).toBe(true);
        expect(shownRefusal.detailReason).toBe('This computer refused window control for this seat.');
        expect(shownRefusal.detailTone).toBe('refused')
    });

    test('describe reports stopped seats, disconnected monitors, and older Fleets honestly', () => {
        const stopped = SeatWindowTarget.describe({
            record     : {agentId: 'ada', state: 'off', windowTarget: studioTarget},
            windowState: {agentId: 'ada', supported: true, displays: [builtInDisplay, studioDisplay], target: studioTarget}
        });

        expect(stopped).toMatchObject({
            detailReason: 'Start this seat to save or move its window.',
            detailTone  : 'info',
            hasTarget   : true,
            statusText  : 'Saved on Studio Display',
            stopped     : true
        });

        const missing = SeatWindowTarget.describe({
            record     : {agentId: 'ada', state: 'ok', windowTarget: studioTarget},
            windowState: {agentId: 'ada', supported: true, displays: [builtInDisplay], target: studioTarget}
        });

        expect(missing).toMatchObject({
            displayMissing: true,
            hasTarget     : true,
            statusText    : 'Saved place · monitor disconnected',
            statusTone    : 'missing'
        });
        expect(missing.detailReason).toContain('not connected');

        const older = SeatWindowTarget.describe({
            record     : {agentId: 'ada', state: 'ok', windowTarget: null},
            unsupported: true
        });

        expect(older).toMatchObject({
            hasTarget : false,
            statusText: 'This Fleet does not offer window placement controls yet.',
            statusTone: 'unsupported'
        })
    });

    test('invoke wraps read, adopt, apply (moved vs already there), and forget safely without throwing', async () => {
        const unsupportedErr = Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'});

        expect(await SeatWindowTarget.invoke(null, 'read', 'ada')).toMatchObject({ok: false, unsupported: true});
        expect(await SeatWindowTarget.invoke({getSeatWindowState: async () => { throw unsupportedErr }}, 'read', 'ada'))
            .toMatchObject({ok: false, unsupported: true});

        // Adopt unknown filesystem error maps to plain sentence + raw tooltip
        const rawErr = "EACCES: permission denied, open '/etc/secret'",
              failed = await SeatWindowTarget.invoke({
                  adoptSeatWindowTarget: async () => ({status: 'rejected', reason: rawErr})
              }, 'adopt', 'ada');

        expect(failed).toEqual({
            ok         : false,
            reason     : "The place couldn't be saved on this computer.",
            title      : rawErr,
            unsupported: false
        });

        // Apply moved
        const applied = await SeatWindowTarget.invoke({
            applySeatWindowTarget: async () => ({
                state      : 'applied',
                source     : 'target',
                reason     : null,
                displayUuid: studioTarget.displayUuid,
                target     : studioTarget,
                rect       : {x: 1848, y: 65, width: 1200, height: 820},
                at         : '2027-01-02T03:05:00.000Z'
            })
        }, 'apply', 'ada');

        expect(applied).toMatchObject({ok: true, alreadyThere: false, target: studioTarget});

        // Apply already there via state: 'kept'
        const kept = await SeatWindowTarget.invoke({
            applySeatWindowTarget: async () => ({
                state      : 'kept',
                source     : 'target',
                reason     : null,
                displayUuid: studioTarget.displayUuid,
                target     : studioTarget,
                rect       : {x: 1848, y: 65, width: 1200, height: 820},
                at         : '2027-01-02T03:05:00.000Z'
            })
        }, 'apply', 'ada');

        expect(kept).toMatchObject({ok: true, alreadyThere: true});

        // Forget sends target: null
        const forgotten = await SeatWindowTarget.invoke({
            setSeatWindowTarget: async params => {
                expect(params).toEqual({agentId: 'ada', target: null});
                return {status: 'accepted', agentId: 'ada', supported: true, displays: [studioDisplay], target: null}
            }
        }, 'forget', 'ada');

        expect(forgotten).toMatchObject({ok: true, target: null})
    })
});
