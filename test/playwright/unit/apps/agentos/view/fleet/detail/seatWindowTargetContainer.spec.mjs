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
        NOW             = Date.parse('2027-01-02T03:30:00.000Z'),
        observedSources = {
            roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}
        },
        builtInDisplay  = {
            displayUuid: 'uuid-builtin',
            displayId  : 1,
            name       : 'Built-in Retina Display',
            isPrimary  : true,
            bounds     : {x: 0, y: 0, width: 1728, height: 1117},
            workArea   : {x: 0, y: 38, width: 1728, height: 1030}
        },
        studioDisplay   = {
            displayUuid: 'uuid-studio',
            displayId  : 2,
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

    test('renders no coordinate inputs, adopts current place, puts window back, handles missing display/refusal while retaining target, and forgets place', async () => {
        let displays        = [builtInDisplay, studioDisplay],
            savedTarget     = null,
            savedPlacement  = null,
            applyRefusal    = null;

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
                    savedTarget = structuredClone(adaTarget);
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

                    if (applyRefusal) {
                        savedPlacement = {
                            state      : 'refused',
                            source     : 'target',
                            reason     : applyRefusal,
                            displayUuid: savedTarget?.displayUuid ?? null,
                            rect       : null,
                            at         : '2027-01-02T03:05:00.000Z'
                        };

                        return {...savedPlacement, target: structuredClone(savedTarget)}
                    }

                    savedPlacement = {
                        state      : 'applied',
                        source     : 'target',
                        reason     : null,
                        displayUuid: savedTarget.displayUuid,
                        rect       : structuredClone(savedTarget.rect),
                        at         : '2027-01-02T03:04:00.000Z'
                    };

                    return {...savedPlacement, target: structuredClone(savedTarget)}
                },
                setSeatWindowTarget  : async params => {
                    calls.push(['set', params]);
                    savedTarget    = params.target;
                    savedPlacement = null;
                    return {
                        status         : 'accepted',
                        agentId        : params.agentId,
                        supported      : true,
                        displays       : structuredClone(displays),
                        target         : null,
                        windowPlacement: null
                    }
                }
            },
            panel  = Neo.create(SeatWindowTargetContainer, {
                appName,
                bridgeResolver: () => bridge,
                now           : NOW,
                record
            });

        panel.on('windowTargetChanged', data => events.push(data));

        await expect.poll(() => panel.windowState?.agentId).toBe('ada');

        // Zero coordinate input fields anywhere in the section
        expect(hasInputVdom(panel.vdom)).toBe(false);
        expect(panel.hidden).toBe(false);
        expect(panel.getReference('window-status').text).toBe('No saved place yet.');
        expect(panel.getReference('window-keep-button').disabled).toBe(false);
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-forget-button').disabled).toBe(true);

        // 1. Keep this place
        expect(await panel.onKeepPlaceClick()).toBe(true);
        expect(record.windowTarget).toEqual(adaTarget);
        expect(panel.getReference('window-status').text).toBe('Saved on Studio Display');
        expect(panel.getReference('window-apply-button').disabled).toBe(false);
        expect(panel.getReference('window-forget-button').disabled).toBe(false);
        expect(events).toHaveLength(1);

        // 2. Put window back (applied)
        expect(await panel.onPutWindowBackClick()).toBe(true);
        expect(panel.getReference('window-feedback').text).toBe('Put window back on Studio Display.');
        expect(events).toHaveLength(2);

        // 3. Disconnected monitor refusal retains saved target and renders plain-word status
        displays     = [builtInDisplay];
        applyRefusal = 'The target display is not currently connected.';
        expect(await panel.onPutWindowBackClick()).toBe(false);
        await expect.poll(() => panel.getReference('window-status').text).toBe('Saved place · monitor disconnected');
        expect(panel.getReference('window-feedback').text).toContain('not connected');
        expect(record.windowTarget).toEqual(adaTarget);
        expect(panel.getReference('window-apply-button').disabled).toBe(false);
        expect(panel.getReference('window-forget-button').disabled).toBe(false);

        // 4. Host TCC refusal retains saved target and never mentions Accessibility / osascript
        applyRefusal = 'osascript is not allowed assistive access (-25211)';
        expect(await panel.onPutWindowBackClick()).toBe(false);
        expect(panel.getReference('window-feedback').text).toBe('This computer refused window control for this seat.');
        expect(panel.getReference('window-feedback').text).not.toMatch(/accessibility|protection override|osascript|-25211/i);
        expect(record.windowTarget).toEqual(adaTarget);

        // 5. Forget place clears saved target and disables Put / Forget
        expect(await panel.onForgetPlaceClick()).toBe(true);
        expect(calls.at(-1)).toEqual(['set', {agentId: 'ada', target: null}]);
        expect(record.windowTarget).toBeNull();
        expect(panel.getReference('window-status').text).toBe('No saved place yet.');
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-forget-button').disabled).toBe(true);
        expect(events).toHaveLength(3);

        panel.destroy()
    });

    test('maintains strict multi-seat isolation across two independent desktop seats and fences stale in-flight replies', async () => {
        const deferred = () => {
            let resolve;
            const promise = new Promise(r => { resolve = r });
            return {promise, resolve}
        };

        const
            store      = makeStore([
                {agentId: 'ada',   harnessType: 'claude-desktop', state: 'ok', windowTarget: null},
                {agentId: 'grace', harnessType: 'codex-desktop',  state: 'ok', windowTarget: graceTarget}
            ]),
            adaRecord   = store.get('ada'),
            graceRecord = store.get('grace'),
            targets     = {ada: null, grace: structuredClone(graceTarget)},
            adoptGate   = deferred(),
            bridge      = {
                getSeatWindowState   : async ({agentId}) => ({
                    agentId,
                    supported: true,
                    displays : [builtInDisplay, studioDisplay],
                    target   : structuredClone(targets[agentId])
                }),
                adoptSeatWindowTarget: async ({agentId}) => {
                    if (agentId === 'ada') {
                        return adoptGate.promise
                    }
                    targets[agentId] = structuredClone(graceTarget);
                    return {status: 'adopted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target: targets[agentId]}
                },
                applySeatWindowTarget: async ({agentId}) => ({
                    state      : 'applied',
                    source     : 'target',
                    displayUuid: targets[agentId]?.displayUuid ?? null,
                    target     : structuredClone(targets[agentId]),
                    rect       : targets[agentId]?.rect ?? null,
                    at         : '2027-01-02T03:05:00.000Z'
                }),
                setSeatWindowTarget  : async ({agentId, target}) => {
                    targets[agentId] = target;
                    return {status: 'accepted', agentId, supported: true, displays: [builtInDisplay, studioDisplay], target}
                }
            },
            panel       = Neo.create(SeatWindowTargetContainer, {
                appName,
                bridgeResolver: () => bridge,
                now           : NOW,
                record        : adaRecord
            });

        await expect.poll(() => panel.windowState?.agentId).toBe('ada');
        expect(panel.getReference('window-status').text).toBe('No saved place yet.');

        // Start adopt on Ada, then immediately switch selection to Grace before Ada resolves
        const inflightAda = panel.onKeepPlaceClick();

        expect(panel.pendingAction).toBe('adopt');
        panel.record = graceRecord;
        expect(panel.pendingAction).toBeNull();

        await expect.poll(() => panel.windowState?.agentId).toBe('grace');
        expect(panel.getReference('window-status').text).toBe('Saved on Built-in Retina Display');

        // Late resolution for Ada must not overwrite Grace's view or record
        adoptGate.resolve({
            status   : 'adopted',
            agentId  : 'ada',
            supported: true,
            displays : [builtInDisplay, studioDisplay],
            target   : structuredClone(adaTarget)
        });

        expect(await inflightAda).toBe(false);
        expect(graceRecord.windowTarget).toEqual(graceTarget);
        expect(panel.getReference('window-status').text).toBe('Saved on Built-in Retina Display');

        // Forgetting Grace leaves Ada's record untouched
        expect(await panel.onForgetPlaceClick()).toBe(true);
        expect(graceRecord.windowTarget).toBeNull();
        expect(adaRecord.windowTarget).toBeNull();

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
            detail         = Neo.create(AgentDetail, {appName, now: NOW, record: cliRecord, rosterState: 'live'}),
            panel          = detail.getReference('seat-window-target');

        panel.bridgeResolver = () => oldBridge;

        // CLI seat stays hidden (zero furniture)
        expect(panel.hidden).toBe(true);

        // Unwired sample desktop seat without window facts stays hidden
        detail.record = unwiredRecord;
        expect(panel.hidden).toBe(true);

        // Wired desktop seat on an older Brain hides action buttons and shows plain-word note without throwing
        detail.record = desktopRecord;
        await expect.poll(() => panel.unsupportedBridges.has(oldBridge)).toBe(true);
        expect(panel.hidden).toBe(false);
        expect(panel.getReference('window-actions').hidden).toBe(true);
        expect(panel.getReference('window-status').text).toBe('This Fleet does not offer window placement controls yet.');

        // Switching to a live Brain re-enables buttons, and stale rosterState from AgentDetail locks them
        const liveBridge = {
            getSeatWindowState   : async ({agentId}) => ({agentId, supported: true, displays: [studioDisplay], target: adaTarget}),
            adoptSeatWindowTarget: async () => ({status: 'adopted', agentId: 'ada', supported: true, displays: [studioDisplay], target: adaTarget}),
            applySeatWindowTarget: async () => ({state: 'applied', source: 'target', displayUuid: adaTarget.displayUuid, target: adaTarget}),
            setSeatWindowTarget  : async () => ({status: 'accepted', agentId: 'ada', supported: true, displays: [studioDisplay], target: null})
        };

        panel.bridgeResolver = () => liveBridge;
        await expect.poll(() => panel.getReference('window-status').text).toBe('Saved on Studio Display');
        expect(panel.getReference('window-actions').hidden).toBe(false);
        expect(panel.getReference('window-keep-button').disabled).toBe(false);

        detail.rosterState = 'stale';
        expect(panel.getReference('window-keep-button').disabled).toBe(true);
        expect(panel.getReference('window-apply-button').disabled).toBe(true);
        expect(panel.getReference('window-forget-button').disabled).toBe(true);
        expect(panel.getReference('window-feedback').text).toContain('Roster is stale');

        detail.destroy()
    })
});
