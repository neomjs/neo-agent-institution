import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'CockpitPaneCatalogTest'
    }
});

import {test, expect}       from '@playwright/test';
import Neo                  from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core            from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import '../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import Authoring            from '../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/Authoring.mjs';
import Component            from '../../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import WorkspaceDocument    from '../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/WorkspaceDocument.mjs';
import CockpitPaneCatalog    from '../../../../../../apps/agentos/util/CockpitPaneCatalog.mjs';
import CockpitPerspectives   from '../../../../../../apps/agentos/util/CockpitPerspectives.mjs';
import CockpitStateProvider  from '../../../../../../apps/agentos/view/fleet/cockpit/StateProvider.mjs';
import FleetActivityEvents   from '../../../../../../apps/agentos/store/FleetActivityEvents.mjs';
import FleetCockpit          from '../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs';
import ViewerWakeFeed        from '../../../../../../apps/agentos/store/ViewerWakeFeed.mjs';
import {createShellProvider} from '../view/fleet/cockpit/shellProvider.mjs';
import {shippedDockDocument} from '../view/fleet/cockpit/shippedDockDocument.mjs';

const EXPECTED_IDS = [
    'fleet',
    'stream',
    'memories',
    'tasks',
    'operator',
    'catchUp',
    'goldenPath',
    'detail',
    'perspectives',
    'defineAgent',
    'wakeRoutes'
];

const SHIPPED = shippedDockDocument();

test.describe('AgentOS.util.CockpitPaneCatalog', () => {
    test('registers as a Neo.core.Base singleton and exposes frozen catalog metadata shared with FleetCockpit', () => {
        expect(CockpitPaneCatalog.className).toBe('AgentOS.util.CockpitPaneCatalog');
        expect(CockpitPaneCatalog.singleton).toBe(true);
        expect(CockpitPaneCatalog instanceof core.Base).toBe(true);

        const idsA = CockpitPaneCatalog.getPaneIds(),
              idsB = CockpitPaneCatalog.getPaneIds();

        expect(idsA).toEqual(EXPECTED_IDS);
        expect(idsA).not.toBe(idsB);
        idsA.push('mutated');
        expect(CockpitPaneCatalog.getPaneIds()).toEqual(EXPECTED_IDS);

        expect(Object.isFrozen(CockpitPaneCatalog.paneStores)).toBe(true);
        expect(FleetCockpit.paneStores).toBe(CockpitPaneCatalog.paneStores);
        expect(CockpitPaneCatalog.getPaneStores('fleet')).toEqual({
            mergeQueueStore: 'fleetAwaitingMerge',
            peerStore      : 'externalPeers'
        });
        expect(CockpitPaneCatalog.getPaneStores('detail')).toEqual({
            agentDefinitions: 'agentDefinitions',
            fleetTenants    : 'fleetTenants',
            instanceStore   : 'fleetInstances'
        });
        expect(CockpitPaneCatalog.getPaneStores('defineAgent')).toEqual({
            instanceStore: 'fleetInstances'
        });
        expect(CockpitPaneCatalog.getPaneStores('stream')).toBeNull();
        expect(CockpitPaneCatalog.getPaneStores('constructor')).toBeNull();
        expect(CockpitPaneCatalog.getPaneStores('__proto__')).toBeNull();
        expect(CockpitPaneCatalog.getPaneStores(null)).toBeNull()
    });

    test('declare() builds fresh descriptors that lower node-for-node to the shipped Overview dock document', () => {
        const panesA = CockpitPaneCatalog.declare(),
              panesB = CockpitPaneCatalog.declare();

        expect(Object.keys(panesA)).toEqual(EXPECTED_IDS);
        expect(panesA).not.toBe(panesB);

        const {document, errors} = Authoring.fromZones(panesA, CockpitPerspectives.declare().Overview);

        expect(errors).toEqual([]);
        expect(document).toEqual(SHIPPED);
        expect(WorkspaceDocument.validate(document)).toEqual([]);

        // Mutating one returned catalog never aliases a subsequent declaration
        panesA.fleet.header.text      = 'Mutated';
        panesA.fleet.listeners.custom = 'onCustom';
        panesA.fleet.bind.extra       = 'stores.extra';

        expect(panesB.fleet.header.text).toBe('Fleet');
        expect(panesB.fleet.listeners.custom).toBeUndefined();
        expect(panesB.fleet.bind.extra).toBeUndefined()
    });

    test('buildPaneDescriptor() enforces closable, autoHidden, eager/lazy module contracts, and fails closed on unknown keys', () => {
        const detail = CockpitPaneCatalog.buildPaneDescriptor('detail'),
              fleet  = CockpitPaneCatalog.buildPaneDescriptor('fleet'),
              stream = CockpitPaneCatalog.buildPaneDescriptor('stream'),
              wake   = CockpitPaneCatalog.buildPaneDescriptor('wakeRoutes');

        expect(fleet.closable).toBe(false);
        expect('autoHidden' in fleet).toBe(false);
        expect(fleet.module.config?.className).toBe('AgentOS.view.fleet.roster.Container');

        expect(detail.closable).toBe(false);
        expect(detail.autoHidden).toBe(true);
        expect(detail.module.config?.className).toBe('AgentOS.view.fleet.detail.Container');

        expect('closable' in stream).toBe(false);
        expect('autoHidden' in stream).toBe(false);
        expect(stream.module.config?.className).toBe('AgentOS.view.fleet.activity.Container');

        expect('closable' in wake).toBe(false);
        expect(wake.autoHidden).toBe(true);
        expect(typeof wake.module).toBe('function');
        expect(wake.module.config).toBeUndefined();

        for (const bad of ['ghost', '', 'constructor', 'toString', '__proto__', null, undefined, 42]) {
            expect(CockpitPaneCatalog.buildPaneDescriptor(bad), String(bad)).toBeNull()
        }
    });

    test('buildVesselPlaceholder() resolves label fallback order: item.title -> item.reference -> itemId', () => {
        expect(CockpitPaneCatalog.buildVesselPlaceholder({
            item  : {reference: 'agent-detail', title: 'Agent detail'},
            itemId: 'detail'
        })).toEqual({
            ntype: 'component',
            cls  : ['fm-pane-placeholder'],
            html : 'Agent detail is open in its own window'
        });

        expect(CockpitPaneCatalog.buildVesselPlaceholder({
            item  : {reference: 'agent-detail'},
            itemId: 'detail'
        }).html).toBe('agent-detail is open in its own window');

        expect(CockpitPaneCatalog.buildVesselPlaceholder({
            item  : null,
            itemId: 'memories'
        }).html).toBe('memories is open in its own window')
    });

    test('lookup and normalization helpers resolve every declared pane and reject unknown or inherited keys', () => {
        for (const [itemId, record] of Object.entries(SHIPPED.items)) {
            expect(CockpitPaneCatalog.hasPane(itemId), itemId).toBe(true);
            expect(CockpitPaneCatalog.getPaneReference(itemId), itemId).toBe(record.reference);
            expect(CockpitPaneCatalog.getPaneTitle(itemId), itemId).toBe(record.title);
            expect(CockpitPaneCatalog.findItemIdByReference(record.reference), record.reference).toBe(itemId);
            expect(CockpitPaneCatalog.findItemIdByReference(`  ${record.reference}  `)).toBe(itemId);
            expect(CockpitPaneCatalog.normalizePaneId(itemId)).toBe(itemId);
            expect(CockpitPaneCatalog.normalizePaneId(` ${itemId} `)).toBe(itemId);
            expect(CockpitPaneCatalog.normalizePaneId(` ${record.reference} `)).toBe(itemId);

            const meta = CockpitPaneCatalog.getPaneMetadata(itemId);

            expect(meta).toEqual({
                autoHidden: record.autoHidden === true,
                closable  : record.closable !== false,
                reference : record.reference,
                title     : record.title
            });

            // Returned metadata copy is isolated from internal catalog config
            meta.title = 'Tampered';
            expect(CockpitPaneCatalog.getPaneTitle(itemId)).toBe(record.title)
        }

        for (const bad of ['unknown', '', '   ', 'constructor', '__proto__', 'valueOf', null, undefined, 123]) {
            expect(CockpitPaneCatalog.hasPane(bad), `hasPane(${String(bad)})`).toBe(false);
            expect(CockpitPaneCatalog.getPaneMetadata(bad), `getPaneMetadata(${String(bad)})`).toBeNull();
            expect(CockpitPaneCatalog.getPaneReference(bad), `getPaneReference(${String(bad)})`).toBeNull();
            expect(CockpitPaneCatalog.getPaneTitle(bad), `getPaneTitle(${String(bad)})`).toBeNull();
            expect(CockpitPaneCatalog.findItemIdByReference(bad), `findItemIdByReference(${String(bad)})`).toBeNull();
            expect(CockpitPaneCatalog.normalizePaneId(bad), `normalizePaneId(${String(bad)})`).toBeNull()
        }
    });

    test('preserved-item and controller-scope policy helpers enforce rail and listener boundaries', () => {
        expect(CockpitPaneCatalog.preservedItemIds).toEqual(['detail', 'perspectives', 'defineAgent', 'wakeRoutes']);

        for (const id of ['detail', 'perspectives', 'defineAgent', 'wakeRoutes']) {
            expect(CockpitPaneCatalog.isPreservedItemId(id), id).toBe(true)
        }

        for (const id of ['fleet', 'stream', 'memories', 'tasks', 'operator', 'catchUp', 'goldenPath', 'ghost', null]) {
            expect(CockpitPaneCatalog.isPreservedItemId(id), String(id)).toBe(false)
        }

        expect(CockpitPaneCatalog.resolvePreservedItemIds(SHIPPED)).toEqual(['detail', 'perspectives', 'defineAgent', 'wakeRoutes']);
        expect(CockpitPaneCatalog.resolvePreservedItemIds({items: {wakeRoutes: {}, detail: {}}})).toEqual(['detail', 'wakeRoutes']);
        expect(CockpitPaneCatalog.resolvePreservedItemIds(null)).toEqual([]);
        expect(CockpitPaneCatalog.resolvePreservedItemIds({})).toEqual([]);

        expect(CockpitPaneCatalog.requiresControllerScope('fleet')).toBe(false);
        expect(CockpitPaneCatalog.requiresControllerScope('defineAgent')).toBe(false);

        for (const id of ['stream', 'memories', 'tasks', 'operator', 'catchUp', 'goldenPath', 'detail', 'perspectives', 'wakeRoutes']) {
            expect(CockpitPaneCatalog.requiresControllerScope(id), id).toBe(true)
        }
    });

    test('normalizeRestoredDocument() retires undeclared panes, enforces fleet presence and closable policy without mutating input', () => {
        const panes = CockpitPaneCatalog.declare();

        // 1. Retires an undeclared legacy pane cleanly
        const legacy = WorkspaceDocument.clone(SHIPPED);

        legacy.items.goldenPathGraph = {reference: 'golden-path-graph', title: 'Route graph', closable: false, locked: true};
        legacy.nodes['stream-tabs'].items.push('goldenPathGraph');

        const retired = CockpitPaneCatalog.normalizeRestoredDocument({document: legacy, panes});

        expect(retired.errors).toEqual([]);
        expect(retired.document.items.goldenPathGraph).toBeUndefined();
        expect(retired.document).toEqual(SHIPPED);

        // 2. Enforces fleet.closable=false over a tampered restored layout without mutating input
        const tampered = WorkspaceDocument.clone(SHIPPED);

        tampered.items.fleet.closable = true;

        const enforced = CockpitPaneCatalog.normalizeRestoredDocument({document: tampered, panes});

        expect(enforced.errors).toEqual([]);
        expect(enforced.document.items.fleet.closable).toBe(false);
        expect(tampered.items.fleet.closable, 'caller document stays unmutated').toBe(true);

        // 3. Refuses a layout missing the Fleet roster when panes.fleet is declared
        const noFleet = WorkspaceDocument.clone(SHIPPED);

        delete noFleet.items.fleet;

        const refused = CockpitPaneCatalog.normalizeRestoredDocument({document: noFleet, panes});

        expect(refused.errors).toEqual(['This layout has no Fleet roster. Choose Overview, Focus or Review.']);

        // 4. Catalog-free host keeps the supplied document untouched
        const passthrough = CockpitPaneCatalog.normalizeRestoredDocument({document: noFleet, panes: null});

        expect(passthrough.errors).toEqual([]);
        expect(passthrough.document).toBe(noFleet)
    });

    test('buildPaneSeeds() builds owner-held seeds for every seeded pane and returns null for unseeded panes', () => {
        const
            origWindowConfigs = Neo.windowConfigs,
            detailToggle      = {reference: 'detail-window-toggle'},
            memoriesToggle    = {reference: 'memories-window-toggle'},
            detailRecord      = {agentId: 'maryam'},
            controller        = {
                buildActivityActorDirectory  : () => ({ada: 'Ada'}),
                buildCatchUpPartitionOptions : () => ['all', 'fleet'],
                buildOperatorRecipientOptions: () => ['@neo-opus-ada'],
                catchUpMarkOutcome           : {state: 'ok'},
                catchUpSnapshot              : {entries: []},
                memoriesDrillSession         : 'sess-1',
                memoriesDrillSnapshot        : {turns: []},
                memoriesSnapshot             : {target: '@fallback-seat', summaries: []},
                memoriesTarget               : '@neo-gemini-maryam',
                operatorIdentityPosture      : {state: 'wired'},
                operatorRecord               : {id: 'msg-1'},
                operatorSnapshot             : {items: []},
                recentTurnsReader            : {snapshot: {coverage: 'wired', turns: []}},
                rosterObservedAt             : 1700000000000,
                tasksSnapshot                : {items: [{id: 't1'}]},
                wakeRoutesSnapshot           : {count: 2}
            },
            host              = {
                buildDetailWindowToggle  : () => detailToggle,
                buildMemoriesWindowToggle: () => memoriesToggle,
                detailRecord,
                getStateProvider         : () => ({getData: key => key === 'gridAdapterState' ? 'live' : null}),
                windowId                 : 'win-stage'
            };

        Neo.windowConfigs = {
            ...(origWindowConfigs || {}),
            'win-stage': {
                environment   : 'development',
                stageLaunchUrl: 'http://127.0.0.1:8080/stage/',
                url           : {href: 'http://127.0.0.1:8080/apps/agentos/'}
            }
        };

        try {
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'fleet'})).toEqual({stageEnabled: true});
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host: {...host, windowId: 'missing'}, itemId: 'fleet'})).toEqual({stageEnabled: false});
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'stream'})).toEqual({actorDirectory: {ada: 'Ada'}});
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'detail'})).toEqual({
                recentTurns     : {coverage: 'wired', turns: []},
                record          : detailRecord,
                rosterObservedAt: 1700000000000,
                rosterState     : 'live',
                shellTools      : [detailToggle]
            });
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'operator'})).toEqual({
                identityPosture : {state: 'wired'},
                recipientOptions: ['@neo-opus-ada'],
                record          : {id: 'msg-1'},
                snapshot        : {items: []}
            });
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'catchUp'})).toEqual({
                markOutcome     : {state: 'ok'},
                partitionOptions: ['all', 'fleet'],
                snapshot        : {entries: []}
            });
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'memories'})).toEqual({
                activeAgent  : '@neo-gemini-maryam',
                drillSession : 'sess-1',
                drillSnapshot: {turns: []},
                shellTools   : [memoriesToggle],
                snapshot     : {target: '@fallback-seat', summaries: []}
            });
            expect(CockpitPaneCatalog.buildPaneSeeds({
                controller: {...controller, memoriesTarget: null},
                host,
                itemId    : 'memories'
            }).activeAgent).toBe('@fallback-seat');
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'wakeRoutes'})).toEqual({snapshot: {count: 2}});
            expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: 'tasks'})).toEqual({snapshot: {items: [{id: 't1'}]}});

            for (const unseeded of ['perspectives', 'defineAgent', 'goldenPath', 'unknown', 'constructor', null]) {
                expect(CockpitPaneCatalog.buildPaneSeeds({controller, host, itemId: unseeded}), String(unseeded)).toBeNull()
            }
        } finally {
            Neo.windowConfigs = origWindowConfigs
        }
    });

    test('seedCandidate() merges stores and seeds onto plain configs, scopes controller listeners, and passes live instances through untouched', () => {
        const
            controller     = {id: 'ctrl-1', tasksSnapshot: {count: 3}},
            storeToken     = {id: 'store-1'},
            host           = {
                getController    : () => controller,
                resolvePaneStores: itemId => itemId === 'fleet' ? {mergeQueueStore: storeToken} : null,
                windowId         : 'missing'
            },
            liveComponent  = Neo.create(Component, {appName: 'CockpitPaneCatalogTest'}),
            taskListeners  = {tasksRequest: 'onTasksRequest'},
            fleetListeners = {agentSelect: 'onAgentSelect'};

        try {
            expect(CockpitPaneCatalog.seedCandidate({candidate: null, host, itemId: 'tasks'})).toBeNull();
            expect(CockpitPaneCatalog.seedCandidate({candidate: liveComponent, host, itemId: 'tasks'})).toBe(liveComponent);

            const seededTasks = CockpitPaneCatalog.seedCandidate({
                candidate: {listeners: taskListeners, reference: 'tasks'},
                host,
                itemId   : 'tasks'
            });

            expect(seededTasks.snapshot).toEqual({count: 3});
            expect(seededTasks.listeners).toEqual({scope: controller, tasksRequest: 'onTasksRequest'});
            expect(seededTasks.listeners).not.toBe(taskListeners);
            expect(taskListeners.scope).toBeUndefined();

            const seededFleet = CockpitPaneCatalog.seedCandidate({
                candidate: {listeners: fleetListeners, reference: 'fleet-grid'},
                host,
                itemId   : 'fleet'
            });

            expect(seededFleet.mergeQueueStore).toBe(storeToken);
            expect(seededFleet.stageEnabled).toBe(false);
            expect(seededFleet.listeners).toBe(fleetListeners);
            expect(seededFleet.listeners.scope).toBeUndefined();

            const defineListeners = {agentDefinitionAccepted: 'up.onAgentDefinitionAccepted'},
                  seededDefine    = CockpitPaneCatalog.seedCandidate({
                      candidate: {listeners: defineListeners, reference: 'define-agent'},
                      host,
                      itemId   : 'defineAgent'
                  });

            expect(seededDefine.listeners).toBe(defineListeners);
            expect(seededDefine.listeners.scope).toBeUndefined()
        } finally {
            liveComponent.destroy()
        }
    });

    test('FleetCockpit preserves config-merge customization, reactive configs, resolveProviderStore, and takeRetained', () => {
        expect(typeof FleetCockpit.takeRetained).toBe('function');
        expect(typeof FleetCockpit.prototype.resolveProviderStore).toBe('function');
        expect(Object.isFrozen(FleetCockpit.paneStores)).toBe(true);
        expect(Object.keys(FleetCockpit.config.panes)).toEqual(EXPECTED_IDS);

        class CustomCockpit extends FleetCockpit {
            static config = {
                className        : 'Test.Unit.CockpitPaneCatalog.CustomCockpit',
                activePerspective: 'Focus'
            }
        }

        CustomCockpit = Neo.setupClass(CustomCockpit);

        const shell    = createShellProvider(),
              instance = Neo.create(CustomCockpit, {
                  stateProvider: {
                      module: CockpitStateProvider,
                      parent: shell,
                      stores: {
                          fleetActivityEvents: {module: FleetActivityEvents},
                          viewerWakeFeed     : {module: ViewerWakeFeed}
                      }
                  }
              });

        try {
            expect(instance.activePerspective).toBe('Focus');
            expect(Object.keys(instance.panes)).toEqual(EXPECTED_IDS);
            expect(instance.resolveProviderStore('missingStore')).toBeNull();
            expect(instance.resolveProviderStore('fleetRoster')).toBe(shell.stores.fleetRoster);
            expect(CustomCockpit.takeRetained('nonexistent-window')).toBeNull();

            const record = {agentId: 'maryam', displayName: 'Maryam'};

            instance.set({
                detailRecord: record,
                presetError : 'Ghost: unknown perspective'
            });

            expect(instance.detailRecord).toEqual(record);
            expect(instance.presetError).toBe('Ghost: unknown perspective');
            expect(instance.getStateProvider().getData('perspectives.applyNote')).toBe('switch refused: Ghost: unknown perspective')
        } finally {
            instance.destroy();
            shell.destroy()
        }
    })
});
