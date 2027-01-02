import {setup} from '../../../../../setup.mjs';

setup({
    neoConfig: {allowVdomUpdatesInTests: true, useDomApiRenderer: true, unitTestMode: true},
    appConfig: {name: 'LocalModelsContainerTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect}       from '@playwright/test';
import Neo                  from '../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core            from '../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                           '../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import LocalModelsContainer from '../../../../../../../apps/agentos/view/system/LocalModelsContainer.mjs';

const
    fixedNow  = Date.parse('2026-10-02T16:00:00Z'),
    embBytes  = Math.round(1.2 * 1024 ** 3),
    chatBytes = Math.round(15.8 * 1024 ** 3);

const makeLoadedSnapshot = (overrides = {}) => ({
    applicable  : true,
    reason      : null,
    recordHealth: {status: 'ok', error: null},
    brokenRecord: false,
    lmsReachable: true,
    host        : 'http://127.0.0.1:1234',
    observedAt  : '2026-10-02T15:59:50Z',
    lanes       : {
        embedding: {
            lane                 : 'embedding',
            enabled              : true,
            since                : null,
            by                   : null,
            reason               : null,
            model                : 'text-embedding-qwen3-embedding-8b',
            loaded               : true,
            memoryBytes          : embBytes,
            pendingUnload        : false,
            loadedAgainstDecision: false
        },
        chat: {
            lane                 : 'chat',
            enabled              : true,
            since                : null,
            by                   : null,
            reason               : null,
            model                : 'qwen/qwen3.5-35b-a3b',
            loaded               : true,
            memoryBytes          : chatBytes,
            pendingUnload        : false,
            loadedAgainstDecision: false
        }
    },
    ...overrides
});

const createDeferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej });
    return {promise, reject, resolve}
};

const makeView = (config = {}) => Neo.create(LocalModelsContainer, {
    appName          : 'LocalModelsContainerTest',
    autoLoad         : false,
    now              : fixedNow,
    settlePollMs     : 15,
    settleTimeoutMs  : 90,
    timeFormatOptions: {locale: 'en-GB', timeZone: 'UTC'},
    writeTimeoutMs   : 80,
    ...config
});

test.describe('AgentOS.view.system.LocalModelsContainer — local embedding & chat model switches', () => {
    test('AC-1: renders real state from getModelLaneState() and honest unknown with no active switches without data or on read error', async () => {
        const view = makeView();

        try {
            // Without bridge: unknown names that no host connection can read local models
            expect(view.getReference('lane-embedding-title').text).toBe('Embedding: finds memories and documents by meaning');
            expect(view.getReference('lane-chat-title').text).toBe('Chat: writes the summaries');
            expect(view.getReference('lane-embedding-status').text).toBe('Unknown · no host connection available to read local models');
            expect(view.getReference('lane-chat-status').text).toBe('Unknown · no host connection available to read local models');
            expect(view.getReference('lane-embedding-switch').hidden).toBe(true);
            expect(view.getReference('lane-chat-switch').hidden).toBe(true);
            expect(view.getReference('lane-embedding-cost').text).toContain('Catches up by itself once it is on again.');
            expect(view.getReference('lane-chat-cost').text).toContain('Catches up by itself once it is on again.');

            // Real data from bridge
            let failRead = false;
            const bridge = {
                getModelLaneState: async () => {
                    if (failRead) throw new Error('boom');
                    return makeLoadedSnapshot()
                }
            };

            view.bridgeResolver = () => bridge;
            await view.refresh();

            expect(view.getReference('lane-embedding-status').text).toBe('Loaded · 1.2 GB');
            expect(view.getReference('lane-chat-status').text).toBe('Loaded · 15.8 GB');
            expect(view.getReference('lane-embedding-switch').hidden).toBe(false);
            expect(view.getReference('lane-embedding-switch').text).toBe('Turn off');
            expect(view.getReference('lane-chat-switch').text).toBe('Turn off');

            // Read error returns to honest unknown naming reason + next step with no active switches
            failRead = true;
            await view.refresh();

            expect(view.getReference('lane-embedding-status').text).toBe('Unknown · the host has not answered; asked again with the next snapshot');
            expect(view.getReference('lane-embedding-switch').hidden).toBe(true);
            expect(view.getReference('lane-chat-switch').hidden).toBe(true)
        } finally {
            view.destroy()
        }
    });

    test('AC-2: clicking Turn off enters pending state without optimistic flip, follows unloading -> off since, and never sticks', async () => {
        const
            writeGate = createDeferred(),
            calls     = [];

        let hostState = makeLoadedSnapshot();

        const bridge = {
            getModelLaneState: async () => structuredClone(hostState),
            setModelLaneState: async params => {
                calls.push(params);
                return writeGate.promise
            }
        };

        const view = makeView({bridgeResolver: () => bridge});

        try {
            await view.refresh();

            const togglePromise = view.toggleLane('chat');

            // Immediately pending — observed hostState is NOT optimistically flipped
            expect(view.getReference('lane-chat-status').text).toBe('Turning off…');
            expect(view.getReference('lane-chat-switch').text).toBe('Turning off…');
            expect(view.getReference('lane-chat-switch').disabled).toBe(true);
            expect(view.getReference('lane-chat-switch').getVdomRoot()['aria-busy']).toBe('true');
            expect(view.modelLaneState.lanes.chat.enabled).toBe(true);
            expect(calls).toEqual([{lane: 'chat', enabled: false}]);

            // Host confirms decision saved, model is still unloading
            hostState.lanes.chat = {
                ...hostState.lanes.chat,
                enabled      : false,
                since        : '2026-10-01T14:30:00Z',
                loaded       : true,
                pendingUnload: true
            };
            writeGate.resolve({ok: true, status: 'ok', changed: true, ...structuredClone(hostState)});
            await togglePromise;

            expect(view.getReference('lane-chat-status').text).toBe('Unloading… · 15.8 GB');
            expect(view.getReference('lane-chat-switch').disabled).toBe(true);

            // Host finishes unloading on next poll
            hostState.lanes.chat = {
                ...hostState.lanes.chat,
                loaded       : false,
                memoryBytes  : 0,
                pendingUnload: false
            };

            await expect.poll(() => view.getReference('lane-chat-status').text).toBe('Off since yesterday, 14:30');
            expect(view.getReference('lane-chat-switch').text).toBe('Turn on');
            expect(view.getReference('lane-chat-switch').disabled).toBe(false);
            expect(view.getReference('live-region').text).toBe('Chat model is now off.')
        } finally {
            view.destroy()
        }
    });

    test('AC-2: not-confirmed, busy, and refused answers return switch to prior state with plain non-alarming notices', async () => {
        let nextAnswer = {ok: false, status: 'not-confirmed'};
        const bridge   = {
            getModelLaneState: async () => makeLoadedSnapshot(),
            setModelLaneState: async () => nextAnswer
        };

        const view = makeView({bridgeResolver: () => bridge});

        try {
            await view.refresh();

            // 1. not-confirmed
            await view.toggleLane('embedding');
            expect(view.getReference('lane-embedding-status').text).toBe('Loaded · 1.2 GB');
            expect(view.getReference('lane-embedding-switch').text).toBe('Turn off');
            expect(view.getReference('lane-embedding-switch').disabled).toBe(false);
            expect(view.getReference('lane-embedding-notice').hidden).toBe(false);
            expect(view.getReference('lane-embedding-notice').text).toBe('Not confirmed — nothing changed.');

            // 2. busy
            nextAnswer = {ok: false, status: 'busy'};
            await view.toggleLane('embedding');
            expect(view.getReference('lane-embedding-switch').disabled).toBe(false);
            expect(view.getReference('lane-embedding-notice').text).toContain('Another confirmation window is already open');

            // 3. refused
            nextAnswer = {ok: false, status: 'refused', code: 'seat-credential-refused'};
            await view.toggleLane('embedding');
            expect(view.getReference('lane-embedding-switch').disabled).toBe(false);
            expect(view.getReference('lane-embedding-notice').text).toContain('operator account')
        } finally {
            view.destroy()
        }
    });

    test('AC-2: write timeout and late-change settle timeout unlock the switch with a plain notice', async () => {
        // 1. Write call hangs past writeTimeoutMs
        const hangingBridge = {
            getModelLaneState: async () => makeLoadedSnapshot(),
            setModelLaneState: () => new Promise(() => {})
        };
        const view1 = makeView({bridgeResolver: () => hangingBridge, writeTimeoutMs: 30});

        try {
            await view1.refresh();
            await view1.toggleLane('chat');

            expect(view1.getReference('lane-chat-switch').disabled).toBe(false);
            expect(view1.getReference('lane-chat-switch').text).toBe('Turn off');
            expect(view1.getReference('lane-chat-notice').text).toBe('No answer from the host yet — nothing changed here. Asked again with the next snapshot.')
        } finally {
            view1.destroy()
        }

        // 2. Host accepts turn-off but never finishes unloading before settleTimeoutMs
        const stuckUnloadState = makeLoadedSnapshot();
        stuckUnloadState.lanes.chat = {
            ...stuckUnloadState.lanes.chat,
            enabled      : false,
            since        : '2026-10-02T15:59:00Z',
            loaded       : true,
            pendingUnload: false,
            loadedAgainstDecision: true
        };

        const slowBridge = {
            getModelLaneState: async () => structuredClone(stuckUnloadState),
            setModelLaneState: async () => ({ok: true, status: 'ok', changed: true, ...structuredClone(stuckUnloadState)})
        };
        const view2 = makeView({bridgeResolver: () => slowBridge, settlePollMs: 10, settleTimeoutMs: 35});

        try {
            view2.modelLaneState = makeLoadedSnapshot();
            await view2.toggleLane('chat');

            await expect.poll(() => view2.getReference('lane-chat-switch').disabled).toBe(false);
            expect(view2.getReference('lane-chat-switch').text).toBe('Turn on');
            expect(view2.getReference('lane-chat-notice').text).toContain('still unloading the model');
            expect(view2.getReference('lane-chat-notice').text).toContain('Asked again with the next snapshot.')
        } finally {
            view2.destroy()
        }
    });

    test('AC-3: off model keeps its since timestamp across component restarts when backed by stored record', async () => {
        const storedState = makeLoadedSnapshot();
        storedState.lanes.chat = {
            ...storedState.lanes.chat,
            enabled    : false,
            since      : '2026-10-01T14:30:00Z',
            loaded     : false,
            memoryBytes: 0
        };

        const bridge = {getModelLaneState: async () => structuredClone(storedState)};

        const firstRun = makeView({bridgeResolver: () => bridge});
        await firstRun.refresh();
        expect(firstRun.getReference('lane-chat-status').text).toBe('Off since yesterday, 14:30');
        expect(firstRun.getReference('lane-chat-status').getVdomRoot().title).toBe('2026-10-01T14:30:00.000Z');
        firstRun.destroy();

        const restartedRun = makeView({bridgeResolver: () => bridge});
        try {
            await restartedRun.refresh();
            expect(restartedRun.getReference('lane-chat-status').text).toBe('Off since yesterday, 14:30');
            expect(restartedRun.getReference('lane-chat-switch').text).toBe('Turn on')
        } finally {
            restartedRun.destroy()
        }
    });

    test('AC-4: applicable: false explains plainly, drops operator control from scope label, and renders no switches', async () => {
        let answer = {applicable: false, reason: 'not-applicable'};
        const bridge = {
            getModelLaneState: async () => answer
        };
        const view = makeView({bridgeResolver: () => bridge});

        try {
            await view.refresh();

            expect(view.getReference('scope').text).toBe('this host');
            expect(view.getReference('not-applicable').hidden).toBe(false);
            expect(view.getReference('not-applicable').text).toBe(
                'Local model switches do not apply to this connection. They appear when the plane and its local models run on this machine.'
            );
            expect(view.getReference('rows').hidden).toBe(true);

            // Scope label restores operator control once switches apply again
            answer = makeLoadedSnapshot();
            await view.refresh();
            expect(view.getReference('scope').text).toBe('this host · operator control');
            expect(view.getReference('rows').hidden).toBe(false)
        } finally {
            view.destroy()
        }
    });

    test('AC-6: ARIA labels, descriptions, landmark headings, and broken-record guard are wired properly', async () => {
        const view = makeView({modelLaneState: makeLoadedSnapshot()});

        try {
            const
                heading = view.getReference('heading'),
                embRow  = view.getReference('lane-embedding-row'),
                embTitle = view.getReference('lane-embedding-title'),
                embStatus = view.getReference('lane-embedding-status'),
                embCost = view.getReference('lane-embedding-cost'),
                embBtn  = view.getReference('lane-embedding-switch'),
                live    = view.getReference('live-region');

            expect(view.getVdomRoot()['aria-labelledby']).toBe(heading.id);
            expect(embRow.getVdomRoot()['aria-labelledby']).toBe(embTitle.id);
            expect(embBtn.getVdomRoot()['aria-label']).toBe('Turn off Embedding model');
            expect(embBtn.getVdomRoot()['aria-describedby']).toBe(`${embStatus.id} ${embCost.id}`);
            expect(live.getVdomRoot()['aria-live']).toBe('polite');

            // Broken record pauses switches cleanly and names the file + repair path + next snapshot
            view.modelLaneState = makeLoadedSnapshot({
                brokenRecord: true,
                recordHealth: {status: 'broken', error: 'bad json'}
            });
            expect(view.getReference('record-warning').hidden).toBe(false);
            expect(view.getReference('record-warning').text).toContain('lms-model-lanes.json');
            expect(view.getReference('record-warning').text).toContain('asked again with the next snapshot');
            expect(view.getReference('lane-embedding-switch').disabled).toBe(true);
            expect(view.getReference('lane-chat-switch').disabled).toBe(true);

            // Unsupported server reports why no read can happen and names the update step
            const
                unsupportedError  = Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'}),
                unsupportedBridge = {getModelLaneState: async () => { throw unsupportedError }};

            view.bridgeResolver = () => unsupportedBridge;
            await view.refresh();
            expect(view.getReference('record-warning').hidden).toBe(false);
            expect(view.getReference('record-warning').text).toContain('Update the Fleet server');
            expect(view.getReference('lane-embedding-status').text).toBe('Unknown · this Fleet server does not report local model state')
        } finally {
            view.destroy()
        }
    })
});
