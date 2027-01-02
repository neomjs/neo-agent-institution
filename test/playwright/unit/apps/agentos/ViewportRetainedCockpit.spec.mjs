import {setup} from '../../../setup.mjs';

const appName = 'AgentOSViewportRetainedCockpitTest';

setup({
    appConfig: {
        name: appName
    }
});

import {expect, test}     from '@playwright/test';
import Neo                from '../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core          from '../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import TransactionManager from '../../../../../node_modules/neo.mjs/src/manager/Transaction.mjs';
import FleetCockpit       from '../../../../../apps/agentos/view/fleet/cockpit/Container.mjs';
import Viewport           from '../../../../../apps/agentos/view/Viewport.mjs';

class HostApp extends core.Base {
    static observable = true

    static config = {
        className: 'Test.Unit.ViewportRetainedCockpit.HostApp',
        name     : appName
    }

    vnodeInitialising = false

    isMounted() {
        return true
    }
}

HostApp = Neo.setupClass(HostApp);

test.describe('AgentOS.view.Viewport — retained FleetCockpit reclaim on reload', () => {
    const cleanups = [];

    let origApplyBodyCls, origDocumentHead, origFleet, origSetBodyCls, origShellPlane, origUrl;

    test.beforeEach(() => {
        origApplyBodyCls = Neo.main?.DomAccess?.applyBodyCls;
        origDocumentHead = Neo.main?.addon?.DocumentHead;
        origFleet        = globalThis.AgentOS?.fleet;
        origSetBodyCls   = Neo.main?.DomAccess?.setBodyCls;
        origShellPlane   = Neo.main?.addon?.ShellPlane;
        origUrl          = Neo.config.url;

        delete globalThis.AgentOS?.fleet;

        Neo.config.url = {href: 'http://127.0.0.1:8080/apps/agentos/', search: ''};

        const domAccess = Neo.ns('Neo.main.DomAccess', true);

        domAccess.applyBodyCls = async () => {};
        domAccess.setBodyCls   = async () => {};

        Neo.ns('Neo.main.addon', true).DocumentHead = {
            setTitle: () => {}
        };
        Neo.main.addon.ShellPlane = {
            planeStatus: async () => ({available: false}),
            verifyPlane: async () => ({cause: null})
        }
    });

    test.afterEach(async () => {
        while (cleanups.length > 0) {
            await cleanups.pop()()
        }

        Neo.config.url = origUrl;

        if (origFleet === undefined) {
            delete globalThis.AgentOS?.fleet
        } else {
            (globalThis.AgentOS ??= {}).fleet = origFleet
        }

        if (origApplyBodyCls === undefined) {
            delete Neo.main.DomAccess.applyBodyCls
        } else {
            Neo.main.DomAccess.applyBodyCls = origApplyBodyCls
        }

        if (origDocumentHead === undefined) {
            delete Neo.main.addon.DocumentHead
        } else {
            Neo.main.addon.DocumentHead = origDocumentHead
        }

        if (origSetBodyCls === undefined) {
            delete Neo.main.DomAccess.setBodyCls
        } else {
            Neo.main.DomAccess.setBodyCls = origSetBodyCls
        }

        if (origShellPlane === undefined) {
            delete Neo.main.addon.ShellPlane
        } else {
            Neo.main.addon.ShellPlane = origShellPlane
        }
    });

    /**
     * @summary Creates a real AgentOS Viewport for `windowId` and schedules its teardown.
     * @param {String} windowId
     * @param {Object} [extra={}]
     * @returns {AgentOS.view.Viewport}
     */
    function createViewport(windowId, extra={}) {
        const viewport = Neo.create(Viewport, {
            appName,
            parentId: 'document.body',
            windowId,
            ...extra
        });

        cleanups.push(() => {
            viewport.isDestroyed || viewport.destroy()
        });

        return viewport
    }

    test('reclaims the retained FleetCockpit on reload without constructing a duplicate and rebinds host/window/provider state', async () => {
        const mainBinding = TransactionManager.bind({windowId: 'page-1', workspaceKey: 'main'});

        cleanups.push(() => {
            TransactionManager.release('page-1');
            TransactionManager.release('page-1b');
            TransactionManager.release('vessel-1');
            delete Neo.apps['vessel-1']
        });

        const viewport1   = createViewport('page-1'),
              cockpit     = viewport1.getReference('fleet-cockpit'),
              oldProvider = viewport1.stateProvider,
              oldRoster   = oldProvider.getStore('fleetRoster'),
              oldTabBtn   = viewport1.getReference('shell').getTabAtIndex(1);

        cleanups.push(() => {
            cockpit.isDestroyed || cockpit.destroy()
        });

        await cockpit.loadTransactionManager();

        // Populate a live roster row before reload so we prove roster reconciliation across Viewport teardown
        cockpit.getController().admitRoster({
            capabilities: null,
            profileId   : 'fleet-profile:v1:http://127.0.0.1:8083/fleet',
            rows        : [{agentId: 'julia', displayName: 'Julia', status: 'online'}]
        });

        expect(oldRoster.getCount()).toBe(1);

        // Simulate a popped-out pane in a live AgentOSWidget vessel window
        const reservation = TransactionManager.reserve({
            groupId     : cockpit.topologyGroupId,
            workspaceKey: 'popup:detail'
        });

        cockpit.nativeWindows.recordOwner(cockpit.id, reservation.workspaceKey, {
            itemId  : 'detail',
            windowId: 'vessel-1'
        });
        TransactionManager.bind({...reservation, windowId: 'vessel-1'});

        const vesselMainView = {isDestroyed: false, theme: 'neo-theme-neo-dark'};

        Neo.apps['vessel-1'] = {mainView: vesselMainView, name: 'AgentOSWidget'};

        // Simulate main-window reload: release page-1 (retainWorkspace detaches cockpit), destroy old Viewport, rebind page-1b
        const {generationToken} = TransactionManager.getBinding(cockpit.topologyGroupId, 'main');

        TransactionManager.release('page-1');
        await Promise.resolve();

        expect(cockpit.isDestroyed).toBeFalsy();
        expect(cockpit.retention).toEqual({onlyOne: true, workspaceKey: 'main'});

        viewport1.destroy();

        expect(oldProvider.isDestroyed).toBe(true);
        expect(oldRoster.isDestroyed).toBe(true);
        expect(cockpit.isDestroyed).toBeFalsy();

        // A Viewport-owned write landing during the detached reload gap must buffer instead of shadowing
        cockpit.stateProvider.setData({systemTickAt: 1234567890});
        expect(cockpit.stateProvider.getDataConfig('systemTickAt')).toBeNull();
        expect(cockpit.stateProvider.getDataConfig('instanceState')).toBeNull();

        TransactionManager.bind({
            generationToken,
            groupId     : cockpit.topologyGroupId,
            windowId    : 'page-1b',
            workspaceKey: 'main'
        });

        // Spy on FleetCockpit construction to prove ZERO duplicate instances are built during reload
        const origConstruct = FleetCockpit.prototype.construct;
        let constructCalls  = 0;

        FleetCockpit.prototype.construct = function (...args) {
            constructCalls++;
            return origConstruct.apply(this, args)
        };

        let viewport2;

        try {
            viewport2 = createViewport('page-1b', {theme: 'neo-theme-neo-light'})
        } finally {
            FleetCockpit.prototype.construct = origConstruct
        }

        const
            shell      = viewport2.getReference('shell'),
            fleetTab   = shell.getTabAtIndex(1),
            fleetGrid  = cockpit.getReference('fleet-grid'),
            newRoster  = viewport2.stateProvider.getStore('fleetRoster');

        expect(constructCalls, 'reloading must not construct a duplicate FleetCockpit').toBe(0);
        expect(viewport2.getReference('fleet-cockpit')).toBe(cockpit);
        expect(viewport2.getController().getReference('fleet-cockpit')).toBe(cockpit);
        expect(shell.activeIndex).toBe(1);
        expect(shell.getCard(1)).toBe(cockpit);
        expect(shell.getActiveCard()).toBe(cockpit);

        // Fleet rail tab header & ARIA linkage remain intact on the new TabContainer
        expect(fleetTab.iconCls).toBe('fa-solid fa-satellite-dish');
        expect(fleetTab.route).toBe('/fleet');
        expect(fleetTab.text).toBe('Fleet');
        expect(fleetTab.pressed).toBe(true);
        expect(fleetTab.cardId).toBe(cockpit.id);
        expect(fleetTab.id).not.toBe(oldTabBtn.id);
        expect(cockpit.getVdomRoot()['aria-labelledby']).toBe(fleetTab.id);

        // Window id & retention state rebound cleanly
        expect(cockpit.windowId).toBe('page-1b');
        expect(cockpit.getController().windowId).toBe('page-1b');
        expect(cockpit.stateProvider.windowId).toBe('page-1b');
        expect(fleetGrid.windowId).toBe('page-1b');
        expect(cockpit.retention).toBeNull();
        expect(FleetCockpit.takeRetained('page-1b'), 'takeRetained consumes the retention slot once').toBeNull();

        // Provider hierarchy, shared stores, formulas, and bindings rebind to the new Viewport
        expect(cockpit.stateProvider.getParent()).toBe(viewport2.stateProvider);
        expect(cockpit.stateProvider.getDataConfig('instanceState')).toBeNull();
        expect(cockpit.stateProvider.getDataConfig('systemTickAt')).toBeNull();
        expect(cockpit.stateProvider.findWriteOwner('instanceState')).toBe(viewport2.stateProvider);
        expect(viewport2.stateProvider.getData('systemTickAt')).toBe(1234567890);
        expect(fleetGrid.store).toBe(newRoster);
        expect(newRoster.isDestroyed).toBeFalsy();
        expect(newRoster.getCount()).toBe(1);
        expect(newRoster.get('julia')?.displayName).toBe('Julia');
        expect(fleetGrid.mergeQueueStore).toBe(viewport2.stateProvider.getStore('fleetAwaitingMerge'));
        expect(fleetGrid.peerStore).toBe(viewport2.stateProvider.getStore('externalPeers'));

        viewport2.stateProvider.setData({gridAdapterState: 'live'});
        expect(fleetGrid.adapterState).toBe('live');

        cockpit.stateProvider.setData({daemonState: 'running', streamAdapterState: 'live'});
        expect(viewport2.stateProvider.getData('instanceState')).toBe('ok');
        expect(cockpit.getReference('fleet-spine-banner').hidden).toBe(true);

        // Viewport only hands the retained cockpit over — cockpit owns its own host connection
        expect(Viewport.prototype.rebindRetainedCockpit).toBeUndefined();

        // Open AgentOSWidget vessels follow the reloaded Viewport theme
        expect(vesselMainView.theme).toBe('neo-theme-neo-light');
        expect(mainBinding.groupId).toBe(cockpit.topologyGroupId)
    });

    test('connectHost runs one immediate refresh pass on reload, rebinds every pane store and listener without stacking timers or leaking prior-window listeners', async () => {
        const
            app1 = Neo.create(HostApp, {windowId: 'page-2'}),
            app2 = Neo.create(HostApp, {windowId: 'page-2b'});

        Neo.apps['page-2']  = app1;
        Neo.apps['page-2b'] = app2;

        TransactionManager.bind({windowId: 'page-2', workspaceKey: 'main'});

        cleanups.push(() => {
            TransactionManager.release('page-2');
            TransactionManager.release('page-2b');
            TransactionManager.release('vessel-2');
            delete Neo.apps['page-2'];
            delete Neo.apps['page-2b'];
            delete Neo.apps['vessel-2'];
            app1.isDestroyed || app1.destroy();
            app2.isDestroyed || app2.destroy()
        });

        const calls = {
            activity       : 0,
            deploymentState: 0,
            externalPeers  : 0,
            goldenPath     : 0,
            graphScene     : 0,
            openWork       : 0,
            roster         : 0,
            wakeStart      : 0,
            wakeStop       : 0
        };

        const sources = {
            lane      : {confidence: 'none',     reason: null, source: 'memory-core:mailbox', state: 'not-wired'},
            repoStatus: {confidence: 'observed', reason: null, source: 'fleet:fleetStatus',   state: 'wired'},
            roster    : {confidence: 'observed', reason: null, source: 'fleet:listAgents',    state: 'wired'},
            runtime   : {confidence: 'observed', reason: null, source: 'fleet:runtimeStatus', state: 'wired'}
        };

        const profileId = 'fleet-profile:v1:http://127.0.0.1:8083/fleet';

        (globalThis.AgentOS ??= {}).fleet = {
            registryBridge: {
                profileId,
                fleetActivity: async () => {
                    calls.activity++;
                    return {capability: {state: 'wired'}, counts: [], events: []}
                },
                fleetDeploymentState: async () => {
                    calls.deploymentState++;
                    return {ageMs: 0, generatedAt: Date.now(), services: [], state: 'ok'}
                },
                fleetGoldenPath: async () => {
                    calls.goldenPath++;
                    return {admission: {admitted: true}, capability: {state: 'wired'}, route: {items: [], status: 'fresh'}}
                },
                fleetGraphScene: async () => {
                    calls.graphScene++;
                    return {capability: {state: 'wired'}, edges: [], nodes: []}
                },
                fleetMailboxMirror: async () => ({
                    messages : [{from: '@neo-gemini-julia', sentAt: '2026-12-26T14:00:00.000Z', to: 'AGENT:*'}],
                    truncated: false
                }),
                fleetOpenWork: async () => {
                    calls.openWork++;
                    return {
                        awaitingMerge: [{
                            ci        : 'green',
                            draft     : false,
                            mergeable : true,
                            number    : 1320,
                            observedAt: '2026-12-26T14:00:00.000Z',
                            repo      : 'neomjs/neo-agent-institution',
                            stale     : false,
                            title     : 'Reclaim retained cockpit'
                        }],
                        coverage  : 'complete',
                        observedAt: '2026-12-26T14:00:00.000Z',
                        reason    : null,
                        seats     : {},
                        state     : 'ok'
                    }
                },
                fleetRoster: async () => {
                    calls.roster++;
                    return {
                        rows: [{
                            displayName   : 'Julia',
                            githubUsername: 'neo-gemini-julia',
                            id            : 'julia',
                            lifecycle     : {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'running'},
                            sources
                        }]
                    }
                },
                openWakeStream: () => ({
                    describe               : () => ({lastCatchUp: null, lastState: {armedForViewer: true}}),
                    resolveDeliveryLiveness: () => ({alive: false, reason: 'standby'}),
                    start                  : () => { calls.wakeStart++ },
                    stop                   : () => { calls.wakeStop++ }
                })
            }
        };

        Neo.main.addon.ShellPlane.externalPeers = async () => {
            calls.externalPeers++;
            return {
                peers: [{
                    alias    : 'partner',
                    channel  : 'mail',
                    link     : 'https://example.org',
                    linkOpens: true
                }]
            }
        };

        const viewport1  = createViewport('page-2'),
              cockpit    = viewport1.getReference('fleet-cockpit'),
              controller = cockpit.getController(),
              oldRoster  = viewport1.stateProvider.getStore('fleetRoster');

        cleanups.push(() => {
            cockpit.isDestroyed || cockpit.destroy()
        });

        await cockpit.loadTransactionManager();

        // Initial boot pass settles onto page-2's Viewport stores
        await expect.poll(() => viewport1.stateProvider.getStore('fleetRoster').getCount()).toBe(1);
        await expect.poll(() => viewport1.stateProvider.getStore('fleetAwaitingMerge').getCount()).toBe(1);
        await expect.poll(() => viewport1.stateProvider.getStore('externalPeers').getCount()).toBe(1);

        // Materialize both detail and defineAgent so every entry in FleetCockpit.paneStores is live across reload
        controller.onAgentSelect({agentId: 'julia'});
        controller.onAddAgentRequest({});
        await cockpit.refreshPromise;
        await expect.poll(() => cockpit.getLivePane('detail')).toBeTruthy();
        await expect.poll(() => cockpit.getLivePane('defineAgent')).toBeTruthy();

        const detailPane = cockpit.getLivePane('detail'),
              definePane = cockpit.getLivePane('defineAgent'),
              fleetPane  = cockpit.getLivePane('fleet');

        expect(fleetPane.mergeQueueStore).toBe(viewport1.stateProvider.getStore('fleetAwaitingMerge'));
        expect(fleetPane.peerStore).toBe(viewport1.stateProvider.getStore('externalPeers'));
        expect(detailPane.agentDefinitions).toBe(viewport1.stateProvider.getStore('agentDefinitions'));
        expect(detailPane.fleetTenants).toBe(viewport1.stateProvider.getStore('fleetTenants'));
        expect(detailPane.instanceStore).toBe(viewport1.stateProvider.getStore('fleetInstances'));
        expect(definePane.instanceStore).toBe(viewport1.stateProvider.getStore('fleetInstances'));

        // Hide page-2 before reload so we also prove visibility state resets cleanly on visible page-2b
        app1.fire('visibilitychange', {hidden: true, windowId: 'page-2'});
        expect(controller.livenessHidden).toBe(true);

        const timerIdBefore     = controller.livenessTimerId,
              generationBefore  = controller.livenessGeneration,
              wakeConsumerBefore = controller.viewerWakeConsumer,
              callsBeforeReload = {...calls};

        expect(timerIdBefore).not.toBeNull();
        expect(controller.livenessApp).toBe(app1);
        expect(controller.rosterStore).toBe(oldRoster);

        // Record an open vessel so releasing page-2 retains the cockpit
        const reservation = TransactionManager.reserve({
            groupId     : cockpit.topologyGroupId,
            workspaceKey: 'popup:detail'
        });

        cockpit.nativeWindows.recordOwner(cockpit.id, reservation.workspaceKey, {
            itemId  : 'detail',
            windowId: 'vessel-2'
        });
        TransactionManager.bind({...reservation, windowId: 'vessel-2'});

        const {generationToken} = TransactionManager.getBinding(cockpit.topologyGroupId, 'main');

        TransactionManager.release('page-2');
        await Promise.resolve();
        viewport1.destroy();

        TransactionManager.bind({
            generationToken,
            groupId     : cockpit.topologyGroupId,
            windowId    : 'page-2b',
            workspaceKey: 'main'
        });

        // Spy on both FleetCockpit construction and setInterval during reload reclaim
        const origConstruct   = FleetCockpit.prototype.construct,
              origSetInterval = globalThis.setInterval;
        let constructCalls    = 0,
            setIntervalCalls  = 0;

        FleetCockpit.prototype.construct = function (...args) {
            constructCalls++;
            return origConstruct.apply(this, args)
        };
        globalThis.setInterval = (...args) => {
            setIntervalCalls++;
            return origSetInterval(...args)
        };

        let viewport2;

        try {
            viewport2 = createViewport('page-2b')
        } finally {
            FleetCockpit.prototype.construct = origConstruct;
            globalThis.setInterval           = origSetInterval
        }

        const newProvider = viewport2.stateProvider,
              newRoster   = newProvider.getStore('fleetRoster'),
              newQueue    = newProvider.getStore('fleetAwaitingMerge'),
              newPeers    = newProvider.getStore('externalPeers');

        // Zero duplicate constructions, zero stacked intervals, zero duplicate wake consumers
        expect(constructCalls).toBe(0);
        expect(setIntervalCalls).toBe(0);
        expect(controller.livenessTimerId).toBe(timerIdBefore);
        expect(controller.livenessGeneration).toBe(generationBefore);
        expect(controller.viewerWakeConsumer).toBe(wakeConsumerBefore);
        expect(calls.wakeStart).toBe(1);
        expect(calls.wakeStop).toBe(0);

        // Every pane declared in FleetCockpit.paneStores rebound onto viewport2's stores
        expect(fleetPane.mergeQueueStore).toBe(newQueue);
        expect(fleetPane.peerStore).toBe(newPeers);
        expect(detailPane.agentDefinitions).toBe(newProvider.getStore('agentDefinitions'));
        expect(detailPane.fleetTenants).toBe(newProvider.getStore('fleetTenants'));
        expect(detailPane.instanceStore).toBe(newProvider.getStore('fleetInstances'));
        expect(definePane.instanceStore).toBe(newProvider.getStore('fleetInstances'));

        // Immediate refresh pass fills the new page's merge queue, external peers, and provider truths right away
        await expect.poll(() => newQueue.getCount()).toBe(1);
        await expect.poll(() => newPeers.getCount()).toBe(1);
        await expect.poll(() => newProvider.getData('deploymentState.state')).toBe('ok');
        await expect.poll(() => newProvider.getData('goldenPathEnvelope.capability.state')).toBe('wired');
        await expect.poll(() => newProvider.getData('graphSceneEnvelope.capability.state')).toBe('wired');

        expect(newQueue.get('neomjs/neo-agent-institution#1320')?.title).toBe('Reclaim retained cockpit');
        expect(newPeers.get('partner')?.exchangeState).toBe('recorded');
        expect(calls.openWork).toBe(callsBeforeReload.openWork + 1);
        expect(calls.externalPeers).toBe(callsBeforeReload.externalPeers + 1);
        expect(calls.roster).toBe(callsBeforeReload.roster + 1);
        expect(calls.deploymentState).toBe(callsBeforeReload.deploymentState + 1);

        // Visibility listener detached from app1 (no leak), attached once on app2, and hidden state synced
        expect(controller.livenessApp).toBe(app2);
        expect(controller.livenessHidden).toBe(false);

        let pushVisibilityCalls = 0,
            tickCalls           = 0;

        const origPushVis = controller.onPushVisibilityChange,
              origTick    = controller.onLivenessTick;

        controller.onPushVisibilityChange = function (hidden) {
            pushVisibilityCalls++;
            return origPushVis.call(this, hidden)
        };
        controller.onLivenessTick = function (...args) {
            tickCalls++;
            return origTick.apply(this, args)
        };

        // Events on departed app1 must never reach controller after reload
        app1.fire('visibilitychange', {hidden: true, windowId: 'page-2b'});
        expect(pushVisibilityCalls).toBe(0);
        expect(controller.livenessHidden).toBe(false);

        // Events on app2 reach controller exactly ONCE (zero duplicate subscription)
        app2.fire('visibilitychange', {hidden: true, windowId: 'page-2b'});
        expect(pushVisibilityCalls).toBe(1);
        expect(controller.livenessHidden).toBe(true);

        app2.fire('visibilitychange', {hidden: false, windowId: 'page-2b'});
        expect(pushVisibilityCalls).toBe(2);
        expect(controller.livenessHidden).toBe(false);
        expect(tickCalls).toBe(1);

        // Roster recordChange listener bound ONCE onto newRoster (no duplicate firing)
        expect(controller.rosterStore).toBe(newRoster);
        controller.applySelection(newRoster.get('julia'), {syncDock: false});

        let applyRecordCalls = 0;

        const origApplyRecord = detailPane.applyRecord;

        detailPane.applyRecord = function (...args) {
            applyRecordCalls++;
            return origApplyRecord.apply(this, args)
        };

        newRoster.get('julia').set({displayName: 'Julia updated'});
        expect(applyRecordCalls).toBe(1);

        // Re-running connectHost on the same host stays idempotent (zero duplicate listeners)
        cockpit.connectHost();
        newRoster.get('julia').set({displayName: 'Julia idempotent'});
        expect(applyRecordCalls).toBe(2);

        app2.fire('visibilitychange', {hidden: true, windowId: 'page-2b'});
        expect(pushVisibilityCalls).toBe(3);

        // Drain in-flight async reads and list updates before teardown
        await expect.poll(() => controller.externalPeersReadInFlight).toBe(0);
        await expect.poll(() => controller.gridReadInFlight).toBe(0);
        await Promise.resolve();
        await Promise.resolve();

        const applyCallsBeforeDestroy = applyRecordCalls;

        // Teardown detaches both roster store and app2 visibility listeners cleanly
        cockpit.destroy();
        expect(controller.isDestroyed).toBe(true);
        expect(controller.rosterStore).toBeUndefined();
        expect(controller.livenessApp).toBeUndefined();

        newRoster.get('julia').set({displayName: 'Julia after destroy'});
        expect(applyRecordCalls).toBe(applyCallsBeforeDestroy);

        app2.fire('visibilitychange', {hidden: false, windowId: 'page-2b'});
        expect(pushVisibilityCalls).toBe(3)
    });

    test('constructs a fresh FleetCockpit normally when takeRetained returns null', () => {
        TransactionManager.bind({windowId: 'page-fresh', workspaceKey: 'main'});

        cleanups.push(() => {
            TransactionManager.release('page-fresh')
        });

        const origConstruct = FleetCockpit.prototype.construct;
        let constructCalls  = 0;

        FleetCockpit.prototype.construct = function (...args) {
            constructCalls++;
            return origConstruct.apply(this, args)
        };

        let viewport;

        try {
            viewport = createViewport('page-fresh')
        } finally {
            FleetCockpit.prototype.construct = origConstruct
        }

        const
            cockpit  = viewport.getReference('fleet-cockpit'),
            shell    = viewport.getReference('shell'),
            fleetTab = shell.getTabAtIndex(1);

        expect(constructCalls).toBe(1);
        expect(cockpit).toBeInstanceOf(FleetCockpit);
        expect(cockpit.reference).toBe('fleet-cockpit');
        expect(cockpit.windowId).toBe('page-fresh');
        expect(shell.activeIndex).toBe(1);
        expect(shell.getCard(1)).toBe(cockpit);
        expect(fleetTab.iconCls).toBe('fa-solid fa-satellite-dish');
        expect(fleetTab.route).toBe('/fleet');
        expect(fleetTab.text).toBe('Fleet');
        expect(fleetTab.cardId).toBe(cockpit.id)
    });

    test('constructs a fresh FleetCockpit after reload when no pane was open in a vessel window', async () => {
        const binding = TransactionManager.bind({windowId: 'page-home-1', workspaceKey: 'main'});

        cleanups.push(() => {
            TransactionManager.release('page-home-1');
            TransactionManager.release('page-home-1b')
        });

        const viewport1 = createViewport('page-home-1'),
              cockpit1  = viewport1.getReference('fleet-cockpit');

        await cockpit1.loadTransactionManager();

        const {generationToken} = TransactionManager.getBinding(binding.groupId, 'main');

        TransactionManager.release('page-home-1');
        await Promise.resolve();
        viewport1.destroy();

        expect(cockpit1.isDestroyed).toBe(true);

        TransactionManager.bind({
            generationToken,
            groupId     : binding.groupId,
            windowId    : 'page-home-1b',
            workspaceKey: 'main'
        });

        expect(FleetCockpit.takeRetained('page-home-1b')).toBeNull();

        const viewport2 = createViewport('page-home-1b'),
              cockpit2  = viewport2.getReference('fleet-cockpit'),
              fleetTab  = viewport2.getReference('shell').getTabAtIndex(1);

        expect(cockpit2).toBeInstanceOf(FleetCockpit);
        expect(cockpit2).not.toBe(cockpit1);
        expect(cockpit2.windowId).toBe('page-home-1b');
        expect(fleetTab.route).toBe('/fleet');
        expect(fleetTab.cardId).toBe(cockpit2.id)
    })
});
