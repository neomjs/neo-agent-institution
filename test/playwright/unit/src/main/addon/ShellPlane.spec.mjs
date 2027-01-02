import {setup} from '../../../../setup.mjs';

setup({
    neoConfig: {unitTestMode: true},
    appConfig: {name: 'ShellPlaneAddonTest'}
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import ShellPlane     from '../../../../../../src/main/addon/ShellPlane.mjs';

/**
 * The addon's two remotes forward to the shell's preload. Neither reads instance state, so they are
 * exercised straight off the prototype, with and without a `neoShell` on the global.
 */
test.describe('Neo.main.addon.ShellPlane — the cockpit\'s reach into the shell\'s plane broker', () => {
    const {attachPlane, planeStatus, probePlane} = ShellPlane.prototype;

    test.afterEach(() => {
        delete globalThis.neoShell
    });

    test('without a shell both calls answer "not available" instead of failing', async () => {
        expect(await planeStatus()).toEqual({available: false});
        expect(await probePlane()).toEqual({ok: false, reason: 'no-shell'});
        expect(await attachPlane({planeBase: 'http://127.0.0.1:3102'})).toEqual({ok: false, reason: 'no-shell', relaunching: false})
    });

    test('with a shell, status and probe are forwarded and attach passes only the plane base', async () => {
        const requests = [];

        globalThis.neoShell = {
            attachPlane: async request => { requests.push(request); return {ok: true, reason: null, relaunching: true} },
            planeStatus: async () => ({attached: false, configured: false, packaged: true, planeBase: null}),
            probePlane : async () => ({ok: true, result: {identity: {authProvider: 'github'}}})
        };

        expect(await planeStatus()).toEqual({attached: false, available: true, configured: false, packaged: true, planeBase: null});
        expect(await probePlane()).toEqual({ok: true, result: {identity: {authProvider: 'github'}}});
        expect(await attachPlane({planeBase: 'http://127.0.0.1:3102', windowId: 7})).toEqual({ok: true, reason: null, relaunching: true});
        expect(requests, 'the window id stays in the App worker\'s envelope').toEqual([{planeBase: 'http://127.0.0.1:3102'}])
    });

    test('external peers come from main with no argument crossing, and a browser declares none', async () => {
        const
            {externalPeers} = ShellPlane.prototype,
            calls           = [],
            peers           = [{alias: 'ivy', channel: 'Forum #agents', link: null, linkOpens: false}];

        expect(await externalPeers()).toEqual({peers: []});

        globalThis.neoShell = {externalPeers: async (...args) => { calls.push(args); return {peers} }};

        expect(await externalPeers({windowId: 7})).toEqual({peers});
        expect(calls, 'the window id stays in the App worker\'s envelope').toEqual([[]])
    });

    test('the setup remotes forward their named request shapes, and answer the one no-shell refusal in a browser', async () => {
        const {setupAnswer, setupConnect, setupCredential, setupEffect, setupEvaluate, setupOpenDocker, setupPresets, setupProbe} = ShellPlane.prototype;

        for (const call of [setupAnswer({stepId: 'preset', answer: 'hosted'}), setupConnect(), setupCredential({stepId: 'plane-credential'}), setupEffect({effectId: 'write-env'}), setupEvaluate(), setupOpenDocker({action: 'install'}), setupPresets(), setupProbe()]) {
            expect(await call).toEqual({ok: false, reason: 'no-shell'})
        }

        const calls = [];

        globalThis.neoShell = Object.fromEntries(['setupAnswer', 'setupConnect', 'setupCredential', 'setupEffect', 'setupEvaluate', 'setupOpenDocker', 'setupPresets', 'setupProbe'].map(name => [name, async request => { calls.push([name, request]); return {ok: true, name} }]));

        expect(await setupAnswer({stepId: 'preset', answer: 'hosted', windowId: 7})).toEqual({ok: true, name: 'setupAnswer'});
        await setupConnect({bearer: 'ghp_never', planeBase: 'https://elsewhere.example', windowId: 7});
        await setupCredential({stepId: 'plane-credential', windowId: 7});
        await setupEffect({effectId: 'write-env', windowId: 7});
        await setupEffect({effectId: 'write-env', fingerprint: 'abc', windowId: 7});
        await setupEffect({effectId: 'verify', newAttempt: true, windowId: 7});
        await setupEffect({effectId: 'verify', newAttempt: 'yes', windowId: 7});
        await setupEvaluate({target: {planeId: 'p'}, windowId: 7});
        await setupEvaluate({windowId: 7});
        await setupEvaluate({target: {planeId: 'p'}, fresh: true, windowId: 7});
        await setupOpenDocker({action: 'open', url: 'https://evil.example/', windowId: 7});
        await setupPresets({windowId: 7});
        await setupProbe({windowId: 7});

        expect(calls, 'only the named fields cross; the window id stays in the App worker\'s envelope; a new attempt crosses only as true').toEqual([
            ['setupAnswer',     {answer: 'hosted', stepId: 'preset'}],
            ['setupConnect',    {}],
            ['setupCredential', {stepId: 'plane-credential'}],
            ['setupEffect',     {effectId: 'write-env'}],
            ['setupEffect',     {effectId: 'write-env', fingerprint: 'abc'}],
            ['setupEffect',     {effectId: 'verify', newAttempt: true}],
            ['setupEffect',     {effectId: 'verify'}],
            ['setupEvaluate',   {target: {planeId: 'p'}}],
            ['setupEvaluate',   {target: null}],
            ['setupEvaluate',   {target: {planeId: 'p'}, fresh: true}],
            ['setupOpenDocker', {action: 'open'}],
            ['setupPresets',    {}],
            ['setupProbe',      {}]
        ])
    });

    test('seat placement forwards plain answers and only the reviewed fingerprint', async () => {
        const {seatRootStatus, seatRootPlan, seatRootConsent} = ShellPlane.prototype;
        for (const result of [seatRootStatus(), seatRootPlan(), seatRootConsent({fingerprint: 'reviewed'})]) {
            expect(await result).toEqual({state: 'refused', code: 'no-shell', reason: 'no-shell'})
        }

        const calls = [], held = {root: null, pending: null, outcome: {state: 'held', reason: 'unreadable record'}};
        globalThis.neoShell = {
            seatRootStatus : async () => held,
            seatRootPlan   : async () => ({state: 'refused', reason: 'occupied destination', rows: []}),
            seatRootConsent: async request => { calls.push(request); return {state: 'consented'} }
        };
        expect(await seatRootStatus()).toEqual(held);
        expect((await seatRootPlan()).state).toBe('refused');
        expect(await seatRootConsent({fingerprint: 'reviewed', from: '/injected', to: '/elsewhere', windowId: 7})).toEqual({state: 'consented'});
        expect(calls).toEqual([{fingerprint: 'reviewed'}]);
        globalThis.neoShell.seatRootPlan = async () => { throw new Error('transport lost') };
        await expect(seatRootPlan()).rejects.toThrow('transport lost')
    });

    test('seat rename forwards only {id, to} for plan and {fingerprint, id, to} for apply', async () => {
        const {seatRenamePlan, seatRenameApply} = ShellPlane.prototype;
        for (const result of [seatRenamePlan({id: 'a', to: 'b'}), seatRenameApply({id: 'a', to: 'b', fingerprint: 'f'})]) {
            expect(await result).toEqual({state: 'refused', code: 'no-shell', reason: 'no-shell'})
        }

        const calls = [];
        globalThis.neoShell = {
            seatRenamePlan : async request => { calls.push(['plan', request]); return {state: 'planned', fingerprint: 'fp'} },
            seatRenameApply: async request => { calls.push(['apply', request]); return {state: 'renamed'} }
        };

        expect(await seatRenamePlan({id: 'old-id', to: 'new-id', windowId: 7})).toEqual({state: 'planned', fingerprint: 'fp'});
        expect(await seatRenameApply({id: 'old-id', to: 'new-id', fingerprint: 'fp', windowId: 7})).toEqual({state: 'renamed'});
        expect(calls).toEqual([
            ['plan',  {id: 'old-id', to: 'new-id'}],
            ['apply', {fingerprint: 'fp', id: 'old-id', to: 'new-id'}]
        ])
    });

    test('fleet event push subscriptions relay sanitized frames to the App Worker and clean up on unsubscribe or destroy', () => {
        const addon = Neo.create(ShellPlane, {preloadFilesDelay: false});

        try {
            expect(addon.subscribeFleetEvents({subscriptionId: 'sub-1', targetId: 'app-worker'})).toEqual({available: false});
            expect(addon.unsubscribeFleetEvents({subscriptionId: 'sub-1'})).toEqual({unsubscribed: false});

            const
                fired       = [],
                listeners   = new Map(),
                seatOptions = [],
                detached    = [],
                prevWorker  = Neo.worker;

            let nextToken = 0;

            Neo.worker = {
                App: {
                    fireEvent: payload => fired.push(payload)
                }
            };

            globalThis.neoShell = {
                subscribeFleetEvents: (listener, options) => {
                    const token = ++nextToken;
                    listeners.set(token, listener);
                    seatOptions.push(options ?? null);

                    return () => {
                        listeners.delete(token);
                        detached.push(token)
                    }
                }
            };

            try {
                expect(addon.subscribeFleetEvents({subscriptionId: '', targetId: 'app-worker'})).toEqual({available: false});
                expect(addon.subscribeFleetEvents({subscriptionId: 'sub-1', targetId: ''})).toEqual({available: false});

                expect(addon.subscribeFleetEvents({subscriptionId: 'sub-1', targetId: 'app-worker'})).toEqual({available: true});
                expect(listeners.size).toBe(1);
                expect(seatOptions[0]).toBeNull();

                const frame = {event: 'fleet-topic', data: {topic: 'open-work', revision: 4, observedAt: '2026-12-03T01:00:00Z', changed: true}};
                listeners.get(1)(frame);

                expect(fired).toEqual([{
                    frame,
                    id            : 'app-worker',
                    name          : 'shellFleetEvent',
                    subscriptionId: 'sub-1'
                }]);

                // Re-subscribing the same id tears down the prior listener first.
                expect(addon.subscribeFleetEvents({subscriptionId: 'sub-1', targetId: 'app-worker'})).toEqual({available: true});
                expect(detached).toEqual([1]);
                expect(listeners.size).toBe(1);

                expect(addon.subscribeFleetEvents({subscriptionId: 'sub-2', targetId: 'app-worker'})).toEqual({available: true});
                expect(listeners.size).toBe(2);

                expect(addon.unsubscribeFleetEvents({subscriptionId: 'sub-1'})).toEqual({unsubscribed: true});
                expect(addon.unsubscribeFleetEvents({subscriptionId: 'sub-1'})).toEqual({unsubscribed: false});
                expect(detached).toEqual([1, 2]);
                expect(listeners.size).toBe(1);

                addon.destroy();
                expect(detached).toEqual([1, 2, 3]);
                expect(listeners.size).toBe(0)
            } finally {
                Neo.worker = prevWorker
            }
        } finally {
            if (!addon.isDestroyed) {
                addon.destroy()
            }
        }
    });

    test('subscribeFleetEvents forwards scoped {seatId, after, sessionId} options over the existing preload hook (#1385)', () => {
        const
            addon       = Neo.create(ShellPlane, {preloadFilesDelay: false}),
            calls       = [],
            fired       = [],
            prevWorker  = Neo.worker;

        let unsubCount = 0;

        Neo.worker = {App: {fireEvent: payload => fired.push(payload)}};
        globalThis.neoShell = {
            subscribeFleetEvents: (listener, options) => {
                calls.push({listener, options});
                return () => { unsubCount++ }
            }
        };

        try {
            expect(addon.subscribeFleetEvents({
                after         : 14,
                seatId        : 'seat-a',
                sessionId     : 'sess-1',
                subscriptionId: 'sub-seat-1',
                targetId      : 'app-worker'
            })).toEqual({available: true});

            expect(calls).toHaveLength(1);
            expect(calls[0].options).toEqual({after: 14, seatId: 'seat-a', sessionId: 'sess-1'});

            const frame = {data: {fromSeq: 15}, event: 'entries', kind: 'seat-stream', seatId: 'seat-a'};
            calls[0].listener(frame);
            expect(fired).toEqual([{frame, id: 'app-worker', name: 'shellFleetEvent', subscriptionId: 'sub-seat-1'}]);

            expect(addon.unsubscribeFleetEvents({subscriptionId: 'sub-seat-1'})).toEqual({unsubscribed: true});
            expect(unsubCount).toBe(1)
        } finally {
            Neo.worker = prevWorker;
            if (!addon.isDestroyed) addon.destroy()
        }
    })
});
