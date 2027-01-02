import {expect, test}       from '@playwright/test';
import {EventEmitter}       from 'node:events';
import {readFileSync}       from 'node:fs';
import {createAppLifecycle, relaunchArguments, startRouteHash} from '../../../../harness/appLifecycle.mjs';

/**
 * @summary Creates the Electron App event surface consumed by the pure lifecycle owner.
 * @returns {EventEmitter}
 */
function createFakeApp() {
    const app = new EventEmitter();

    app.exitCalls = [];
    app.quitCalls = 0;
    app.exit      = code => app.exitCalls.push(code);
    app.quit      = () => { app.quitCalls++ };

    return app
}

/**
 * @summary Creates a BrowserWindow-shaped event surface with observable identity and visibility.
 * @param {Object} options
 * @returns {EventEmitter}
 */
function createFakeWindow({id = 1, webContentsId = 11} = {}) {
    const win = new EventEmitter();

    Object.assign(win, {
        destroyed   : false,
        focusCalls  : 0,
        hideCalls   : 0,
        id,
        minimized   : false,
        restoreCalls: 0,
        showCalls   : 0,
        visible     : true,
        webContents : Object.assign(new EventEmitter(), {id: webContentsId})
    });

    win.focus       = () => { win.focusCalls++ };
    win.hide        = () => { win.hideCalls++; win.visible = false };
    win.isDestroyed = () => win.destroyed;
    win.isMinimized = () => win.minimized;
    win.isVisible   = () => win.visible;
    win.restore     = () => { win.restoreCalls++; win.minimized = false };
    win.show        = () => { win.showCalls++; win.visible = true };
    win.requestClose = () => {
        const event = {
            defaultPrevented: false,
            preventDefault() { this.defaultPrevented = true }
        };

        win.emit('close', event);
        return event
    };

    return win
}

/**
 * @summary Creates the injected tray controller and retains its production callbacks for tests.
 * @returns {Object}
 */
function createFakeTrayFactory() {
    const receipt = {created: 0, destroyed: 0, states: []};

    receipt.factory = callbacks => {
        receipt.callbacks = callbacks;
        receipt.created++;

        return {
            destroy() { receipt.destroyed++ },
            invoke(action) {
                if (action === 'open-cockpit') {
                    callbacks.onOpen();
                    return true
                }

                if (action === 'quit') {
                    callbacks.onQuit();
                    return true
                }

                return false
            },
            setState(state) { receipt.states.push(state) }
        }
    };

    return receipt
}

/**
 * @summary Creates an Electron cancellable event for close/quit assertions.
 * @returns {Object}
 */
function createCancellableEvent() {
    return {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true }
    }
}

test.describe('harness app lifecycle', () => {
    test('retains only the cockpit and restores the exact BrowserWindow and renderer identity', () => {
        const
            app       = createFakeApp(),
            cockpit   = createFakeWindow({id: 7, webContentsId: 19}),
            popup     = createFakeWindow({id: 8, webContentsId: 20}),
            tray      = createFakeTrayFactory(),
            lifecycle = createAppLifecycle({app, teardownBrain: async () => null});

        lifecycle.attachCockpitWindow(cockpit);
        lifecycle.installTray(tray.factory);

        const close = cockpit.requestClose();

        expect(close.defaultPrevented).toBe(true);
        expect(cockpit.hideCalls).toBe(1);
        expect(cockpit.isVisible()).toBe(false);

        expect(popup.listenerCount('close')).toBe(0);
        expect(popup.requestClose().defaultPrevented).toBe(false);

        expect(lifecycle.invokeTrayAction('open-cockpit')).toBe(true);
        expect(cockpit.id).toBe(7);
        expect(cockpit.webContents.id).toBe(19);
        expect(cockpit.showCalls).toBe(1);
        expect(cockpit.focusCalls).toBe(1);
        expect(cockpit.isVisible()).toBe(true)
    });

    test('survives window-all-closed with zero visible product windows', () => {
        const
            app       = createFakeApp(),
            cockpit   = createFakeWindow(),
            tray      = createFakeTrayFactory(),
            lifecycle = createAppLifecycle({app, teardownBrain: async () => null});

        lifecycle.attachCockpitWindow(cockpit);
        lifecycle.installTray(tray.factory);
        cockpit.requestClose();
        app.emit('window-all-closed');

        expect(cockpit.isVisible()).toBe(false);
        expect(app.quitCalls).toBe(0)
    });

    test('keeps close-to-quit reachable when tray construction fails', () => {
        const
            app       = createFakeApp(),
            cockpit   = createFakeWindow(),
            lifecycle = createAppLifecycle({app, teardownBrain: async () => null});

        lifecycle.attachCockpitWindow(cockpit);

        expect(() => lifecycle.installTray(() => { throw new Error('no status host') })).toThrow('no status host');
        expect(cockpit.requestClose().defaultPrevented).toBe(false);

        app.emit('window-all-closed');
        expect(app.quitCalls).toBe(1)
    });

    test('coalesces repeated explicit quit intents and re-entrant will-quit onto one teardown', async () => {
        let releaseTeardown;

        const
            app       = createFakeApp(),
            cockpit   = createFakeWindow(),
            tray      = createFakeTrayFactory(),
            teardown  = new Promise(resolve => { releaseTeardown = resolve }),
            calls     = {teardown: 0},
            lifecycle = createAppLifecycle({
                app,
                teardownBrain: () => {
                    calls.teardown++;
                    return teardown
                }
            });

        lifecycle.attachCockpitWindow(cockpit);
        lifecycle.installTray(tray.factory);

        expect(lifecycle.invokeTrayAction('quit')).toBe(true);
        expect(lifecycle.requestQuit()).toBe(false);
        expect(cockpit.requestClose().defaultPrevented).toBe(false);

        const firstWillQuit = createCancellableEvent(),
            secondWillQuit  = createCancellableEvent();

        app.emit('will-quit', firstWillQuit);
        app.emit('will-quit', secondWillQuit);
        await Promise.resolve();

        expect(firstWillQuit.defaultPrevented).toBe(true);
        expect(secondWillQuit.defaultPrevented).toBe(true);
        expect(calls.teardown).toBe(1);
        expect(app.quitCalls).toBe(1);

        releaseTeardown({fleet: {exited: true, groupEmpty: true}});
        await teardown;
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(app.quitCalls).toBe(2);
        expect(calls.teardown).toBe(1);
        expect(tray.destroyed).toBe(1);
        expect(lifecycle.brainState).toBe('stopped')
    });

    test('lets an injected boot join close before the one teardown begins', async () => {
        let releaseBoot;

        const
            app       = createFakeApp(),
            boot      = new Promise(resolve => { releaseBoot = resolve }),
            calls     = {teardown: 0},
            lifecycle = createAppLifecycle({
                app,
                teardownBrain: async () => {
                    await boot;
                    calls.teardown++;
                    return {}
                }
            }),
            willQuit = createCancellableEvent();

        lifecycle.requestQuit();
        app.emit('will-quit', willQuit);
        await Promise.resolve();

        expect(willQuit.defaultPrevented).toBe(true);
        expect(calls.teardown).toBe(0);

        releaseBoot();
        await boot;
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(calls.teardown).toBe(1);
        expect(app.quitCalls).toBe(2)
    });

    test('projects owner events through the running, degraded, and stopped tray triad', async () => {
        const
            app       = createFakeApp(),
            child     = new EventEmitter(),
            tray      = createFakeTrayFactory(),
            lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

        lifecycle.installTray(tray.factory);
        expect(tray.callbacks.state).toBe('stopped');

        lifecycle.setBrainState('running');
        lifecycle.watchBrainChild(child);
        child.emit('exit', 1);

        expect(tray.states).toEqual(['running', 'degraded']);

        await lifecycle.exitTerminal(0);

        expect(tray.states).toEqual(['running', 'degraded', 'stopped']);
        expect(app.exitCalls).toEqual([0]);
        expect(tray.destroyed).toBe(1)
    });

    test('does not let late boot success overwrite an observed owned-child failure', () => {
        const
            app       = createFakeApp(),
            child     = new EventEmitter(),
            tray      = createFakeTrayFactory(),
            lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

        lifecycle.setBrainState('degraded');
        lifecycle.installTray(tray.factory);
        lifecycle.watchBrainChild(child);
        child.emit('exit', 1);

        expect(lifecycle.settleBrainBoot(true)).toBe('degraded');
        expect(lifecycle.brainState).toBe('degraded');
        expect(tray.states).toEqual([])
    });

    test.describe('brainHealth cause retention (ADR 0034 §2.3.7)', () => {
        test('an owned-child fault names the child and event on the wire, severity stays internal', () => {
            const
                app       = createFakeApp(),
                child     = new EventEmitter(),
                lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'stopped'});

            lifecycle.setBrainState('running');
            lifecycle.watchBrainChild(child, 'orchestrator');
            child.emit('exit', 1);

            const health = lifecycle.brainHealth;

            expect(health.state).toBe('degraded');
            expect(Object.keys(health.cause).sort()).toEqual(['detail', 'observedAt', 'source']);
            expect(health.cause.source).toBe('owned-child-termination');
            expect(health.cause.detail).toBe('orchestrator: exit code 1');
            expect(typeof health.cause.observedAt).toBe('number')
        });

        test('an owned-child fault supersedes a window-scoped cause, never the reverse', () => {
            const
                app       = createFakeApp(),
                child     = new EventEmitter(),
                cockpit   = createFakeWindow(),
                tray      = createFakeTrayFactory(),
                lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.installTray(tray.factory);
            lifecycle.setBrainState('running');
            lifecycle.watchBrainChild(child, 'fleet');

            cockpit.emit('closed');
            expect(lifecycle.brainHealth.cause.source).toBe('cockpit-closed');

            child.emit('error', new Error('spawn ENOENT'));
            expect(lifecycle.brainHealth.cause.detail).toBe('fleet: error spawn ENOENT');

            // The reverse direction: a later window-scoped observation never displaces the child fault.
            cockpit.webContents.emit('render-process-gone');
            expect(lifecycle.brainHealth.cause.source).toBe('owned-child-termination')
        });

        test('first cause wins within a tier and the detail stays bounded', () => {
            const
                app       = createFakeApp(),
                child     = new EventEmitter(),
                cockpit   = createFakeWindow(),
                tray      = createFakeTrayFactory(),
                lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.installTray(tray.factory);
            lifecycle.setBrainState('running');

            cockpit.emit('closed');
            cockpit.webContents.emit('render-process-gone');
            expect(lifecycle.brainHealth.cause.source).toBe('cockpit-closed');

            lifecycle.watchBrainChild(child, 'orchestrator');
            child.emit('error', new Error('x'.repeat(400)));
            expect(lifecycle.brainHealth.cause.detail.length).toBeLessThanOrEqual(200)
        });

        test('boot-not-ready is a recorded cause, and recovery to running clears it', () => {
            const
                app       = createFakeApp(),
                lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

            expect(lifecycle.settleBrainBoot(false)).toBe('degraded');
            expect(lifecycle.brainHealth.cause.source).toBe('boot-not-ready');

            expect(lifecycle.settleBrainBoot(true)).toBe('running');
            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'})
        });

        test('a boot refused beside a running plane keeps its typed cause instead of boot-not-ready', () => {
            const
                app       = createFakeApp(),
                lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

            expect(lifecycle.settleBrainBoot(false, {detail: 'Chroma holds localhost:8000', source: 'organism-beside-plane'})).toBe('degraded');
            expect(lifecycle.brainHealth.cause).toMatchObject({detail: 'Chroma holds localhost:8000', source: 'organism-beside-plane'})
        });

        test('a plane-attach boot the plane refused keeps its typed cause and the child\'s line', () => {
            const
                app       = createFakeApp(),
                lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})}),
                detail    = '[fleet] plane mode refused (http://127.0.0.1:3102): plane identity mismatch';

            expect(lifecycle.settleBrainBoot(false, {detail, source: 'plane-refused'})).toBe('degraded');
            expect(lifecycle.brainHealth.cause).toMatchObject({detail, source: 'plane-refused'})
        });

        test('each refusal the plane probe tells apart settles as its own cause, with the plane\'s address', () => {
            for (const source of ['plane-unreachable', 'plane-credential-refused', 'plane-not-a-plane', 'plane-identity-changed']) {
                const lifecycle = createAppLifecycle({app: createFakeApp(), teardownBrain: async () => ({})});

                expect(lifecycle.settleBrainBoot(false, {detail: 'http://127.0.0.1:9', source}), source).toBe('degraded');
                expect(lifecycle.brainHealth.cause).toMatchObject({detail: 'http://127.0.0.1:9', source})
            }
        });

        test('a boot run again records its own refusal, not the first one (#849 AC-4)', () => {
            const
                first    = {detail: 'http://127.0.0.1:9', source: 'plane-not-a-plane'},
                second   = {detail: 'http://127.0.0.1:9', source: 'plane-credential-refused'},
                retried  = createAppLifecycle({app: createFakeApp(), teardownBrain: async () => ({})}),
                // CONTROL: the same two settles with no new episode keep the first cause (first-cause-wins)
                pinned   = createAppLifecycle({app: createFakeApp(), teardownBrain: async () => ({})});

            retried.settleBrainBoot(false, first);
            pinned.settleBrainBoot(false, first);

            expect(retried.beginBrainBoot()).toBe(true);
            expect(retried.brainHealth, 'while the boot runs again: no refusal, still degraded').toEqual({cause: null, state: 'degraded'});

            retried.settleBrainBoot(false, second);
            pinned.settleBrainBoot(false, second);

            expect(retried.brainHealth.cause).toMatchObject(second);
            expect(pinned.brainHealth.cause, 'CONTROL').toMatchObject(first)
        });

        test('a boot run again after an owned-child fault keeps the fault', () => {
            const
                child     = new EventEmitter(),
                lifecycle = createAppLifecycle({app: createFakeApp(), teardownBrain: async () => ({})});

            lifecycle.settleBrainBoot(true);
            lifecycle.watchBrainChild(child, 'fleet');
            child.emit('exit', 1, null);

            expect(lifecycle.beginBrainBoot()).toBe(false);
            expect(lifecycle.brainHealth.cause).toMatchObject({detail: 'fleet: exit code 1', source: 'owned-child-termination'})
        });

        test('an explicit quit path never renders as impairment: stopped clears the cause', async () => {
            const
                app       = createFakeApp(),
                child     = new EventEmitter(),
                lifecycle = createAppLifecycle({app, teardownBrain: async () => ({})});

            lifecycle.setBrainState('running');
            lifecycle.watchBrainChild(child, 'fleet');
            child.emit('exit', null, 'SIGKILL');

            expect(lifecycle.brainHealth.cause.detail).toBe('fleet: exit signal SIGKILL');

            // exitTerminal reaches 'stopped' without ever passing through 'running'.
            await lifecycle.exitTerminal(0);

            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'stopped'})
        })
    });

    test('keeps smoke terminal, trayless, and exact-once across repeated exit requests', async () => {
        const
            app       = createFakeApp(),
            cockpit   = createFakeWindow(),
            tray      = createFakeTrayFactory(),
            calls     = {teardown: 0},
            lifecycle = createAppLifecycle({
                app,
                smokeMode    : true,
                teardownBrain: async () => { calls.teardown++; return {} }
            });

        lifecycle.attachCockpitWindow(cockpit);

        expect(lifecycle.installTray(tray.factory)).toBe(null);
        expect(cockpit.requestClose().defaultPrevented).toBe(false);

        app.emit('window-all-closed');
        expect(app.quitCalls).toBe(1);

        await Promise.all([lifecycle.exitTerminal(2), lifecycle.exitTerminal(2)]);

        expect(calls.teardown).toBe(1);
        expect(app.exitCalls).toEqual([2]);
        expect(tray.created).toBe(0)
    });

    test.describe('renderer exit logging and bounded recovery (#1107)', () => {
        test('non-smoke render-process-gone logs details, recovers cockpit, restores prior state, and preserves owned-child faults', () => {
            const
                app         = createFakeApp(),
                cockpit     = createFakeWindow(),
                events      = [],
                recovered   = [],
                lifecycle   = createAppLifecycle({
                    app,
                    onRendererGone: info => events.push(info),
                    recoverCockpit: win => recovered.push(win),
                    teardownBrain : async () => ({})
                });

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.setBrainState('running');

            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});

            expect(events).toEqual([{
                action       : 'auto-recover',
                attempt      : 1,
                exitCode     : 133,
                maxRecoveries: 3,
                reason       : 'oom',
                windowMs     : 5 * 60 * 1000
            }]);
            expect(recovered).toEqual([cockpit]);
            expect(lifecycle.brainHealth.state).toBe('degraded');
            expect(lifecycle.brainHealth.cause).toMatchObject({detail: 'oom (exit 133)', source: 'render-process-gone'});

            cockpit.webContents.emit('did-finish-load');
            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'});

            // UI-only mode starts in 'stopped': recovery restores 'stopped' rather than falsely claiming 'running'.
            const
                uiCockpit   = createFakeWindow({id: 2, webContentsId: 12}),
                uiRecovered = [],
                uiLifecycle = createAppLifecycle({
                    app           : createFakeApp(),
                    recoverCockpit: win => uiRecovered.push(win),
                    teardownBrain : async () => ({})
                });

            uiLifecycle.attachCockpitWindow(uiCockpit);
            expect(uiLifecycle.brainState).toBe('stopped');

            uiCockpit.webContents.emit('render-process-gone', {}, {exitCode: 1, reason: 'crashed'});
            expect(uiRecovered).toEqual([uiCockpit]);
            expect(uiLifecycle.brainHealth.state).toBe('degraded');
            expect(uiLifecycle.brainHealth.cause).toMatchObject({detail: 'crashed (exit 1)', source: 'render-process-gone'});

            uiCockpit.webContents.emit('did-finish-load');
            expect(uiLifecycle.brainHealth).toEqual({cause: null, state: 'stopped'});

            // An owned-child fault arriving during reload must never be cleared when did-finish-load settles.
            const
                child          = new EventEmitter(),
                faultCockpit   = createFakeWindow({id: 3, webContentsId: 13}),
                faultLifecycle = createAppLifecycle({
                    app           : createFakeApp(),
                    recoverCockpit: () => {},
                    teardownBrain : async () => ({})
                });

            faultLifecycle.attachCockpitWindow(faultCockpit);
            faultLifecycle.setBrainState('running');
            faultLifecycle.watchBrainChild(child, 'orchestrator');

            faultCockpit.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            child.emit('exit', 1);
            faultCockpit.webContents.emit('did-finish-load');

            expect(faultLifecycle.brainHealth.state).toBe('degraded');
            expect(faultLifecycle.brainHealth.cause.source).toBe('owned-child-termination')
        });

        test('rolling-window crash-loop breaker halts auto-recovery after maxRendererRecoveries and re-arms after windowMs', () => {
            let nowMs = 1_000_000;

            const
                cockpit   = createFakeWindow(),
                events    = [],
                recovered = [],
                lifecycle = createAppLifecycle({
                    app                     : createFakeApp(),
                    maxRendererRecoveries   : 3,
                    now                     : () => nowMs,
                    onRendererGone          : info => events.push(info),
                    recoverCockpit          : win => recovered.push(win),
                    rendererRecoveryWindowMs: 60_000,
                    teardownBrain           : async () => ({})
                });

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.setBrainState('running');

            for (let i = 0; i < 3; i++) {
                nowMs += 10_000;
                cockpit.webContents.emit('render-process-gone', {}, {exitCode: 139, reason: 'crashed'});
                cockpit.webContents.emit('did-finish-load')
            }

            expect(recovered).toHaveLength(3);
            expect(events.map(e => `${e.action}:${e.attempt}`)).toEqual([
                'auto-recover:1',
                'auto-recover:2',
                'auto-recover:3'
            ]);

            nowMs += 5_000;
            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 139, reason: 'crashed'});

            expect(recovered).toHaveLength(3);
            expect(events.at(-1)).toEqual({
                action       : 'crash-loop-breaker',
                attempt      : 3,
                exitCode     : 139,
                maxRecoveries: 3,
                reason       : 'crashed',
                windowMs     : 60_000
            });
            expect(lifecycle.brainState).toBe('degraded');

            // Advance past the 60s window from all 3 prior recoveries so auto-recovery is permitted again.
            nowMs += 60_001;
            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(recovered).toHaveLength(4);
            expect(events.at(-1)).toMatchObject({action: 'auto-recover', attempt: 1, reason: 'oom'});

            cockpit.webContents.emit('did-finish-load');
            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'})
        });

        test('explicit openCockpit after crash-loop breaker manually recovers, resets window, and restores healthy state on load', () => {
            let nowMs = 2_000_000;

            const
                cockpit   = createFakeWindow(),
                events    = [],
                recovered = [],
                lifecycle = createAppLifecycle({
                    app                     : createFakeApp(),
                    maxRendererRecoveries   : 2,
                    now                     : () => nowMs,
                    onRendererGone          : info => events.push(info),
                    recoverCockpit          : win => recovered.push(win),
                    rendererRecoveryWindowMs: 60_000,
                    teardownBrain           : async () => ({})
                });

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.setBrainState('running');

            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 139, reason: 'crashed'});
            cockpit.webContents.emit('did-finish-load');
            nowMs += 1_000;
            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 139, reason: 'crashed'});
            cockpit.webContents.emit('did-finish-load');
            nowMs += 1_000;
            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 139, reason: 'crashed'});

            expect(recovered).toHaveLength(2);
            expect(events.at(-1).action).toBe('crash-loop-breaker');
            expect(lifecycle.brainState).toBe('degraded');

            expect(lifecycle.openCockpit()).toBe(true);
            expect(recovered).toHaveLength(3);
            expect(events.at(-1)).toEqual({
                action       : 'manual-recover',
                attempt      : 1,
                exitCode     : null,
                maxRecoveries: 2,
                reason       : 'open-cockpit',
                windowMs     : 60_000
            });

            cockpit.webContents.emit('did-finish-load');
            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'});

            // Window was reset by manual recovery, so an immediate subsequent exit auto-recovers as attempt 1.
            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(recovered).toHaveLength(4);
            expect(events.at(-1)).toMatchObject({action: 'auto-recover', attempt: 1, reason: 'oom'})
        });

        test('openCockpit does not interrupt an in-flight recovery and retries cleanly after recover-failed', async () => {
            let shouldReject = true;

            const
                cockpit   = createFakeWindow(),
                events    = [],
                recovered = [],
                lifecycle = createAppLifecycle({
                    app           : createFakeApp(),
                    onRendererGone: info => events.push(info),
                    recoverCockpit: win => {
                        recovered.push(win);
                        return shouldReject ? Promise.reject(new Error('ERR_ABORTED')) : Promise.resolve()
                    },
                    teardownBrain : async () => ({})
                });

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.setBrainState('running');

            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(recovered).toHaveLength(1);

            // While auto-recovery is still settling, focusing the cockpit must not start a duplicate load.
            expect(lifecycle.openCockpit()).toBe(true);
            expect(recovered).toHaveLength(1);

            await new Promise(resolve => setTimeout(resolve, 0));
            expect(events.at(-1)).toMatchObject({action: 'recover-failed', error: 'ERR_ABORTED'});

            // Once recovery failed, a manual openCockpit() retries cleanly.
            shouldReject = false;
            expect(lifecycle.openCockpit()).toBe(true);
            expect(recovered).toHaveLength(2);
            expect(events.at(-1)).toMatchObject({action: 'manual-recover', reason: 'open-cockpit'});

            // Repeated openCockpit() while manual recovery is in flight stays deduplicated.
            expect(lifecycle.openCockpit()).toBe(true);
            expect(recovered).toHaveLength(2);

            cockpit.webContents.emit('did-finish-load');
            await Promise.resolve();
            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'})
        });

        test('preserves latest Brain boot outcome across both exit/settlement orderings (RA-1)', async () => {
            // Ordering 1A: degraded boot -> exit -> successful settleBrainBoot -> stays degraded until recovery succeeds.
            const
                cockpitA   = createFakeWindow({id: 10, webContentsId: 110}),
                trayA      = createFakeTrayFactory(),
                lifecycleA = createAppLifecycle({
                    app           : createFakeApp(),
                    recoverCockpit: () => Promise.resolve(),
                    teardownBrain : async () => ({})
                });

            lifecycleA.attachCockpitWindow(cockpitA);
            lifecycleA.setBrainState('degraded');
            lifecycleA.installTray(trayA.factory);

            cockpitA.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(lifecycleA.settleBrainBoot(true)).toBe('degraded');
            expect(lifecycleA.brainHealth.state).toBe('degraded');
            expect(lifecycleA.brainHealth.cause).toMatchObject({detail: 'oom (exit 133)', source: 'render-process-gone'});
            expect(trayA.states).toEqual([]);

            cockpitA.webContents.emit('did-finish-load');
            await Promise.resolve();
            expect(lifecycleA.brainHealth).toEqual({cause: null, state: 'running'});
            expect(trayA.states).toEqual(['running']);

            // Ordering 1B: degraded boot -> exit -> plane-unreachable failure -> recovery projects plane-unreachable.
            const
                cockpitB   = createFakeWindow({id: 11, webContentsId: 111}),
                trayB      = createFakeTrayFactory(),
                lifecycleB = createAppLifecycle({
                    app           : createFakeApp(),
                    recoverCockpit: () => Promise.resolve(),
                    teardownBrain : async () => ({})
                });

            lifecycleB.attachCockpitWindow(cockpitB);
            lifecycleB.setBrainState('degraded');
            lifecycleB.installTray(trayB.factory);

            cockpitB.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(lifecycleB.settleBrainBoot(false, {detail: 'http://127.0.0.1:9', source: 'plane-unreachable'})).toBe('degraded');
            cockpitB.webContents.emit('did-finish-load');
            await Promise.resolve();

            expect(lifecycleB.brainHealth.state).toBe('degraded');
            expect(lifecycleB.brainHealth.cause).toMatchObject({detail: 'http://127.0.0.1:9', source: 'plane-unreachable'});
            expect(trayB.states).toEqual([]);

            // Reverse ordering control: plane-unreachable first -> exit -> recovery retains plane-unreachable.
            const
                cockpitC   = createFakeWindow({id: 12, webContentsId: 112}),
                lifecycleC = createAppLifecycle({
                    app           : createFakeApp(),
                    recoverCockpit: () => Promise.resolve(),
                    teardownBrain : async () => ({})
                });

            lifecycleC.attachCockpitWindow(cockpitC);
            lifecycleC.settleBrainBoot(false, {detail: 'http://127.0.0.1:9', source: 'plane-unreachable'});
            cockpitC.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(lifecycleC.brainHealth.cause).toMatchObject({detail: 'http://127.0.0.1:9', source: 'plane-unreachable'});

            cockpitC.webContents.emit('did-finish-load');
            await Promise.resolve();
            expect(lifecycleC.brainHealth.state).toBe('degraded');
            expect(lifecycleC.brainHealth.cause).toMatchObject({detail: 'http://127.0.0.1:9', source: 'plane-unreachable'})
        });

        test('keeps shell degraded through did-fail-load -> did-finish-load -> rejected loadURL and restores once on Open (RA-2)', async () => {
            const
                appUrl   = 'app://agentos.local/apps/agentos/index.html',
                cockpit  = createFakeWindow({id: 13, webContentsId: 113}),
                deferred = [],
                events   = [],
                lifecycle = createAppLifecycle({
                    app               : createFakeApp(),
                    isValidRecoveryUrl: url => url.startsWith('app://agentos.local/'),
                    onRendererGone    : info => events.push(info),
                    recoverCockpit    : () => new Promise((resolve, reject) => deferred.push({reject, resolve})),
                    teardownBrain     : async () => ({})
                });

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.setBrainState('running');

            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(deferred).toHaveLength(1);

            // Electron sequence on missing file: did-fail-load(-6) -> did-finish-load (error page) -> loadURL rejects.
            cockpit.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', appUrl, true);
            cockpit.webContents.emit('did-finish-load');

            expect(lifecycle.brainHealth.state).toBe('degraded');
            expect(lifecycle.brainHealth.cause).toMatchObject({source: 'render-process-gone'});

            deferred[0].reject(new Error('ERR_FILE_NOT_FOUND (-6)'));
            await new Promise(resolve => setTimeout(resolve, 0));

            expect(lifecycle.brainHealth.state).toBe('degraded');
            expect(events.filter(e => e.action === 'recover-failed')).toHaveLength(1);

            // Manual Open issues one fresh recovery; sub-frame fail does not abort main-frame success.
            expect(lifecycle.openCockpit()).toBe(true);
            expect(deferred).toHaveLength(2);
            expect(events.at(-1)).toMatchObject({action: 'manual-recover', reason: 'open-cockpit'});

            cockpit.webContents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'app://agentos.local/sub.html', false);
            cockpit.webContents.emit('did-navigate', {}, appUrl, 200, 'OK');
            cockpit.webContents.emit('did-finish-load');
            expect(lifecycle.brainHealth.state).toBe('degraded');

            deferred[1].resolve();
            await Promise.resolve();

            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'});

            // Once restored, Open only shows/focuses without issuing another load.
            expect(lifecycle.openCockpit()).toBe(true);
            expect(deferred).toHaveLength(2)
        });

        test('keeps shell degraded on app:// 404 response and restores once on manual Open (RA-2)', async () => {
            const
                appUrl    = 'app://agentos.local/apps/agentos/index.html',
                cockpit   = createFakeWindow({id: 14, webContentsId: 114}),
                events    = [],
                loads     = [],
                lifecycle = createAppLifecycle({
                    app               : createFakeApp(),
                    isValidRecoveryUrl: url => url.startsWith('app://agentos.local/'),
                    onRendererGone    : info => events.push(info),
                    recoverCockpit    : win => {
                        loads.push(win);
                        return Promise.resolve()
                    },
                    teardownBrain: async () => ({})
                });

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.setBrainState('running');

            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 133, reason: 'oom'});
            expect(loads).toHaveLength(1);

            // Electron sequence for custom protocol 404: did-navigate(404) -> did-finish-load -> loadURL resolves.
            cockpit.webContents.emit('did-navigate', {}, appUrl, 404, 'Not Found');
            cockpit.webContents.emit('did-finish-load');
            await Promise.resolve();

            expect(lifecycle.brainHealth.state).toBe('degraded');
            expect(lifecycle.brainHealth.cause).toMatchObject({source: 'render-process-gone'});
            expect(events.at(-1)).toMatchObject({action: 'recover-failed', error: 'http 404 Not Found'});

            // Restored asset: Open triggers one fresh manual recovery that lands HTTP 200.
            expect(lifecycle.openCockpit()).toBe(true);
            expect(loads).toHaveLength(2);
            expect(events.at(-1)).toMatchObject({action: 'manual-recover', reason: 'open-cockpit'});

            cockpit.webContents.emit('did-navigate', {}, appUrl, 200, 'OK');
            cockpit.webContents.emit('did-finish-load');
            await Promise.resolve();

            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'});

            // Subsequent Open performs no redundant reload.
            expect(lifecycle.openCockpit()).toBe(true);
            expect(loads).toHaveLength(2)
        });

        test('ignores clean-exit renderer exits without degrading or reloading', () => {
            const
                cockpit   = createFakeWindow(),
                events    = [],
                recovered = [],
                lifecycle = createAppLifecycle({
                    app           : createFakeApp(),
                    onRendererGone: info => events.push(info),
                    recoverCockpit: win => recovered.push(win),
                    teardownBrain : async () => ({})
                });

            lifecycle.attachCockpitWindow(cockpit);
            lifecycle.setBrainState('running');

            cockpit.webContents.emit('render-process-gone', {}, {exitCode: 0, reason: 'clean-exit'});

            expect(recovered).toEqual([]);
            expect(events).toEqual([{
                action       : 'ignored-clean-exit',
                attempt      : 0,
                exitCode     : 0,
                maxRecoveries: 3,
                reason       : 'clean-exit',
                windowMs     : 5 * 60 * 1000
            }]);
            expect(lifecycle.brainHealth).toEqual({cause: null, state: 'running'})
        });

        test('harness/main.mjs source contract logs renderer exits in all modes, paints dark canvas, and wires recovery', () => {
            const
                mainSource     = readFileSync(new URL('../../../../harness/main.mjs', import.meta.url), 'utf8'),
                configStart    = mainSource.indexOf('function configureWebContents('),
                configEnd      = mainSource.indexOf('const HARNESS_WINDOW_BACKGROUND'),
                configBody     = mainSource.slice(configStart, configEnd),
                goneIndex      = configBody.indexOf("contents.on('render-process-gone'"),
                smokeGateIndex = configBody.indexOf('if (!smokeMode)');

            expect(configStart).toBeGreaterThan(-1);
            expect(goneIndex).toBeGreaterThan(-1);
            expect(smokeGateIndex).toBeGreaterThan(goneIndex);
            expect(configBody).toContain('HARNESS_RENDERER_GONE');
            expect(configBody).toContain('reason');
            expect(configBody).toContain('exitCode');

            const
                winStart = mainSource.indexOf('function createHarnessWindow('),
                winEnd   = mainSource.indexOf('function createHarnessTray('),
                winBody  = mainSource.slice(winStart, winEnd),
                bgMatch  = mainSource.match(/const HARNESS_WINDOW_BACKGROUND\s*=\s*'([^']+)'/);

            expect(bgMatch?.[1]).toBe('#0e0f13');
            expect(winBody).toContain('backgroundColor: HARNESS_WINDOW_BACKGROUND');

            const
                lifecycleStart = mainSource.indexOf('const appLifecycle = createAppLifecycle({'),
                lifecycleEnd   = mainSource.indexOf('function registerBrainChild('),
                lifecycleBody  = mainSource.slice(lifecycleStart, lifecycleEnd);

            expect(lifecycleBody).toContain('isValidRecoveryUrl: isHarnessDocumentUrl');
            expect(lifecycleBody).toContain('onRendererGone(');
            expect(lifecycleBody).toContain('HARNESS_RENDERER_RECOVERY');
            expect(lifecycleBody).toContain('recoverCockpit(');
            expect(lifecycleBody).toContain('win.loadURL(APP_URL)')
        })
    })
});

test.describe('harness/appLifecycle — where the cockpit opens after a relaunch', () => {
    const started = ['/Applications/Fleet Manager.app/Contents/MacOS/Fleet Manager', '--some-switch'];

    test('a relaunch keeps the shell\'s arguments and adds its route; the next one drops it', () => {
        const routed = relaunchArguments(started, '/fleet/add-agent');

        expect(routed).toEqual(['--some-switch', '--cockpit-route=/fleet/add-agent']);
        expect(startRouteHash([started[0], ...routed])).toBe('#/fleet/add-agent');
        expect(relaunchArguments([started[0], ...routed]), 'a later Connect opens the first page').toEqual(['--some-switch'])
    });

    test('a start without a route, or with anything that is none, opens the first page', () => {
        expect(startRouteHash(started)).toBe('');

        for (const route of ['', 'https://elsewhere.example', '/fleet?x=1', '/fleet#x', '//elsewhere']) {
            expect(startRouteHash([...started, `--cockpit-route=${route}`]), route).toBe('')
        }
    })
});
