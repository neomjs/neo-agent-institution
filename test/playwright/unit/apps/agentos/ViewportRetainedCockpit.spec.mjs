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

test.describe('AgentOS.view.Viewport — retained FleetCockpit reclaim on reload', () => {
    const cleanups = [];

    let origApplyBodyCls, origSetBodyCls, origShellPlane, origUrl;

    test.beforeEach(() => {
        origApplyBodyCls = Neo.main?.DomAccess?.applyBodyCls;
        origSetBodyCls   = Neo.main?.DomAccess?.setBodyCls;
        origShellPlane   = Neo.main?.addon?.ShellPlane;
        origUrl          = Neo.config.url;

        Neo.config.url = {href: 'http://127.0.0.1:8080/apps/agentos/', search: ''};

        const domAccess = Neo.ns('Neo.main.DomAccess', true);

        domAccess.applyBodyCls = async () => {};
        domAccess.setBodyCls   = async () => {};

        Neo.ns('Neo.main.addon', true).ShellPlane = {
            planeStatus: async () => ({available: false})
        }
    });

    test.afterEach(async () => {
        while (cleanups.length > 0) {
            await cleanups.pop()()
        }

        Neo.config.url = origUrl;

        if (origApplyBodyCls === undefined) {
            delete Neo.main.DomAccess.applyBodyCls
        } else {
            Neo.main.DomAccess.applyBodyCls = origApplyBodyCls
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

        // Open AgentOSWidget vessels follow the reloaded Viewport theme
        expect(vesselMainView.theme).toBe('neo-theme-neo-light');
        expect(mainBinding.groupId).toBe(cockpit.topologyGroupId)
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
