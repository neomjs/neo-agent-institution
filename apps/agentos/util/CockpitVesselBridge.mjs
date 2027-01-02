import Base                  from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import Placement             from '../../../node_modules/neo.mjs/src/dashboard/dock/window/Placement.mjs';
import VesselPark            from '../../../node_modules/neo.mjs/src/dashboard/dock/window/VesselPark.mjs';
import VesselProxyEmbodiment from '../../../node_modules/neo.mjs/src/dashboard/dock/window/VesselProxyEmbodiment.mjs';
import WorkspaceDocument     from '../../../node_modules/neo.mjs/src/dashboard/dock/model/WorkspaceDocument.mjs';

/**
 * @summary OS vessel window, native-return gesture, pop-out admission, theme sync, and title bridge
 * for {@link AgentOS.view.fleet.cockpit.VesselContainer}.
 *
 * Isolates the UI-free vessel orchestration and native-window return choreography from the
 * cockpit's container chrome and pane accessors. Every method operates over the owning
 * `VesselContainer` host and calls its override seams directly so subclasses, `Neo.overwrites`,
 * and prototype-backed unit tests share one live path.
 *
 * @class AgentOS.util.CockpitVesselBridge
 * @extends Neo.core.Base
 * @singleton
 */
class CockpitVesselBridge extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.CockpitVesselBridge'
         * @protected
         */
        className: 'AgentOS.util.CockpitVesselBridge',
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

    /**
     * The designed vessel composition per pane, where a pane has one — the inspector's own layout
     * grammar (its four SSOT panes with the title + provenance row) is composed for 480px, so its
     * vessel opens at that composition instead of the rail-revealed rect the click was measured on.
     * Panes without a row open at their measured size, the engine's default.
     * @member {Object} VESSEL_COMPOSITIONS
     */
    VESSEL_COMPOSITIONS = Object.freeze({
        detail: Object.freeze({x: 160, y: 120, width: 480, height: 640})
    })

    /**
     * @summary Supplies the live Fleet pane and main-window native return policy.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host The owning vessel container.
     * @returns {Object}
     */
    buildParticipationConfig(host) {
        let me = this;

        return {
            affordances            : host.dragAffordances,
            dragEmbodiment         : host.vesselProxyEmbodiment,
            resolveNativeWindowDrag: movingWindowId => me.resolveNativeWindowDrag(host, movingWindowId),
            resolveOwnershipId     : () => host.resolveTopologyGroup() ?? null,
            resumeNativeWindowDrag : itemId => me.finishNativeVesselDrag(host, {itemId, outcome: 'rejected'}),
            retireNativeWindowDrag : draggedItem => me.finishNativeVesselDrag(host, {itemId: draggedItem?.dockItemId, outcome: 'committed'}),
            suspendNativeWindowDrag: (itemId, data) => me.suspendNativeWindowDrag(host, {data, itemId})
        }
    }

    /**
     * @summary Platform retirement hook: closes a vessel the engine no longer needs (re-entry,
     * cancel, timeout, a refused model commit, a return). The platform's answer IS the retirement
     * signal: `Neo.Main.windowClose` resolves `true` only when it closed that window; `false` (no
     * such window, already closed, not closable) and a rejection both reach the Group's lifecycle
     * unchanged, which keeps its retry authority for that exact vessel until a later close or the
     * window's own release settles it. Nothing here infers absence from a failure.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host              The owning vessel container.
     * @param {Object}                                     [vessel={}]       The vessel descriptor to close.
     * @param {String}                                     vessel.windowName Immutable OS window name to close.
     * @returns {Promise<Boolean>}
     */
    closeTearOutVessel(host, {windowName}={}) {
        return Neo.Main.windowClose({names: [windowName], windowId: host.windowId})
    }

    /**
     * @summary Creates the engine {@link Neo.dashboard.dock.window.VesselPark} collaborator bound to
     * this bridge's native vessel lifecycle callbacks over `host`.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host The owning vessel container.
     * @returns {Neo.dashboard.dock.window.VesselPark}
     */
    createParkHandlers(host) {
        let me = this;

        return Neo.create(VesselPark, {
            disposeVessel: vessel => me.disposeNativeVessel(host, vessel),
            parkVessel   : vessel => me.parkNativeVessel(host, vessel),
            reshowVessel : vessel => me.reshowNativeVessel(host, vessel)
        })
    }

    /**
     * @summary Creates the engine {@link Neo.dashboard.dock.window.VesselProxyEmbodiment}
     * collaborator resolving live panes and drag proxy configs over `host`.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host The owning vessel container.
     * @returns {Neo.dashboard.dock.window.VesselProxyEmbodiment}
     */
    createProxyEmbodiment(host) {
        let me = this;

        return Neo.create(VesselProxyEmbodiment, {
            resolvePane       : itemId => host.vesselPane(itemId) || host.findProjectedDockPane(itemId),
            resolveProxyConfig: data => me.resolveProxyConfig(host, data)
        })
    }

    /**
     * @summary Closes only the Group-owned vessel whose native drop committed.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host   The owning vessel container.
     * @param {Object}                                     vessel The vessel descriptor to retire.
     * @returns {Promise<Boolean>}
     */
    async disposeNativeVessel(host, vessel) {
        if (!this.reshowNativeVessel(host, vessel)) return false;

        let result = await host.returnPane(vessel.itemId, vessel.workspaceKey);

        return result?.returned === true
    }

    /**
     * @summary Settles one native return without discarding a refused close's retry authority.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host         The owning vessel container.
     * @param {Object}                                     [data={}]    The terminal gesture payload.
     * @param {String}                                     data.itemId  The dock item id for the native return.
     * @param {String}                                     data.outcome Terminal outcome (`'committed'` or `'rejected'`).
     * @returns {Promise<Boolean>}
     */
    async finishNativeVesselDrag(host, {itemId, outcome}={}) {
        let sourceWindowId = host.nativeVesselConversionSourceWindowId,
            result         = await host.nativeVesselParkHandlers?.onGestureTerminal({itemId, outcome});

        if (result === true && host.nativeVesselConversionSourceWindowId === sourceWindowId) {
            host.nativeVesselConversionSourceWindowId = null
        }

        return result === true
    }

    /**
     * @summary Formats one vessel window's OS title: the PANE first — two vessels open at once
     * must be tellable apart in the window switcher —, then the resident the inspector shows, then
     * the bound instance. A torn-out window has no chrome switcher and no spine banner, so its OS
     * title is the one place its scope can live; the instance reads the SAME provider truth the
     * banner composes from (bound profileId → roster row → label-or-endpoint), and a missing
     * roster row adds nothing — absence stays absence, never an invented name.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host   The owning vessel container.
     * @param {String}                                     itemId The pane the window holds.
     * @returns {String}
     */
    formatVesselTitle(host, itemId) {
        let provider = host.getStateProvider(),
            boundId  = provider?.getData('boundProfileId'),
            record   = boundId ? provider.getStore('fleetInstances')?.get(boundId) : null,
            label    = record ? (record.label || String(record.canonicalEndpoint).replace(/^https?:\/\//, '')) : null,
            pane     = [
                host.dockModel?.items?.[itemId]?.title ?? itemId,
                (itemId === 'detail' || itemId === 'conversation') && host.detailRecord?.displayName
            ];

        return [pane.filter(Boolean).join(' · '), label].filter(Boolean).join(' — ')
    }

    /**
     * @summary Returns live detached `AgentOSWidget` window IDs owned by or connecting to this cockpit.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host            The owning vessel container.
     * @param {String|null}                                [windowId=null] Optional single vessel window ID to validate instead of scanning all vessels.
     * @returns {String[]}
     */
    getDetachedWindowIds(host, windowId=null) {
        let {id, nativeWindows: reg} = host,
            ids                      = windowId === null
                ? [...new Set([...(reg?.ownerEntries(id) ?? []), ...(reg?.connectionEntries(id) ?? [])].map(([, entry]) => entry.windowId))]
                : [windowId];

        return ids.filter(winId => Neo.apps?.[winId]?.name === 'AgentOSWidget' && Neo.apps[winId].mainView && !Neo.apps[winId].mainView.isDestroyed)
    }

    /**
     * @summary Clears any active native-drop coordinator state, proxy embodiment, and park slot for
     * a disconnected vessel window, then re-syncs pane toggles.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host            The owning vessel container.
     * @param {Object}                                     [data={}]       The disconnect context.
     * @param {String}                                     [data.itemId]   The pane item id of the disconnected vessel.
     * @param {String}                                     [data.windowId] The disconnected vessel window id.
     */
    handleWindowDisconnect(host, {itemId, windowId}={}) {
        if (windowId) {
            Neo.manager?.DragCoordinator?.clearNativeWindowDropCandidate(windowId, {restoreSource: false});
            Neo.manager?.DragCoordinator?.endNativeGesture(windowId);
            host.vesselProxyEmbodiment?.restoreByWindow(windowId)
        }

        if (host.nativeVesselConversionSourceWindowId === windowId) {
            host.nativeVesselParkHandlers?.onVesselRetired({itemId, retirement: true});
            host.nativeVesselConversionSourceWindowId = null
        }

        host.syncControlBar()
    }

    /**
     * @summary The platform half of the engine's admission: opens the vessel window for a gesture tear-out
     * or a click pop-out, reusing the SAME widget-childapp shell for both (an empty pane host —
     * the engine reparents the live pane on connect). The Group's reserved slot rides the window
     * as its `topologyIdentity`: that is how the connecting window binds to this admission, so the
     * engine adopts the pane into it and returns it on the window's death. Fail-closed per the
     * admission contract: `Neo.Main.windowOpen` resolves **Boolean** (a blocked popup never
     * throws), and any refused precondition — an item already vessel-owned or in flight, an
     * unresolvable live pane (placeholder items) — or falsy/throwing acquisition returns `null`,
     * degrading the gesture to its in-window fallback with zero vessel state.
     * The source pane supplies the OUTER window size through the engine's shared resolver,
     * bounded by the initiating window's screen; the drag proxy supplies position only.
     * Missing size uses the engine fallback, and no chrome is added to the pane's footprint.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host                      The owning vessel container.
     * @param {Object}                                     [request={}]              The vessel admission request.
     * @param {String}                                     request.itemId            The dock item id to embody.
     * @param {Object|null}                                request.proxyRect         The drag proxy or click measurement rect.
     * @param {Object|null}                                [request.sourceRect=null] The pane measurement or click composition.
     * @param {Object}                                     request.topologyIdentity  The Group slot reserved for this admission.
     * @returns {Promise<{popupHeight: Number, popupWidth: Number, windowName: String}|null>}
     */
    async openTearOutVessel(host, {itemId, proxyRect, sourceRect=null, topologyIdentity}={}) {
        let windowName = host.tearOutWindowName(itemId, topologyIdentity?.workspaceKey);

        // fail-closed preconditions: only a live, projected, singly-owned pane may embody. The slot being
        // opened is the item's newest Group record, so an older vessel's ownership is found by its item
        if (host.nativeWindows?.ownerEntries(host.id).some(([, owner]) => owner.itemId === itemId) ||
            !host.findProjectedDockPane(itemId)) {
            return null
        }

        try {
            let {windowConfigs} = Neo,
                firstWindowId   = Object.keys(windowConfigs)[0],
                {basePath}      = windowConfigs[firstWindowId],
                winData         = await Neo.Main.getWindowData({windowId: host.windowId}),
                {height, width} = Placement.resolveVesselSize({screen: winData.screen, sourceRect}),
                left            = Math.round((proxyRect?.x ?? 120) + winData.screenLeft),
                top             = Math.round((proxyRect?.y ?? 120) + (winData.outerHeight - winData.innerHeight) + winData.screenTop),
                opened          = await Neo.Main.windowOpen({
                    nativeCapabilities: {close: true, position: true, resize: true},
                    topologyIdentity,
                    url               : `${basePath}apps/agentos/childapps/widget/index.html?tearout=${itemId}&theme=${encodeURIComponent(host.getTheme())}`,
                    windowFeatures    : `height=${height},left=${left},top=${top},width=${width}`,
                    windowId          : host.windowId,
                    windowName
                });

            if (opened === false) return null;

            return {popupHeight: height, popupWidth: width, windowName}
        } catch (error) {
            return null
        }
    }

    /**
     * @summary Accepts the native-main handoff without moving or focusing the source popup.
     * The hold is the gesture; the exact Group-owned window retires only after commit.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host                  The owning vessel container.
     * @param {Object}                                     [vessel={}]           The vessel descriptor to park.
     * @param {String}                                     vessel.itemId         The dock item id held by the vessel.
     * @param {String}                                     vessel.windowName     The immutable OS window name.
     * @param {String}                                     [vessel.workspaceKey] The vessel's Group key; without it the item's vessel answers.
     * @returns {Boolean}
     */
    parkNativeVessel(host, {itemId, windowName, workspaceKey=host.vesselKey(itemId)}={}) {
        let owner = host.nativeWindows?.getOwner(host.id, workspaceKey);

        if (host.windowId == null || !owner || owner.windowId == null || owner.windowName !== windowName) return false;

        host.nativeVesselConversionSourceWindowId = owner.windowId;

        return true
    }

    /**
     * @summary Detach one docked pane into its own OS window on the shared heap — the click
     * pop-out on the engine's own admission path, the same one the tab header's pop-out action
     * takes: admission first (a refused vessel leaves the pane untouched and uncommitted), then
     * the ONE detach commit at the terminal, adoption when the window binds, and the vessel's
     * death as the return. The pane must be the visible member of its zone — you pop out what you
     * see — and the dock document stays the layout SSOT throughout.
     *
     * Selection travels BY IDENTITY: the vessel hosts the LIVE pane instance, so the active agent
     * and cards move with the window. A blocked popup (`windowOpen` resolves `false`, it never
     * throws) refuses before any document mutation — commit-or-neither — and the silent-refusal
     * witness names it, because a click that mutates nothing is otherwise indistinguishable from a
     * dead button.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host   The owning vessel container.
     * @param {String}                                     itemId The dock item id to pop out.
     * @returns {Promise<{detached: Boolean, errors: String[]}>}
     */
    async popOutPane(host, itemId) {
        let tabsId = WorkspaceDocument.findContainingTabsId(host.dockModel, itemId);

        if (host.isVesselOwned(itemId) || host.isVesselPending(itemId)) {
            return {detached: false, errors: [`${itemId} is already in a vessel`]}
        }

        if (!tabsId) {
            return {detached: false, errors: [`${itemId} is not a docked item`]}
        }

        let pane         = host.findProjectedDockPane(itemId),
            tabContainer = pane?.up({ntype: 'tab-container'}) || host.getDockHost()?.down({dockNodeId: tabsId}) || null;

        if (!tabContainer || host.getActiveDockItemId(tabContainer) !== itemId) {
            return {detached: false, errors: [`${itemId} is not the visible pane of its zone`]}
        }

        let result = await host.onDockHeaderAction({action: 'pop-out', dockNodeId: tabsId, tabContainer}) ??
            {errors: ['Pop-out is not active on this workspace']};

        if (result.errors.length) {
            host.warnVesselAdmissionFailure('refused', {itemId, errors: result.errors})
        }

        host.syncControlBar();

        return {detached: !result.errors.length, errors: result.errors}
    }

    /**
     * @summary Titles one vessel window through the DocumentHead addon per target window;
     * deliberately NOT the torn-out pane's controller chain, so the known torn-out handler-loss
     * class (a vessel's controller resolving to a cached null) cannot reach it.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host          The owning vessel container.
     * @param {Object}                                     [data={}]     The target vessel window.
     * @param {String}                                     data.itemId   The pane the window holds.
     * @param {String}                                     data.windowId The torn-out window to title.
     */
    pushVesselTitle(host, {itemId, windowId}={}) {
        windowId && Neo.main.addon.DocumentHead.setTitle({
            value: this.formatVesselTitle(host, itemId),
            windowId
        })
    }

    /**
     * @summary Re-titles every window a vessel holds or is still connecting — an instance switch
     * and a new inspected resident both change what those titles must say. The Group's native
     * lifecycle is the one record of vessel windows.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host The owning vessel container.
     */
    pushVesselTitles(host) {
        [...(host.nativeWindows?.ownerEntries(host.id) ?? []), ...(host.nativeWindows?.connectionEntries(host.id) ?? [])]
            .forEach(([, {itemId, windowId}]) => host.pushVesselTitle(itemId, windowId))
    }

    /**
     * @summary A cancelled main-target gesture leaves the exact source popup in place.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host                  The owning vessel container.
     * @param {Object}                                     [vessel={}]           The vessel descriptor to validate.
     * @param {String}                                     vessel.itemId         The dock item id held by the vessel.
     * @param {String}                                     vessel.windowName     The immutable OS window name.
     * @param {String}                                     [vessel.workspaceKey] The vessel's Group key; without it the item's vessel answers.
     * @returns {Boolean}
     */
    reshowNativeVessel(host, {itemId, windowName, workspaceKey=host.vesselKey(itemId)}={}) {
        let owner = host.nativeWindows?.getOwner(host.id, workspaceKey);

        return Boolean(owner && owner.windowId === host.nativeVesselConversionSourceWindowId &&
            owner.windowName === windowName)
    }

    /**
     * @summary Resolves the live Fleet pane payload for a moving native vessel window entering a
     * main-window return gesture, failing closed when ownership, workspace, or pane is absent.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host           The owning vessel container.
     * @param {String|Number}                              movingWindowId The OS window id being dragged.
     * @returns {Object|null}
     */
    resolveNativeWindowDrag(host, movingWindowId) {
        let ownerEntry  = host.nativeWindows?.ownerEntries(host.id)?.find(([, owner]) => owner.windowId === movingWindowId),
            owner       = ownerEntry?.[1],
            itemId      = owner?.itemId,
            pane        = itemId ? host.vesselPane(itemId) : null,
            ownershipId = host.participation?.ownershipId,
            workspaceId = host.participation?.workspaceId;

        if (!owner?.windowName || !pane || pane.isDestroyed || !ownershipId || !workspaceId) return null;

        delete pane.dockGroupNodeId;
        delete pane.dockSourceNodeId;
        pane.dockItemId            = itemId;
        pane.dockSourceOwnershipId = ownershipId;
        pane.dockSourceWorkspaceId = workspaceId;

        return {draggedItem: pane, embodyNativeHover: true, sourceWindowId: movingWindowId, widgetName: itemId}
    }

    /**
     * @summary Admit a click pop-out with the pane's designed composition when one exists;
     * otherwise use the engine's measured pane. A click's proxy is that pane measurement, so
     * carry it as sourceRect for the common size contract without mutating the caller's descriptor.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host The owning vessel container.
     * @param {Object}                                     data The engine's admission descriptor, including itemId and proxyRect.
     * @returns {Object}
     */
    resolvePopOutDescriptor(host, data) {
        let compositions = host.constructor?.vesselCompositions ?? this.VESSEL_COMPOSITIONS,
            composition  = compositions?.[data.itemId],
            rect         = composition ? {...composition} : data.proxyRect;

        return {...data, proxyRect: rect, sourceRect: rect}
    }

    /**
     * @summary Builds the drag proxy config for native vessel embodiment over the target window's
     * app name and the merged `'neo-dock-dragproxy'` class list.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host                The owning vessel container.
     * @param {Object}                                     [data={}]           The proxy resolution context.
     * @param {Object|null}                                data.sourceSortZone The source sort zone supplying base drag proxy config.
     * @param {String|Number}                              data.targetWindowId The target window id receiving the drag proxy.
     * @returns {Object}
     */
    resolveProxyConfig(host, {sourceSortZone, targetWindowId}={}) {
        let sourceConfig = sourceSortZone?.getDragProxyConfig?.() ?? {cls: []},
            targetApp    = Neo.apps[targetWindowId];

        return {
            ...sourceConfig,
            appName: targetApp?.name ?? host.appName,
            cls    : [...new Set([...(sourceConfig.cls || []), 'neo-dock-dragproxy'])]
        }
    }

    /**
     * @summary Bring a vesseled pane home by retiring its exact vessel through the Group: the
     * engine closes the OS window through {@link AgentOS.view.fleet.cockpit.VesselContainer#closeTearOutVessel},
     * and vessel death IS the return path — the Group observes the release and the engine returns
     * the SAME live instance to its recorded home. The verdict is the Group's: `returned: true`
     * only when the platform confirmed the close on this call; a refused or failed close leaves
     * the retirement pending in the Group (its retry authority — the next return or the next
     * admission for this item tries again), keeps the owner, and is reported as not returned. An
     * attempted close is never a return, and no window is ever closed around the Group's back.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host                The owning vessel container.
     * @param {Object}                                     [data={}]           The return request payload.
     * @param {String}                                     data.itemId         The dock item id to return.
     * @param {String}                                     [data.workspaceKey] The vessel's Group key; without it the item's vessel answers.
     * @returns {Promise<{returned: Boolean, errors: String[]}>}
     */
    async returnPane(host, {itemId, workspaceKey=host.vesselKey(itemId)}={}) {
        let owner = host.nativeWindows?.getOwner(host.id, workspaceKey),
            retired;

        if (!owner) {
            return {returned: false, errors: [`${itemId} is not in a vessel`]}
        }

        try {
            retired = await host.nativeWindows.retire(host.id, {...owner, itemId, workspaceKey})
        } catch (error) {
            return {returned: false, errors: [`the vessel window did not close: ${error?.message ?? error}`]}
        }

        return retired === true
            ? {returned: true, errors: []}
            : {returned: false, errors: ['the vessel window did not close']}
    }

    /**
     * @summary Enters native-vessel park conversion when a Group-owned popup drags over its owning
     * main cockpit window.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host          The owning vessel container.
     * @param {Object}                                     [params={}]   The suspend payload.
     * @param {Object}                                     params.data   Drag transition payload carrying source/target window ids.
     * @param {String}                                     params.itemId The dock item id being dragged.
     * @returns {Boolean|Promise<Boolean>}
     */
    suspendNativeWindowDrag(host, {data, itemId}={}) {
        let workspaceKey = host.vesselKey(itemId),
            owner        = host.nativeWindows?.getOwner(host.id, workspaceKey);

        if (host.windowId == null || !host.nativeVesselParkHandlers || data?.targetWindowId !== host.windowId ||
            !owner?.windowName || owner.windowId !== data.sourceWindowId) return false;

        return host.nativeVesselParkHandlers.onConversionIn({itemId, windowName: owner.windowName, workspaceKey})
    }

    /**
     * @summary Carries the cockpit theme into its detached render targets.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host                 The owning vessel container.
     * @param {Object}                                     [data={}]            The theme sync payload.
     * @param {String}                                     data.theme           The theme name to apply.
     * @param {String|null}                                [data.windowId=null] Selects a newly connected vessel.
     */
    syncVesselTheme(host, {theme, windowId=null}={}) {
        host.getDetachedWindowIds(windowId).forEach(id => { Neo.apps[id].mainView.theme = theme })
    }

    /**
     * @summary The one toggle grammar: owned → return, in flight → refuse, docked → pop out.
     * @param {AgentOS.view.fleet.cockpit.VesselContainer} host   The owning vessel container.
     * @param {String}                                     itemId The dock item id to toggle.
     * @returns {Promise<Object>}
     */
    toggleVessel(host, itemId) {
        if (host.isVesselOwned(itemId)) {
            return host.returnPane(itemId)
        }

        if (host.isVesselPending(itemId)) {
            return Promise.resolve({errors: ['a vessel is in flight for this pane'], detached: false})
        }

        return host.popOutPane(itemId)
    }
}

export default Neo.setupClass(CockpitVesselBridge);
