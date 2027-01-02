import Base               from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import Operations         from '../../../node_modules/neo.mjs/src/dashboard/dock/model/Operations.mjs';
import Persistence        from '../../../node_modules/neo.mjs/src/dashboard/dock/model/Persistence.mjs';
import PerspectiveLibrary from '../../../node_modules/neo.mjs/src/dashboard/dock/persistence/PerspectiveLibrary.mjs';
import WorkspaceDocument  from '../../../node_modules/neo.mjs/src/dashboard/dock/model/WorkspaceDocument.mjs';

/**
 * What a captured perspective's id folds away: everything but lowercase letters and digits
 * collapses to one hyphen.
 * @type {RegExp}
 */
const idFold = /[^a-z0-9]+/g;

/**
 * The hyphens a folded id sheds at either end.
 * @type {RegExp}
 */
const edgeHyphens = /^-+|-+$/g;

/**
 * The declared duties, in bar order: the name the engine selects by, the title the drawer shows,
 * and the arrangement each one is.
 * @type {Array<{name: String, title: String, zones: Object}>}
 */
const duties = [
    {name: 'Overview', title: 'Overview — mission control',     zones: {}},
    {name: 'Focus',    title: 'Focus — roster dominant',        zones: {sizes: [0.85, 0.15]}},
    {name: 'Review',   title: 'Review — one agent + the trail', zones: {sizes: [0.45, 0.55], detailColumn: true}}
];

/**
 * The reveal ends that are the person's (`Neo.dashboard.dock.interaction.RevealStateMachine`): the
 * inspector's selection ends with them. The application's ends (`release`, `hold`) and the item
 * leaving its rail (`item-left`) keep it.
 * @type {Set<String>}
 */
const personEnds = new Set(['escape', 'focus-leave', 'hover', 'outside-press', 'pointer-leave', 'tab']);

/**
 * One arrangement of the cockpit's pane catalog as a `zones` declaration — the tree every
 * perspective shares, varied by the primary split's sizes and by where the inspector lives:
 * railed in the right band (auto-hidden, revealed on demand) or docked as a center column beside
 * the split. Node ids are explicit and stable across perspectives, so a persisted capture keyed by
 * them restores into any of them.
 * @param {Object} [options={}]
 * @param {Number[]} [options.sizes=[0.6078, 0.3922]] The fleet-over-stream split
 * @param {Boolean} [options.detailColumn=false] Dock the inspector as a center column
 * @returns {Object} a fresh `zones` declaration
 */
function arrangement({sizes = [0.6078, 0.3922], detailColumn = false} = {}) {
    const primarySplit = {
        id         : 'primary-split',
        orientation: 'vertical',
        sizes,
        children   : [
            {id: 'fleet-tabs',  items: ['fleet']},
            {id: 'stream-tabs', items: ['stream', 'tasks', 'conversation', 'memories', 'operator', 'catchUp', 'goldenPath']}
        ]
    };

    return {
        id    : 'cockpit-root',
        // the column takes the band's committed quarter, so the roster keeps its two-card rows
        center: detailColumn
            ? {id: 'review-split', orientation: 'horizontal', sizes: [0.75, 0.25], children: [primarySplit, {id: 'detail-tabs', items: ['detail']}]}
            : primarySplit,
        right : {
            id       : 'secondary-rail',
            items    : detailColumn ? ['perspectives', 'defineAgent', 'wakeRoutes'] : ['detail', 'perspectives', 'defineAgent', 'wakeRoutes'],
            extent   : 0.25,
            resizable: true
        }
    }
}

/**
 * The Fleet Cockpit's perspectives: the three declared duties as `zones` the engine selects
 * through `activePerspective`, their rows in the perspectives drawer,
 * the empty library a cockpit files its captures into, and the wrapper that turns the live dock
 * document into one saved layout. A capture is a snapshot beside the declared list, never a
 * perspective of its own. Every factory returns fresh data — the engine clones declarations and
 * the library clones records, and nothing may alias one cockpit's perspectives into another's.
 * @class AgentOS.util.CockpitPerspectives
 * @extends Neo.core.Base
 */
class CockpitPerspectives extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.CockpitPerspectives'
         * @protected
         */
        className: 'AgentOS.util.CockpitPerspectives'
    }

    /**
     * @summary The declared duties — the SSOT §01 variants as named `zones` over the one pane
     * catalog, the engine's `perspectives` config:
     *
     * - **Overview** — mission control: the fleet zone (~1.55fr: the density-ranked roster + the
     *   health bar) above the south reading-surface tabs (1fr: Activity · Tasks · Memories ·
     *   Mailbox · Catch up), with the right edge a RESIZABLE band at a committed extent carrying
     *   the inspector and the invoked tools — every member auto-hidden, so the engine projects
     *   the band rail-only until one is revealed.
     * - **Focus** — the roster dominant; the activity stream stays a thin live strip.
     * - **Review** — one agent under review: the inspector docked as a center column beside a
     *   split leaning toward the activity stream, the band keeping the three tools. A declared
     *   perspective cannot pin a rail member open — `autoHidden` is a catalog field, shared by
     *   every perspective — so the reading surface docks as a real split child instead; the
     *   engine keeps a center member in the tab flow with the flag set.
     *
     * Node ids are explicit: every persisted capture keys these names, and the engine retains an
     * explicit id through lowering.
     * @returns {Object} `{Overview, Focus, Review}`, fresh zones per call
     */
    static declare() {
        return Object.fromEntries(duties.map(({name, zones}) => [name, arrangement(zones)]))
    }

    /**
     * @summary The declared duties as rows of the projected perspective list, ahead of the
     * captures: the same shape the library lists, `captureScope` null because nothing captured
     * them.
     * @returns {Object[]} fresh rows
     */
    static rows() {
        return duties.map(({name, title}) => ({captureScope: null, layoutId: name, perspectiveName: name, title}))
    }

    /**
     * @summary A fresh, empty `neo.dock.layoutCollection.v1` collection for the cockpit's capture
     * library, validated by the same wrapper a capture saves through, so an empty library never
     * differs in shape from a filled one.
     * @returns {Object}
     */
    static emptyCollection() {
        const {collection, errors} = PerspectiveLibrary.createSavedLayoutCollection([], {
            activeLayoutId: null,
            metadata      : {owner: 'fm-cockpit'}
        });

        if (errors.length) {
            throw new Error(`CockpitPerspectives: the empty collection failed validation: ${errors.join('; ')}`)
        }

        return collection
    }

    /**
     * @summary TRUE only when a document actually REVEALS the inspector: the detail item sits in a
     * tabs node of the tree (absence fails — a valid no-detail document must never read as
     * revealed), is not railed away as an auto-hidden EDGE member, and is its node's active tab or
     * the node's only member. The `autoHidden` flag alone cannot answer it: the catalog field is
     * shared by every declared perspective, and a center member (Review's column) keeps it while
     * the engine leaves it in the tab flow — so the placement decides, not the flag.
     * @param {Object} document A committed `neo.dock.zone.v1` document.
     * @returns {Boolean}
     */
    static revealsInspector(document) {
        const tabsId = WorkspaceDocument.findContainingTabsId(document, 'detail'),
              node   = tabsId ? document.nodes[tabsId] : null;

        return !!node && !this.railsInspector(document) && (node.activeItemId === 'detail' || node.items.length === 1)
    }

    /**
     * @summary TRUE when the inspector waits on a rail: the detail item is auto-hidden in a tabs node
     * of an EDGE zone, so the engine projects it as a rail tab, never in the tab flow. Only a railed
     * inspector follows the selection through the rail's reveal ({@link #syncDetailReveal}).
     * @param {Object} document A committed `neo.dock.zone.v1` document.
     * @returns {Boolean}
     */
    static railsInspector(document) {
        return document?.items?.detail?.autoHidden === true && !!document.nodes &&
            this.isEdgeMember(document, WorkspaceDocument.findContainingTabsId(document, 'detail'))
    }

    /**
     * @summary Whether a node descends from one of the root's EDGE zones — the bands whose
     * auto-hidden members collapse into a rail — rather than from the center.
     * @param {Object} document A `neo.dock.zone.v1` document.
     * @param {String|null} nodeId
     * @returns {Boolean}
     */
    static isEdgeMember(document, nodeId) {
        const {nodes}  = document,
              descends = fromId => fromId === nodeId || (nodes[fromId]?.children ?? []).some(descends);

        return !!nodeId && Object.entries(nodes[document.root]?.zones ?? {})
            .some(([edge, zone]) => edge !== 'center' && descends(zone.nodeId))
    }

    /**
     * @summary The ONE dock site for the selection-driven inspector, paired with
     * `Controller#applySelection`: a railed inspector is held revealed over the layout while a
     * resident is selected, and dismissed when the selection clears. The reveal is the rail's
     * overlay, never a document operation, so a selection never reflows the roster, and focus stays
     * on it. Only the pin verb commits the inspector as a column. A press outside the reveal ends it
     * and keeps the selection (`Container#onCockpitMouseDown`); Escape or its rail tab end both
     * (`Container#onDetailRevealChange`). The cockpit's own dismissal leaves the selection to its
     * writer. A pinned or center-docked inspector is in the layout already, and a closed or vesseled
     * one is untouched ({@link #revealsFromRail}).
     * @param {AgentOS.view.fleet.cockpit.Container} cockpit
     * @param {Boolean} selected Whether a resident is currently selected.
     */
    static syncDetailReveal(cockpit, selected) {
        if (typeof cockpit?.revealRailItem === 'function' && this.revealsFromRail(cockpit)) {
            selected ? cockpit.revealRailItem('detail') : cockpit.dismissRailReveal('detail')
        }
    }

    /**
     * @summary Whether the inspector's reveal can come from its rail: railed in the live document
     * and not away in its vessel. A perspective restored while it is away files it in its rail before
     * the vessel gives the pane back, and a reveal then shows a placeholder that keeps the live pane
     * from coming back into the overlay on its return.
     * @param {AgentOS.view.fleet.cockpit.Container} cockpit
     * @returns {Boolean}
     */
    static revealsFromRail(cockpit) {
        return this.railsInspector(cockpit.dockModel) && !cockpit.isVesselOwned('detail')
    }

    /**
     * @summary A press while a railed inspector's reveal follows a selection. A press inside
     * the rail's subtree (its tabs, the overlay over a covered card) is the rail's. A press that
     * selects a card keeps the reveal: another card re-targets it through the selection, and the
     * selected card, which a re-select leaves silent, reveals it again. Any other press, a card's
     * lifecycle controls included, ends the reveal, keeps the selection and still lands on what it
     * aimed at. The rail's own outside listener leaves a held reveal alone, so only this press does.
     * @param {AgentOS.view.fleet.cockpit.Container} cockpit
     * @param {Object[]} [path=[]] The `mousedown` DOM path, innermost first.
     */
    static detailPress(cockpit, path=[]) {
        const rail = cockpit.detailRecord && this.revealsFromRail(cockpit) && cockpit.findDockRail('detail');

        if (!rail || path.some(node => node.id === rail.id)) {
            return
        }

        const list  = cockpit.getReference('fleet-grid')?.getReference('roster-list'),
              index = list?.getInteractiveItemIndex(path);

        if (index === undefined || list.selectionModel.insideLifecycleControls(path)) {
            cockpit.dismissRailReveal('detail')
        } else if (path[index].id === list.getItemId(cockpit.detailRecord)) {
            cockpit.revealRailItem('detail')
        }
    }

    /**
     * @summary A railed inspector's reveal changed. When the person ends it (Escape, its rail tab,
     * another rail tool opened over it), the selection ends with it: the roster's own selection
     * clears first, so its card, the provider pair and the owner settle through the one select seam.
     * When the rail tab opens it again, the cockpit holds it at once, so focus leaving it ends
     * nothing. The cockpit's own end (`release`) and the inspector leaving its rail (`item-left`, as a
     * pop-out from the reveal's toolbar does) keep the selection, and an inspector the document shows
     * (pinned, or docked in the center) is untouched.
     * @param {AgentOS.view.fleet.cockpit.Container} cockpit
     * @param {Object} data The workspace's `dockRailRevealChange` `{cause, next, previous, rail, railItem}`.
     */
    static detailRevealChange(cockpit, {cause, next, previous}) {
        if (!cockpit.detailRecord || !this.railsInspector(cockpit.dockModel)) {
            return
        }

        if (previous.revealedItemId === 'detail' && next.revealedItemId !== 'detail') {
            if (personEnds.has(cause)) {
                const selection = cockpit.getReference('fleet-grid')?.getReference('roster-list')?.selectionModel;

                selection?.hasSelection() ? selection.deselectAll() : cockpit.getController().applySelection(null)
            }
        } else if (next.revealedItemId === 'detail' && next.state !== 'revealed-held') {
            cockpit.revealRailItem('detail')
        }
    }

    /**
     * @summary Reconciles `detail`'s pin and `autoHidden` state across a perspective restore,
     * capture, or reload: a pinned inspector (`pinned === true`) stays open (`pinned: true,
     * autoHidden: false`), while an unpinned edge inspector returns to the rail (`autoHidden: true`).
     * @param {Object} document A `neo.dock.zone.v1` document.
     * @param {Boolean} [pinned=document?.items?.detail?.pinned===true] Whether `detail` is pinned.
     * @returns {Object}
     */
    static reconcileDetailPin(document, pinned = document?.items?.detail?.pinned === true) {
        if (!document?.items?.detail || !document?.nodes) {
            return document
        }

        if (pinned) {
            return document.items.detail.pinned === true && document.items.detail.autoHidden === false
                ? document
                : Operations.setItemPinned(document, {itemId: 'detail', pinned: true}).document
        }

        const tabsId = WorkspaceDocument.findContainingTabsId(document, 'detail');

        return tabsId && this.isEdgeMember(document, tabsId) && document.items.detail.autoHidden === false
            ? Operations.setItemAutoHidden(document, {itemId: 'detail', autoHidden: true}).document
            : document
    }

    /**
     * @summary Wrap the live dock document as a saved layout under an operator-given name — the
     * capture half of the perspectives drawer. The id is `capture-` plus the folded name (lowercase
     * letters, digits and single hyphens; a name of nothing but punctuation folds to `layout`) —
     * the prefix keeps a capture's id off the declared duties' names, so a capture can never
     * shadow a duty by id, and a name in `reserved` (the duties) is refused before the document is
     * read. The title is the name itself, and the source stamp separates a capture from anything
     * the cockpit ships. Document validation is the wrapper's, and the library clones at save
     * time; an unnamed capture is refused here because it has nothing to be filed under.
     * @param {Object} document The committed `neo.dock.zone.v1` document.
     * @param {String} name The operator's name for the layout.
     * @param {String[]} [reserved=[]] Names a capture may not take — the declared duties.
     * @returns {{layout: (Object|null), errors: String[]}}
     */
    static captureSavedLayout(document, name, reserved = []) {
        const perspectiveName = (name ?? '').trim();

        if (!perspectiveName) {
            return {layout: null, errors: ['a perspective needs a name']}
        }

        if (reserved.includes(perspectiveName)) {
            return {layout: null, errors: [`"${perspectiveName}" is a declared perspective — a capture needs its own name`]}
        }

        const layoutId   = `capture-${perspectiveName.toLowerCase().replace(idFold, '-').replace(edgeHyphens, '') || 'layout'}`,
              normalized = this.reconcileDetailPin(document, document?.items?.detail?.pinned === true);

        return Persistence.createSavedLayout(normalized, {
            layoutId,
            perspectiveName,
            title   : perspectiveName,
            metadata: {source: 'fm-cockpit-capture'}
        })
    }

    /**
     * @summary A stored layout with every item the cockpit no longer declares retired: each is removed
     * from the tree and the catalog the way a close removes it, so an emptied tab strip or split
     * collapses and activation moves on. A shared perspective exported before a pane left the cockpit
     * then restores without a tab for a pane that no longer exists. A retired item's lock and
     * closability belonged to the pane that is gone, so neither keeps it.
     * @param {Object} document A restored `neo.dock.zone.v1` document.
     * @param {String[]} declaredIds The cockpit's declared pane ids.
     * @returns {Object} the document without the undeclared items
     */
    static retireUndeclaredItems(document, declaredIds) {
        const declared = new Set(declaredIds);

        return Object.keys(document?.items ?? {}).filter(itemId => !declared.has(itemId)).reduce((current, itemId) => {
            const
                released = {...current, items: {...current.items, [itemId]: {...current.items[itemId], closable: true, locked: false}}},
                {document: retired, errors} = Operations.closeItem(released, {itemId});

            return errors.length ? current : retired
        }, document)
    }

    /**
     * @summary The share beat's EXPORT half: serializes one stored perspective's layout to the v1
     * artifact, a copyable JSON string. There is no backend by design; the e2e leg asserts round-trip
     * fingerprint equality through it.
     * @param {Neo.dashboard.dock.persistence.PerspectiveLibrary} store The perspective store.
     * @param {String} name The stored perspective's name.
     * @returns {{artifact: (String|null), errors: String[], exported: Boolean}}
     */
    static exportArtifact(store, name) {
        const stored = store.getPerspective(name);

        return stored
            ? {artifact: JSON.stringify(stored.layout), errors: [], exported: true}
            : {artifact: null, errors: [`perspective "${name}" is not stored`], exported: false}
    }

    /**
     * @summary The share beat's IMPORT half: admits a held JSON artifact through the store's full
     * validation path. `savePerspective` re-validates through the landed restore gate, so a malformed
     * artifact is refused and the live layout stays untouched.
     * @param {Neo.dashboard.dock.persistence.PerspectiveLibrary} store The perspective store.
     * @param {String|null} artifact The held artifact.
     * @returns {{errors: String[], imported: Boolean}}
     */
    static importArtifact(store, artifact) {
        if (!artifact) {
            return {errors: ['no exported artifact is held'], imported: false}
        }

        let record;

        try {
            record = JSON.parse(artifact)
        } catch (e) {
            return {errors: [`artifact is not valid JSON: ${e.message}`], imported: false}
        }

        const {saved, errors} = store.savePerspective(record, {replace: true});

        return {errors, imported: saved}
    }

    /**
     * @summary Activates a docked tab pane (or reveals it from a rail) so navigating from a card
     * brings the target pane directly into view without disturbing other dock splits.
     * @param {AgentOS.view.fleet.cockpit.Container} cockpit
     * @param {String}                               itemId
     * @returns {Boolean} True when a dock activation or reveal ran
     */
    static activatePane(cockpit, itemId) {
        if (!cockpit?.dockModel || !itemId) return false;

        let tabsNodeId = WorkspaceDocument.findContainingTabsId(cockpit.dockModel, itemId);

        if (!tabsNodeId) return false;

        if (cockpit.dockModel.items?.[itemId]?.autoHidden && this.isEdgeMember(cockpit.dockModel, tabsNodeId)) {
            cockpit.revealRailItem?.(itemId);
            return true
        }

        let result = cockpit.applyDockZoneOperation?.({itemId, operation: 'setActiveItem', tabsNodeId});

        if (result && !result.errors?.length) {
            cockpit.onDockZoneDocumentChange?.({document: result.document});
            return true
        }

        return false
    }
}

export default Neo.setupClass(CockpitPerspectives);
