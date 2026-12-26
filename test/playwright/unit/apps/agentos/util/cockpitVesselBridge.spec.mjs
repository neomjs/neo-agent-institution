import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'CockpitVesselBridgeUnitTest'
    }
});

import {test, expect}      from '@playwright/test';
import Neo                 from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core           from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                          '../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import DragCoordinator     from '../../../../../../node_modules/neo.mjs/src/manager/DragCoordinator.mjs';
import CockpitVesselBridge from '../../../../../../apps/agentos/util/CockpitVesselBridge.mjs';
import VesselContainer     from '../../../../../../apps/agentos/view/fleet/cockpit/VesselContainer.mjs';

const BORROWED_METHODS = [
    'findProjectedDockPane',
    'getDetachedWindowIds',
    'isVesselOwned',
    'isVesselPending',
    'paneReference',
    'popOutPane',
    'pushVesselTitle',
    'returnPane',
    'syncVesselTheme',
    'tearOutKeySuffix',
    'tearOutWindowName',
    'tearOutWorkspaceKey',
    'toggleVessel',
    'vesselKey',
    'vesselPane',
    'warnVesselAdmissionFailure'
];

/**
 * @summary Builds a prototype-borrowed host exercising real {@link AgentOS.view.fleet.cockpit.VesselContainer}
 * seam methods directly without defensive fallbacks.
 * @param {Object} [overrides={}]
 * @returns {Object}
 */
function makeHost(overrides = {}) {
    const
        owners      = new Map(),
        admissions  = new Map(),
        connections = new Map(),
        retirements = [],
        synced      = [],
        warnings    = [],
        refs        = {},
        dockModel   = {
            root : 'root',
            nodes: {
                root: {id: 'root', type: 'root', zones: {center: {nodeId: 'tabs-main'}}},
                'tabs-main': {id: 'tabs-main', type: 'tabs', items: ['detail', 'stream', 'memories'], activeItemId: 'stream'}
            },
            items: {
                detail  : {id: 'detail',   reference: 'agent-detail',    title: 'Agent detail'},
                memories: {id: 'memories', reference: 'memories',        title: 'Memories'},
                stream  : {id: 'stream',   reference: 'activity-stream', title: 'Activity'}
            }
        },
        nativeWindows = {
            admissions,
            connections,
            owners,
            retirements,
            connectionEntries: () => [...connections],
            getAdmission     : (sourceId, workspaceKey) => admissions.get(workspaceKey)  ?? null,
            getConnection    : (sourceId, workspaceKey) => connections.get(workspaceKey) ?? null,
            getOwner         : (sourceId, workspaceKey) => owners.get(workspaceKey)      ?? null,
            keyOf            : (sourceId, itemId) => [admissions, connections, owners].reduce(
                (key, records) => key ?? [...records].findLast(([, entry]) => entry.itemId === itemId)?.[0] ?? null,
                null
            ),
            ownerEntries: () => [...owners],
            retire      : async (sourceId, vessel) => {
                retirements.push(vessel);
                return true
            }
        },
        borrowed = Object.fromEntries(BORROWED_METHODS.map(name => [name, VesselContainer.prototype[name]])),
        host     = {
            ...borrowed,
            appName                             : 'AgentOS',
            constructor                         : VesselContainer,
            detailRecord                        : null,
            dockModel,
            dragAffordances                     : {id: 'affordances-1'},
            id                                  : 'bridge-unit-host',
            nativeVesselConversionSourceWindowId: null,
            nativeVesselParkHandlers            : null,
            nativeWindows,
            participation                       : {ownershipId: 'group-1', workspaceId: 'bridge-unit-host'},
            refs,
            synced,
            tearOutHandlers                     : {
                activeVessel: null,
                heldPane    : () => null,
                heldPanes   : () => []
            },
            theme                : 'neo-theme-neo-dark',
            vesselProxyEmbodiment: null,
            warnings,
            windowId             : 'win-main',
            getActiveDockItemId  : tabContainer => tabContainer?.activeItemId ?? null,
            getDockHost          : () => ({down: () => null}),
            getReference         : reference => host.refs[reference] ?? null,
            getStateProvider     : () => null,
            getTheme             : () => host.theme,
            onDockHeaderAction   : async () => ({errors: []}),
            resolveTopologyGroup : () => 'group-1',
            syncControlBar       : () => { synced.push(1) },
            warnVesselAdmissionFailure(kind, meta) { warnings.push({kind, meta}) },
            ...overrides
        };

    return host
}

/**
 * @summary Installs deterministic `Neo.Main` and `Neo.windowConfigs` platform stubs for window tests.
 * @param {Object} [options={}]
 * @returns {Object}
 */
function installWindowStubs({closeResult = true, openResult = true, screen = null} = {}) {
    const
        previousMain = {
            getWindowData: Neo.Main.getWindowData,
            windowClose  : Neo.Main.windowClose,
            windowOpen   : Neo.Main.windowOpen
        },
        previousConfigs = Neo.windowConfigs,
        closeCalls      = [],
        openCalls       = [];

    Neo.windowConfigs = {'win-main': {basePath: './'}};
    Neo.Main.getWindowData = async () => ({innerHeight: 900, outerHeight: 960, screen, screenLeft: 10, screenTop: 20});
    Neo.Main.windowOpen    = data => {
        openCalls.push(data);
        return typeof openResult === 'function' ? openResult(data) : Promise.resolve(openResult)
    };
    Neo.Main.windowClose   = async data => {
        closeCalls.push(data);
        return typeof closeResult === 'function' ? closeResult(data) : closeResult
    };

    return {
        closeCalls,
        openCalls,
        restore() {
            Object.assign(Neo.Main, previousMain);
            Neo.windowConfigs = previousConfigs
        }
    }
}

test.describe('AgentOS.util.CockpitVesselBridge', () => {
    test.afterEach(() => {
        Neo.apps = {}
    });

    test('registers as an AgentOS.util singleton exposing vessel compositions and bridge methods', () => {
        expect(CockpitVesselBridge.className).toBe('AgentOS.util.CockpitVesselBridge');
        expect(CockpitVesselBridge.singleton).toBe(true);
        expect(Neo.ns('AgentOS.util.CockpitVesselBridge')).toBe(CockpitVesselBridge);
        expect(CockpitVesselBridge.VESSEL_COMPOSITIONS).toEqual({
            detail: {x: 160, y: 120, width: 480, height: 640}
        });
        expect(Object.isFrozen(CockpitVesselBridge.VESSEL_COMPOSITIONS)).toBe(true);
        expect(VesselContainer.vesselCompositions).toBe(CockpitVesselBridge.VESSEL_COMPOSITIONS);

        [
            'buildParticipationConfig',
            'closeTearOutVessel',
            'createParkHandlers',
            'createProxyEmbodiment',
            'disposeNativeVessel',
            'finishNativeVesselDrag',
            'formatVesselTitle',
            'getDetachedWindowIds',
            'handleWindowDisconnect',
            'openTearOutVessel',
            'parkNativeVessel',
            'popOutPane',
            'pushVesselTitle',
            'pushVesselTitles',
            'reshowNativeVessel',
            'resolveNativeWindowDrag',
            'resolvePopOutDescriptor',
            'resolveProxyConfig',
            'returnPane',
            'suspendNativeWindowDrag',
            'syncVesselTheme',
            'toggleVessel'
        ].forEach(method => {
            expect(typeof CockpitVesselBridge[method], method).toBe('function')
        })
    });

    test('resolvePopOutDescriptor clones designed compositions, preserves measured rects, and honors subclass overrides', () => {
        const
            host       = makeHost(),
            measured   = {x: 20, y: 30, width: 960, height: 720},
            descriptor = {itemId: 'detail', proxyRect: measured, sortZone: null},
            resolved   = CockpitVesselBridge.resolvePopOutDescriptor(host, descriptor);

        expect(resolved).toEqual({
            itemId    : 'detail',
            proxyRect : {x: 160, y: 120, width: 480, height: 640},
            sourceRect: {x: 160, y: 120, width: 480, height: 640},
            sortZone  : null
        });
        expect(resolved.proxyRect).not.toBe(CockpitVesselBridge.VESSEL_COMPOSITIONS.detail);
        expect(descriptor.proxyRect).toBe(measured);
        expect(descriptor.sourceRect).toBeUndefined();

        const uncomposed = CockpitVesselBridge.resolvePopOutDescriptor(host, {itemId: 'stream', proxyRect: measured, sortZone: null});

        expect(uncomposed.proxyRect).toBe(measured);
        expect(uncomposed.sourceRect).toBe(measured);

        // Subclass override with custom composition
        class CustomVessel extends VesselContainer {
            static vesselCompositions = Object.freeze({
                memories: {x: 10, y: 20, width: 520, height: 480}
            })
        }

        const customHost = makeHost({constructor: CustomVessel});

        expect(CockpitVesselBridge.resolvePopOutDescriptor(customHost, {itemId: 'memories', proxyRect: measured}))
            .toEqual({
                itemId    : 'memories',
                proxyRect : {x: 10, y: 20, width: 520, height: 480},
                sourceRect: {x: 10, y: 20, width: 520, height: 480}
            });
        // An explicit empty override on a subclass does not fall back to default detail composition
        expect(CockpitVesselBridge.resolvePopOutDescriptor(customHost, {itemId: 'detail', proxyRect: measured}).proxyRect).toBe(measured);

        // Bare host without constructor.vesselCompositions falls back to bridge VESSEL_COMPOSITIONS
        const bareHost = makeHost({constructor: Object});

        expect(CockpitVesselBridge.resolvePopOutDescriptor(bareHost, {itemId: 'detail', proxyRect: measured}).proxyRect)
            .toEqual({x: 160, y: 120, width: 480, height: 640})
    });

    test('resolveProxyConfig and createProxyEmbodiment resolve target appName, deduplicate classes, and prefer vesselPane', () => {
        const
            heldPane      = {id: 'held-detail', isDestroyed: false},
            projectedPane = {id: 'projected-stream', isDestroyed: false},
            host          = makeHost({
                refs           : {'activity-stream': projectedPane},
                tearOutHandlers: {
                    activeVessel: null,
                    heldPane    : itemId => itemId === 'detail' ? heldPane : null,
                    heldPanes   : () => []
                }
            }),
            embodiment = CockpitVesselBridge.createProxyEmbodiment(host);

        try {
            Neo.apps['win-target'] = {name: 'AgentOSWidget'};

            expect(CockpitVesselBridge.resolveProxyConfig(host, {
                sourceSortZone: {getDragProxyConfig: () => ({cls: ['custom-proxy', 'neo-dock-dragproxy'], width: 200})},
                targetWindowId: 'win-target'
            })).toEqual({
                appName: 'AgentOSWidget',
                cls    : ['custom-proxy', 'neo-dock-dragproxy'],
                width  : 200
            });

            expect(CockpitVesselBridge.resolveProxyConfig(host, {
                sourceSortZone: null,
                targetWindowId: 'win-unknown'
            })).toEqual({
                appName: 'AgentOS',
                cls    : ['neo-dock-dragproxy']
            });

            expect(embodiment.resolvePane('detail')).toBe(heldPane);
            expect(embodiment.resolvePane('stream')).toBe(projectedPane);
            expect(embodiment.resolvePane('memories')).toBeNull()
        } finally {
            embodiment.destroy()
        }
    });

    test('native vessel park lifecycle: park, reshow, dispose, and finishNativeVesselDrag preserve retry authority', async () => {
        const
            host         = makeHost(),
            parkHandlers = CockpitVesselBridge.createParkHandlers(host);

        host.nativeVesselParkHandlers = parkHandlers;

        try {
            host.nativeWindows.owners.set('popup:detail', {
                itemId    : 'detail',
                windowId  : 'win-vessel-1',
                windowName: 'fm-tearout-detail-bridge-unit-host'
            });

            // Rejects mismatched windowName or missing host.windowId
            expect(CockpitVesselBridge.parkNativeVessel(host, {itemId: 'detail', windowName: 'wrong-name'})).toBe(false);
            host.windowId = null;
            expect(CockpitVesselBridge.parkNativeVessel(host, {itemId: 'detail', windowName: 'fm-tearout-detail-bridge-unit-host'})).toBe(false);
            host.windowId = 'win-main';

            // Accepts exact owner and records source windowId
            expect(CockpitVesselBridge.parkNativeVessel(host, {itemId: 'detail', windowName: 'fm-tearout-detail-bridge-unit-host'})).toBe(true);
            expect(host.nativeVesselConversionSourceWindowId).toBe('win-vessel-1');
            expect(CockpitVesselBridge.reshowNativeVessel(host, {itemId: 'detail', windowName: 'fm-tearout-detail-bridge-unit-host'})).toBe(true);
            expect(CockpitVesselBridge.reshowNativeVessel(host, {itemId: 'detail', windowName: 'other'})).toBe(false);

            // disposeNativeVessel refuses non-matching vessel without calling returnPane
            expect(await CockpitVesselBridge.disposeNativeVessel(host, {itemId: 'detail', windowName: 'other'})).toBe(false);
            expect(host.nativeWindows.retirements).toHaveLength(0);

            // disposeNativeVessel retires matching vessel via host.returnPane
            expect(await CockpitVesselBridge.disposeNativeVessel(host, {
                itemId      : 'detail',
                windowName  : 'fm-tearout-detail-bridge-unit-host',
                workspaceKey: 'popup:detail'
            })).toBe(true);
            expect(host.nativeWindows.retirements).toHaveLength(1);

            // finishNativeVesselDrag keeps sourceWindowId on refused close, clears only when terminal succeeds and sourceWindowId is unchanged
            host.nativeVesselConversionSourceWindowId = 'win-vessel-1';
            host.nativeVesselParkHandlers = {
                onGestureTerminal: async () => false
            };
            expect(await CockpitVesselBridge.finishNativeVesselDrag(host, {itemId: 'detail', outcome: 'committed'})).toBe(false);
            expect(host.nativeVesselConversionSourceWindowId).toBe('win-vessel-1');

            // If a newer conversion replaced sourceWindowId while terminal awaited, do not clobber the newer windowId
            host.nativeVesselParkHandlers = {
                onGestureTerminal: async () => {
                    host.nativeVesselConversionSourceWindowId = 'win-vessel-2';
                    return true
                }
            };
            expect(await CockpitVesselBridge.finishNativeVesselDrag(host, {itemId: 'detail', outcome: 'committed'})).toBe(true);
            expect(host.nativeVesselConversionSourceWindowId).toBe('win-vessel-2');

            // Normal terminal clears sourceWindowId
            host.nativeVesselParkHandlers = {onGestureTerminal: async () => true};
            expect(await CockpitVesselBridge.finishNativeVesselDrag(host, {itemId: 'detail', outcome: 'rejected'})).toBe(true);
            expect(host.nativeVesselConversionSourceWindowId).toBeNull()
        } finally {
            parkHandlers.destroy()
        }
    });

    test('buildParticipationConfig wires resolveNativeWindowDrag, suspendNativeWindowDrag, and terminal hooks', async () => {
        const
            pane      = {dockGroupNodeId: 'stale-group', dockSourceNodeId: 'stale-source', id: 'live-detail', isDestroyed: false},
            terminals = [],
            conversions = [],
            host      = makeHost({
                nativeVesselParkHandlers: {
                    onConversionIn   : payload => { conversions.push(payload); return true },
                    onGestureTerminal: async payload => { terminals.push(payload); return true }
                },
                tearOutHandlers: {
                    activeVessel: null,
                    heldPane    : itemId => itemId === 'detail' ? pane : null,
                    heldPanes   : () => []
                },
                vesselProxyEmbodiment: {id: 'proxy-1'}
            });

        host.nativeWindows.owners.set('popup:detail', {
            itemId    : 'detail',
            windowId  : 'win-detail',
            windowName: 'fm-tearout-detail-bridge-unit-host'
        });

        const config = CockpitVesselBridge.buildParticipationConfig(host);

        expect(config.affordances).toBe(host.dragAffordances);
        expect(config.dragEmbodiment).toBe(host.vesselProxyEmbodiment);
        expect(config.resolveOwnershipId()).toBe('group-1');

        const drag = config.resolveNativeWindowDrag('win-detail');

        expect(drag).toEqual({
            draggedItem      : pane,
            embodyNativeHover: true,
            sourceWindowId   : 'win-detail',
            widgetName       : 'detail'
        });
        expect(pane.dockGroupNodeId).toBeUndefined();
        expect(pane.dockSourceNodeId).toBeUndefined();
        expect(pane.dockItemId).toBe('detail');
        expect(pane.dockSourceOwnershipId).toBe('group-1');
        expect(pane.dockSourceWorkspaceId).toBe('bridge-unit-host');

        // Fails closed on unknown window or destroyed pane
        expect(config.resolveNativeWindowDrag('win-unknown')).toBeNull();
        pane.isDestroyed = true;
        expect(config.resolveNativeWindowDrag('win-detail')).toBeNull();
        pane.isDestroyed = false;

        // suspendNativeWindowDrag refuses foreign target window or mismatched source window
        expect(config.suspendNativeWindowDrag('detail', {sourceWindowId: 'win-detail', targetWindowId: 'win-other'})).toBe(false);
        expect(config.suspendNativeWindowDrag('detail', {sourceWindowId: 'win-other', targetWindowId: 'win-main'})).toBe(false);
        expect(config.suspendNativeWindowDrag('detail', {sourceWindowId: 'win-detail', targetWindowId: 'win-main'})).toBe(true);
        expect(conversions).toEqual([{
            itemId      : 'detail',
            windowName  : 'fm-tearout-detail-bridge-unit-host',
            workspaceKey: 'popup:detail'
        }]);

        // resume / retire forward rejected / committed outcomes
        expect(await config.resumeNativeWindowDrag('detail')).toBe(true);
        expect(await config.retireNativeWindowDrag(pane)).toBe(true);
        expect(terminals).toEqual([
            {itemId: 'detail', outcome: 'rejected'},
            {itemId: 'detail', outcome: 'committed'}
        ])
    });

    test('handleWindowDisconnect clears DragCoordinator candidate, restores proxy embodiment, retires only matching conversion, and syncs chrome', () => {
        const
            restored = [],
            retired  = [],
            host     = makeHost({
                nativeVesselConversionSourceWindowId: 'win-active',
                nativeVesselParkHandlers            : {onVesselRetired: payload => retired.push(payload)},
                vesselProxyEmbodiment               : {restoreByWindow: id => restored.push(id)}
            });

        DragCoordinator.nativeWindowDropCandidates.set('win-other', {widgetName: 'detail'});
        DragCoordinator.nativeWindowDropCandidates.set('win-active', {widgetName: 'detail'});

        try {
            // Unrelated disconnect clears coordinator + proxy for that window, leaves active conversion intact
            CockpitVesselBridge.handleWindowDisconnect(host, {itemId: 'detail', windowId: 'win-other'});
            expect(DragCoordinator.nativeWindowDropCandidates.has('win-other')).toBe(false);
            expect(restored).toEqual(['win-other']);
            expect(retired).toEqual([]);
            expect(host.nativeVesselConversionSourceWindowId).toBe('win-active');
            expect(host.synced).toHaveLength(1);

            // Matching disconnect retires park slot and clears conversion sourceWindowId
            CockpitVesselBridge.handleWindowDisconnect(host, {itemId: 'detail', windowId: 'win-active'});
            expect(DragCoordinator.nativeWindowDropCandidates.has('win-active')).toBe(false);
            expect(restored).toEqual(['win-other', 'win-active']);
            expect(retired).toEqual([{itemId: 'detail', retirement: true}]);
            expect(host.nativeVesselConversionSourceWindowId).toBeNull();
            expect(host.synced).toHaveLength(2)
        } finally {
            DragCoordinator.clearNativeWindowDropCandidate('win-other', {restoreSource: false});
            DragCoordinator.clearNativeWindowDropCandidate('win-active', {restoreSource: false});
            DragCoordinator.endNativeGesture('win-other');
            DragCoordinator.endNativeGesture('win-active')
        }
    });

    test('openTearOutVessel and closeTearOutVessel enforce fail-closed preconditions, sizing, naming, and platform verdict passthrough', async () => {
        const
            stubs = installWindowStubs({screen: {availWidth: 1000, availHeight: 700}}),
            host  = makeHost({refs: {'activity-stream': {id: 'live-stream'}}});

        try {
            // Unprojected pane fails closed
            expect(await CockpitVesselBridge.openTearOutVessel(host, {
                itemId          : 'detail',
                proxyRect       : null,
                topologyIdentity: {}
            })).toBeNull();
            expect(stubs.openCalls).toHaveLength(0);

            // Already-owned item fails closed even under a newly minted workspaceKey
            host.nativeWindows.owners.set('popup:stream', {itemId: 'stream', windowName: 'existing'});
            expect(await CockpitVesselBridge.openTearOutVessel(host, {
                itemId          : 'stream',
                proxyRect       : null,
                topologyIdentity: {workspaceKey: 'popup:stream:2'}
            })).toBeNull();
            host.nativeWindows.owners.clear();

            // Happy path sizes from sourceRect clamped to screen and carries topologyIdentity + suffixed windowName
            const identity = {groupId: 'g1', workspaceKey: 'popup:stream:2'},
                  opened   = await CockpitVesselBridge.openTearOutVessel(host, {
                      itemId          : 'stream',
                      proxyRect       : {x: 40, y: 50, width: 100, height: 25},
                      sourceRect      : {width: 1400, height: 600},
                      topologyIdentity: identity
                  });

            expect(opened).toEqual({
                popupHeight: 600,
                popupWidth : 1000,
                windowName : 'fm-tearout-stream:2-bridge-unit-host'
            });
            expect(stubs.openCalls[0]).toMatchObject({
                nativeCapabilities: {close: true, position: true, resize: true},
                topologyIdentity  : identity,
                url               : './apps/agentos/childapps/widget/index.html?tearout=stream&theme=neo-theme-neo-dark',
                windowFeatures    : 'height=600,left=50,top=130,width=1000',
                windowId          : 'win-main',
                windowName        : 'fm-tearout-stream:2-bridge-unit-host'
            });

            // closeTearOutVessel forwards verbatim
            expect(await CockpitVesselBridge.closeTearOutVessel(host, {windowName: 'fm-tearout-stream:2-bridge-unit-host'})).toBe(true);
            expect(stubs.closeCalls).toEqual([{names: ['fm-tearout-stream:2-bridge-unit-host'], windowId: 'win-main'}])
        } finally {
            stubs.restore()
        }

        // Blocked popup (false) and thrown platform error both resolve null
        const blocked = installWindowStubs({openResult: false});

        try {
            expect(await CockpitVesselBridge.openTearOutVessel(host, {
                itemId          : 'stream',
                proxyRect       : null,
                topologyIdentity: {}
            })).toBeNull()
        } finally {
            blocked.restore()
        }

        const failing = installWindowStubs({
            closeResult: () => { throw new Error('close exploded') },
            openResult : () => Promise.reject(new Error('open exploded'))
        });

        try {
            expect(await CockpitVesselBridge.openTearOutVessel(host, {
                itemId          : 'stream',
                proxyRect       : null,
                topologyIdentity: {}
            })).toBeNull();
            await expect(CockpitVesselBridge.closeTearOutVessel(host, {windowName: 'gone'})).rejects.toThrow('close exploded')
        } finally {
            failing.restore()
        }
    });

    test('popOutPane, returnPane, and toggleVessel enforce preconditions, refusal warnings, and one toggle grammar', async () => {
        const
            headerCalls = [],
            tabContainer = {activeItemId: 'stream', id: 'tabs-main'},
            host        = makeHost({
                getDockHost       : () => ({down: ({dockNodeId}) => dockNodeId === 'tabs-main' ? tabContainer : null}),
                onDockHeaderAction: async payload => {
                    headerCalls.push(payload);
                    return {errors: []}
                }
            });

        // Not docked
        expect(await CockpitVesselBridge.popOutPane(host, 'missing')).toEqual({
            detached: false,
            errors  : ['missing is not a docked item']
        });

        // Not visible tab in its zone
        expect(await CockpitVesselBridge.popOutPane(host, 'detail')).toEqual({
            detached: false,
            errors  : ['detail is not the visible pane of its zone']
        });

        // Happy path
        expect(await CockpitVesselBridge.popOutPane(host, 'stream')).toEqual({detached: true, errors: []});
        expect(headerCalls).toEqual([{action: 'pop-out', dockNodeId: 'tabs-main', tabContainer}]);
        expect(host.warnings).toEqual([]);
        expect(host.synced).toHaveLength(1);

        // Inactive header action (returns null/undefined) logs refusal warning and syncs bar
        host.onDockHeaderAction = async () => null;
        expect(await CockpitVesselBridge.popOutPane(host, 'stream')).toEqual({
            detached: false,
            errors  : ['Pop-out is not active on this workspace']
        });
        expect(host.warnings).toEqual([{
            kind: 'refused',
            meta: {errors: ['Pop-out is not active on this workspace'], itemId: 'stream'}
        }]);

        // toggleVessel routes docked → popOutPane, pending → refusal, owned → returnPane
        host.onDockHeaderAction = async () => ({errors: []});
        expect(await CockpitVesselBridge.toggleVessel(host, 'stream')).toEqual({detached: true, errors: []});

        host.nativeWindows.admissions.set('popup:stream', {itemId: 'stream'});
        expect(await CockpitVesselBridge.toggleVessel(host, 'stream')).toEqual({
            detached: false,
            errors  : ['a vessel is in flight for this pane']
        });
        expect(await CockpitVesselBridge.popOutPane(host, 'stream')).toEqual({
            detached: false,
            errors  : ['stream is already in a vessel']
        });
        host.nativeWindows.admissions.clear();

        // returnPane: not in vessel → refused, false close → refused, thrown error → surfaced, true → returned
        expect(await CockpitVesselBridge.returnPane(host, {itemId: 'stream'})).toEqual({
            errors  : ['stream is not in a vessel'],
            returned: false
        });

        host.nativeWindows.owners.set('popup:stream', {itemId: 'stream', windowName: 'w-stream'});
        host.nativeWindows.retire = async () => false;
        expect(await CockpitVesselBridge.returnPane(host, {itemId: 'stream'})).toEqual({
            errors  : ['the vessel window did not close'],
            returned: false
        });

        host.nativeWindows.retire = async () => { throw new Error('ipc closed') };
        expect(await CockpitVesselBridge.returnPane(host, {itemId: 'stream'})).toEqual({
            errors  : ['the vessel window did not close: ipc closed'],
            returned: false
        });

        host.nativeWindows.retire = async () => true;
        expect(await CockpitVesselBridge.toggleVessel(host, 'stream')).toEqual({
            errors  : [],
            returned: true
        })
    });

    test('getDetachedWindowIds filters live AgentOSWidget windows and syncVesselTheme updates only live targets', () => {
        const
            liveA     = {isDestroyed: false, theme: 'neo-theme-neo-dark'},
            liveB     = {isDestroyed: false, theme: 'neo-theme-neo-dark'},
            destroyed = {isDestroyed: true,  theme: 'neo-theme-neo-dark'},
            otherApp  = {isDestroyed: false, theme: 'neo-theme-neo-dark'},
            host      = makeHost();

        Neo.apps = {
            'win-a'        : {mainView: liveA,     name: 'AgentOSWidget'},
            'win-b'        : {mainView: liveB,     name: 'AgentOSWidget'},
            'win-destroyed': {mainView: destroyed, name: 'AgentOSWidget'},
            'win-other'    : {mainView: otherApp,  name: 'OtherApp'}
        };

        host.nativeWindows.owners.set('k1', {itemId: 'detail',   windowId: 'win-a'});
        host.nativeWindows.owners.set('k2', {itemId: 'memories', windowId: 'win-destroyed'});
        host.nativeWindows.owners.set('k3', {itemId: 'stream',   windowId: 'win-other'});
        host.nativeWindows.connections.set('k1', {itemId: 'detail', windowId: 'win-a'});
        host.nativeWindows.connections.set('k4', {itemId: 'tasks',  windowId: 'win-b'});

        expect(CockpitVesselBridge.getDetachedWindowIds(host)).toEqual(['win-a', 'win-b']);
        expect(CockpitVesselBridge.getDetachedWindowIds(host, 'win-b')).toEqual(['win-b']);
        expect(CockpitVesselBridge.getDetachedWindowIds(host, 'win-other')).toEqual([]);

        CockpitVesselBridge.syncVesselTheme(host, {theme: 'neo-theme-neo-light', windowId: 'win-b'});
        expect(liveA.theme).toBe('neo-theme-neo-dark');
        expect(liveB.theme).toBe('neo-theme-neo-light');

        CockpitVesselBridge.syncVesselTheme(host, {theme: 'neo-theme-neo-light'});
        expect(liveA.theme).toBe('neo-theme-neo-light');
        expect(destroyed.theme).toBe('neo-theme-neo-dark');
        expect(otherApp.theme).toBe('neo-theme-neo-dark')
    });

    test('formatVesselTitle, pushVesselTitle, and pushVesselTitles project pane, resident, and bound instance truth', () => {
        const
            titles        = [],
            previousAddon = Neo.main?.addon?.DocumentHead;

        let boundProfileId = 'p-label';

        const
            profiles = {
                'p-endpoint': {canonicalEndpoint: 'https://fleet.example/api', label: ''},
                'p-label'   : {canonicalEndpoint: 'http://127.0.0.1:8083/fleet', label: 'Local fleet'}
            },
            host = makeHost({
                detailRecord    : {displayName: 'Maryam'},
                getStateProvider: () => ({
                    getData : key  => key === 'boundProfileId' ? boundProfileId : undefined,
                    getStore: name => name === 'fleetInstances' ? {get: id => profiles[id] ?? null} : null
                })
            });

        Neo.ns('Neo.main.addon', true).DocumentHead = {setTitle: payload => titles.push(payload)};

        try {
            expect(CockpitVesselBridge.formatVesselTitle(host, 'detail')).toBe('Agent detail · Maryam — Local fleet');
            expect(CockpitVesselBridge.formatVesselTitle(host, 'memories')).toBe('Memories — Local fleet');
            expect(CockpitVesselBridge.formatVesselTitle(host, 'customPane')).toBe('customPane — Local fleet');

            boundProfileId = 'p-endpoint';
            expect(CockpitVesselBridge.formatVesselTitle(host, 'detail')).toBe('Agent detail · Maryam — fleet.example/api');

            boundProfileId = 'p-missing';
            expect(CockpitVesselBridge.formatVesselTitle(host, 'detail')).toBe('Agent detail · Maryam');

            // Falsy windowId does not call DocumentHead.setTitle
            CockpitVesselBridge.pushVesselTitle(host, {itemId: 'detail', windowId: null});
            expect(titles).toEqual([]);

            // pushVesselTitles sweeps both owners and connections via host.pushVesselTitle
            boundProfileId = 'p-label';
            host.nativeWindows.owners.set('popup:detail', {itemId: 'detail', windowId: 'win-detail'});
            host.nativeWindows.connections.set('popup:memories', {itemId: 'memories', windowId: 'win-memories'});

            CockpitVesselBridge.pushVesselTitles(host);

            expect(titles).toEqual([
                {value: 'Agent detail · Maryam — Local fleet', windowId: 'win-detail'},
                {value: 'Memories — Local fleet',              windowId: 'win-memories'}
            ])
        } finally {
            Neo.main.addon.DocumentHead = previousAddon
        }
    })
});
