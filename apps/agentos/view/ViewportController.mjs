import Controller             from '../../../node_modules/neo.mjs/src/controller/Component.mjs';
import FleetAdmission         from '../util/FleetAdmission.mjs';
import FleetInstanceRoster    from '../util/FleetInstanceRoster.mjs';
import SetupPanel             from './setup/Panel.mjs';
import WindowManager          from '../../../node_modules/neo.mjs/src/manager/Window.mjs';
import {deriveFleetProfileId} from '../fleet/connectionProfiles.mjs';
import {holdsShellCustody}    from '../fleet/fleetSessionCustody.mjs';
import {installFleetBridge}   from '../fleet/installFleetBridge.mjs';
import {nightshiftRefusal}    from './NightshiftButton.mjs';

/**
 * @summary Viewport controller coordinating left-rail routes, theme reveals, packaged-shell plane
 * setup, Nightshift presence writes, bridge injection, and delegated instance-roster intents.
 *
 * Delegates browser-custody instance-roster orchestration to {@link AgentOS.util.FleetInstanceRoster}.
 *
 * @class AgentOS.view.ViewportController
 * @extends Neo.controller.Component
 */
class ViewportController extends Controller {
    static config = {
        /**
         * @member {String} className='AgentOS.view.ViewportController'
         * @protected
         */
        className: 'AgentOS.view.ViewportController',
        /**
         * Left-rail keeper-view routes handled by the shell tab container.
         * @member {Object} routes
         * @reactive
         */
        routes: {
            '/accounts'       : 'onAccountsRoute',
            '/fleet'          : 'onFleetRoute',
            '/fleet/add-agent': 'onAddAgentRoute',
            '/home'           : 'onHomeRoute',
            '/observatory'    : 'onObservatoryRoute',
            '/system'         : 'onSystemRoute'
        }
    }

    /**
     * Generation fence for Nightshift writes and target switches so stale answers never land.
     * @member {Number} nightshiftWriteGeneration=0
     * @protected
     */
    nightshiftWriteGeneration = 0

    /**
     * @summary Activates the shell keeper-view whose header button owns the route.
     * @param {String} route Target route path.
     */
    activateRoute(route) {
        let shell = this.getReference('shell'),
            tab   = shell?.getTabBar()?.items?.find(button => button.route === route);

        if (tab) {
            shell.activeIndex = tab.index
        }
    }

    /**
     * @summary Picks the packaged shell's initial setup door (`connect` if configured or running, else `create`).
     * @param {Object} status The shell's plane status.
     * @returns {Promise<String>} `create` | `connect`
     */
    async choosePrimaryDoor(status) {
        if (status?.configured) return 'connect';

        let probe = await Promise.resolve(Neo.main?.addon?.ShellPlane?.setupProbe?.({windowId: this.windowId})).catch(() => null);

        return probe?.ok && probe.probe?.runningPlane ? 'connect' : 'create'
    }

    /**
     * @summary Hydrates the instance roster via {@link AgentOS.util.FleetInstanceRoster#initRoster}.
     * @returns {Promise<void>}
     */
    initInstanceRoster() {
        return FleetInstanceRoster.initRoster(this)
    }

    /**
     * @summary Publishes `shellPlaneConfigured` and mounts the packaged-shell setup card above the
     * shell when unconfigured or forced (browsers never mount the card).
     * @param {Object}  [options]             Mount options.
     * @param {String}  [options.door]        Door to open; shell status decides when omitted.
     * @param {Boolean} [options.force=false] Mount for a configured shell too.
     * @returns {Promise<void>}
     */
    async mountPlaneSetup({door = null, force = false} = {}) {
        let me       = this,
            status   = await me.readPlaneStatus(),
            packaged = Boolean(status?.available && status.packaged),
            activeDoor, viewport;

        if (me.isDestroyed) return;

        me.component.stateProvider.setData({shellPlaneConfigured: packaged ? Boolean(status.configured) : null});

        if (packaged && (force || !status.configured) && !me.getReference('plane-setup')) {
            viewport   = me.component;
            activeDoor = door ?? await me.choosePrimaryDoor(status);

            if (me.isDestroyed || me.getReference('plane-setup')) return;

            viewport.insert(viewport.items.indexOf(me.getReference('shell')), {
                module    : SetupPanel,
                activeDoor,
                flex      : 'none',
                listeners : {
                    addAgent        : 'onSetupAddAgent',
                    connected       : 'onSetupConnected',
                    firstPersistence: 'onSetupFirstPersistence',
                    openMemories    : 'onSetupOpenMemories'
                },
                reference : 'plane-setup'
            })
        }
    }

    /**
     * @summary Activates the Accounts keeper-view from the route.
     */
    onAccountsRoute() {
        this.activateRoute('/accounts')
    }

    /**
     * @summary Opens the cockpit's Add Agent pane. The shell starts on this route after it connected itself at the
     * setup's end.
     */
    onAddAgentRoute() {
        this.activateRoute('/fleet');
        this.getReference('fleet-cockpit')?.getController().onAddAgentRequest()
    }

    /**
     * @summary The shell switcher's `attachplane` intent → the plane-setup card.
     */
    onAttachPlane() {
        this.showPlaneSetup({door: 'connect'})
    }

    /**
     * @summary The manage drawer's `closemanager` intent.
     */
    onCloseManager() {
        this.toggleInstanceManager(false)
    }

    /**
     * @summary Applies the stored theme, hydrates browser roster or mirrors shell binding, and mounts plane setup.
     */
    onComponentConstructed() {
        let me           = this,
            windowConfig = Neo.windowConfigs?.[me.windowId] || Neo.config,
            stored;

        if (windowConfig.themeStorageKey) {
            stored = windowConfig.storedTheme;

            if (stored && (!windowConfig.themes || windowConfig.themes.includes(stored))) {
                me.setTheme(me.component?.getTheme() || stored, false)
            } else if (windowConfig.prefersDarkTheme ?? Neo.config.prefersDarkTheme) {
                me.setTheme(me.component?.getTheme() || 'neo-theme-neo-dark', false)
            }
        } else {
            Neo.main.addon.LocalStorage.readLocalStorageItem({
                key     : 'agentosTheme',
                windowId: me.windowId
            }).then(({value}) => {
                if (me.isDestroyed) return;

                if (value) {
                    me.setTheme(value, false)
                } else if (Neo.config.prefersDarkTheme) {
                    me.setTheme('neo-theme-neo-dark', false)
                }
            })
        }

        if (holdsShellCustody(globalThis.AgentOS?.fleet?.registryBridge)) {
            me.syncShellBinding()
        } else {
            me.initInstanceRoster()
        }

        me.mountPlaneSetup()
    }

    /**
     * @summary Connects and switches to one profile via {@link AgentOS.util.FleetInstanceRoster#connectInstance}.
     * @param {Object} data `{profileId, bearerToken, source}`
     * @returns {Promise<void>}
     */
    onConnectInstance(data) {
        return FleetInstanceRoster.connectInstance(this, data)
    }

    /**
     * @summary Home's Connect door: opens the setup card on its `connect` door.
     */
    onConnectInstitution() {
        this.showPlaneSetup({door: 'connect'})
    }

    /**
     * @summary Admits one forge tenant over the live bridge via {@link AgentOS.util.FleetInstanceRoster#connectPlane}.
     * @param {Object} data `{tenantUrl, credential, source}`
     * @returns {Promise<void>}
     */
    onConnectPlane(data) {
        return FleetInstanceRoster.connectPlane(this, data)
    }

    /**
     * @summary Activates the Fleet keeper-view from the route.
     */
    onFleetRoute() {
        this.activateRoute('/fleet')
    }

    /**
     * @summary Moves to Fleet and opens the cockpit merge queue, scoped to this visit's abort signal.
     * @returns {Promise<Object>} The cockpit's `{opened}`
     */
    async onHomeMergeQueueOpen() {
        let me    = this,
            visit = me.visitSignal('/fleet');

        try {
            await Neo.Main.setRoute({value: '/fleet', windowId: me.windowId});

            return await me.getReference('fleet-cockpit').getController().openMergeQueue({signal: visit.signal})
        } finally {
            visit.release()
        }
    }

    /**
     * @summary Moves to Fleet and opens the Mailbox questions view (`open` or `expired`).
     * @param {Object}           [data]             Intent options.
     * @param {'open'|'expired'} [data.view='open'] Target Mailbox view.
     * @returns {Promise<Object>} The cockpit's `{opened}`
     */
    async onHomeQuestionsOpen({view = 'open'} = {}) {
        let me = this;

        await Neo.Main.setRoute({value: '/fleet', windowId: me.windowId});

        return me.getReference('fleet-cockpit').getController().openOperatorQuestions({view})
    }

    /**
     * @summary Activates the Home keeper-view from the route.
     */
    onHomeRoute() {
        this.activateRoute('/home')
    }

    /**
     * @summary The switcher's `manageinstances` intent → reveal the manage drawer.
     */
    onManageInstances() {
        this.toggleInstanceManager(true)
    }

    /**
     * @summary Writes operator presence through `setOperatorPresence` behind {@link #nightshiftWriteGeneration}
     * and the live bridge fence, reporting refusals onto `nightshift-button` without mutating provider state.
     * @param {Object}           data         Nightshift toggle payload.
     * @param {'present'|'away'} data.mode    Target operator presence mode.
     * @param {String}           [data.until] ISO time an `away` ends by itself.
     * @returns {Promise<Boolean>} Whether the plane took the change and its answer landed.
     */
    async onNightshiftChange({mode, until}) {
        let me         = this,
            bridge     = globalThis.AgentOS?.fleet?.registryBridge,
            generation = ++me.nightshiftWriteGeneration,
            refusal    = null,
            result     = null,
            button;

        if (typeof bridge?.setOperatorPresence !== 'function') {
            refusal = 'this Fleet does not offer it yet'
        } else {
            try {
                result = await bridge.setOperatorPresence(until ? {mode, until} : {mode})
            } catch (error) {
                refusal = nightshiftRefusal(error)
            }
        }

        if (me.isDestroyed || generation !== me.nightshiftWriteGeneration || bridge !== globalThis.AgentOS?.fleet?.registryBridge) {
            return false
        }

        if (!refusal && !result?.operatorPresence) {
            refusal = result?.status === 'not-wired' ? 'the Fleet has no plane writer for it' : 'the Fleet answered without the record'
        }

        if (refusal) {
            button = me.getReference('nightshift-button');

            button && (button.writeError = refusal);
            return false
        }

        me.component.stateProvider.setData({operatorPresence: FleetAdmission.operatorPresenceOf(result.operatorPresence)});
        me.getReference('fleet-cockpit')?.loadRoster();

        return true
    }

    /**
     * @summary Activates the Observatory keeper-view from the route.
     */
    onObservatoryRoute() {
        this.activateRoute('/observatory')
    }

    /**
     * @summary Moves to Fleet and drills the Memories pane into one Observatory session.
     * @param {Object}      data           Session-open payload.
     * @param {String}      data.sessionId Target session id.
     * @param {String|null} data.title     Optional session title.
     * @returns {Promise<Object>} The cockpit's `{opened, sessionId}`
     */
    async onObservatorySessionOpen({sessionId, title}) {
        let me = this;

        await Neo.Main.setRoute({value: '/fleet', windowId: me.windowId});

        return me.getReference('fleet-cockpit').getController().openMemoriesSession({sessionId, title})
    }

    /**
     * @summary Runs a reachability probe for one profile via {@link AgentOS.util.FleetInstanceRoster#probeInstance}.
     * @param {Object} data `{profileId, source}`
     * @returns {Promise<void>}
     */
    onProbeInstance(data) {
        return FleetInstanceRoster.probeInstance(this, data)
    }

    /**
     * @summary Retires one unbound profile via {@link AgentOS.util.FleetInstanceRoster#retireInstance}.
     * @param {Object} data `{profileId, source}`
     */
    onRetireInstance(data) {
        FleetInstanceRoster.retireInstance(this, data)
    }

    /**
     * @summary Creates or label-edits one profile via {@link AgentOS.util.FleetInstanceRoster#saveInstance}.
     * @param {Object} data `{endpoint, label, profileId, source}`
     */
    onSaveInstance(data) {
        FleetInstanceRoster.saveInstance(this, data)
    }

    /**
     * @summary Leaves the finished setup for the cockpit and opens its Add Agent pane. The chrome brings the card back.
     * @returns {Promise<void>}
     */
    async onSetupAddAgent() {
        let me   = this,
            card = me.getReference('plane-setup');

        card && (card.hidden = true);
        await Neo.Main.setRoute({value: '/fleet', windowId: me.windowId});
        me.getReference('fleet-cockpit')?.getController().onAddAgentRequest()
    }

    /**
     * @summary Reconnects the cockpit and hides the setup card after an in-place PAT attach.
     */
    onSetupConnected() {
        let card = this.getReference('plane-setup');

        this.component.stateProvider.setData({shellPlaneConfigured: true});
        this.getReference('fleet-cockpit')?.reconnectFleet();
        card && (card.hidden = true)
    }

    /**
     * @summary Hides a setup card whose first reading found the setup done. One that finished on screen stays until it is left.
     * @param {Object} data `{density, evaluation, finishedHere}`
     */
    onSetupFirstPersistence({finishedHere}) {
        let card = this.getReference('plane-setup');

        card && !finishedHere && (card.hidden = true)
    }

    /**
     * @summary Home's first-run door: the setup card on its Create door.
     */
    onSetupInstitution() {
        this.showPlaneSetup({door: 'create'})
    }

    /**
     * @summary The `done` row's action: the cockpit, where the first memory shows.
     */
    onSetupOpenMemories() {
        Neo.Main.setRoute({value: '/fleet', windowId: this.windowId})
    }

    /**
     * @summary The switcher's `switchinstance` intent → the deliberate custody path.
     * @param {Object} data `{profileId}`
     */
    onSwitchInstance({profileId}) {
        let record = this.component.stateProvider.getStore('fleetInstances').get(profileId);

        record && this.switchToProfile(record)
    }

    /**
     * @summary Toggles the harness theme across main and detached windows via `WindowManager.startReveal`.
     * @param {Object} [data] Click event; keyboard clicks (`detail: 0`) omit reveal coordinates to cross-fade.
     */
    async onSwitchTheme(data) {
        let me        = this,
            oldTheme  = me.component.getTheme(),
            newTheme  = oldTheme === 'neo-theme-neo-light' ? 'neo-theme-neo-dark' : 'neo-theme-neo-light',
            windowIds = me.getReference('fleet-cockpit')?.getDetachedWindowIds?.() ?? [],
            hasCoords = data?.detail !== 0 && Number.isFinite(data?.clientX) && Number.isFinite(data?.clientY),
            reveal    = {
                delay   : 100,
                windowId: me.windowId,
                windowIds,
                ...(hasCoords ? {x: data.clientX, y: data.clientY} : {})
            };

        try {
            await WindowManager.startReveal(reveal)
        } catch {
            // The reveal is decorative; a rejected transport call never blocks the theme switch.
        }

        me.isDestroyed || me.setTheme(newTheme)
    }

    /**
     * @summary Activates the System keeper-view from the route.
     */
    onSystemRoute() {
        this.activateRoute('/system')
    }

    /**
     * @summary Persists the roster Store's rows via {@link AgentOS.util.FleetInstanceRoster#persistRoster}.
     */
    persistInstanceRoster() {
        FleetInstanceRoster.persistRoster(this)
    }

    /**
     * @summary Re-titles detached cockpit vessel windows after an instance binding change.
     */
    pushTearOutTitles() {
        this.getReference('fleet-cockpit')?.pushVesselTitles()
    }

    /**
     * @summary The shell's plane-attach broker status, or `null` in a browser or on a failed read.
     * @returns {Promise<Object|null>} `{available, attached, configured, packaged, planeBase}`
     */
    readPlaneStatus() {
        return Promise.resolve(Neo.main?.addon?.ShellPlane?.planeStatus({windowId: this.windowId})).catch(() => null)
    }

    /**
     * @summary Re-renders the roster consumers via {@link AgentOS.util.FleetInstanceRoster#refreshViews}.
     * @param {AgentOS.view.fleet.instances.ManagerContainer} [manager] Active manage-drawer instance.
     */
    refreshInstanceViews(manager) {
        FleetInstanceRoster.refreshViews(this, manager)
    }

    /**
     * @summary Resolves an intent's `source` via {@link AgentOS.util.FleetInstanceRoster#resolveIntentSource}.
     * @param {String|Neo.component.Base} source Firer component id or instance.
     * @returns {Neo.component.Base|null}
     * @protected
     */
    resolveIntentSource(source) {
        return FleetInstanceRoster.resolveIntentSource(source)
    }

    /**
     * @summary Applies and persists the active harness theme.
     * @param {String}  theme                Theme class name.
     * @param {Boolean} [updateStorage=true] True to persist the selected theme in LocalStorage.
     */
    setTheme(theme, updateStorage=true) {
        let me      = this,
            btn     = me.getReference('theme-switch-button'),
            iconCls = theme === 'neo-theme-neo-dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';

        me.component.theme = theme;
        me.getReference('fleet-cockpit')?.syncVesselTheme(theme);

        if (btn) {
            btn.iconCls = iconCls
        }

        if (updateStorage) {
            Neo.main.addon.LocalStorage.updateLocalStorageItem({
                key     : 'agentosTheme',
                value   : theme,
                windowId: me.windowId
            })
        }
    }

    /**
     * @summary Reveals a mounted setup card (switching doors when requested) or mounts one on demand.
     * @param {Object} [options]      Show options.
     * @param {String} [options.door] Door to open; a mounted card keeps its door when omitted.
     * @returns {Promise<void>}
     */
    async showPlaneSetup({door = null} = {}) {
        let card = this.getReference('plane-setup');

        if (card) {
            door && (card.activeDoor = door);
            card.hidden = false
        } else {
            await this.mountPlaneSetup({door, force: true});
            card = this.getReference('plane-setup')
        }

        if (door === 'connect') {
            const field = card?.getReference?.('connect-door')?.getReference?.('plane-base-field');

            if (field) {
                // the door's DOM lands with the render; focus once it is there
                !Neo.config.unitTestMode && await card.promiseUpdate().catch(() => null);
                field.focus()
            }
        }
    }

    /**
     * @summary Rebinds the cockpit to one profile via {@link AgentOS.util.FleetInstanceRoster#switchToProfile}.
     * @param {Object} record A `fleetInstances` row.
     * @param {Object} [opts] `{bearerToken}` session-only fleet bearer.
     * @returns {Promise<Boolean>} Whether custody verified.
     */
    switchToProfile(record, opts) {
        return FleetInstanceRoster.switchToProfile(this, {
            bearerToken: opts?.bearerToken,
            record
        })
    }

    /**
     * @summary Mirrors the published bridge's `profileId` via {@link AgentOS.util.FleetInstanceRoster#syncBoundInstance}.
     */
    syncBoundInstance() {
        FleetInstanceRoster.syncBoundInstance(this)
    }

    /**
     * @summary Mirrors the shell's own binding for the switcher: custody at once, then the plane main attached.
     * @returns {Promise<void>}
     */
    async syncShellBinding() {
        let me              = this,
            {stateProvider} = me.component,
            status;

        stateProvider.setData({shellCustody: true});

        status = await me.readPlaneStatus();

        me.isDestroyed || stateProvider.setData({shellPlaneBase: status?.planeBase ?? null})
    }

    /**
     * @summary Mounts/unmounts the manage drawer overlay via {@link AgentOS.util.FleetInstanceRoster#toggleManager}.
     * @param {Boolean} open True to mount the overlay, false to remove it.
     */
    toggleInstanceManager(open) {
        FleetInstanceRoster.toggleManager(this, open)
    }

    /**
     * @summary Creates a visit `AbortSignal` that aborts when the shell leaves `route`.
     * @param {String} route Target route path.
     * @returns {{signal: AbortSignal, release: Function}} `release()` stops listening to the shell.
     */
    visitSignal(route) {
        let shell    = this.getReference('shell'),
            visit    = new AbortController(),
            index    = shell?.getTabBar()?.items?.find(button => button.route === route)?.index,
            onChange = ({value}) => value !== index && visit.abort();

        shell?.on('activeIndexChange', onChange);

        return {
            signal : visit.signal,
            release: () => shell?.un('activeIndexChange', onChange)
        }
    }

    /**
     * @summary Re-wires the authenticated app↔fleet bridge inside the App-Worker realm (idempotent;
     * bearer stays inside transport closures and never returns across this seam).
     * @param {Object} config `{url, bearerToken, profileId?}` loopback endpoint and process bearer.
     * @returns {Boolean} True once the authenticated bridge is published.
     */
    wireFleetBridge(config) {
        installFleetBridge({
            ...config,
            profileId: config.profileId ?? deriveFleetProfileId(config.url),
            selected : true
        });
        return true
    }
}

export default Neo.setupClass(ViewportController);
