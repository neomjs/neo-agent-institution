import {setup} from '../../../../../../setup.mjs';

const appName = 'FleetSeatWindowTargetContainerTest';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: appName
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

test.describe('AgentOS.view.fleet.detail.SeatWindowTargetContainer', () => {
    let AgentDetail, FleetAgent, SeatWindowTargetContainer, Store;

    const
        observedSources = {
            roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}
        },
        builtInDisplay  = {
            displayUuid: 'uuid-builtin',
            displayId  : '1',
            name       : 'Built-in Retina Display',
            isPrimary  : true,
            bounds     : {x: 0, y: 0, width: 1728, height: 1117},
            workArea   : {x: 0, y: 38, width: 1728, height: 1030}
        },
        studioDisplay   = {
            displayUuid: 'uuid-studio',
            displayId  : '2',
            name       : 'Studio Display',
            isPrimary  : false,
            bounds     : {x: 1728, y: 0, width: 2560, height: 1440},
            workArea   : {x: 1728, y: 25, width: 2560, height: 1415}
        },
        adaTarget       = {
            displayUuid: 'uuid-studio',
            rect       : {x: 80, y: 40, width: 1200, height: 800},
            setAt      : '2027-01-02T03:00:00.000Z'
        },
        adaBuiltInTarget = {
            displayUuid: 'uuid-builtin',
            rect       : {x: 40, y: 20, width: 1120, height: 760},
            setAt      : '2027-01-02T03:08:00.000Z'
        },
        graceTarget     = {
            displayUuid: 'uuid-builtin',
            rect       : {x: 20, y: 20, width: 1100, height: 760},
            setAt      : '2027-01-02T03:01:00.000Z'
        },
        stores          = [];

    const makeStore = rows => {
        const store = Neo.create(Store, {
            keyProperty: 'agentId',
            model      : FleetAgent,
            data       : rows.map(row => ({
                githubUsername: row.githubUsername ?? `neo-${row.agentId}`,
                harnessType   : row.harnessType === undefined ? 'claude-desktop' : row.harnessType,
                sources       : row.sources === undefined ? observedSources : row.sources,
                state         : row.state ?? 'ok',
                ...row
            }))
        });

        stores.push(store);
        return store
    };

    const makeRecord = data => makeStore([data]).get(data.agentId);

    const hasInputVdom = node => {
        if (!node || typeof node !== 'object') return false;
        if (node.tag === 'input' || node.tag === 'textarea') return true;
        return Array.isArray(node.cn) ? node.cn.some(hasInputVdom) : false
    };

    test.beforeAll(async () => {
        AgentDetail               = (await import('../../../../../../../../apps/agentos/view/fleet/detail/Container.mjs')).default;
        FleetAgent                = (await import('../../../../../../../../apps/agentos/model/FleetAgent.mjs')).default;
        SeatWindowTargetContainer = (await import('../../../../../../../../apps/agentos/view/fleet/detail/SeatWindowTargetContainer.mjs')).default;
        Store                     = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    test.afterEach(() => {
        while (stores.length) stores.pop().destroy()
    });

    test('renders no coordinate inputs, keeps/applies/reports already-there/forgets, and preserves refusal scoping when Brain retains placement', async () => {
        let displays       = [builtInDisplay, studioDisplay],
            savedTarget    = null,
            savedPlacement = null,
            nextAdopt      = adaTarget,
            applyMode      = 'applied';

        const
            calls  = [],
            events = [],
            record = makeRecord({agentId: 'ada', harnessType: 'claude-desktop', state: 'ok'}),
            bridge = {
                getSeatWindowState   : async params => {
                    calls.push(['get', params]);
                    return {
                        agentId        : params.agentId,
                        supported      : true,
                        displays       : structuredClone(displays),
                        target         : structuredClone(savedTarget),
                        windowPlacement: structuredClone(savedPlacement)
                    }
                },
                adoptSeatWindowTarget: async params => {
                    calls.push(['adopt', params]);
                    savedTarget = structuredClone(nextAdopt);
                    // Real Brain retains savedPlacement across adopt
                    return {
                        status         : 'adopted',
                        agentId        : params.agentId,
                        supported      : true,
                        displays       : structuredClone(displays),
                        target         : structuredClone(savedTarget),
                        windowPlacement: structuredClone(savedPlacement)
                    }
                },
                applySeatWindowTarget: async params => {
                    calls.push(['apply', params]);

                    if (applyMode === 'refused-missing') {
                        savedPlacement = {
                            state      : 'refused',
                            source     : 'target',
                            reason     : 'The target display is not currently connected.',
                            displayUuid: savedTarget.displayUuid,
                            rect       : null,
                            at         : '2027-01-02T03:05:00.000Z'
                        };
                        return {...savedPlacement, target: structuredClone(savedTarget)}
                    }

                    const desktopRect = {x: 1808, y: 65, width: 1200, height: 800};

                    savedPlacement = {
                        state      : applyMode === 'kept' ? 'kept' : 'applied',
                        source     : 'target',
                        reason     : null,
                        displayUuid: savedTarget.displayUuid,
                        rect       : desktopRect,
                        at         : '2027-01-02T03:04:00.000Z'
                    };

                    return {
                        ...savedPlacement,
                        target: structuredClone(savedTarget)
                    }
                },
                setSeatWindowTarget  : async params => {
                    calls.push(['set', params]);
                    savedTarget = params.target;
                    // Real Brain retains savedPlacement across forget
                    return {
                        status         : 'accepted',
                        agentId        : params.agentId,
                        supported      : true,
                        displays       : structuredClone(displays),
                        target         : savedTarget,
                        windowPlacement: structuredClone(savedPlacement)
                    }
                }
            },
            panel  = Neo.create(SeatWindowTargetContainer, {appName, bridgeResolver: () => bridge, record});

        panel.on('windowTargetChanged', data => events.push(data));
        await expect.poll(() => panel.windowState?.agentId).toBe('ada');

        expect(hasInputVdom(panel.vdom)).toBe(false);
        expect(panel.getReference('window-status').text).toBe('No saved place yet.');
        expect(panel.getReference('window-keep-button').disabled).toBe(false);
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-forget-button').disabled).toBe(true);

        // 1. Keep this place
        expect(await panel.onKeepPlaceClick()).toBe(true);
        expect(panel.getReference('window-status').text).toBe('Saved on Studio Display');
        expect(panel.getReference('window-feedback').text).toBe('Current window place saved.');
        expect(panel.getReference('window-apply-button').disabled).toBe(false);
        expect(panel.getReference('window-forget-button').disabled).toBe(false);

        // 2. Put window back when moved -> names the display
        expect(await panel.onPutWindowBackClick()).toBe(true);
        expect(panel.getReference('window-feedback').text).toBe('Put window back on Studio Display.');

        // 3. Put window back when already there (state: 'kept') -> "It's there already."
        applyMode = 'kept';
        expect(await panel.onPutWindowBackClick()).toBe(true);
        expect(panel.getReference('window-feedback').text).toBe("It's there already.");

        // 4. Disconnected monitor refusal disables Put window back while keeping Keep + Forget enabled
        displays  = [builtInDisplay];
        applyMode = 'refused-missing';
        expect(await panel.onPutWindowBackClick()).toBe(false);
        expect(panel.getReference('window-status').text).toBe('Saved place · monitor disconnected');
        expect(panel.getReference('window-feedback').text).toContain('not connected');
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-keep-button').disabled).toBe(false);
        expect(panel.getReference('window-forget-button').disabled).toBe(false);

        // 5. Keep a newer place while server still retains the older missing-monitor refusal -> no stale refusal
        nextAdopt = adaBuiltInTarget;
        expect(await panel.onKeepPlaceClick()).toBe(true);
        expect(panel.getReference('window-status').text).toBe('Saved on Built-in Retina Display');
        expect(panel.getReference('window-feedback').text).toBe('Current window place saved.');
        expect(panel.getReference('window-apply-button').disabled).toBe(false);

        // Simulate feedback clearing (e.g. reload) -> still no stale missing-monitor line
        panel.feedback = null;
        panel.applyRecord();
        expect(panel.getReference('window-feedback').hidden).toBe(true);

        // 6. Forget place while server still retains the refusal -> empty state, no stale refusal
        expect(await panel.onForgetPlaceClick()).toBe(true);
        expect(calls.some(([verb, params]) => verb === 'set' && params.target === null)).toBe(true);
        expect(panel.getReference('window-status').text).toBe('No saved place yet.');
        expect(panel.getReference('window-feedback').text).toBe('Saved place forgotten.');
        panel.feedback = null;
        panel.applyRecord();
        expect(panel.getReference('window-feedback').hidden).toBe(true);
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-forget-button').disabled).toBe(true);
        expect(events.map(event => [event.action, event.ok])).toEqual([
            ['adopt', true],
            ['apply', true],
            ['apply', true],
            ['apply', false],
            ['adopt', true],
            ['forget', true]
        ]);

        panel.destroy()
    });

    test('clears stale action feedback when another window forgets or changes the saved place', async () => {
        let savedTarget = null;

        const
            record = makeRecord({agentId: 'ada', harnessType: 'claude-desktop', state: 'ok', windowTarget: null}),
            bridge = {
                getSeatWindowState   : async ({agentId}) => ({agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: structuredClone(savedTarget)}),
                adoptSeatWindowTarget: async ({agentId}) => {
                    savedTarget = structuredClone(adaTarget);
                    return {status: 'adopted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: structuredClone(savedTarget)}
                },
                applySeatWindowTarget: async () => ({state: 'applied', source: 'target', displayUuid: savedTarget?.displayUuid, target: savedTarget}),
                setSeatWindowTarget  : async ({agentId, target}) => {
                    savedTarget = target;
                    return {status: 'accepted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target}
                }
            },
            panel  = Neo.create(SeatWindowTargetContainer, {appName, bridgeResolver: () => bridge, record});

        await expect.poll(() => panel.windowState?.agentId).toBe('ada');
        expect(await panel.onKeepPlaceClick()).toBe(true);
        expect(panel.getReference('window-feedback').text).toBe('Current window place saved.');

        // Own roster refresh landing with the saved target keeps the feedback intact
        record.set({windowTarget: structuredClone(adaTarget)});
        panel.updateRecord(record);
        expect(panel.getReference('window-feedback').text).toBe('Current window place saved.');

        // Second window presses Forget -> roster updates windowTarget to null -> stale feedback disappears
        savedTarget = null;
        record.set({windowTarget: null});
        panel.updateRecord(record);

        expect(panel.getReference('window-status').text).toBe('No saved place yet.');
        expect(panel.getReference('window-feedback').hidden).toBe(true);
        expect(panel.getReference('window-feedback').text).toBe('');

        panel.destroy()
    });

    test('never renders raw server error text on screen and places it strictly in the feedback tooltip', async () => {
        const
            rawError = "EACCES: permission denied, open '/etc/secret'",
            record   = makeRecord({agentId: 'ada', harnessType: 'claude-desktop', state: 'ok'}),
            bridge   = {
                getSeatWindowState   : async ({agentId}) => ({agentId, supported: true, displays: [builtInDisplay], target: null}),
                adoptSeatWindowTarget: async () => ({status: 'rejected', reason: rawError}),
                applySeatWindowTarget: async () => ({state: 'refused', source: 'target', reason: rawError}),
                setSeatWindowTarget  : async () => ({status: 'rejected', reason: rawError})
            },
            panel    = Neo.create(SeatWindowTargetContainer, {appName, bridgeResolver: () => bridge, record});

        await expect.poll(() => panel.windowState?.agentId).toBe('ada');
        expect(await panel.onKeepPlaceClick()).toBe(false);

        const fb = panel.getReference('window-feedback');

        expect(fb.hidden).toBe(false);
        expect(fb.text).toBe("The place couldn't be saved on this computer.");
        expect(fb.text).not.toContain('EACCES');
        expect(fb.text).not.toContain('permission denied');
        expect(fb.text).not.toContain('/etc/secret');
        expect(fb.vdom.title).toBe(rawError);

        panel.destroy()
    });

    test('disables Keep and Put window back on a stopped seat while leaving Forget enabled, and retries a failed initial read when roster returns', async () => {
        let failReads   = true,
            readCount   = 0,
            savedTarget = structuredClone(adaTarget);

        const
            calls  = [],
            record = makeRecord({agentId: 'ada', harnessType: 'claude-desktop', state: 'off', windowTarget: structuredClone(adaTarget)}),
            bridge = {
                getSeatWindowState   : async ({agentId}) => {
                    readCount++;

                    if (failReads) {
                        const err = new Error('fleet: request transport failed');
                        err.fleetConnectionState = 'unreachable';
                        throw err
                    }

                    return {agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: structuredClone(savedTarget)}
                },
                adoptSeatWindowTarget: async () => { calls.push('adopt'); return {status: 'adopted', agentId: 'ada', target: adaTarget} },
                applySeatWindowTarget: async () => { calls.push('apply'); return {state: 'applied', source: 'target', target: adaTarget} },
                setSeatWindowTarget  : async ({agentId, target}) => {
                    calls.push('forget');
                    savedTarget = target;
                    return {status: 'accepted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target}
                }
            },
            panel  = Neo.create(SeatWindowTargetContainer, {appName, bridgeResolver: () => bridge, record, rosterState: 'live'});

        // First read fails while Fleet is away
        await expect.poll(() => readCount).toBe(1);
        expect(panel.windowState).toBeNull();
        expect(panel.getReference('window-status').text).toBe('Saved place');

        // Stopped seat disables Keep + Put back, keeps Forget enabled, and explains why
        expect(panel.getReference('window-keep-button').disabled).toBe(true);
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-forget-button').disabled).toBe(false);
        expect(panel.getReference('window-feedback').text).toBe('Start this seat to save or move its window.');

        // Guard prevents stopped Keep/Put calls from reaching the wire
        expect(await panel.onKeepPlaceClick()).toBe(false);
        expect(await panel.onPutWindowBackClick()).toBe(false);
        expect(calls).toEqual([]);

        // When Fleet comes back and the roster refreshes, the failed initial read retries automatically
        failReads = false;
        panel.rosterState = 'stale';
        panel.rosterState = 'live';
        await expect.poll(() => panel.windowState?.agentId).toBe('ada');
        expect(readCount).toBe(2);
        expect(panel.getReference('window-status').text).toBe('Saved on Studio Display');

        // Forget still works while the seat is stopped
        expect(await panel.onForgetPlaceClick()).toBe(true);
        expect(calls).toEqual(['forget']);
        expect(panel.getReference('window-status').text).toBe('No saved place yet.');

        panel.destroy()
    });

    test('button handlers route Keep to adoptSeatWindowTarget and Forget to setSeatWindowTarget(null) without swapping', async () => {
        let savedTarget = structuredClone(adaTarget);

        const
            invoked = [],
            record  = makeRecord({agentId: 'ada', harnessType: 'claude-desktop', state: 'ok', windowTarget: structuredClone(adaTarget)}),
            bridge  = {
                getSeatWindowState   : async ({agentId}) => ({agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: structuredClone(savedTarget)}),
                adoptSeatWindowTarget: async ({agentId}) => {
                    invoked.push('adoptSeatWindowTarget');
                    savedTarget = structuredClone(adaBuiltInTarget);
                    return {status: 'adopted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: structuredClone(savedTarget)}
                },
                applySeatWindowTarget: async () => {
                    invoked.push('applySeatWindowTarget');
                    return {state: 'applied', source: 'target', displayUuid: savedTarget?.displayUuid, target: savedTarget}
                },
                setSeatWindowTarget  : async ({agentId, target}) => {
                    invoked.push(['setSeatWindowTarget', target]);
                    savedTarget = target;
                    return {status: 'accepted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target}
                }
            },
            panel   = Neo.create(SeatWindowTargetContainer, {appName, bridgeResolver: () => bridge, record});

        await expect.poll(() => panel.windowState?.agentId).toBe('ada');

        // Dispatch through the actual Button handler bindings (`up.onKeepPlaceClick` / `up.onForgetPlaceClick`)
        const keepBtn   = panel.getReference('window-keep-button'),
              forgetBtn = panel.getReference('window-forget-button');

        keepBtn.callHandler({});
        await expect.poll(() => invoked.length).toBe(1);
        expect(invoked[0]).toBe('adoptSeatWindowTarget');
        await expect.poll(() => panel.pendingAction).toBeNull();

        forgetBtn.callHandler({});
        await expect.poll(() => invoked.length).toBe(2);
        expect(invoked[1]).toEqual(['setSeatWindowTarget', null]);

        panel.destroy()
    });

    test('maintains multi-seat isolation across two seats and fences stale in-flight replies with one generation counter', async () => {
        const deferred = () => {
            let resolve;
            const promise = new Promise(r => { resolve = r });
            return {promise, resolve}
        };

        const
            store       = makeStore([
                {agentId: 'ada',   harnessType: 'claude-desktop', state: 'ok', windowTarget: null},
                {agentId: 'grace', harnessType: 'codex-desktop',  state: 'ok', windowTarget: graceTarget}
            ]),
            adaRecord   = store.get('ada'),
            graceRecord = store.get('grace'),
            targets     = {ada: null, grace: structuredClone(graceTarget)},
            adoptGate   = deferred(),
            bridge      = {
                getSeatWindowState   : async ({agentId}) => ({agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: structuredClone(targets[agentId])}),
                adoptSeatWindowTarget: async ({agentId}) => agentId === 'ada'
                    ? adoptGate.promise
                    : {status: 'adopted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: targets[agentId]},
                applySeatWindowTarget: async ({agentId}) => ({state: 'applied', source: 'target', displayUuid: targets[agentId]?.displayUuid, target: targets[agentId]}),
                setSeatWindowTarget  : async ({agentId, target}) => {
                    targets[agentId] = target;
                    return {status: 'accepted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target}
                }
            },
            panel       = Neo.create(SeatWindowTargetContainer, {appName, bridgeResolver: () => bridge, record: adaRecord});

        await expect.poll(() => panel.windowState?.agentId).toBe('ada');

        const inflightAda = panel.onKeepPlaceClick();
        expect(panel.pendingAction).toBe('adopt');

        panel.record = graceRecord;
        expect(panel.pendingAction).toBeNull();
        await expect.poll(() => panel.windowState?.agentId).toBe('grace');
        expect(panel.getReference('window-status').text).toBe('Saved on Built-in Retina Display');

        adoptGate.resolve({status: 'adopted', agentId: 'ada', supported: true, displays: [builtInDisplay, studioDisplay], target: structuredClone(adaTarget)});
        expect(await inflightAda).toBe(false);
        expect(panel.getReference('window-status').text).toBe('Saved on Built-in Retina Display');

        panel.destroy()
    });

    test('hides on CLI seats and unwired rosters, degrades cleanly on older Brains, and disables on stale rosters via AgentDetail', async () => {
        const
            unsupportedErr = Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'}),
            oldBridge      = {
                getSeatWindowState   : async () => { throw unsupportedErr },
                adoptSeatWindowTarget: async () => { throw unsupportedErr },
                applySeatWindowTarget: async () => { throw unsupportedErr },
                setSeatWindowTarget  : async () => { throw unsupportedErr }
            },
            cliRecord      = makeRecord({agentId: 'euclid', harnessType: 'claude-code', state: 'ok'}),
            desktopRecord  = makeRecord({agentId: 'ada',    harnessType: 'claude-desktop', state: 'ok'}),
            unwiredRecord  = makeRecord({
                agentId    : 'clio',
                harnessType: 'claude-desktop',
                sources    : {roster: {source: 'snapshot', state: 'not-wired', confidence: 'none'}}
            }),
            detail         = Neo.create(AgentDetail, {appName, record: cliRecord, rosterState: 'live'}),
            panel          = detail.getReference('seat-window-target');

        panel.bridgeResolver = () => oldBridge;
        expect(panel.hidden).toBe(true);

        detail.record = unwiredRecord;
        expect(panel.hidden).toBe(true);

        detail.record = desktopRecord;
        await expect.poll(() => panel.unsupportedBridges.has(oldBridge)).toBe(true);
        expect(panel.hidden).toBe(false);
        expect(panel.getReference('window-actions').hidden).toBe(true);
        expect(panel.getReference('window-status').text).toBe('This Fleet does not offer window placement controls yet.');

        const liveBridge = {
            getSeatWindowState   : async ({agentId}) => ({agentId, supported: true, displays: [studioDisplay], target: adaTarget}),
            adoptSeatWindowTarget: async () => ({status: 'adopted', agentId: 'ada', supported: true, displays: [studioDisplay], target: adaTarget}),
            applySeatWindowTarget: async () => ({state: 'applied', source: 'target', displayUuid: adaTarget.displayUuid, target: adaTarget}),
            setSeatWindowTarget  : async () => ({status: 'accepted', agentId: 'ada', supported: true, displays: [studioDisplay], target: null})
        };

        panel.bridgeResolver = () => liveBridge;
        await expect.poll(() => panel.getReference('window-status').text).toBe('Saved on Studio Display');
        expect(panel.getReference('window-actions').hidden).toBe(false);

        detail.rosterState = 'stale';
        expect(panel.getReference('window-keep-button').disabled).toBe(true);
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-forget-button').disabled).toBe(true);
        expect(panel.getReference('window-feedback').text).toContain('Roster is stale');

        detail.destroy()
    })
});
