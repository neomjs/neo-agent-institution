import {setup} from '../../../../../../setup.mjs';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: 'FleetCockpitProjectionTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                     '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import {declaredPanes, shippedDockDocument} from './shippedDockDocument.mjs';

/**
 * The engine Workspace reads its own configs on the projection + view-sync paths (the action-rail
 * flags and their icons, the maximize transient, the host/shell placement). A bare spy host
 * (`Object.create(prototype)`) carries no `#configs` backing, so every such read must land on an
 * OWN property. The values are DERIVED from the classes' declared `static config` layers —
 * Workspace first, then the cockpit's own overrides up the chain — never transcribed, so an
 * Engine default flip (lock joining the default rail) reaches these specs through the pin bump
 * instead of leaving them green on a configuration the real cockpit no longer has.
 * @param {Function} cls The consumer class whose effective dock configs the spy host carries.
 * @param {Function} stopAt The first ancestor NOT to read (the generic dashboard root).
 * @returns {Object}
 */
const declaredDockConfigs = (cls, stopAt) => {
    const layers = [];

    for (let ctor = cls; ctor && ctor !== stopAt; ctor = Object.getPrototypeOf(ctor)) {
        layers.unshift(ctor)
    }

    return layers.reduce((acc, ctor) => {
        Object.entries(ctor.config || {}).forEach(([key, value]) => {
            const name = key.replace(/_$/, '');

            if (/^(dock|enableDock|flipMarkerPrefix|headerActions|maximizeMarkerPrefix|maximizedNodeId|tearOutHostParam)/.test(name)) {
                acc[name] = value
            }
        });

        return acc
    }, {})
};

/**
 * The spy-host facts that are fixture identity, not Engine contract: the projection stamps
 * the workspace `id` as the cross-zone motion boundary, the refresh awaits a mount only for
 * an unmounted host — the spy owner IS its own mounted dock host — and that host holds no
 * projected shell: the per-commit sweeps the engine runs over the projected shell walk an
 * empty item list instead of the `items` config a bare prototype cannot answer. The same goes
 * for the declaration the engine's post-commit publication reads (`PerspectiveState.read`:
 * `perspectives`, `panes`, `zones`, `activePerspective`, the selection owner, the provider):
 * a bare prototype declares nothing, so every switch here is the snapshot path and nothing is
 * published. Nor does the spy owner sit in a window: the refresh's participation sync reads
 * `windowId`, and with none it retires rather than composing a cross-window participation.
 */
const spyHostIdentity = {
    id                  : 'fleet-cockpit-spy-host',
    items               : [],
    mounted             : true,
    activePerspective   : null,
    panes               : null,
    perspectiveSelection: null,
    perspectives        : null,
    stateProvider       : null,
    windowId            : null,
    zones               : null
};

/**
 * Covers the cockpit's dock projection wiring — the live half of the §01 layout: the
 * committed `neo.dock.zone.v1` document as the layout SSOT, projected through
 * `Neo.dashboard.dock.projection.LayoutAdapter`, with the reducer / view-sync commit loop the splitters,
 * cross-zone drops and NL operations all funnel through.
 *
 * The units are the loop's own contracts (prototype-call granularity, spy owners — the
 * adapter's projection internals and the panes' rendering have their own suites):
 * fail-closed reducer purity, the one-tick deferral + destroy guard (the example's documented
 * use-after-destroy trap), instance-bound callback threading, layout-blind panes per the
 * docking design's pane contract, and owner-held pane state surviving re-projection.
 */
test.describe('Fleet cockpit — dock projection wiring (the resize commit loop)', () => {
    let ActivityStream, AgentDetail, CatchUpPane, Reconciler, Workspace, Operations, FleetCockpit, FleetCockpitController, FleetGrid, MemoriesPane, OperatorMailbox;

    // a projection-capable spy owner: the REAL prototype methods over controlled state, without
    // provider/store/bridge wiring (their routing has its own suite in fleetCockpit.spec.mjs)
    const makeHost = (overrides = {}) => {
        const
            host = Object.create(FleetCockpit.prototype),
            // the resident reading surfaces resolve their owner state + option lists through the
            // CONTROLLER seat; this projection-only host answers with the cold controller surface
            // (all-null owner state), the roster resolving through the host's provider seat as
            // the real controller does
            controllerStub = {
                // the stream resolver joins roster actor facts through the controller now; the
                // honest empty directory is exactly what an unmaterialized roster yields
                buildActivityActorDirectory  : () => ({}),
                buildCatchUpPartitionOptions : () => [],
                buildOperatorRecipientOptions: () => [],
                catchUpMarkOutcome     : null,
                catchUpSnapshot        : null,
                memoriesDrillSession   : null,
                memoriesDrillSnapshot  : null,
                memoriesSnapshot       : null,
                memoriesTarget         : null,
                operatorIdentityPosture: null,
                // the Thought stream's reader: a cold seat creates it through the selection write
                recentTurnsReader      : null,
                resolveFleetRosterStore: () => host.getStateProvider?.()?.getStore('fleetRoster') ?? null,
                tasksSnapshot          : null,
                wakeRoutesSnapshot     : null
            },
            // the REAL selection-write site runs over this host (the controller owns it now)
            _wireSelection = (() => {
                controllerStub.component      = host;
                controllerStub.memoriesTarget = null;
                controllerStub.applySelection  = FleetCockpitController.prototype.applySelection.bind(controllerStub);
                // the selection write reads the seated resident's Thought stream through the real relay
                controllerStub.loadRecentTurns = FleetCockpitController.prototype.loadRecentTurns.bind(controllerStub);
                return true
            })(),
            values = {
                getController        : () => controllerStub,
                getReference         : () => null,
                getMemoriesPane      : () => null,
                // OWN value: the inherited engine accessor walks real config state a bare fake
                // does not carry (the #configs private-member throw)
                getStateProvider     : () => null,
                // the same throw class for every config the new engine reads directly on the host
                // (the header state rides provider data; declared panes and the tear-out owner are
                // consulted at every refresh) — own values, so a bare fake answers them honestly
                stateProvider        : null,
                panes                : null,
                // the declaration as the engine captures it at construct: a fresh config per pane
                // with a runtime id, so the engine's resolvePane answers the way a live cockpit's does
                paneDeclarations     : declaredPanes(FleetCockpit, Neo),
                plugins              : [],
                zones                : null,
                nativeWindows        : null,
                tearOutHandlers      : null,
                detailRecord         : null,
                dockModel            : shippedDockDocument(),
                gridAdapterState     : 'cold',
                isDestroyed          : false,
                refreshPromise       : null,
                streamAdapterState   : 'cold',
                streamEvents         : [],
                timeout              : ms => new Promise(resolve => setTimeout(resolve, ms)),
                ...spyHostIdentity,
                ...declaredDockConfigs(FleetCockpit, Object.getPrototypeOf(Workspace)),
                ...overrides
            };

        Object.defineProperties(host, Object.fromEntries(Object.entries(values).map(([key, value]) => [key, {
            configurable: true,
            value,
            writable    : true
        }])));

        return host
    };

    // flatten a projected config tree (items recursion) for structural assertions
    const collect = (config, out = []) => {
        out.push(config);
        (config.items || []).forEach(item => collect(item, out));
        return out
    };

    test.beforeAll(async () => {
        ActivityStream      = (await import('../../../../../../../../apps/agentos/view/fleet/activity/Container.mjs')).default;
        AgentDetail         = (await import('../../../../../../../../apps/agentos/view/fleet/detail/Container.mjs')).default;
        CatchUpPane         = (await import('../../../../../../../../apps/agentos/view/fleet/catchup/Container.mjs')).default;
        MemoriesPane        = (await import('../../../../../../../../apps/agentos/view/fleet/memories/Container.mjs')).default;
        OperatorMailbox     = (await import('../../../../../../../../apps/agentos/view/fleet/mailbox/OperatorContainer.mjs')).default;
        Reconciler          = (await import('../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/projection/Reconciler.mjs')).default;
        Workspace           = (await import('../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/Workspace.mjs')).default;
        Operations          = (await import('../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/Operations.mjs')).default;
        FleetCockpit        = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs')).default;
        FleetCockpitController = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs')).default;
        FleetGrid           = (await import('../../../../../../../../apps/agentos/view/fleet/roster/Container.mjs')).default
    });

    test('consumes the engine routing while the vessel layer owns admission geometry', () => {
        // the container-declares factoring: the declared cockpit sits on its vessel layer, which sits on the
        // engine host — one chain, no sideways copies
        const vesselLayer = Object.getPrototypeOf(FleetCockpit.prototype);

        expect(vesselLayer.constructor.name).toBe('VesselContainer');
        expect(Object.getPrototypeOf(vesselLayer) === Workspace.prototype).toBe(true);

        for (const method of [
            'applyDockZoneOperation',
            'applyTearOutOperation',
            'getDockZoneDocument',
            'onDockHeaderAction',
            'onDockCrossZoneDrop',
            'onDockZoneDocumentChange',
            'projectDockModel',
            'refreshDockWorkspace',
            'reparentDockPane',
            'resolveProjectedPane',
            'settleDockPane'
        ]) {
            expect(Object.hasOwn(FleetCockpit.prototype, method), `${method} is inherited`).toBe(false);
            expect(Object.hasOwn(vesselLayer, method), `${method} is not shadowed by the vessel layer`).toBe(false)
        }

        expect(Object.hasOwn(vesselLayer, 'admitDockPopOut'), 'the host owns its admission geometry').toBe(true);
        expect(Object.hasOwn(vesselLayer, 'measureDockPaneRect'), 'measurement stays with the engine plugin').toBe(false)
    });

    test('the reducer is pure and fail-closed: a commit advances a NEW document, the held one never mutates', () => {
        const host   = makeHost(),
              before = JSON.stringify(host.dockModel);

        const result = FleetCockpit.prototype.applyDockZoneOperation.call(host, {
            operation: 'resizeSplit', splitNodeId: 'primary-split', sizes: [0.4, 0.6]
        });

        expect(result.errors).toEqual([]);
        expect(result.document.nodes['primary-split'].sizes).toEqual([0.4, 0.6]);

        // purity: the reducer returned a NEW document — the held SSOT is untouched until the
        // view-sync stores the committed result
        expect(JSON.stringify(host.dockModel)).toBe(before);

        // fail-closed: a bogus operation reports errors and cannot advance state
        const rejected = FleetCockpit.prototype.applyDockZoneOperation.call(host, {
            operation: 'resizeSplit', splitNodeId: 'ghost-split', sizes: [0.5, 0.5]
        });

        expect(rejected.errors.length).toBeGreaterThan(0);
        expect(JSON.stringify(host.dockModel)).toBe(before)
    });

    test('the view-sync stores synchronously but re-projects one tick DEFERRED — the committing splitter must survive its own onDragEnd', async () => {
        let refreshed = 0;

        const host = makeHost({refreshDockWorkspace() { refreshed++ }}),
              next = Operations.applyOperation(host.dockModel, {
                  operation: 'resizeSplit', splitNodeId: 'primary-split', sizes: [0.3, 0.7]
              }).document;

        FleetCockpit.prototype.onDockZoneDocumentChange.call(host, {document: next});

        // the document is the SSOT immediately (a follow-up reducer call must see it)...
        expect(host.dockModel).toBe(next);
        // ...but the re-projection has NOT run inside the committing call stack
        expect(refreshed).toBe(0);

        await host.refreshPromise;
        expect(refreshed).toBe(1)
    });

    test('the deferral honors teardown: a host destroyed before the tick never re-projects (the isDestroyed guard)', async () => {
        let refreshed = 0;

        const host = makeHost({refreshDockWorkspace() { refreshed++ }});

        FleetCockpit.prototype.onDockZoneDocumentChange.call(host, {document: shippedDockDocument()});
        host.isDestroyed = true;

        await host.refreshPromise;
        expect(refreshed).toBe(0)
    });

    test('two rapid commits serialize their captured document snapshots instead of overlapping shells', async () => {
        const
            first = Operations.applyOperation(shippedDockDocument(), {
                operation: 'resizeSplit', splitNodeId: 'primary-split', sizes: [0.3, 0.7]
            }).document,
            second = Operations.applyOperation(first, {
                operation: 'resizeSplit', splitNodeId: 'primary-split', sizes: [0.4, 0.6]
            }).document,
            starts   = [],
            releases = [],
            host     = makeHost({
                refreshDockWorkspace(tabInsertDescriptor, document) {
                    starts.push(document);
                    return new Promise(resolve => releases.push(resolve))
                }
            });

        FleetCockpit.prototype.onDockZoneDocumentChange.call(host, {document: first});
        FleetCockpit.prototype.onDockZoneDocumentChange.call(host, {document: second});

        await new Promise(resolve => setTimeout(resolve, 5));
        expect(starts).toEqual([first]);

        releases.shift()();
        await new Promise(resolve => setTimeout(resolve, 5));
        expect(starts).toEqual([first, second]);

        releases.shift()();
        await host.refreshPromise
    });

    test('refresh reconciles the dock host\'s first slot, adds no flex override, and decorates a genuinely absent pane', async () => {
        const
            document = shippedDockDocument(),
            original = Reconciler.reconcileProjection,
            preset   = {reference: 'fleet-preset-overview', set(values) { Object.assign(this, values) }},
            error    = {set(values) { Object.assign(this, values) }},
            // the declared dock host (the shell's slot plus the two persistent drag overlays), as
            // much container as the refresh reads: mounted, live, with an item list and a window
            dockHost = {id: 'fleet-test-dock-host', items: [], mounted: true, isDestroyed: false, windowId: null},
            host     = makeHost({
                id              : 'fleet-test-host',
                items           : [{items: [preset]}, dockHost],
                perspectiveStore: {collection: {activeLayoutId: 'overview'}},
                presetError     : null,
                getReference(reference) {
                    return reference === 'fleet-preset-error' ? error : reference === 'dock-host' ? dockHost : null
                }
            });

        let options;

        Reconciler.reconcileProjection = async value => {
            options = value
        };

        try {
            await FleetCockpit.prototype.refreshDockWorkspace.call(host, null, document);

            // the projection mounts into the declared host (`dockHostReference`), at slot 0 (the
            // engine default), and the fit-layout host needs no flex on the shell (no projection config)
            expect(options.host).toBe(dockHost);
            expect(options.shellIndex).toBe(0);
            expect(options.nextConfig.flex).toBeUndefined();

            const absent = options.resolveItem('fleet');

            // resolution is the cockpit's: the pane's module, its header in the cockpit's own words
            expect(absent.module).toBe(FleetGrid);
            expect(absent.header).toMatchObject({text: 'Fleet'});
            // the record's reference and the pane's own reference are the same name — the engine's
            // lookup key resolves the projected pane through getReference() by the name the record carries
            expect(absent.reference).toBe('fleet-grid');

            // the item identity is stamped when the pane is prepared for its slot — the engine's
            // `prepareItem` seam, kept apart from resolution so a live header keeps its own words
            const prepared = options.prepareItem(absent, 'fleet', {});

            expect(prepared.dockItemId).toBe('fleet');
            expect(prepared.data).toMatchObject({dockItemId: 'fleet'});
            expect(prepared.header).toMatchObject({text: 'Fleet', dockItemId: 'fleet'})
        } finally {
            options?.placeholders?.forEach(placeholder => !placeholder.isDestroyed && placeholder.destroy());
            Reconciler.reconcileProjection = original
        }
    });

    test('the projection threads INSTANCE-BOUND callbacks: a projected affordance routes its commit into this host\'s document', () => {
        const host   = makeHost(),
              config = FleetCockpit.prototype.projectDockModel.call(host);

        // the projection root carries the dock token scope by construction
        expect(config.cls).toContain('neo-dashboard');

        // find a projected affordance carrying the reducer callback (the splitter contract)
        const armed = collect(config).find(node => typeof node.applyDockZoneOperation === 'function');
        expect(armed, 'the projection must thread the reducer onto an affordance').toBeTruthy();

        // behavioral instance-binding proof: invoking the THREADED callback operates on THIS
        // host's committed document (not a stale or global one)
        const result = armed.applyDockZoneOperation({
            operation: 'resizeSplit', splitNodeId: 'primary-split', sizes: [0.25, 0.75]
        });

        expect(result.errors).toEqual([]);
        expect(result.document.nodes['primary-split'].sizes).toEqual([0.25, 0.75])
    });

    test('publishes the shared sort group to projected tab sources and the Engine participation target', async () => {
        const registrations = [],
              host           = makeHost({
                  topologyGroupId: 'fleet-cockpit-test-group',
                  windowId       : 'fleet-cockpit-test-window'
              });

        host.getDockParticipationConfig = () => ({
            dragCoordinator: {
                register  : target => registrations.push(target),
                unregister: () => {}
            },
            getDocument: () => host.dockModel
        });

        try {
            const projected = FleetCockpit.prototype.projectDockModel.call(host),
                  tabZones  = collect(projected).filter(node => node.dockNodeType === 'tabs');

            expect(tabZones.length).toBeGreaterThan(0);
            expect(tabZones.every(node =>
                node.headerToolbar.sortZoneConfig.sortGroup === FleetCockpit.CROSS_WINDOW_SORT_GROUP
            ), 'each projected source participates in the same coordinator group').toBe(true);

            const participation = await Workspace.prototype.syncDockParticipation.call(host);

            expect(participation.sortGroup).toBe(FleetCockpit.CROSS_WINDOW_SORT_GROUP);
            expect(participation.target.sortGroup).toBe(FleetCockpit.CROSS_WINDOW_SORT_GROUP);
            expect(registrations).toEqual([participation.target]);
        } finally {
            await host.participation?.destroy()
        }
    });

    test('panes are layout-blind (§2.6) and absent-item fallback reads OWNER-held state', () => {
        const
            definitions = {id: 'definitions-store'},
            tenants     = {id: 'tenants-store'},
            host        = makeHost({
                detailRecord    : {agentId: 'vega', displayName: 'Vega'},
                getStateProvider: () => ({
                    getStore: name => ({
                        agentDefinitions: definitions,
                        fleetTenants    : tenants
                    })[name]
                }),
                gridAdapterState  : 'live',
                streamAdapterState: 'stale'
            });

        // the engine's decorated seam: the cockpit's resolvePane (declaration + seeds) under the
        // engine's FLIP marker — what a projection actually asks for
        const resolve = (itemId, item) => FleetCockpit.prototype.resolveProjectedPane.call(host, itemId, item);

        const grid = resolve('fleet', {reference: 'fleet-grid', title: 'Fleet'});

        expect(grid.module).toBe(FleetGrid);
        // owner-held truth arrives through the provider BINDING now — the bind function IS the route
        expect(grid.bind.adapterState({gridAdapterState: 'live'})).toBe('live');
        expect(grid.bind.store).toBe('stores.fleetRoster');           // provider-scope binding survives projection depth
        expect(grid.cls).toContain('dock-flip-item-fleet');           // the stable FLIP correlation key
        expect(grid.reference, 'the record\'s own name').toBe('fleet-grid');

        const stream = resolve('stream', {reference: 'activity-stream', title: 'Activity'});

        expect(stream.module).toBe(ActivityStream);
        expect(stream.bind.adapterState({streamAdapterState: 'stale'})).toBe('stale');
        expect(stream.bind.counts({activityCounts: [1]})).toEqual([1]);
        expect(stream.bind.store).toBe('stores.fleetActivityEvents');
        expect(stream.cls).toContain('dock-flip-item-stream');
        expect(stream.actorDirectory, 'an instance-bound seed joins the declared config').toEqual({});

        // agent-detail renders the real drill-in view from OWNER-held fallback state (the
        // selected record and the roster admission instant), so returning from true absence never
        // drops the selection, and the pane ages its roster-read panes from the real observation
        host.getController().rosterObservedAt = 1_700_000_000_000;

        const detail = resolve('detail', {reference: 'agent-detail', title: 'Agent detail'});

        expect(detail.module).toBe(AgentDetail);
        expect(detail.record).toBe(host.detailRecord);   // owner-held selection survives re-projection
        expect(detail.rosterObservedAt, 'the owner\'s roster clock seeds the projected pane').toBe(1_700_000_000_000);
        expect(detail.agentDefinitions).toBe(definitions);
        expect(detail.fleetTenants).toBe(tenants);
        expect(detail.cls).toContain('dock-flip-item-detail');

        // §2.6 layout-blind: NOTHING dock-specific reaches a pane config beyond the marker class
        for (const pane of [grid, stream, detail]) {
            for (const forbidden of ['applyDockZoneOperation', 'onDockZoneDocumentChange', 'onDockCrossZoneDrop', 'dockZoneDocument', 'dockNodeId']) {
                expect(pane[forbidden], `a pane config must not carry ${forbidden}`).toBeUndefined()
            }
        }

        // perspectives resolves to its own drawer — LAZY like the wake-routes sibling (a loader,
        // not a class), bound to the projected list, its intent scoped to the controller
        const perspectives = resolve('perspectives', {reference: 'perspectives', title: 'Perspectives'});

        expect(typeof perspectives.module, 'a loader, resolved at first reveal').toBe('function');
        expect(perspectives.cls).toEqual(['dock-flip-item-perspectives']);
        expect(perspectives.bind.perspectives({perspectives: 'projected'})).toBe('projected');
        expect(perspectives.listeners.perspectiveRequest).toBe('onPerspectiveRequest');
        expect(perspectives.listeners.scope, 'the seeds bind the owning controller as the fire scope').toBe(host.getController());
        expect(perspectives.html).toBeUndefined();

        // an item the declaration does not know: the ENGINE's honest placeholder, never a blank
        const unknown = resolve('no-such-zone', {title: 'Nowhere'});

        expect(unknown.cls).toContain('neo-dock-workspace-placeholder');
        expect(unknown.cls).toContain('dock-flip-item-no-such-zone');
        expect(unknown.text).toBe('Nowhere')
    });

    test('the projected tree renders the document\'s zones: every live pane present, exactly once each', () => {
        const host  = makeHost(),
              nodes = collect(FleetCockpit.prototype.projectDockModel.call(host));

        expect(nodes.filter(node => node.module === FleetGrid).length).toBe(1);
        expect(nodes.filter(node => node.module === ActivityStream).length).toBe(1);

        // the south reading surfaces are resident tabs — projected exactly once each
        expect(nodes.filter(node => node.module === MemoriesPane).length).toBe(1);
        expect(nodes.filter(node => node.module === OperatorMailbox).length).toBe(1);
        expect(nodes.filter(node => node.module === CatchUpPane).length).toBe(1);

        // the auto-hidden chrome (detail + perspectives) must NOT render as full panes — the
        // document declares them rail material (their reveal chain is the shipped machinery)
        expect(nodes.filter(node => node.cls?.includes('fm-pane-placeholder')).length).toBe(0);

        const rails = nodes.filter(node => node.dockNodeType === 'edge-rail');

        expect(rails).toHaveLength(1);
        expect(rails[0].dockEdge).toBe('right');
        expect(rails[0].railItems.map(item => item.dockItemId)).toEqual([
            'detail',
            'perspectives',
            'defineAgent',
            'wakeRoutes'
        ])
    });
});

/**
 * Covers the SNAPSHOT half of perspective switching on a spy host — a stored capture restoring
 * through the library's fail-closed path and the SAME commit loop every other dock gesture uses.
 * The host has no engine selection owner, so every switch here takes that path; the declared
 * duties (the `activePerspective` write, the bound bar) are the declaration spec's witness over a
 * real cockpit. The units: the empty capture library validates, three spec snapshots stand in for
 * the duties, a switch restores fail-closed and commits deferred, pane continuity is STATE
 * continuity (owner-held fields and the library untouched by a switch), a refused switch renders
 * visibly with the live layout byte-untouched, and a control-bar sync never touches the buttons.
 */
test.describe('Fleet cockpit — perspective snapshots (the switch through the commit loop)', () => {
    let PerspectiveLibrary, Persistence, WorkspaceDocument, Workspace, FleetCockpit, FleetCockpitController, CockpitDockDocument, CockpitPerspectives, Neo;

    // three captures named like the duties, so the arms below read as the duties they stand in for
    const snapshotCollection = () => {
        const overview = shippedDockDocument(), focus = shippedDockDocument(), review = shippedDockDocument();

        focus.nodes['primary-split'].sizes  = [0.85, 0.15];
        review.nodes['primary-split'].sizes = [0.45, 0.55];
        review.items.detail.autoHidden      = false;

        const layouts = [['overview', 'Overview', overview], ['focus', 'Focus', focus], ['review', 'Review', review]]
            .map(([layoutId, perspectiveName, document]) => Persistence.createSavedLayout(document, {layoutId, perspectiveName, title: perspectiveName, metadata: {source: 'spec-snapshot'}}).layout);

        return PerspectiveLibrary.createSavedLayoutCollection(layouts, {activeLayoutId: 'overview', metadata: {owner: 'spec'}}).collection
    };

    const makePresetHost = async (overrides = {}) => {
        const
            store = Neo.create(PerspectiveLibrary, {collection: snapshotCollection()}),
            host  = Object.create(FleetCockpit.prototype),
            // the cold controller surface, roster resolving through the host's provider seat as
            // the real controller does (the Review-switch default-selection path reads it)
            controllerStub = {
                // the stream resolver joins roster actor facts through the controller now; the
                // honest empty directory is exactly what an unmaterialized roster yields
                buildActivityActorDirectory  : () => ({}),
                buildCatchUpPartitionOptions : () => [],
                buildOperatorRecipientOptions: () => [],
                catchUpMarkOutcome     : null,
                catchUpSnapshot        : null,
                memoriesDrillSession   : null,
                memoriesDrillSnapshot  : null,
                memoriesSnapshot       : null,
                memoriesTarget         : null,
                operatorIdentityPosture: null,
                // the Thought stream's reader: a cold seat creates it through the selection write
                recentTurnsReader      : null,
                resolveFleetRosterStore: () => host.getStateProvider?.()?.getStore('fleetRoster') ?? null,
                tasksSnapshot          : null,
                wakeRoutesSnapshot     : null
            },
            // same wiring for the preset host
            _wireSelection = (() => {
                controllerStub.component      = host;
                controllerStub.memoriesTarget = null;
                controllerStub.applySelection  = FleetCockpitController.prototype.applySelection.bind(controllerStub);
                // the selection write reads the seated resident's Thought stream through the real relay
                controllerStub.loadRecentTurns = FleetCockpitController.prototype.loadRecentTurns.bind(controllerStub);
                return true
            })(),
            values = {
                getController   : () => controllerStub,
                getReference    : () => null,
                getMemoriesPane : () => null,
                // OWN value — same #configs guard as makeHost
                getStateProvider: () => null,
                detailRecord    : null,
                dockModel       : shippedDockDocument(),
                paneDeclarations: declaredPanes(FleetCockpit, Neo),
                gridAdapterState: 'cold',
                isDestroyed     : false,
                perspectiveStore: store,
                presetError     : null,
                refreshPromise  : null,
                selectionState  : {},
                setState(data) {
                    Object.assign(this.selectionState, data)
                },
                streamAdapterState: 'cold',
                streamEvents      : [],
                timeout           : ms => new Promise(resolve => setTimeout(resolve, ms)),
                ...spyHostIdentity,
                ...declaredDockConfigs(FleetCockpit, Object.getPrototypeOf(Workspace)),
                ...overrides
            };

        Object.defineProperties(host, Object.fromEntries(Object.entries(values).map(([key, value]) => [key, {
            configurable: true,
            value,
            writable    : true
        }])));

        return host
    };

    test.beforeAll(async () => {
        Neo                     = (await import('../../../../../../../../node_modules/neo.mjs/src/Neo.mjs')).default;
        PerspectiveLibrary      = (await import('../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/persistence/PerspectiveLibrary.mjs')).default;
        Persistence             = (await import('../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/Persistence.mjs')).default;
        WorkspaceDocument       = (await import('../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/WorkspaceDocument.mjs')).default;
        Workspace               = (await import('../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/Workspace.mjs')).default;
        FleetCockpit            = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs')).default;
        FleetCockpitController  = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs')).default;
        CockpitPerspectives     = (await import('../../../../../../../../apps/agentos/util/CockpitPerspectives.mjs')).default
    });

    test('the empty capture library validates whole and lists nothing; the spec snapshots validate too', () => {
        const empty      = CockpitPerspectives.emptyCollection(),
              emptyStore = Neo.create(PerspectiveLibrary, {collection: empty});

        expect(PerspectiveLibrary.validateSavedLayoutCollection(empty)).toEqual([]);
        expect(empty.activeLayoutId).toBeNull();
        expect(emptyStore.list()).toEqual([]);
        emptyStore.destroy();

        const collection = snapshotCollection();

        expect(PerspectiveLibrary.validateSavedLayoutCollection(collection)).toEqual([]);

        const store = Neo.create(PerspectiveLibrary, {collection});

        expect(store.list().map(preset => preset.perspectiveName)).toEqual(['Overview', 'Focus', 'Review']);
        store.destroy()
    });

    test('a snapshot switch restores the stored document through the standard commit loop — stored synchronously, re-projected deferred', async () => {
        let refreshed = 0;

        const host = await makePresetHost({refreshDockWorkspace() { refreshed++ }});

        // the snapshot path commits synchronously; the settled verdict follows
        const pending = FleetCockpit.prototype.activatePerspective.call(host, 'Focus');

        // the restored document is the live SSOT immediately, with Focus geometry
        expect(host.dockModel.nodes['primary-split'].sizes).toEqual([0.85, 0.15]);
        // the library tracks the active record
        expect(host.perspectiveStore.collection.activeLayoutId).toBe('focus');
        // deferred view-sync, same as every commit
        expect(refreshed).toBe(0);
        expect(await pending).toEqual({errors: [], switched: true});
        expect(host.presetError).toBeNull();
        await host.refreshPromise;
        expect(refreshed).toBe(1);

        // the Review snapshot opens the detail band and leans the split toward the trail
        await FleetCockpit.prototype.activatePerspective.call(host, 'Review');
        expect(host.dockModel.nodes['primary-split'].sizes).toEqual([0.45, 0.55]);
        expect(host.dockModel.items.detail.autoHidden).toBe(false);

        host.perspectiveStore.destroy()
    });

    test('a capture switch settles with its projection: no verdict while the refresh is held, the success once it lands', async () => {
        let release, verdict = null;

        const held = new Promise(resolve => { release = resolve }),
              host = await makePresetHost({refreshDockWorkspace() { return held }});

        const pending = FleetCockpit.prototype.activatePerspective.call(host, 'Focus').then(result => verdict = result);

        // the document commits synchronously; the verdict waits for the projection
        expect(host.dockModel.nodes['primary-split'].sizes).toEqual([0.85, 0.15]);
        await host.timeout(20);
        expect(verdict, 'no success while the projection is outstanding').toBeNull();

        release();
        await pending;
        expect(verdict).toEqual({errors: [], switched: true});

        host.perspectiveStore.destroy()
    });

    test('a capture switch whose projection rejects is a refusal: the verdict carries the reason, the bar re-renders it, the commit itself stood', async () => {
        let synced = 0;

        const host = await makePresetHost({
            refreshDockWorkspace() { return Promise.reject(new Error('shell adoption refused')) },
            syncControlBar() { synced++ }
        });

        const verdict = await FleetCockpit.prototype.activatePerspective.call(host, 'Focus');

        expect(verdict).toEqual({errors: ['shell adoption refused'], switched: false});
        expect(host.presetError).toBe('Focus: shell adoption refused');
        expect(synced).toBe(1);
        // the reducer wrote the document before the projection ran — a failed shell is not a rolled-back commit
        expect(host.dockModel.nodes['primary-split'].sizes).toEqual([0.85, 0.15]);

        host.perspectiveStore.destroy()
    });

    test('pane continuity across a switch is STATE continuity: owner-held fields and the resolver output survive untouched', async () => {
        const events = [{type: 'pr-activity', payload: {text: 'live-held'}}],
              host   = await makePresetHost({
                  gridAdapterState  : 'live',
                  refreshDockWorkspace() {},
                  streamAdapterState: 'live',
                  streamEvents      : events
              });

        await FleetCockpit.prototype.activatePerspective.call(host, 'Focus');

        // the switch touched the LAYOUT SSOT only — held pane state is not its surface
        expect(host.gridAdapterState).toBe('live');
        expect(host.streamAdapterState).toBe('live');
        expect(host.streamEvents).toBe(events);

        // and a genuinely absent pane's next materialization binds that state from the provider
        const grid = FleetCockpit.prototype.resolvePane.call(host, 'fleet', {reference: 'fleet-grid', title: 'Fleet'});
        expect(grid.bind.adapterState({gridAdapterState: 'live'})).toBe('live');

        host.perspectiveStore.destroy()
    });

    test('#17451: a Review switch on a cold seat defaults the selection from the PROVIDER roster before the commit — the owner config and the provider pair, ahead of the deferred re-projection', async () => {
        const record = {agentId: 'vega', githubUsername: 'neo-opus-vega'},
              sets   = [],
              detail = {record: null, set(values) { Object.assign(this, values); sets.push(values) }},
              host   = await makePresetHost({
                  detailRecord      : null,
                  getAgentDetailPane: () => detail,
                  getStateProvider  : () => ({getStore: name => name === 'fleetRoster' ? {first: () => record} : null}),
                  refreshDockWorkspace() {}
              });

        const verdict = await FleetCockpit.prototype.activatePerspective.call(host, 'Review');

        expect(verdict).toEqual({errors: [], switched: true});
        // held owner-side BEFORE the deferred re-projection — the materializing resolver reads it
        expect(host.detailRecord).toBe(record);
        expect(host.selectionState).toEqual({
            selectedAgentId      : 'vega',
            selectedAgentIdentity: '@neo-opus-vega'
        });
        // the live pane's record is the detailRecord hook's business on a real instance (the declaration
        // spec's parity arms read it there); the wrapper itself writes no record. The seated resident's
        // Thought stream read is the one write the selection makes here: this host carries no bridge, so
        // the pane learns the honest not-wired answer for the seat it shows
        expect(sets).toEqual([{recentTurns: expect.objectContaining({coverage: 'not-wired', target: '@neo-opus-vega', turns: []})}]);

        host.perspectiveStore.destroy()
    });

    test('#17451: a prior selection survives a Review switch untouched — the cold default never overwrites', async () => {
        const prior = {agentId: 'ada', githubUsername: 'neo-opus-ada'},
              sets  = [],
              host  = await makePresetHost({
                  detailRecord      : prior,
                  getAgentDetailPane: () => ({set: values => sets.push(values)}),
                  getStateProvider  : () => ({getStore: () => ({first() { throw new Error('the default path must not consult the roster while a selection exists') }})}),
                  refreshDockWorkspace() {}
              });

        await FleetCockpit.prototype.activatePerspective.call(host, 'Review');

        expect(host.detailRecord).toBe(prior);
        expect(sets).toEqual([]);

        host.perspectiveStore.destroy()
    });

    test('#17451: non-revealing and detail-ABSENT documents never mutate the selection', async () => {
        const host = await makePresetHost({
            detailRecord      : null,
            getAgentDetailPane() { throw new Error('a non-revealing switch must not touch the pane') },
            getStateProvider  : () => ({getStore: () => ({first: () => ({agentId: 'vega'})})}),
            refreshDockWorkspace() {}
        });

        // Focus keeps the inspector rail-hidden — a valid, non-revealing switch stays selection-silent
        await FleetCockpit.prototype.activatePerspective.call(host, 'Focus');
        expect(host.detailRecord).toBe(null);

        // the round-1 falsifier, pinned at the predicate: a VALIDATOR-CLEAN document with the
        // detail item absent must not read as revealed — `!items.detail?.autoHidden` alone did
        const doc = host.perspectiveStore.loadPerspective('Overview').document;

        doc.nodes['secondary-rail'].items = doc.nodes['secondary-rail'].items.filter(id => id !== 'detail');
        doc.nodes['secondary-rail'].activeItemId = doc.nodes['secondary-rail'].items[0];
        delete doc.items.detail;
        expect(WorkspaceDocument.validate(doc)).toEqual([]);
        expect(CockpitPerspectives.revealsInspector(doc)).toBe(false);

        host.perspectiveStore.destroy()
    });

    test('a standing refusal rides every drawer projection until a switch clears it', async () => {
        const
            writes = [],
            host   = await makePresetHost({getStateProvider: () => ({setData: data => writes.push(data)})});

        host.presetError = 'Ghost: no perspective named "Ghost"';
        FleetCockpit.prototype.publishPerspectives.call(host);
        expect(writes.at(-1).perspectives.applyNote).toBe('switch refused: Ghost: no perspective named "Ghost"');

        host.presetError = null;
        FleetCockpit.prototype.publishPerspectives.call(host);
        expect(writes.at(-1).perspectives.applyNote).toBeNull();

        host.perspectiveStore.destroy()
    });

    test('a refused switch fails closed VISIBLY: the live layout stays byte-identical and the error syncs in place', async () => {
        let synced = 0;

        const host   = await makePresetHost({syncControlBar() { synced++ }}),
              before = JSON.stringify(host.dockModel);

        const verdict = await FleetCockpit.prototype.activatePerspective.call(host, 'ghost');

        expect(verdict.switched).toBe(false);
        expect(verdict.errors.join(' ')).toContain('no perspective named');
        expect(JSON.stringify(host.dockModel)).toBe(before);
        expect(host.presetError).toContain('ghost');
        // the error path updates the persistent bar, without a document commit or shell refresh
        expect(synced).toBe(1);

        // fail-closed on the SSOT too: the active perspective record never moved
        expect(host.perspectiveStore.collection.activeLayoutId).toBe('overview');

        host.perspectiveStore.destroy()
    });

    test('a captured perspective carries a NON-FIRST active south tab and a switch restores it exactly — the active item rides the document, never app state', async () => {
        const host = await makePresetHost({refreshDockWorkspace() {}}),
              live = shippedDockDocument();

        // the operator read Memories: a live `activeIndex` change commits `setActiveItem`, so the
        // document — the only thing a perspective captures — already carries the selection
        live.nodes['stream-tabs'].activeItemId = 'memories';
        expect(WorkspaceDocument.validate(live)).toEqual([]);

        const captured = Persistence.capturePerspective(live, {layoutId: 'memories-open', perspectiveName: 'Memories open', title: 'Memories open'});

        expect(captured.errors).toEqual([]);
        expect(host.perspectiveStore.savePerspective(captured.layout, {activate: false}).saved).toBe(true);

        // a Focus switch restores Focus's own recorded selection (the seeded first tab)...
        await FleetCockpit.prototype.activatePerspective.call(host, 'Focus');
        expect(host.dockModel.nodes['stream-tabs'].activeItemId).toBe('stream');

        // ...and the captured perspective brings Memories back exactly — no tab-one reset
        const verdict = await FleetCockpit.prototype.activatePerspective.call(host, 'Memories open');

        expect(verdict).toEqual({errors: [], switched: true});
        expect(host.dockModel.nodes['stream-tabs'].activeItemId).toBe('memories');
        expect(host.dockModel.nodes['stream-tabs'].items).toEqual(live.nodes['stream-tabs'].items);

        host.perspectiveStore.destroy()
    });
});
