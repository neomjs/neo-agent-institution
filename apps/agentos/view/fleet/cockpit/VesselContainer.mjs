import Button               from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import CockpitStateProvider from './StateProvider.mjs';
import CockpitVesselBridge  from '../../../util/CockpitVesselBridge.mjs';
import DragAffordances      from '../../../../../node_modules/neo.mjs/src/dashboard/dock/interaction/DragAffordances.mjs';
import Workspace            from '../../../../../node_modules/neo.mjs/src/dashboard/dock/Workspace.mjs';

/**
 * @summary The cockpit's vessel + window-chrome layer — every pop-out / tear-out / return
 * affordance between the engine's {@link Neo.dashboard.dock.Workspace} tear-out owner and the
 * declared Fleet cockpit, factored per the container-declares ruling (the container declares;
 * the vessel chrome is its own class).
 *
 * The engine owns the vessel lifecycle: admission, the one detach commit, adoption into the
 * connected window, the return on vessel death, and the pane handles in between
 * ({@link Neo.dashboard.dock.window.TearOut} composed by the Workspace, ownership recorded by the
 * Group's native lifecycle). OS vessel window orchestration, native-return gesture handling,
 * pop-out admission, theme sync, and OS title projection live on
 * {@link AgentOS.util.CockpitVesselBridge}, invoked through this layer's overridable host seams:
 * - **The platform seams** the engine asks the host for: {@link #openTearOutVessel} (the
 *   widget-childapp vessel window), {@link #closeTearOutVessel}, and the generic pane
 *   capability {@link #resolveLivePane} (the projected pane for an item).
 * - **The in-window drag feedback** — {@link #dragAffordances}, the engine's
 *   {@link Neo.dashboard.dock.interaction.DragAffordances} composed over the subclass-declared
 *   dock host and its two overlays (the preview renderer and the drop-indicator menu), and routed
 *   the projected zones' cross-zone drag seams ({@link #getDockProjectionOptions}), so a held tab
 *   header is answered by zones and its release commits through the cockpit's own reducer.
 * - **Native window return to main** — stable held-pane identity, the engine proxy and park
 *   owners, and a strict Group-backed close after semantic commit; rejection keeps the window.
 * - **The click pop-out** — one pathway for every pane: {@link #popOutPane} enters the engine's
 *   header-action dispatch ({@link Neo.dashboard.dock.Workspace#onDockHeaderAction}) and
 *   {@link #returnPane} closes the vessel, because vessel death IS the return path.
 * - **The phase-blind pane accessors + vessel chrome** (`getMemoriesPane` and friends,
 *   {@link #syncVesselChrome}, the window-toggle builders): one resolution order — the owner's
 *   held handle → a pane in flight home → the docked projection — so every owner push lands in
 *   the live pane whatever phase it is in.
 *
 * Host slots this layer expects from its subclass (the template-method grammar the engine
 * already uses with us): `resolvePane` (pane materialization), `syncControlBar` (the
 * full chrome pass; {@link #syncVesselChrome} is the half owned here).
 *
 * @class AgentOS.view.fleet.cockpit.VesselContainer
 * @extends Neo.dashboard.dock.Workspace
 */
class VesselContainer extends Workspace {
    /**
     * @member {String} CROSS_WINDOW_SORT_GROUP='fleet-cockpit-cross-window'
     * @static
     */
    static CROSS_WINDOW_SORT_GROUP = 'fleet-cockpit-cross-window'
    /**
     * Optional provider-hosted stores wired imperatively per pane (`{itemId: {paneConfig: storeName}}`).
     * Subclasses declare their entries here; {@link #resolvePaneStores} and {@link #connectHost}
     * consume this table as one source of truth across initial start and main-window reload.
     * @member {Object<String, Object<String, String>>} paneStores
     * @protected
     * @static
     */
    static paneStores = Object.freeze({})
    /**
     * Designed vessel compositions per pane, inherited from
     * {@link AgentOS.util.CockpitVesselBridge#VESSEL_COMPOSITIONS} so subclasses may override them.
     * @member {Object} vesselCompositions
     * @protected
     * @static
     */
    static vesselCompositions = CockpitVesselBridge.VESSEL_COMPOSITIONS

    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.cockpit.VesselContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.cockpit.VesselContainer'
    }

    /**
     * The in-window drag feedback owner the engine hands every docking workspace: the
     * once-per-gesture geometry, indicator-first candidate selection, the preview, and the
     * release-truth drop commit through this workspace's own reducer. Composed over the
     * subclass-declared host slots (`dock-host`, `dock-preview`, `drop-indicators`) and retired
     * with the cockpit; the overlays it borrows belong to the host.
     * @member {Neo.dashboard.dock.interaction.DragAffordances|null} dragAffordances=null
     * @protected
     */
    dragAffordances = null
    /** @member {String|Number|null} nativeVesselConversionSourceWindowId=null */
    nativeVesselConversionSourceWindowId = null
    /** @member {Neo.dashboard.dock.window.VesselPark|null} nativeVesselParkHandlers=null */
    nativeVesselParkHandlers = null
    /** @member {Neo.dashboard.dock.window.VesselProxyEmbodiment|null} vesselProxyEmbodiment=null */
    vesselProxyEmbodiment = null

    /**
     * @summary Admits a click pop-out with the pane's designed composition via
     * {@link AgentOS.util.CockpitVesselBridge#resolvePopOutDescriptor}.
     * @param {Object} data The engine's admission descriptor, including itemId and proxyRect.
     * @returns {Promise<Boolean>}
     * @protected
     */
    async admitDockPopOut(data) {
        return super.admitDockPopOut(CockpitVesselBridge.resolvePopOutDescriptor(this, data))
    }

    /**
     * @summary Keeps Fleet's vessel affordances truthful after the Group records or withdraws
     * committed vessel ownership.
     * @protected
     */
    afterNativeOwnerChange() {
        this.syncControlBar()
    }

    /**
     * @summary Applies the owning Fleet theme and pane title to a newly connected tear-out window.
     * @param {Object} data            The tear-out window connection payload.
     * @param {Object} data.connection The connected window entry.
     * @param {String} data.itemId     The dock item id held by the window.
     * @protected
     */
    afterTearOutWindowConnect({connection, itemId}) {
        let me = this;

        me.syncVesselTheme(me.getTheme(), connection.windowId);
        me.pushVesselTitle(itemId, connection.windowId)
    }

    /**
     * @summary Delegates disconnected vessel cleanup and chrome re-sync to
     * {@link AgentOS.util.CockpitVesselBridge#handleWindowDisconnect}.
     * @param {Object} [data={}]       The disconnect context.
     * @param {String} [data.itemId]   The pane item id of the disconnected vessel.
     * @param {String} [data.windowId] The disconnected vessel window id.
     * @protected
     */
    afterTearOutWindowDisconnect({itemId, windowId}={}) {
        CockpitVesselBridge.handleWindowDisconnect(this, {itemId, windowId})
    }

    /**
     * @summary SHELL-owned return verb for the inspector while it is away in a vessel;
     * {@link #syncVesselChrome} shows it only then and keeps title + aria naming the action it
     * will take. Docked, it renders nothing: the dock header owns "Pop out into a window"
     * ({@link Neo.dashboard.dock.Workspace#enableDockPopOutAction}).
     *
     * Icon-only by design (operator direction): the pane places this through its
     * layout-blind `shellTools` slot onto the tab header bar's ACTION seam — one icon at the
     * strip's trailing edge, outside the content flow. `contextual: false` keeps it persistent:
     * windowing the pane is a pane verb, not a per-tab one. The label lives on title + aria-label,
     * byte-equal.
     * @returns {Object}
     */
    buildDetailWindowToggle() {
        return {
            module    : Button,
            cls       : ['fm-detail-window-toggle'],
            contextual: false,
            handler   : this.onDetailWindowToggle.bind(this),
            hidden    : true,
            hideMode  : 'removeDom',
            iconCls   : 'fa-solid fa-arrow-down-left',
            reference : 'detail-window-toggle',
            vdom      : {title: 'Return detail', 'aria-label': 'Return detail'}
        }
    }

    /**
     * @summary SHELL-owned return verb for the Memories pane while it is away in a vessel. Lives in
     * the PANE's chrome per the navigation model (pane verbs are pane-scoped, the bar seats
     * instance-wide tenants only); ownership, handler and state sync stay here — the pane merely
     * places it through its layout-blind `shellTools` slot, so a vesseled pane carries its own way
     * home. Docked, it renders nothing: the dock header owns "Pop out into a window"
     * ({@link Neo.dashboard.dock.Workspace#enableDockPopOutAction}), and a second pop-out in the
     * pane's chrome would duplicate it.
     * @returns {Object}
     */
    buildMemoriesWindowToggle() {
        return {
            module   : Button,
            cls      : ['fm-memories-window-toggle'],
            handler  : this.onMemoriesWindowToggle.bind(this),
            hidden   : true,
            hideMode : 'removeDom',
            iconCls  : 'fa-solid fa-arrow-down-left',
            reference: 'memories-window-toggle',
            text     : 'Return memories'
        }
    }

    /**
     * @summary Delegates vessel window retirement to
     * {@link AgentOS.util.CockpitVesselBridge#closeTearOutVessel}.
     * @param {Object} vessel            The vessel descriptor to close.
     * @param {String} vessel.itemId     The dock item id held by the vessel.
     * @param {String} vessel.windowName The immutable OS window name.
     * @returns {Promise<Boolean>}
     * @protected
     */
    closeTearOutVessel({windowName}) {
        return CockpitVesselBridge.closeTearOutVessel(this, {windowName})
    }

    /**
     * @summary Connects this cockpit to its current host page — shared by initial construction and
     * main-window reload reclaim. On return to a reloaded page, rebinds materialized panes'
     * imperatively wired provider stores from {@link #paneStores}, syncs open vessel themes, and
     * delegates host listener binding and an immediate refresh pass to the controller.
     */
    connectHost() {
        let me        = this,
            returning = me.isConstructed;

        if (returning) {
            for (let itemId of Object.keys(me.constructor?.paneStores ?? {})) {
                let pane = me.getLivePane(itemId);

                pane && !pane.isDestroyed && pane.set(me.resolvePaneStores(itemId))
            }

            let theme = me.getTheme();

            theme && me.syncVesselTheme(theme)
        }

        me.getController()?.connectHost?.({returning})
    }

    /**
     * @summary Retires drag feedback, proxy and park owners before workspace teardown.
     * @param {...*} args Forwarded destroy arguments.
     */
    destroy(...args) {
        let me = this;

        me.dragAffordances?.destroy();
        me.dragAffordances = null;
        me.nativeVesselParkHandlers?.destroy();
        me.nativeVesselParkHandlers = null;
        me.vesselProxyEmbodiment?.destroy();
        me.vesselProxyEmbodiment = null;
        me.nativeVesselConversionSourceWindowId = null;
        super.destroy(...args)
    }

    /**
     * @summary Resolves a dock item's LIVE pane instance from the projected tree by the stable
     * reference names {@link #resolveDockReference} assigns. Items whose resolver yields an
     * unreferenced placeholder (sibling-leaf panes) resolve `null` — which is exactly the admission
     * refusal: a placeholder cannot embody into a vessel.
     * @param {String} itemId The dock item id to resolve.
     * @returns {Neo.component.Base|null}
     * @protected
     */
    findProjectedDockPane(itemId) {
        let reference = this.paneReference(itemId);

        return reference ? (this.getReference(reference) || null) : null
    }

    /**
     * @summary Resolve existing Detail by vessel ownership or declared identity, including parked panes, without creating one.
     * @returns {Neo.container.Base|null} The detail pane, or `null` before its first materialization.
     */
    getAgentDetailPane() {
        return this.vesselPane('detail') || Neo.get(this.getPaneDeclaration('detail')?.id) || null
    }

    /**
     * @summary Resolve the live {@link AgentOS.view.fleet.catchup.Container} instance whether it is
     * docked, vesseled, or in flight home — the {@link #getOperatorMailboxPane} contract for the
     * catch-up reading surface, so roster-driven option refreshes and the bridge-arrival history
     * re-drive reach a vesseled or returning pane too.
     * @returns {Neo.container.Base|null} The catch-up pane, or `null` before materialization.
     */
    getCatchUpPane() {
        return this.vesselPane('catchUp') || this.getReference('catch-up')
    }

    /**
     * @summary Resolve the live {@link AgentOS.view.fleet.conversation.Container} instance whether
     * it is docked, parked, vesseled, or in flight home without materializing one.
     * @returns {Neo.container.Base|null} The conversation pane, or `null` before materialization.
     */
    getConversationPane() {
        return this.getLivePane('conversation')
    }

    /**
     * @summary Delegates live detached window ID lookup to
     * {@link AgentOS.util.CockpitVesselBridge#getDetachedWindowIds}.
     * @param {String|null} [windowId=null] Optional single vessel window ID to validate instead of scanning all vessels.
     * @returns {String[]}
     */
    getDetachedWindowIds(windowId=null) {
        return CockpitVesselBridge.getDetachedWindowIds(this, windowId)
    }

    /**
     * @summary Delegates dock participation policy construction to
     * {@link AgentOS.util.CockpitVesselBridge#buildParticipationConfig}.
     * @returns {Object}
     */
    getDockParticipationConfig() {
        return CockpitVesselBridge.buildParticipationConfig(this)
    }

    /**
     * @summary Publishes the Fleet sort group and routes the projected zones' cross-zone drag seams to the gesture
     * controller, beside the inherited tear-out options.
     * @returns {Object}
     */
    getDockProjectionOptions() {
        let me = this;

        return {
            ...super.getDockProjectionOptions(),
            crossWindowSortGroup     : VesselContainer.CROSS_WINDOW_SORT_GROUP,
            onDockCrossZoneDragCancel: data => me.dragAffordances.onDragCancel(data),
            onDockCrossZoneDragMove  : data => me.dragAffordances.onDragMove(data),
            onDockCrossZoneDrop      : data => me.dragAffordances.onDrop(data)
        }
    }

    /**
     * @summary Resolve the live {@link AgentOS.view.fleet.goldenpath.Container} instance whether it is
     * docked, vesseled, or in flight home — the {@link #getOperatorMailboxPane} contract, so the liveness
     * pass's clock reaches the pane in every phase.
     * @returns {Neo.container.Base|null} The Golden Path pane, or `null` before materialization.
     */
    getGoldenPathPane() {
        return this.vesselPane('goldenPath') || this.getReference('golden-path')
    }

    /**
     * @summary Resolves one declared pane's live instance across vessel, parked, and docked phases
     * without materializing it.
     * @param {String} itemId The dock item id to resolve.
     * @returns {Neo.component.Base|null}
     * @protected
     */
    getLivePane(itemId) {
        return this.vesselPane(itemId) || Neo.get(this.getPaneDeclaration(itemId)?.id) || null
    }

    /**
     * @summary Resolve the live {@link AgentOS.view.fleet.memories.Container} instance whether it is
     * docked, revealed, or vesseled — the click pop-out ({@link #popOutPane}) and the gesture
     * tear-out share one pathway, so one owner answers both. Owner-side pushes (snapshot writes,
     * roster option refreshes, reconnect re-drives) must route through this accessor instead of
     * stopping at `getReference()`: a vesseled pane lives outside this cockpit's projected tree.
     * @returns {Neo.container.Base|null} The memories pane, or `null` before materialization.
     */
    getMemoriesPane() {
        return this.vesselPane('memories') || this.getReference('memories')
    }

    /**
     * @summary Resolve the live {@link AgentOS.view.fleet.mailbox.OperatorContainer} instance whether it is
     * docked, vesseled, or in flight home. A vesseled pane lives outside this cockpit's projected
     * tree, so owner-side identity and inbox refreshes must use the owner's handle instead of
     * stopping at `getReference()` — and a push landing in the returning window must still reach
     * the LIVE instance ({@link #getMemoriesPane} contract).
     * @returns {Neo.container.Base|null} The operator mailbox, or `null` before materialization.
     */
    getOperatorMailboxPane() {
        return this.vesselPane('operator') || this.getReference('operator-mailbox')
    }

    /**
     * @summary Resolve the live {@link AgentOS.view.fleet.tasks.Container} instance whether it is
     * docked, vesseled, or in flight home — the {@link #getMemoriesPane} contract for the tasks
     * surface, so the liveness tick's snapshot writes reach the pane in every phase.
     * @returns {Neo.container.Base|null} The tasks pane, or `null` before materialization.
     */
    getTasksPane() {
        return this.vesselPane('tasks') || this.getReference('tasks')
    }

    /**
     * @summary Resolve the live {@link AgentOS.view.fleet.wake.Container} instance whether it is
     * docked, parked, vesseled, or in flight home — the {@link #getMemoriesPane} contract for the
     * wake-routes surface, so snapshot writes and the reconnect re-drive reach the pane in every phase.
     * The rail parks this pane off the projected tree, so it resolves by its declared id.
     * @returns {Neo.container.Base|null} The wake-routes pane, or `null` before materialization.
     */
    getWakeRoutesPane() {
        return this.vesselPane('wakeRoutes') || Neo.get(this.getPaneDeclaration('wakeRoutes')?.id) || null
    }

    /**
     * @summary Whether the Group records committed vessel ownership for an item — the pane lives
     * in its own window, and the return path is that window's death.
     * @param {String} itemId The dock item id to inspect.
     * @returns {Boolean}
     * @protected
     */
    isVesselOwned(itemId) {
        let me = this;

        return !!me.nativeWindows?.getOwner(me.id, me.vesselKey(itemId))
    }

    /**
     * @summary Whether a vessel is in flight for an item without committed ownership yet — the
     * admission or the gesture window, where a second verb must refuse instead of racing.
     * @param {String} itemId The dock item id to inspect.
     * @returns {Boolean}
     * @protected
     */
    isVesselPending(itemId) {
        let me       = this,
            handlers = me.tearOutHandlers,
            workspaceKey;

        if (!handlers || me.isVesselOwned(itemId)) {
            return false
        }

        workspaceKey = me.vesselKey(itemId);

        return handlers.activeVessel?.itemId === itemId
            || !!handlers.heldPane(itemId)
            || !!me.nativeWindows?.getAdmission(me.id, workspaceKey)
            || !!me.nativeWindows?.getConnection(me.id, workspaceKey)
    }

    /**
     * @summary Composes drag feedback and native-return collaborators over the declared host.
     * @param {...*} args Forwarded lifecycle arguments.
     */
    onConstructed(...args) {
        super.onConstructed(...args);

        let me = this;

        me.set({
            dragAffordances: Neo.create(DragAffordances, {
                host      : me.getDockHost(),
                indicators: me.getReference('drop-indicators'),
                owner     : me,
                preview   : me.getReference('dock-preview')
            }),
            nativeVesselParkHandlers: CockpitVesselBridge.createParkHandlers(me),
            vesselProxyEmbodiment   : CockpitVesselBridge.createProxyEmbodiment(me)
        });
        me.syncDockParticipation({recompose: true})
    }

    /**
     * @summary The SHELL-owned window-toggle affordance for the inspector: an owned vessel returns
     * home, an in-flight one refuses instead of racing, a docked pane pops out. Reachable from
     * the traveling pane-side toggle and the main view's recall verb alike.
     * @returns {Promise<Object>} The routed operation's result.
     */
    onDetailWindowToggle() {
        return this.toggleVessel('detail')
    }

    /**
     * @summary Re-syncs the vessel chrome once a pane has come home — the engine's one return channel.
     * @param {Object} data `{error, errors, itemId, pane, phase, returned}`
     * @protected
     */
    onDockPaneReturn(data) {
        super.onDockPaneReturn(data);
        data.phase === 'after' && this.syncControlBar()
    }

    /**
     * @summary SHELL-owned toggle routing for the Memories pane vessel — the
     * {@link #onDetailWindowToggle} grammar on the same pathway.
     * @returns {Promise<Object>} The routed operation's result.
     */
    onMemoriesWindowToggle() {
        return this.toggleVessel('memories')
    }

    /**
     * @summary Delegates vessel window opening to
     * {@link AgentOS.util.CockpitVesselBridge#openTearOutVessel}.
     * @param {Object}      [request={}]              The vessel admission request.
     * @param {String}      request.itemId            The dock item id to embody.
     * @param {Object|null} request.proxyRect         The drag proxy or click measurement rect.
     * @param {Object|null} [request.sourceRect=null] The pane measurement or click composition.
     * @param {Object}      request.topologyIdentity  The Group slot reserved for this admission.
     * @returns {Promise<{popupHeight: Number, popupWidth: Number, windowName: String}|null>}
     * @protected
     */
    openTearOutVessel({itemId, proxyRect, sourceRect=null, topologyIdentity}={}) {
        return CockpitVesselBridge.openTearOutVessel(this, {itemId, proxyRect, sourceRect, topologyIdentity})
    }

    /**
     * @summary The reference a dock item's live view carries — the record's own `reference`: the
     * engine lowers the declared pane's reference into the record and back onto the pane, so the
     * two are one name by construction.
     * @param {String} itemId The dock item id to look up.
     * @returns {String|null}
     * @protected
     */
    paneReference(itemId) {
        return this.dockModel?.items?.[itemId]?.reference ?? null
    }

    /**
     * @summary Delegates click pop-out admission to
     * {@link AgentOS.util.CockpitVesselBridge#popOutPane}.
     * @param {String} itemId The dock item id to pop out.
     * @returns {Promise<{detached: Boolean, errors: String[]}>}
     */
    popOutPane(itemId) {
        return CockpitVesselBridge.popOutPane(this, itemId)
    }

    /**
     * @summary Delegates single vessel OS title projection to
     * {@link AgentOS.util.CockpitVesselBridge#pushVesselTitle}.
     * @param {String} itemId   The pane the window holds.
     * @param {String} windowId The torn-out window to title.
     */
    pushVesselTitle(itemId, windowId) {
        CockpitVesselBridge.pushVesselTitle(this, {itemId, windowId})
    }

    /**
     * @summary Delegates full vessel OS title sweep to
     * {@link AgentOS.util.CockpitVesselBridge#pushVesselTitles}.
     */
    pushVesselTitles() {
        CockpitVesselBridge.pushVesselTitles(this)
    }

    /**
     * @summary The engine's generic pane capability: the live pane the projected tree renders for an
     * item. The tear-out owner asks this AFTER its own held handles, so a captured or returning
     * pane never reaches here.
     * @param {String} itemId The dock item id to resolve.
     * @returns {Neo.component.Base|null}
     * @protected
     */
    resolveLivePane(itemId) {
        return this.findProjectedDockPane(itemId)
    }

    /**
     * @summary Resolves the optional provider-hosted stores declared for `itemId` in {@link #paneStores}.
     * @param {String} itemId The dock item id whose stores should resolve.
     * @returns {Object|null}
     * @protected
     */
    resolvePaneStores(itemId) {
        let map = this.constructor.paneStores?.[itemId];

        return map
            ? Object.fromEntries(Object.entries(map).map(([prop, name]) => [prop, this.resolveProviderStore(name)]))
            : null
    }

    /**
     * @summary Resolves one optional provider-hosted Store by name without invoking `getStore()`
     * on absent keys, degrading silently to `null` in bare unit mounts.
     * @param {String} name The store key in the provider.
     * @returns {Neo.data.Store|null}
     */
    resolveProviderStore(name) {
        return CockpitStateProvider.resolveOptionalStore(this.getStateProvider(), name)
    }

    /**
     * @summary Delegates Group-backed vessel retirement to
     * {@link AgentOS.util.CockpitVesselBridge#returnPane}.
     * @param {String} itemId         The dock item id to return.
     * @param {String} [workspaceKey] The vessel's Group key; without it the item's vessel answers.
     * @returns {Promise<{returned: Boolean, errors: String[]}>}
     */
    returnPane(itemId, workspaceKey=this.vesselKey(itemId)) {
        return CockpitVesselBridge.returnPane(this, {itemId, workspaceKey})
    }

    /**
     * @summary Synchronize the vessel-owned chrome: the pane-side window toggles (label follows
     * the vessel's phase) and the exception-only recall verbs (visible ONLY while a pane is away
     * — the main view must always hold a way home). The preset half of the bar belongs to the
     * subclass ({@link AgentOS.view.fleet.cockpit.Container#syncControlBar}).
     */
    syncVesselChrome() {
        // the window verbs live in their panes' chrome now — a vesseled pane sits OUTSIDE this
        // cockpit's getReference reach, so the sync routes through the phase-blind accessors
        let me            = this,
            detailOwned   = me.isVesselOwned('detail'),
            detailPending = me.isVesselPending('detail'),
            detailToggle  = me.getAgentDetailPane()?.getReference('detail-window-toggle'),
            detailLabel   = detailPending ? 'Detail leaving' : 'Return detail';

        if (detailToggle) {
            // the pane-side verb exists for the away phases only — docked, the dock header owns
            // "Pop out into a window" and this one renders nothing (removeDom)
            detailToggle.set({disabled: detailPending, hidden: !(detailOwned || detailPending)});
            // icon-only action: the state-named label rides title + aria, byte-equal —
            // attribute strings, inert by construction
            detailToggle.vdom.title         = detailLabel;
            detailToggle.vdom['aria-label'] = detailLabel;
            detailToggle.mounted && detailToggle.update()
        }

        // the exception-only recall verb: visible ONLY while the pane is away — the main view
        // must always hold a way home, and the traveling pane-side toggle cannot provide it here.
        // An owned vessel recalls; an in-flight one disables instead of racing.
        me.getReference('detail-recall-chrome')?.set({
            disabled: detailPending,
            hidden  : !(detailOwned || detailPending),
            text    : 'Return detail'
        });

        let memoriesOwned   = me.isVesselOwned('memories'),
            memoriesPending = me.isVesselPending('memories'),
            memoriesToggle  = me.getMemoriesPane()?.getReference('memories-window-toggle');

        // same rule as the inspector's verb: away phases only, never beside the dock header's pop-out
        memoriesToggle?.set({
            disabled: memoriesPending,
            hidden  : !(memoriesOwned || memoriesPending),
            text    : 'Return memories'
        });

        me.getReference('memories-recall-chrome')?.set({
            disabled: memoriesPending,
            hidden  : !(memoriesOwned || memoriesPending)
        })
    }

    /**
     * @summary Delegates detached render-target theme sync to
     * {@link AgentOS.util.CockpitVesselBridge#syncVesselTheme}.
     * @param {String}      theme           The theme name to apply.
     * @param {String|null} [windowId=null] Selects a newly connected vessel.
     */
    syncVesselTheme(theme, windowId=null) {
        CockpitVesselBridge.syncVesselTheme(this, {theme, windowId})
    }

    /**
     * @summary Names a vessel's window by its pane and this cockpit, plus the suffix its Group key was minted
     * with: two live vessels never share a name, which `Main#windowOpen` would answer by reusing the first window.
     * @param {String} itemId         The dock item id to name.
     * @param {String} [workspaceKey] The vessel's Group key.
     * @returns {String}
     * @protected
     */
    tearOutWindowName(itemId, workspaceKey) {
        return `fm-tearout-${itemId}${this.tearOutKeySuffix(itemId, workspaceKey)}-${this.id}`
    }

    /**
     * @summary Delegates vessel toggle routing to
     * {@link AgentOS.util.CockpitVesselBridge#toggleVessel}.
     * @param {String} itemId The dock item id to toggle.
     * @returns {Promise<Object>}
     * @protected
     */
    toggleVessel(itemId) {
        return CockpitVesselBridge.toggleVessel(this, itemId)
    }

    /**
     * @summary The Group key of the vessel holding one item, or `null`. The Group keys its records by the key
     * it minted at admission, and each Fleet vessel holds the one pane it was opened for, so the item's
     * newest native record is its vessel.
     * @param {String} itemId The dock item id to look up.
     * @returns {String|null}
     * @protected
     */
    vesselKey(itemId) {
        return this.nativeWindows?.keyOf(this.id, itemId) ?? null
    }

    /**
     * @summary The live pane a vessel holds for one item — the owner's captured handle first
     * (mid-gesture or adopted), then a pane in flight home (the vessel-death parking window: an
     * owner push landing there must still reach the LIVE instance, or the eventual adoption
     * renders a stale snapshot), never the projected tree.
     * @param {String} itemId The dock item id to resolve.
     * @returns {Neo.component.Base|null}
     * @protected
     */
    vesselPane(itemId) {
        let handlers = this.tearOutHandlers,
            held, reference;

        if (!handlers) {
            return null
        }

        held = handlers.heldPane(itemId);

        if (held && !held.isDestroyed) {
            return held
        }

        reference = this.paneReference(itemId);

        return reference
            ? handlers.heldPanes().find(pane => !pane.isDestroyed && pane.reference === reference) || null
            : null
    }

    /**
     * @summary One self-describing line per silent admission refusal — the flap witness. A refused
     * pop-out rolls nothing back, so without this line a blocked popup is visually
     * indistinguishable from a dead button; the App-Worker console bridges into the Neural Link
     * console stream, so harnesses and agents can tell an admission failure from a deliberate return
     * without polling cockpit state.
     * @param {String} kind The refusal: 'blocked', 'timeout' or 'refused'.
     * @param {Object} meta Item + reason context, so the line stands alone in a log.
     * @protected
     */
    warnVesselAdmissionFailure(kind, meta) {
        console.warn(`[FleetCockpit] ${meta?.itemId ?? 'detail'}-vessel admission failed (${kind}):`, meta)
    }
}

export default Neo.setupClass(VesselContainer);
