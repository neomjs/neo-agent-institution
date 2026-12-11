import {setup} from '../../../../../../setup.mjs';

setup({
    appConfig: {
        name: 'FleetCockpitDeclarationTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import Authoring            from '../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/Authoring.mjs';
import Operations           from '../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/Operations.mjs';
import WorkspaceDocument    from '../../../../../../../../node_modules/neo.mjs/src/dashboard/dock/model/WorkspaceDocument.mjs';
import FleetActivityEvents  from '../../../../../../../../apps/agentos/store/FleetActivityEvents.mjs';
import FleetCockpit         from '../../../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs';
import CockpitPerspectives  from '../../../../../../../../apps/agentos/util/CockpitPerspectives.mjs';
import CockpitStateProvider from '../../../../../../../../apps/agentos/view/fleet/cockpit/StateProvider.mjs';
import ViewerWakeFeed       from '../../../../../../../../apps/agentos/store/ViewerWakeFeed.mjs';
import {createShellProvider} from './shellProvider.mjs';
import {shippedDockDocument} from './shippedDockDocument.mjs';

const SHIPPED = shippedDockDocument();

// the rail's reveal of the inspector: held while a resident is selected, idle otherwise, and null
// once no rail carries the item (pinned or center-docked)
const
    HELD         = {revealedItemId: 'detail', state: 'revealed-held'},
    IDLE         = {revealedItemId: null,     state: 'idle'},
    detailReveal = cockpit => {
        const machine = cockpit.findDockRail('detail')?.revealMachine;

        return machine ? {revealedItemId: machine.revealedItemId, state: machine.state} : null
    };

/**
 * Contract specs for the cockpit's dock DECLARATION — `panes` + `zones` on the class, lowered by
 * the engine (`Authoring.fromZones`) instead of a hand-built document:
 *
 * 1. the declaration lowers to the shipped document node-for-node — explicit node ids, sizes,
 *    the resizable right edge with its committed extent, active items, and the auto-hidden
 *    records — so every preset and persisted perspective keyed by those ids restores unchanged;
 * 2. the live cockpit's document IS that document;
 * 3. the declared panes name the keeper-view surfaces by the same `reference` the shipped
 *    catalog carried, so `getReference()` answers by the record's name.
 */
test.describe('AgentOS.view.fleet.cockpit.Container — the dock declaration lowers to the shipped document', () => {
    let cockpit, shell;

    test.beforeEach(() => {
        shell   = createShellProvider();
        cockpit = Neo.create(FleetCockpit, {
            stateProvider: {
                module: CockpitStateProvider,
                parent: shell,
                stores: {
                    fleetActivityEvents: {module: FleetActivityEvents},
                    viewerWakeFeed     : {module: ViewerWakeFeed}
                }
            }
        })
    });

    test.afterEach(() => {
        cockpit?.destroy();
        shell?.destroy();
        cockpit = shell = null;
        Neo.apps = {}
    });

    test('the Overview declaration lowers to the shipped document node-for-node: ids, sizes, the resizable right edge, active items, auto-hidden records', () => {
        const {panes, perspectives} = cockpit;

        expect(panes, 'the cockpit declares its panes').toBeTruthy();
        expect(Object.keys(perspectives), 'the cockpit declares its duties as perspectives').toEqual(['Overview', 'Focus', 'Review']);

        const {document, errors} = Authoring.fromZones(panes, perspectives.Overview);

        expect(errors).toEqual([]);
        expect(document).toEqual(SHIPPED);
        expect(WorkspaceDocument.validate(document)).toEqual([])
    });

    test('the live cockpit\'s document is the shipped document', () => {
        expect(cockpit.dockModel).toEqual(SHIPPED)
    });

    test('every declared perspective protects Fleet and the inspector from close without locking them or the optional panes (#791 AC-3)', () => {
        for (const zones of Object.values(cockpit.perspectives)) {
            const {document, errors} = Authoring.fromZones(cockpit.panes, zones);

            expect(errors).toEqual([]);
            expect(document.items.fleet.closable).toBe(false);
            expect(document.items.fleet.locked).not.toBe(true);
            expect(Operations.closeItem(document, {itemId: 'fleet'}).errors).toEqual(['item "fleet" is not closable']);
            // the inspector's lifecycle is the selection and the pin: a closed one would strand it
            expect(Operations.closeItem(document, {itemId: 'detail'}).errors).toEqual(['item "detail" is not closable']);
            expect(Operations.closeItem(document, {itemId: 'stream'}).errors).toEqual([]);
            expect(Operations.detachItem(document, {itemId: 'fleet'}).errors, 'non-closable does not prevent tear-out').toEqual([])
        }
    });

    test('every declared pane carries the record\'s own reference and the keeper-view module it renders', () => {
        const {panes} = cockpit;

        Object.entries(SHIPPED.items).forEach(([itemId, record]) => {
            const pane = panes[itemId];

            expect(pane, `panes.${itemId}`).toBeTruthy();
            expect(pane.reference, `panes.${itemId}.reference`).toBe(record.reference);
            expect(pane.header?.text, `panes.${itemId}.header.text`).toBe(record.title);
            expect(typeof pane.module === 'function' || typeof pane.ntype === 'string', `panes.${itemId} names its view`).toBe(true)
        })
    });

    test('a declared rail pane is parked across a perspective switch and returns as the SAME instance — never re-created', async () => {
        const reveal = async () => {
            cockpit.onDockZoneDocumentChange({document: cockpit.applyDockZoneOperation({operation: 'setItemAutoHidden', itemId: 'detail', autoHidden: false}).document});
            await cockpit.refreshPromise
        };

        await reveal();

        const pane = cockpit.getReference('agent-detail');

        expect(pane, 'the revealed inspector is projected').toBeTruthy();

        // Review docks the inspector as a column: the switch re-trees the same instance
        expect((await cockpit.activatePerspective('Review')).errors).toEqual([]);
        await cockpit.refreshPromise;
        expect(cockpit.getReference('agent-detail')).toBe(pane);

        // Overview auto-hides it again: parked — alive and registered, not projected
        expect((await cockpit.activatePerspective('Overview')).errors).toEqual([]);
        await cockpit.refreshPromise;
        expect(pane.isDestroyed, 'parked, not retired').toBeFalsy();
        expect(Neo.get(pane.id)).toBe(pane);

        // revealed once more: the same instance, never a successor
        await reveal();
        expect(cockpit.getReference('agent-detail')).toBe(pane)
    })
});

/**
 * The duties are DECLARED perspectives the engine captures at construction, never the active
 * document: the engine lets a supplied `dockModel` (a restored perspective, a vessel host) win over
 * the declaration and keeps it active — Overview / Focus / Review stay lowered from `panes` + their
 * zones regardless, so a supplied document with a pane closed still boots, and a supplied resize
 * never becomes the seed. Selection is the engine's `activePerspective` write, and the bar and the
 * drawer follow its published `dock.perspective.active`.
 */
test.describe('AgentOS.view.fleet.cockpit.Container — the duties are declared perspectives; a supplied document stays active', () => {
    const
        create         = config => Neo.create(FleetCockpit, {
            stateProvider: {
                module: CockpitStateProvider,
                parent: shell,
                stores: {
                    fleetActivityEvents: {module: FleetActivityEvents},
                    viewerWakeFeed     : {module: ViewerWakeFeed}
                }
            },
            ...config
        }),
        presetDocument = (cockpit, name) => cockpit.perspectiveSelection.document(name),
        applyNote      = cockpit => cockpit.getStateProvider().data.perspectives.applyNote;

    let cockpit, shell;

    test.beforeEach(() => {
        shell = createShellProvider()
    });

    test.afterEach(() => {
        cockpit?.destroy();
        shell?.destroy();
        cockpit = shell = null;
        Neo.apps = {}
    });

    test('default boot: the duties are the shipped variants of the declaration, Review a center column', () => {
        cockpit = create();

        expect(presetDocument(cockpit, 'Overview')).toEqual(SHIPPED);
        expect(presetDocument(cockpit, 'Focus').nodes['primary-split'].sizes).toEqual([0.85, 0.15]);

        const review = presetDocument(cockpit, 'Review');

        expect(review.nodes['primary-split'].sizes).toEqual([0.45, 0.55]);
        expect(WorkspaceDocument.findContainingTabsId(review, 'detail'), 'Review docks the inspector as a center column').toBe('detail-tabs');
        expect(review.nodes['review-split']).toMatchObject({type: 'split', orientation: 'horizontal', sizes: [0.75, 0.25], children: ['primary-split', 'detail-tabs']});
        expect(review.nodes['secondary-rail'].items, 'the band keeps the three tools').toEqual(['perspectives', 'defineAgent', 'wakeRoutes']);
        expect(WorkspaceDocument.validate(review)).toEqual([]);
        // the placement decides, not the shared autoHidden flag
        expect(CockpitPerspectives.revealsInspector(review), 'a center member reveals the inspector').toBe(true);
        expect(CockpitPerspectives.revealsInspector(presetDocument(cockpit, 'Overview')), 'a railed member does not').toBe(false)
    });

    test('the drawer follows the engine\'s published name: boot is Overview, a settled switch is Focus, the library never enters it; no bar renders', async () => {
        cockpit = create();

        const provider = cockpit.getStateProvider();

        expect(cockpit.getReference('fleet-control-bar').items.some(item => item.cls?.includes('fm-preset-group')), 'perspectives switch from their drawer only').toBe(false);
        expect(provider.getData('dock.perspective.active')).toBe('Overview');
        expect(provider.data.perspectives.items.map(item => item.layoutId), 'the duties lead the projected list').toEqual(['Overview', 'Focus', 'Review']);

        expect(await cockpit.activatePerspective('Focus')).toEqual({errors: [], switched: true});

        expect(provider.getData('dock.perspective.active')).toBe('Focus');
        expect(provider.getData('dock.perspective.pending')).toBeNull();
        expect(cockpit.dockModel.nodes['primary-split'].sizes).toEqual([0.85, 0.15]);
        expect(cockpit.perspectiveStore.collection.activeLayoutId, 'the library is not the selection').toBeNull()
    });

    test('an unknown name is refused, before and after a success: the committed name and the document stay, the refusal lands in the drawer', async () => {
        cockpit = create();

        const before  = JSON.stringify(cockpit.dockModel),
              verdict = await cockpit.activatePerspective('Ghost');

        expect(verdict.switched).toBe(false);
        expect(verdict.errors.join(' ')).toContain('Ghost');
        expect(cockpit.presetError).toContain('Ghost');
        expect(applyNote(cockpit)).toBe(`switch refused: ${cockpit.presetError}`);
        expect(cockpit.activePerspective).toBe('Overview');
        expect(JSON.stringify(cockpit.dockModel)).toBe(before);

        // unknown AFTER a success: the unknown name never reaches the setter, so the accepted
        // Focus write — its document and its published name — is what stays
        expect(await cockpit.activatePerspective('Focus')).toEqual({errors: [], switched: true});
        expect(cockpit.presetError).toBeNull();
        expect(applyNote(cockpit), 'a successful switch clears the refusal').toBeNull();

        const afterFocus = JSON.stringify(cockpit.dockModel);

        expect((await cockpit.activatePerspective('Ghost')).switched).toBe(false);
        expect(cockpit.presetError).toContain('Ghost');
        expect(applyNote(cockpit)).toContain('Ghost');
        expect(cockpit.activePerspective).toBe('Focus');
        expect(cockpit.getStateProvider().getData('dock.perspective.active')).toBe('Focus');
        expect(JSON.stringify(cockpit.dockModel)).toBe(afterFocus)
    });

    test('re-applying the active duty resets its arrangement: a resized split returns to the declaration and modified clears', async () => {
        cockpit = create();

        const provider = cockpit.getStateProvider();

        cockpit.onDockZoneDocumentChange({document: cockpit.applyDockZoneOperation({operation: 'resizeSplit', splitNodeId: 'primary-split', sizes: [0.2, 0.8]}).document});
        await cockpit.refreshPromise;

        expect(cockpit.dockModel.nodes['primary-split'].sizes).toEqual([0.2, 0.8]);
        expect(provider.getData('dock.perspective.modified')).toBe(true);
        expect(provider.getData('dock.perspective.active'), 'a resize keeps the committed name').toBe('Overview');

        expect(await cockpit.activatePerspective('Overview')).toEqual({errors: [], switched: true});

        expect(cockpit.dockModel.nodes['primary-split'].sizes).toEqual([0.6078, 0.3922]);
        expect(provider.getData('dock.perspective.modified')).toBe(false)
    });

    const seatRoster = cockpit => {
              const store = cockpit.getController().resolveFleetRosterStore();

              store.add([
                  {agentId: 'ada',  displayName: 'Ada',  githubUsername: 'neo-opus-ada'},
                  {agentId: 'vega', displayName: 'Vega', githubUsername: 'neo-opus-vega'}
              ]);

              return store
          },
          // the three places the selection lives: the owner config, the live pane, the provider pair
          inspectorTruth = cockpit => ({
              owner   : cockpit.detailRecord?.agentId ?? null,
              pane    : cockpit.getAgentDetailPane()?.record?.agentId ?? null,
              provider: cockpit.getStateProvider().getData('selectedAgentId')
          });

    test('a direct activePerspective write into Review seats the cold inspector before the engine restores: owner, pane and provider name the roster\'s first resident', async () => {
        cockpit = create();
        seatRoster(cockpit);

        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});

        cockpit.activePerspective = 'Review';

        // seated synchronously, ahead of the deferred re-projection the materializing pane reads
        expect(cockpit.detailRecord?.agentId).toBe('ada');

        expect((await cockpit.perspectiveSelection.pending).errors).toEqual([]);
        await cockpit.refreshPromise;

        expect(cockpit.getStateProvider().getData('dock.perspective.active')).toBe('Review');
        expect(inspectorTruth(cockpit)).toEqual({owner: 'ada', pane: 'ada', provider: 'ada'})
    });

    test('the wrapper\'s Review entry lands the same three truths: parity between the two advertised writers', async () => {
        cockpit = create();
        seatRoster(cockpit);

        expect(await cockpit.activatePerspective('Review')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;

        expect(inspectorTruth(cockpit)).toEqual({owner: 'ada', pane: 'ada', provider: 'ada'})
    });

    test('a selection reaches the retained inspector through its reveal, across a perspective reset, and visible selection stays live', async () => {
        cockpit = create();
        const store = seatRoster(cockpit), controller = cockpit.getController();

        controller.rosterObservedAt = 1_700_000_000_000;
        controller.onAgentSelect({agentId: 'ada'});
        await cockpit.refreshPromise;
        const pane = cockpit.getAgentDetailPane();

        expect(pane.record).toBe(store.get('ada'));
        expect(detailReveal(cockpit)).toEqual(HELD);
        expect((await cockpit.activatePerspective('Overview')).errors).toEqual([]);
        await cockpit.refreshPromise;
        expect(detailReveal(cockpit), 'the reset leaves the standing selection revealed').toEqual(HELD);
        expect(Neo.get(pane.id), 'the retained instance is still owned').toBe(pane);

        controller.rosterObservedAt = 1_700_000_060_000;
        controller.onAgentSelect({agentId: 'vega'});
        expect(pane.record, 'the selection lands on the revealed inspector at once').toBe(store.get('vega'));
        expect(pane.rosterObservedAt).toBe(controller.rosterObservedAt);
        await cockpit.refreshPromise;

        expect(cockpit.getAgentDetailPane(), 'the reveal keeps the same inspector').toBe(pane);
        expect(inspectorTruth(cockpit)).toEqual({owner: 'vega', pane: 'vega', provider: 'vega'});

        controller.onAgentSelect({agentId: 'ada'});
        expect(cockpit.getAgentDetailPane()).toBe(pane);
        expect(inspectorTruth(cockpit)).toEqual({owner: 'ada', pane: 'ada', provider: 'ada'})
    });

    test('an absent inspector is not created by lookup; fresh materialization receives the current selection and clock', async () => {
        cockpit = create();
        const store = seatRoster(cockpit), controller = cockpit.getController();

        expect(cockpit.getAgentDetailPane()).toBeNull();
        expect(Neo.get(cockpit.getPaneDeclaration('detail').id)).toBeFalsy();
        controller.onAgentSelect({agentId: 'ada'});
        await cockpit.refreshPromise;
        const oldPane = cockpit.getAgentDetailPane();

        // the inspector has no close action: a stored layout that no longer carries it is the absent case
        const closed = CockpitPerspectives.retireUndeclaredItems(cockpit.dockModel, Object.keys(cockpit.panes).filter(itemId => itemId !== 'detail'));
        expect(closed.items.detail).toBeUndefined();
        await cockpit.onDockZoneDocumentChange({document: closed});
        await cockpit.refreshPromise;
        expect(oldPane.isDestroyed).toBe(true);
        expect(cockpit.getAgentDetailPane()).toBeNull();

        controller.rosterObservedAt = 1_700_000_120_000;
        controller.applySelection(store.get('vega'));
        expect(cockpit.getAgentDetailPane(), 'selection alone does not reopen a closed pane').toBeNull();
        expect((await cockpit.activatePerspective('Review')).errors).toEqual([]);
        await cockpit.refreshPromise;

        const fresh = cockpit.getAgentDetailPane();
        expect(fresh).not.toBe(oldPane);
        expect(fresh.record).toBe(store.get('vega'));
        expect(fresh.rosterObservedAt).toBe(controller.rosterObservedAt)
    });

    test('a parked Wake routes pane keeps receiving the owner snapshot, and its lookup creates no pane', async () => {
        cockpit = create();
        const
            controller = cockpit.getController(),
            snapshot   = count => ({capability: {state: 'wired'}, count, seats: []}),
            setHidden  = async autoHidden => {
                const result = cockpit.applyDockZoneOperation({operation: 'setItemAutoHidden', itemId: 'wakeRoutes', autoHidden});
                expect(result.errors).toEqual([]);
                await cockpit.onDockZoneDocumentChange({document: result.document});
                await cockpit.refreshPromise
            };
        let answer = snapshot(1);

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetWakeRoutes: async () => answer}};

        try {
            expect(cockpit.getWakeRoutesPane(), 'no pane before the first materialization').toBeNull();
            expect(Neo.get(cockpit.getPaneDeclaration('wakeRoutes').id)).toBeFalsy();

            await setHidden(false);
            await expect.poll(() => cockpit.getWakeRoutesPane()).toBeTruthy();
            const pane = cockpit.getWakeRoutesPane();

            await controller.loadWakeRoutes();
            expect(pane.snapshot.count).toBe(1);

            await setHidden(true);
            expect(cockpit.getReference('wakeRoutes'), 'parked: off the projected tree').toBeFalsy();
            expect(cockpit.getWakeRoutesPane(), 'parked: still the live instance').toBe(pane);

            answer = snapshot(2);
            await controller.loadWakeRoutes();
            expect(pane.snapshot.count, 'the parked pane holds the new snapshot').toBe(2);

            await setHidden(false);
            expect(cockpit.getWakeRoutesPane(), 'the reveal re-adopts the same instance').toBe(pane);
            expect(pane.snapshot.count).toBe(2)
        } finally {
            delete globalThis.AgentOS?.fleet
        }
    });

    test('Reconnect re-drives a parked Wake routes pane', async () => {
        cockpit = create();
        const
            controller = cockpit.getController(),
            snapshot   = count => ({capability: {state: 'wired'}, count, seats: []}),
            setHidden  = async autoHidden => {
                const result = cockpit.applyDockZoneOperation({operation: 'setItemAutoHidden', itemId: 'wakeRoutes', autoHidden});
                expect(result.errors).toEqual([]);
                await cockpit.onDockZoneDocumentChange({document: result.document});
                await cockpit.refreshPromise
            };
        let answer = snapshot(1);

        (globalThis.AgentOS ??= {}).fleet = {registryBridge: {fleetWakeRoutes: async () => answer}};

        try {
            await setHidden(false);
            await expect.poll(() => cockpit.getWakeRoutesPane()).toBeTruthy();
            const pane = cockpit.getWakeRoutesPane();

            await controller.loadWakeRoutes();
            await setHidden(true);

            answer = snapshot(2);
            controller.reconnectFleet();
            await expect.poll(() => pane.snapshot.count, 'the re-drive reaches the parked pane').toBe(2)
        } finally {
            delete globalThis.AgentOS?.fleet
        }
    });

    test('Wake routes binds viewerWake as the sole viewer-push surface while header chrome carries no wake chip', async () => {
        cockpit = create();

        const
            provider = cockpit.getStateProvider(),
            result   = cockpit.applyDockZoneOperation({operation: 'setItemAutoHidden', itemId: 'wakeRoutes', autoHidden: false});

        expect(cockpit.getReference('viewer-wake-telltale')).toBeNull();
        expect(result.errors).toEqual([]);
        await cockpit.onDockZoneDocumentChange({document: result.document});
        await cockpit.refreshPromise;
        await expect.poll(() => cockpit.getWakeRoutesPane()).toBeTruthy();

        const
            pane = cockpit.getWakeRoutesPane(),
            line = pane.getReference('viewer-wake-line');

        expect(line.hidden).toBe(false);
        expect(line.text).toBe('viewer push: not armed — wake push not wired — this composition carries no direct-browser wake capability');

        provider.setData('viewerWake', {
            armed  : false,
            stream : {alive: true, reason: 'composed wake stream connected · not armed for this viewer (missing class-3 mint)', capturedAt: 1000},
            catchUp: {state: null, at: null, pending: null},
            signals: []
        });

        expect(line.text).toBe('viewer push: not armed — composed wake stream connected · not armed for this viewer (missing class-3 mint)');
        expect(line.vdom.title).toContain('composed wake stream connected · not armed for this viewer (missing class-3 mint)');

        provider.setData('viewerWake', {
            armed  : true,
            stream : {alive: true, reason: 'composed wake stream connected · armed for this viewer', capturedAt: 2000},
            catchUp: {state: 'fresh', at: 2000, pending: 3},
            signals: [{kind: 'wake/digest', emittedAt: null, receivedAt: 2000}]
        });

        expect(cockpit.getReference('viewer-wake-telltale')).toBeNull();
        expect(line.text).toBe('viewer push: live — composed wake stream connected · armed for this viewer');
        expect(line.vdom.title).toContain('catch-up: fresh (3 pending drained)');
        expect(line.vdom.title).toContain('last signals: wake/digest')
    });

    test('a prior selection survives a direct Review write; a write that hides the inspector or names nothing declared seats nobody', async () => {
        cockpit = create();

        const store = seatRoster(cockpit);

        cockpit.getController().applySelection(store.get('vega'));
        cockpit.activePerspective = 'Review';
        expect((await cockpit.perspectiveSelection.pending).errors).toEqual([]);
        await cockpit.refreshPromise;

        expect(inspectorTruth(cockpit)).toEqual({owner: 'vega', pane: 'vega', provider: 'vega'});

        cockpit.getController().applySelection(null);
        cockpit.activePerspective = 'Focus';
        expect((await cockpit.perspectiveSelection.pending).errors).toEqual([]);
        expect(cockpit.detailRecord, 'Focus hides the inspector').toBeNull();

        cockpit.activePerspective = 'Ghost';
        expect(cockpit.activePerspective, 'the engine turns an unknown name back before the hook').toBe('Focus');
        expect(cockpit.detailRecord).toBeNull()
    });

    test('a supplied document without the inspector boots, stays active, and leaves the presets untouched', () => {
        // the inspector has no close action: a stored layout that no longer carries it is the absent case
        const supplied = CockpitPerspectives.retireUndeclaredItems(shippedDockDocument(), Object.keys(SHIPPED.items).filter(itemId => itemId !== 'detail'));

        expect(supplied.items.detail, 'the supplied document has no inspector record').toBeUndefined();

        cockpit = create({dockModel: supplied});

        expect(cockpit.dockModel.items.detail, 'the supplied document wins over zones and stays active').toBeUndefined();
        expect(presetDocument(cockpit, 'Overview'), 'Overview is the declaration, not the supplied state').toEqual(SHIPPED);
        expect(WorkspaceDocument.findContainingTabsId(presetDocument(cockpit, 'Review'), 'detail'), 'Review still docks the inspector').toBe('detail-tabs')
    });

    test('a supplied resize stays active and never rewrites Overview\'s seed', () => {
        const {document: supplied, errors} = Operations.applyOperation(shippedDockDocument(), {operation: 'resizeSplit', splitNodeId: 'primary-split', sizes: [0.2, 0.8]});

        expect(errors).toEqual([]);

        cockpit = create({dockModel: supplied});

        expect(cockpit.dockModel.nodes['primary-split'].sizes, 'the supplied sizes are the active ones').toEqual([0.2, 0.8]);
        expect(presetDocument(cockpit, 'Overview').nodes['primary-split'].sizes, 'the seed is the declaration\'s').toEqual([0.6078, 0.3922])
    });

    test('the detail\'s reveal follows selectedAgent != null across select, Escape, deselect, its own dismissal and a roster refresh that drops the selected record, while the document never moves — unless detail is pinned (#712 AC-1)', async () => {
        cockpit = create();

        const store      = seatRoster(cockpit),
              controller = cockpit.getController(),
              list       = cockpit.getReference('fleet-grid').getReference('roster-list'),
              model      = list.selectionModel;

        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});

        // 1. select reveals detail over the layout; the document stays the shipped one
        model.select(list.getItemId('ada'));
        await cockpit.refreshPromise;
        expect(detailReveal(cockpit)).toEqual(HELD);
        expect(cockpit.dockModel).toEqual(SHIPPED);
        expect(inspectorTruth(cockpit)).toEqual({owner: 'ada', pane: 'ada', provider: 'ada'});

        // 2. Escape clears selection and dismisses the reveal
        model.onKeyDownEscape({});
        await cockpit.refreshPromise;
        expect(model.getSelection()).toEqual([]);
        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});

        // 3. deselect clears selection and dismisses the reveal
        model.select(list.getItemId('vega'));
        await cockpit.refreshPromise;
        expect(detailReveal(cockpit)).toEqual(HELD);
        expect(inspectorTruth(cockpit)).toEqual({owner: 'vega', pane: 'vega', provider: 'vega'});

        model.deselect(list.getItemId('vega'));
        await cockpit.refreshPromise;
        expect(model.getSelection()).toEqual([]);
        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});

        // 4. the person ends the reveal on the rail: the roster's selection ends with it
        model.select(list.getItemId('ada'));
        await cockpit.refreshPromise;
        cockpit.findDockRail('detail').onOverlayEscape();
        await cockpit.refreshPromise;
        expect(model.getSelection()).toEqual([]);
        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});

        // 5. roster refresh that drops the selected record clears selection and dismisses the reveal
        model.select(list.getItemId('ada'));
        await cockpit.refreshPromise;
        expect(detailReveal(cockpit)).toEqual(HELD);

        controller.admitRoster({
            rows: [{agentId: 'vega', displayName: 'Vega', githubUsername: 'neo-opus-vega'}]
        });
        await cockpit.refreshPromise;
        expect(store.get('ada')).toBeFalsy();
        expect(model.getSelection()).toEqual([]);
        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});
        expect(cockpit.dockModel, 'no selection ever moved the document').toEqual(SHIPPED);

        // 6. pinned detail stays open (pinned: true, autoHidden: false) across select, Escape, deselect and roster drop
        controller.admitRoster({
            rows: [
                {agentId: 'ada',  displayName: 'Ada',  githubUsername: 'neo-opus-ada'},
                {agentId: 'vega', displayName: 'Vega', githubUsername: 'neo-opus-vega'}
            ]
        });
        cockpit.onDockZoneDocumentChange({document: cockpit.applyDockZoneOperation({operation: 'setItemPinned', itemId: 'detail', pinned: true}).document});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        model.select(list.getItemId('ada'));
        await cockpit.refreshPromise;
        expect(inspectorTruth(cockpit)).toEqual({owner: 'ada', pane: 'ada', provider: 'ada'});

        model.onKeyDownEscape({});
        await cockpit.refreshPromise;
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        model.select(list.getItemId('vega'));
        await cockpit.refreshPromise;
        model.deselect(list.getItemId('vega'));
        await cockpit.refreshPromise;
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        model.select(list.getItemId('ada'));
        await cockpit.refreshPromise;
        controller.admitRoster({
            rows: [{agentId: 'vega', displayName: 'Vega', githubUsername: 'neo-opus-vega'}]
        });
        await cockpit.refreshPromise;
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        // 7. unpin, the engine's collapse-to-rail pair, returns detail to the rail
        expect(detailReveal(cockpit), 'a pinned column is on no rail').toBeNull();

        await cockpit.onDockZoneDocumentChange({document: cockpit.applyDockZoneOperation({operation: 'setItemPinned', itemId: 'detail', pinned: false}).document});
        await cockpit.onDockZoneDocumentChange({document: cockpit.applyDockZoneOperation({operation: 'setItemAutoHidden', itemId: 'detail', autoHidden: true}).document});
        expect(cockpit.dockModel.items.detail.autoHidden).toBe(true);
        expect(cockpit.dockModel.items.detail.pinned).toBeFalsy();
        expect(detailReveal(cockpit)).toEqual(IDLE)
    });

    test('an outside press ends the detail\'s reveal and keeps the selection; the selected card or the rail tab reveals it again; another card re-targets it without passing through idle; a press inside the rail is the rail\'s, one on a card\'s controls is outside; Escape ends the reveal before the inspector empties (#791 AC-4)', async () => {
        cockpit = create();
        seatRoster(cockpit);

        const
            list    = cockpit.getReference('fleet-grid').getReference('roster-list'),
            model   = list.selectionModel,
            rail    = cockpit.findDockRail('detail'),
            card    = id => ({id: list.getItemId(id), cls: [list.itemCls]}),
            press   = path => cockpit.onCockpitMouseDown({path}),
            states  = [];

        let ownerAtEnd;

        cockpit.on('dockRailRevealChange', ({next}) => {
            states.push(next.state);
            next.state === 'idle' && (ownerAtEnd = cockpit.detailRecord?.agentId ?? null)
        });

        model.select(list.getItemId('ada'));
        await cockpit.refreshPromise;
        expect(detailReveal(cockpit)).toEqual(HELD);

        // 1. a press outside the rail ends the reveal, and the selection stays
        press([{id: 'fm-press-title', cls: ['fm-pane-title']}]);
        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: 'ada', pane: 'ada', provider: 'ada'});

        // 2. a press on the selected card, which a re-select leaves silent, reveals it again
        press([card('ada')]);
        expect(detailReveal(cockpit)).toEqual(HELD);

        // 3. a press on another card keeps the reveal: the selection re-targets it, never through idle
        states.length = 0;
        press([card('vega')]);
        model.onListClick({currentTarget: list.getItemId('vega'), path: [card('vega')]});
        await cockpit.refreshPromise;
        expect(detailReveal(cockpit)).toEqual(HELD);
        expect(states, 'the card-to-card press published no end').not.toContain('idle');
        expect(inspectorTruth(cockpit)).toEqual({owner: 'vega', pane: 'vega', provider: 'vega'});

        // 4. a press inside the rail's subtree, as on the overlay over a covered card, is the rail's
        press([{id: 'fm-press-overlay', cls: []}, {id: rail.id, cls: []}]);
        expect(detailReveal(cockpit)).toEqual(HELD);

        // 5. a press on a card's lifecycle controls selects nothing, so it is an outside press
        press([{id: 'fm-press-verbs', cls: ['fm-card-control-verbs']}, card('ada')]);
        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: 'vega', pane: 'vega', provider: 'vega'});

        // 6. the rail tab reveals it again, and the cockpit holds it at once
        rail.revealMachine.tabClick('detail');
        expect(detailReveal(cockpit)).toEqual(HELD);

        // 7. Escape clears both, and the reveal ends while the inspector still shows its resident
        ownerAtEnd = undefined;
        model.onKeyDownEscape({});
        await cockpit.refreshPromise;
        expect(ownerAtEnd, 'the reveal ended before the inspector emptied').toBe('vega');
        expect(detailReveal(cockpit)).toEqual(IDLE);
        expect(inspectorTruth(cockpit)).toEqual({owner: null, pane: null, provider: null});
        expect(cockpit.dockModel, 'no press moved the document').toEqual(SHIPPED)
    });

    test('a perspective restore or a reload keeps a pinned detail and drops an unpinned one (#712 AC-2)', async () => {
        cockpit = create();
        seatRoster(cockpit);

        const controller = cockpit.getController();

        // unpinned detail revealed by selection: over the layout, never in the document
        controller.onAgentSelect({agentId: 'ada'});
        await cockpit.refreshPromise;
        expect(detailReveal(cockpit)).toEqual(HELD);
        expect(cockpit.dockModel.items.detail.autoHidden).toBe(true);
        expect(cockpit.dockModel.items.detail.pinned).toBeFalsy();

        // a capture saves the railed detail: the reveal is runtime state, never part of a layout
        controller.capturePerspective('Unpinned capture');
        expect(cockpit.perspectiveStore.loadPerspective('Unpinned capture').document.items.detail.autoHidden).toBe(true);

        // a declared perspective keeps the unpinned detail railed, and the standing selection revealed
        expect(await cockpit.activatePerspective('Focus')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail.autoHidden).toBe(true);
        expect(detailReveal(cockpit)).toEqual(HELD);

        // so does a reset of the active perspective
        controller.onAgentSelect({agentId: 'vega'});
        await cockpit.refreshPromise;
        expect(await cockpit.activatePerspective('Focus')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail.autoHidden).toBe(true);
        expect(detailReveal(cockpit)).toEqual(HELD);

        // and a captured perspective's restore
        controller.onAgentSelect({agentId: 'ada'});
        await cockpit.refreshPromise;
        expect(await cockpit.activatePerspective('Unpinned capture')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail.autoHidden).toBe(true);
        expect(detailReveal(cockpit)).toEqual(HELD);

        // reload with an unpinned revealed dockModel drops the unpinned detail back to the rail
        const unpinnedSupplied = Operations.setItemAutoHidden(shippedDockDocument(), {itemId: 'detail', autoHidden: false}).document;
        expect(unpinnedSupplied.items.detail.autoHidden).toBe(false);
        cockpit.destroy();
        cockpit = create({dockModel: unpinnedSupplied});
        expect(cockpit.dockModel.items.detail.autoHidden).toBe(true);

        // pinned detail: kept across declared perspective restore, reset, captured perspective restore, and reload
        cockpit.onDockZoneDocumentChange({document: cockpit.applyDockZoneOperation({operation: 'setItemPinned', itemId: 'detail', pinned: true}).document});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        expect(await cockpit.activatePerspective('Focus')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        expect(await cockpit.activatePerspective('Focus')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        cockpit.getController().capturePerspective('Pinned capture');
        expect(await cockpit.activatePerspective('Overview')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        expect(await cockpit.activatePerspective('Pinned capture')).toEqual({errors: [], switched: true});
        await cockpit.refreshPromise;
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true});

        const pinnedSupplied = cockpit.dockModel;
        cockpit.destroy();
        cockpit = create({dockModel: pinnedSupplied});
        expect(cockpit.dockModel.items.detail).toMatchObject({autoHidden: false, pinned: true})
    })
});

/**
 * A stored layout can name a pane the cockpit has since retired, like the Route graph: retiring it
 * closes it out of the document with the engine's own semantics, so the rest restores unchanged.
 */
test.describe('AgentOS.util.CockpitPerspectives — a stored layout naming a retired pane', () => {
    const
        declaredIds = Object.keys(SHIPPED.items),
        route       = {reference: 'golden-path-graph', title: 'Route graph'};

    test('a retired pane in its own strip closes out, and the strip and its split collapse back to the shipped document', () => {
        const legacy = WorkspaceDocument.clone(SHIPPED);

        legacy.items.goldenPathGraph = route;
        legacy.nodes['stream-row']   = {type: 'split', orientation: 'horizontal', children: ['stream-tabs', 'route-tabs'], sizes: [0.5, 0.5]};
        legacy.nodes['route-tabs']   = {type: 'tabs', items: ['goldenPathGraph'], activeItemId: 'goldenPathGraph'};
        legacy.nodes['primary-split'].children = ['fleet-tabs', 'stream-row'];

        expect(CockpitPerspectives.retireUndeclaredItems(legacy, declaredIds)).toEqual(SHIPPED)
    });

    test('a locked, active retired pane still closes out, and activation moves to its neighbour', () => {
        const legacy = WorkspaceDocument.clone(SHIPPED);

        legacy.items.goldenPathGraph = {...route, locked: true, closable: false};
        legacy.nodes['stream-tabs'].items.push('goldenPathGraph');
        legacy.nodes['stream-tabs'].activeItemId = 'goldenPathGraph';

        const retired = CockpitPerspectives.retireUndeclaredItems(legacy, declaredIds);

        expect(retired.items.goldenPathGraph).toBeUndefined();
        expect(retired.nodes['stream-tabs'].items).toEqual(SHIPPED.nodes['stream-tabs'].items);
        expect(retired.nodes['stream-tabs'].activeItemId).toBe('goldenPath')
    });

    test('a layout naming only declared panes comes back as the same document', () => {
        expect(CockpitPerspectives.retireUndeclaredItems(SHIPPED, declaredIds)).toBe(SHIPPED)
    })
});

test.describe('AgentOS.view.fleet.cockpit.Container#resolveProviderStore — silent optional-store lookup (#1206)', () => {
    test('returns null with zero console.error calls when absent, and resolves own and ancestor stores when present', async () => {
        const
            Store    = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default,
            errors   = [],
            original = console.error;

        console.error = (...args) => errors.push(args);

        let bareCockpit, bareShell, boundCockpit, boundShell, parentStore;

        try {
            bareShell   = createShellProvider();
            bareCockpit = Neo.create(FleetCockpit, {
                stateProvider: {
                    module: CockpitStateProvider,
                    parent: bareShell,
                    stores: {
                        fleetActivityEvents: {module: FleetActivityEvents},
                        viewerWakeFeed     : {module: ViewerWakeFeed}
                    }
                }
            });

            parentStore = Neo.create(Store, {data: []});
            boundShell  = createShellProvider();
            boundShell.stores.fleetAwaitingMerge = parentStore;
            boundCockpit = Neo.create(FleetCockpit, {
                stateProvider: {
                    module: CockpitStateProvider,
                    parent: boundShell,
                    stores: {
                        fleetActivityEvents: {module: FleetActivityEvents},
                        viewerWakeFeed     : {module: ViewerWakeFeed}
                    }
                }
            });

            expect(bareCockpit.resolveProviderStore('fleetAwaitingMerge')).toBeNull();
            expect(bareCockpit.resolveProviderStore('fleetActivityEvents')).toBe(bareCockpit.getStateProvider().stores.fleetActivityEvents);
            expect(bareCockpit.resolveProviderStore('fleetRoster')).toBe(bareShell.stores.fleetRoster);
            expect(boundCockpit.resolveProviderStore('fleetAwaitingMerge')).toBe(parentStore);
            expect(boundCockpit.resolveProviderStore('fleetActivityEvents')).toBe(boundCockpit.getStateProvider().stores.fleetActivityEvents);

            // Controller optional-store lookup (used by OpenWorkRead + LivenessController) stays silent on absent keys
            expect(bareCockpit.getController().resolveProviderStore('fleetAwaitingMerge')).toBeNull();
            expect(boundCockpit.getController().resolveProviderStore('fleetAwaitingMerge')).toBe(parentStore);
            bareCockpit.getController().admitOpenWork({
                state        : 'ok',
                observedAt   : '2026-12-11T00:00:00.000Z',
                seats        : {},
                awaitingMerge: []
            }, null);

            // Exercise the pre-hasStore fallback path (locked Engine builds without Provider#hasStore)
            const legacyProvider = {
                getParent: () => ({stores: {fleetInstances: parentStore}}),
                getStore : () => { throw new Error('must not call getStore on legacy provider') },
                stores   : {ownStore: bareCockpit.getStateProvider().stores.fleetActivityEvents}
            };
            expect(CockpitStateProvider.resolveOptionalStore(legacyProvider, 'missingStore')).toBeNull();
            expect(CockpitStateProvider.resolveOptionalStore(legacyProvider, 'ownStore')).toBe(bareCockpit.getStateProvider().stores.fleetActivityEvents);
            expect(CockpitStateProvider.resolveOptionalStore(legacyProvider, 'fleetInstances')).toBe(parentStore);

            // Exercise the Provider#hasStore path (Engine dev with Provider#hasStore)
            let getStoreCalls = 0;
            const modernProvider = {
                hasStore: name => name === 'fleetAwaitingMerge',
                getStore: name => {
                    getStoreCalls++;
                    return name === 'fleetAwaitingMerge' ? parentStore : null
                }
            };
            expect(CockpitStateProvider.resolveOptionalStore(modernProvider, 'missingStore')).toBeNull();
            expect(getStoreCalls).toBe(0);
            expect(CockpitStateProvider.resolveOptionalStore(modernProvider, 'fleetAwaitingMerge')).toBe(parentStore);
            expect(getStoreCalls).toBe(1);

            expect(errors).toEqual([])
        } finally {
            console.error = original;
            bareCockpit?.destroy();
            boundCockpit?.destroy();
            bareShell?.destroy();
            boundShell?.destroy();
            parentStore?.destroy();
            Neo.apps = {}
        }
    })
});
