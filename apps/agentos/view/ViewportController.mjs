import Controller                                      from '../../../node_modules/neo.mjs/src/controller/Component.mjs';
import FleetAdmission                                  from '../util/FleetAdmission.mjs';
import InstanceManager                                 from './fleet/instances/ManagerContainer.mjs';
import {nightshiftRefusal}                             from './NightshiftButton.mjs';
import SetupPanel                                      from './setup/Panel.mjs';
import WindowManager                                   from '../../../node_modules/neo.mjs/src/manager/Window.mjs';
import {createFleetProfile, deriveFleetProfileId}      from '../fleet/connectionProfiles.mjs';
import {
    establishFleetSessionCustody,
    holdsShellCustody,
    resolveFleetUrl
} from '../fleet/fleetSessionCustody.mjs';
import {installFleetBridge}                            from '../fleet/installFleetBridge.mjs';
import {
    INSTANCE_ROSTER_STORAGE_KEY,
    reviveInstanceRoster,
    serializeInstanceRoster
} from '../fleet/instanceRosterStorage.mjs';

/**
 * @class AgentOS.view.ViewportController
 * @extends Neo.controller.Component
 */
class ViewportController extends Controller {
    static config = {
        className: 'AgentOS.view.ViewportController',
        routes   : {
            '/accounts'   : 'onAccountsRoute',
            '/fleet'      : 'onFleetRoute',
            '/home'       : 'onHomeRoute',
            '/observatory': 'onObservatoryRoute',
            '/system'     : 'onSystemRoute'
        }
    }

    /**
     * Counts the Nightshift toggle's writes and the target switches: only the latest write's answer may
     * land, so a slower earlier answer, or one from a target the cockpit has left, changes nothing.
     * @member {Number} nightshiftWriteGeneration=0
     * @protected
     */
    nightshiftWriteGeneration = 0

    /**
     * @summary Applies the persisted harness theme before the viewport settles, hydrates the
     * configured-instances roster (or, in the packaged shell, mirrors the shell's own binding), and
     * asks the shell whether it still needs a plane.
     */
    onComponentConstructed() {
        let me           = this,
            windowConfig = Neo.windowConfigs?.[me.windowId] || Neo.config;

        // With `themeStorageKey` configured, Main already forwarded `storedTheme` synchronously before
        // first paint; fall back to LocalStorage only for non-booted or unit-test windows.
        if (windowConfig.themeStorageKey) {
            let stored = windowConfig.storedTheme;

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

        // the configured-instances roster is browser custody; the shell dials only what main holds
        if (holdsShellCustody(globalThis.AgentOS?.fleet?.registryBridge)) {
            me.syncShellBinding()
        } else {
            me.initInstanceRoster()
        }

        me.mountPlaneSetup()
    }

    /**
     * @summary The shell's plane-attach broker status, or `null` in a browser or on a failed read.
     * @returns {Promise<Object|null>} `{available, attached, configured, packaged, planeBase}`
     */
    readPlaneStatus() {
        return Promise.resolve(Neo.main?.addon?.ShellPlane?.planeStatus({windowId: this.windowId})).catch(() => null)
    }

    /**
     * @summary Mirrors the shell's own binding for the switcher: custody at once, then the plane main attached.
     * @returns {Promise<void>}
     */
    async syncShellBinding() {
        const {stateProvider} = this.component;

        stateProvider.setData({shellCustody: true});

        const status = await this.readPlaneStatus();

        this.isDestroyed || stateProvider.setData({shellPlaneBase: status?.planeBase ?? null})
    }

    /**
     * @summary The door a packaged shell opens first: a configured plane, or one already running on
     * this machine, means Connect; nothing of either means Create (the probe's `runningPlane` read).
     * @param {Object} status The shell's plane status
     * @returns {Promise<String>} `create` | `connect`
     */
    async choosePrimaryDoor(status) {
        if (status?.configured) return 'connect';

        const probe = await Promise.resolve(Neo.main?.addon?.ShellPlane?.setupProbe?.({windowId: this.windowId})).catch(() => null);

        return probe?.ok && probe.probe?.runningPlane ? 'connect' : 'create'
    }

    /**
     * @summary Publishes whether a packaged shell has a plane (`shellPlaneConfigured`, which Home
     * reads), then mounts the setup card above the shell when it has none, or on request
     * (`force`: another plane, or one that refused this shell). A browser build never creates the
     * card, so its field styles never reorder the cascade the other surfaces render against.
     * @param {Object}  [options]
     * @param {Boolean} [options.force=false] Mount for a configured shell too.
     * @param {String}  [options.door] The door to open; the shell's status decides when omitted.
     * @returns {Promise<void>}
     */
    async mountPlaneSetup({door = null, force = false} = {}) {
        const
            me       = this,
            status   = await me.readPlaneStatus(),
            packaged = Boolean(status?.available && status.packaged);

        if (me.isDestroyed) return;

        me.component.stateProvider.setData({shellPlaneConfigured: packaged ? Boolean(status.configured) : null});

        if (packaged && (force || !status.configured) && !me.getReference('plane-setup')) {
            const
                viewport   = me.component,
                activeDoor = door ?? await me.choosePrimaryDoor(status);

            if (me.isDestroyed || me.getReference('plane-setup')) return;

            viewport.insert(viewport.items.indexOf(me.getReference('shell')), {
                module    : SetupPanel,
                activeDoor,
                flex      : 'none',
                listeners : {
                    connected       : 'onSetupConnected',
                    firstPersistence: 'onSetupFirstPersistence',
                    openMemories    : 'onSetupOpenMemories'
                },
                reference : 'plane-setup'
            })
        }
    }

    /**
     * @summary Brings the setup card back on request (the banner's Connect, the shell switcher,
     * Home's doors), a dismissed card included; mounts it when this boot never created one, plane
     * or not.
     * @param {Object} [options]
     * @param {String} [options.door] The door to open; a mounted card keeps its door when omitted.
     * @returns {Promise<void>}
     */
    async showPlaneSetup({door = null} = {}) {
        const card = this.getReference('plane-setup');

        if (card) {
            door && (card.activeDoor = door);
            card.hidden = false
        } else {
            await this.mountPlaneSetup({door, force: true})
        }
    }

    /**
     * @summary A PAT the shell put to use without a relaunch: the cockpit re-drives every seam, a
     * standing credential cause is asked about again so the spine reads the new PAT at once, and the
     * setup card hides from the primary slot while staying reachable from the rail, the banner, and
     * Home's doors.
     */
    onSetupConnected() {
        const card = this.getReference('plane-setup');

        this.getReference('fleet-cockpit')?.reconnectFleet();
        card && (card.hidden = true)
    }

    /**
     * @summary First persistence: the quiet confirmation is on the card; the card retires from the
     * primary slot and stays reachable from the rail, the banner and Home's doors.
     * @param {Object} data `{density, evaluation}`
     */
    onSetupFirstPersistence(data) {
        const card = this.getReference('plane-setup');

        card && (card.hidden = true)
    }

    /**
     * @summary The `done` row's action: the cockpit, where the first memory shows.
     */
    onSetupOpenMemories() {
        Neo.Main.setRoute({value: '/fleet', windowId: this.windowId})
    }

    /**
     * @summary The shell switcher's `attachplane` intent → the plane-setup card.
     */
    onAttachPlane() {
        this.showPlaneSetup()
    }

    /**
     * @summary Home's first-run door: the setup card on its Create door.
     */
    onSetupInstitution() {
        this.showPlaneSetup({door: 'create'})
    }

    /**
     * @summary Home's second door, for the team member whose plane exists: the setup card on its
     * Connect door.
     */
    onConnectInstitution() {
        this.showPlaneSetup({door: 'connect'})
    }

    /**
     * @summary Hydrates the configured-instances Store from storage, seeds the boot profile, and
     * mirrors the bound-instance fact.
     *
     * The Store is the view BINDING; `connectionProfiles.mjs` stays the record authority — revive
     * re-runs the closed-schema guard per row and DROPS refused rows loudly (console, not crash:
     * one corrupted row must not brick the switcher). The boot endpoint (`resolveFleetUrl`) seeds
     * as a profile when absent, so the implicit single instance becomes the roster's first honest
     * row. Bound truth is mirrored FROM the published bridge, never stored.
     */
    async initInstanceRoster() {
        let me    = this,
            store = me.component.stateProvider.getStore('fleetInstances'),
            seeded, value;

        let readError = null;

        try {
            ({value} = await Neo.main.addon.LocalStorage.readLocalStorageItem({
                key     : INSTANCE_ROSTER_STORAGE_KEY,
                windowId: me.windowId
            }))
        } catch (error) {
            // Collapsing an unreadable store into `null` made it indistinguishable from an unset key.
            // That is the worse half of this defect: the roster is intact on disk and maximally
            // recoverable, and the operator is told nothing at all.
            readError = error?.message ?? String(error);
            value     = null
        }

        const {records, dropped, envelope} = reviveInstanceRoster(value);

        dropped.forEach(({reason}) => console.warn(`fleet instance roster: dropped a stored row — ${reason}`));

        // Damage is not absence, and the difference has to govern the WRITE as much as the warning.
        const damaged = Boolean(readError) || envelope === 'unparseable' || envelope === 'not-an-array';

        // An envelope failure yields an EMPTY `dropped`, so the per-row warning above cannot fire for
        // it. Without this the switcher seeds the boot profile, shows exactly one instance, and is
        // indistinguishable from a fresh install while every configured instance is gone from view.
        if (readError) {
            console.warn(`fleet instance roster: storage unreadable, showing none of your configured instances — ${readError}`)
        } else if (damaged) {
            console.warn(`fleet instance roster: stored value is ${envelope}, showing none of your configured instances — the value is still on disk under "${INSTANCE_ROSTER_STORAGE_KEY}" and recoverable`)
        }
        records.length > 0 && store.add(records.map(record => ({...record})));

        // seed the boot endpoint as the roster's first row — the previously-implicit ONE instance
        // becomes explicit, honest state (unlabeled: the endpoint IS the identity; labels are UX)
        const bootProfile = createFleetProfile({custodian: 'session-only', endpoint: resolveFleetUrl()});

        if (!store.get(bootProfile.profileId)) {
            store.add({...bootProfile});
            seeded = true
        }

        // The seed lives in MEMORY on a damaged read, never on disk. Seeding leaves the store holding
        // exactly the boot profile, so `seeded` is true on damage too — and persisting there would
        // overwrite `agentosFleetInstances.v1` milliseconds after telling the operator the value is
        // "still on disk and recoverable". A warning whose own function destroys its subject is worse
        // than the silence it replaced: it is silence with a receipt. Row-level `dropped` still
        // persists, because there the envelope parsed and re-writing the survivors IS the salvage.
        (!damaged && (seeded || dropped.length > 0)) && me.persistInstanceRoster();
        me.syncBoundInstance()
    }

    /**
     * @summary Mirrors the published bridge's `profileId` — the bound-instance SSOT — into
     * provider data for the chrome to bind. A read-and-project, never a second store.
     */
    syncBoundInstance() {
        this.component.stateProvider.setData({
            boundProfileId: globalThis.AgentOS?.fleet?.registryBridge?.profileId ?? null
        })
    }

    /**
     * @summary Persists the roster Store's rows through the storage policy module. The projection
     * is explicit and omits empty optionals, so every stored row re-passes the closed-schema guard.
     */
    persistInstanceRoster() {
        let me    = this,
            store = me.component.stateProvider.getStore('fleetInstances'),
            rows  = store.items.map(record => ({
                canonicalEndpoint: record.canonicalEndpoint,
                contractVersion  : record.contractVersion,
                custodian        : record.custodian,
                generation       : record.generation,
                profileId        : record.profileId,
                ...(record.label        ? {label: record.label}               : {}),
                ...(record.bearerEnvVar ? {bearerEnvVar: record.bearerEnvVar} : {})
            }));

        Neo.main.addon.LocalStorage.updateLocalStorageItem({
            key     : INSTANCE_ROSTER_STORAGE_KEY,
            value   : serializeInstanceRoster(rows),
            windowId: me.windowId
        })
    }

    /**
     * @summary The switcher's `switchinstance` intent → the deliberate custody path.
     * @param {Object} data `{profileId}`
     */
    onSwitchInstance({profileId}) {
        let me     = this,
            record = me.component.stateProvider.getStore('fleetInstances').get(profileId);

        record && me.switchToProfile(record)
    }

    /**
     * @summary Rebinds the cockpit to one profile through the C1 custody path — the switch arc:
     * deliberate establish (bearer-less publishes the chosen instance FAIL-CLOSED — honest state,
     * never the old instance impersonating the choice), bound-fact re-mirror, tear-out title push
     * (scope is a per-window fact), and the cockpit's own full re-drive behind its generation
     * fences (a late answer from the old bridge never lands) and its target binding (rows the old
     * bridge answered are retired before the new one is read). An endpoint the bridge refuses (remote,
     * malformed) is a verdict, not a crash: custody is established BEFORE any state is written, so
     * a refusal binds nothing, changes nothing and answers `false`.
     * @param {Object} record            A `fleetInstances` row.
     * @param {Object} [opts]
     * @param {String} [opts.bearerToken=null] Session-only fleet bearer — used once, never stored.
     * @returns {Promise<Boolean>} whether custody VERIFIED (authenticated whoami + ingress retire).
     */
    async switchToProfile(record, {bearerToken = null} = {}) {
        let me       = this,
            provider = me.component.stateProvider,
            verified;

        try {
            ({verified} = establishFleetSessionCustody({
                deliberate: true,
                fleetUrl  : record.canonicalEndpoint,
                redeemed  : bearerToken ? {bearerToken} : null
            }))
        } catch (error) {
            return false
        }

        // the presence, the toggle's last refusal and any write in flight belong to the plane left behind
        provider.setData({instanceState: 'starting', operatorPresence: FleetAdmission.operatorPresenceOf(null)});
        me.nightshiftWriteGeneration++;
        me.getReference('nightshift-button')?.set({writeError: null});

        me.syncBoundInstance();
        me.pushTearOutTitles();

        const cockpit = me.getReference('fleet-cockpit');

        cockpit?.reconnectFleet();

        const ok = await verified;

        // the banner mirror owns the ONGOING state word; this only settles the transition verdict
        ok || provider.setData({instanceState: 'off'});

        return ok
    }

    /**
     * @summary Re-titles every torn-out window after a switch — the §7 gate decision (scope is a
     * per-window fact). Composition AND the sweep live with the cockpit (one title authority,
     * over the Group's own record of vessel windows). Runs AFTER `syncBoundInstance`, so the
     * titles speak the NEW binding.
     */
    pushTearOutTitles() {
        this.getReference('fleet-cockpit')?.pushVesselTitles()
    }

    /**
     * @summary The switcher's `manageinstances` intent → reveal the manage drawer.
     */
    onManageInstances() {
        this.toggleInstanceManager(true)
    }

    /**
     * @summary The manage drawer's `closemanager` intent.
     */
    onCloseManager() {
        this.toggleInstanceManager(false)
    }

    /**
     * @summary Mounts/unmounts the manage drawer as a viewport overlay (reveal/dismiss class —
     * dismissed chrome leaves the tree, per the §06 motion ladder).
     * @param {Boolean} open
     */
    toggleInstanceManager(open) {
        let me       = this,
            viewport = me.component,
            existing = me.getReference('instance-manager');

        if (open && !existing) {
            viewport.add({
                module   : InstanceManager,
                reference: 'instance-manager',
                bind     : {
                    boundProfileId: data => data.boundProfileId,
                    instanceStore : 'stores.fleetInstances'
                },
                listeners: {
                    closemanager   : 'onCloseManager',
                    connectinstance: 'onConnectInstance',
                    connectplane   : 'onConnectPlane',
                    probeinstance  : 'onProbeInstance',
                    retireinstance : 'onRetireInstance',
                    saveinstance   : 'onSaveInstance'
                }
            })
        } else if (!open && existing) {
            viewport.remove(existing, true)
        }
    }

    /**
     * @summary The manager instance behind an intent's `source`. The engine's `fire` stamps the
     * firer's ID onto every object-format event, so a handler that writes a notice or clears the
     * editor resolves the instance first; an instance handed in directly (a test, a direct call)
     * passes through.
     * @param {String|Neo.component.Base} source
     * @returns {Neo.component.Base|null}
     * @protected
     */
    resolveIntentSource(source) {
        return Neo.isString(source) ? Neo.getComponent(source) : source
    }

    /**
     * @summary Create or label-edit one instance over the C1 module — the ONLY write authority.
     * Refusals surface the module's own message verbatim (its vocabulary is the contract).
     * @param {Object} data `{endpoint, label, profileId, source}`
     */
    onSaveInstance({endpoint, label, profileId, source}) {
        let me    = this,
            store = me.component.stateProvider.getStore('fleetInstances'),
            record;

        source = me.resolveIntentSource(source);

        if (profileId) {
            // label edit — the endpoint IS the identity and never mutates on an existing row
            record = store.get(profileId);

            if (record) {
                record.label = label || null;
                me.persistInstanceRoster();
                source.notice = {tone: 'ok', text: 'label saved'};
                me.refreshInstanceViews(source)
            }
            return
        }

        try {
            record = createFleetProfile({custodian: 'session-only', endpoint, ...(label ? {label} : {})})
        } catch (error) {
            source.notice = {tone: 'refused', text: error.message};
            return
        }

        if (store.get(record.profileId)) {
            source.notice = {tone: 'refused', text: 'already configured — the endpoint IS the identity'};
            return
        }

        store.add({...record});
        me.persistInstanceRoster();
        source.onClearClick();
        source.notice = {tone: 'ok', text: `added — ${record.profileId}`};
        me.refreshInstanceViews(source)
    }

    /**
     * @summary Retire one instance row. The BOUND instance refuses — switch away first; an operator
     * must never saw off the branch the cockpit sits on without choosing where to land.
     * @param {Object} data `{profileId, source}`
     */
    onRetireInstance({profileId, source}) {
        let me       = this,
            provider = me.component.stateProvider,
            store    = provider.getStore('fleetInstances'),
            record   = store.get(profileId);

        source = me.resolveIntentSource(source);

        if (!record) return;

        if (profileId === provider.getData('boundProfileId')) {
            source.notice = {tone: 'refused', text: 'the bound instance cannot retire — switch away first'};
            return
        }

        store.remove(record);
        source.selectedProfileId === profileId && (source.selectedProfileId = null);
        me.persistInstanceRoster();
        source.notice = {tone: 'ok', text: 'retired'};
        me.refreshInstanceViews(source)
    }

    /**
     * @summary Reachability probe for one instance endpoint — transport-level, credential-free.
     * ANY HTTP answer is "reachable" (401 named as auth-gated); only a network refusal is
     * "unreachable", and the wording owns the CORS ambiguity instead of hiding it.
     * @param {Object} data `{profileId, source}`
     */
    async onProbeInstance({profileId, source}) {
        let record = this.component.stateProvider.getStore('fleetInstances').get(profileId);

        source = this.resolveIntentSource(source);

        if (!record) return;

        try {
            const response = await fetch(record.canonicalEndpoint);

            source.notice = {
                tone: 'ok',
                text: `reachable — HTTP ${response.status}${response.status === 401 ? ' (authentication required)' : ''}`
            }
        } catch {
            source.notice = {tone: 'refused', text: 'unreachable from this origin (network or CORS refused)'}
        }
    }

    /**
     * @summary Connect + switch: the bearer goes STRAIGHT into the deliberate custody establish —
     * entry to transport closure in one action, nothing stored, outcome from the verify verdict.
     * @param {Object} data `{profileId, bearerToken, source}`
     */
    async onConnectInstance({profileId, bearerToken, source}) {
        let me     = this,
            record = me.component.stateProvider.getStore('fleetInstances').get(profileId);

        source = me.resolveIntentSource(source);

        if (!record) return;

        if (!bearerToken) {
            source.notice = {tone: 'refused', text: 'a fleet process bearer is required to connect'};
            return
        }

        const verified = await me.switchToProfile(record, {bearerToken});

        source.notice = verified
            ? {tone: 'ok', text: 'connected — custody verified, ingress retired'}
            : {tone: 'refused', text: 'bearer refused or endpoint unreachable — the fail-closed bridge is published'}
    }

    /**
     * @summary Plane admission: the forge PAT rides the authenticated wire INBOUND
     * once through `connectTenant`; the outcome is the service's PUBLIC projection (closed
     * vocabulary, never the credential). Success re-drives the cockpit, whose identity re-read is
     * what clears the operator-seat conflation marker — the journey's visible proof.
     * @param {Object} data `{tenantUrl, credential, source}`
     */
    async onConnectPlane({tenantUrl, credential, source}) {
        let me     = this,
            bridge = globalThis.AgentOS?.fleet?.registryBridge;

        source = me.resolveIntentSource(source);

        if (!bridge) {
            source.notice = {tone: 'refused', text: 'no live instance bridge — connect the instance first'};
            return
        }

        const result = await bridge.connectTenant({credential, tenantUrl})
            .catch(error => ({status: 'rejected', reason: error.message}));

        if (result?.status === 'connected') {
            source.notice = {tone: 'ok', text: `tenant connected — ${result.id}`};
            me.getReference('fleet-cockpit')?.reconnectFleet()
        } else {
            source.notice = {tone: 'refused', text: result?.reason ?? 'tenant connection rejected'}
        }
    }

    /**
     * @summary The Nightshift toggle's intent → the fleet's `setOperatorPresence` verb, which writes the
     * plane's record and tells the peers once. The toggle shows the record the verb answers at once; the
     * roster read that follows is the read owner's generation fence, so an answer read before the click
     * cannot land after it. A Fleet or plane that cannot take the change leaves the record as it was, and
     * the toggle names why. An answer that a later click, or a switch to another target, has overtaken
     * lands nowhere ({@link #nightshiftWriteGeneration}, and the bridge it was sent through).
     * @param {Object} data
     * @param {'present'|'away'} data.mode
     * @param {String} [data.until] ISO time an `away` ends by itself.
     * @returns {Promise<Boolean>} Whether the plane took the change and its answer landed.
     */
    async onNightshiftChange({mode, until}) {
        const
            me         = this,
            bridge     = globalThis.AgentOS?.fleet?.registryBridge,
            generation = ++me.nightshiftWriteGeneration;

        let refusal = null, result = null;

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
            const button = me.getReference('nightshift-button');

            button && (button.writeError = refusal);
            return false
        }

        me.component.stateProvider.setData({operatorPresence: FleetAdmission.operatorPresenceOf(result.operatorPresence)});
        me.getReference('fleet-cockpit')?.loadRoster();

        return true
    }

    /**
     * @summary Explicit post-mutation re-render of the two roster consumers — v1 keeps the render
     * trigger visible instead of hiding it behind store-mutation plumbing.
     * @param {AgentOS.view.fleet.instances.ManagerContainer} [manager]
     */
    refreshInstanceViews(manager) {
        manager?.updateInstanceList();
        this.getReference('instance-switcher')?.updateSwitcher()
    }

    /**
     * @summary The ONE product-shaped Fleet-bridge injector — (re)wires the authenticated
     * app↔fleet transport in the App-Worker realm, where the bridge actually lives.
     *
     * Why this exists: the process bearer is an in-memory hand-off and the bearer slot the boot
     * path reads lives in the App Worker's global — a realm no page-side init script can reach.
     * So the Option-B delivery story is boot-fail-closed, then inject THROUGH the worker: the
     * Neural Link (dev browser), the Electron main process (product), and the e2e fixture (tests)
     * all call exactly this method, and `installFleetBridge` being idempotent makes the re-wire
     * safe at any time. The bearer arrives as an argument and is handed straight through — never
     * stored on the controller, never logged, never readable back off this surface.
     *
     * @param {Object} config `{url, bearerToken}` — the loopback fleet endpoint + process bearer;
     *     `installFleetBridge` enforces the URL policy and refuses credential-shaped query params.
     * @returns {Boolean} true once the authenticated bridge is (re)published — the bridge object
     *     itself deliberately does not cross this seam (Neural Link callers get a serializable ack,
     *     not a live handle carrying the credentialed `send`).
     */
    wireFleetBridge(config) {
        // The injector IS the selection act: Neural Link, tests, and dev tooling wiring a bridge
        // here means "this source was deliberately chosen" — its empty registry renders the true
        // zero state. The packaged/default boot installs elsewhere and stays unanswered until read.
        // The bridge carries the canonical profile identity of its endpoint (the custody switch's
        // own contract), so the cockpit's target binding can tell one injected endpoint from the
        // next; a caller that already holds the identity passes it through.
        installFleetBridge({
            ...config,
            profileId: config.profileId ?? deriveFleetProfileId(config.url),
            selected : true
        });
        return true
    }

    /**
     * @summary Activates the shell keeper-view whose header button owns the route.
     * @param {String} route
     */
    activateRoute(route) {
        let shell = this.getReference('shell'),
            tab   = shell?.getTabBar()?.items?.find(button => button.route === route);

        if (tab) {
            shell.activeIndex = tab.index
        }
    }

    /**
     * @summary Activates the Accounts keeper-view from the route.
     */
    onAccountsRoute() {
        this.activateRoute('/accounts')
    }

    /**
     * @summary Activates the Fleet keeper-view from the route.
     */
    onFleetRoute() {
        this.activateRoute('/fleet')
    }

    /**
     * @summary Home's merge count opens the merge queue: the route moves to the Fleet cockpit, whose head
     * opens its list of the pull requests awaiting the operator's merge. The open is scoped to this visit,
     * so leaving Fleet before the list could open ends the request.
     * @returns {Promise<Object>} The cockpit's `{opened}`
     */
    async onHomeMergeQueueOpen() {
        const
            me    = this,
            visit = me.visitSignal('/fleet');

        try {
            await Neo.Main.setRoute({value: '/fleet', windowId: me.windowId});

            return await me.getReference('fleet-cockpit').getController().openMergeQueue({signal: visit.signal})
        } finally {
            visit.release()
        }
    }

    /**
     * @summary A signal for one visit of `route`: it aborts once the shell activates another keeper-view, so
     * work started for the visit cannot land on a later one. Arriving at `route` keeps it live.
     * @param {String} route
     * @returns {{signal: AbortSignal, release: Function}} `release()` stops listening to the shell
     */
    visitSignal(route) {
        const
            shell    = this.getReference('shell'),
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
     * @summary Home's question count opens the questions, its expired count the expired asks: the route moves
     * to the Fleet cockpit, whose Mailbox shows that view.
     * @param {Object} [data]
     * @param {'open'|'expired'} [data.view='open']
     * @returns {Promise<Object>} The cockpit's `{opened}`
     */
    async onHomeQuestionsOpen({view = 'open'} = {}) {
        const me = this;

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
     * @summary Activates the Observatory keeper-view from the route.
     */
    onObservatoryRoute() {
        this.activateRoute('/observatory')
    }

    /**
     * @summary The Observatory opened a session's evidence: the route moves to the Fleet cockpit, whose
     * Memories pane drills into the session.
     * @param {Object}      data
     * @param {String}      data.sessionId
     * @param {String|null} data.title
     * @returns {Promise<Object>} The cockpit's `{opened, sessionId}`
     */
    async onObservatorySessionOpen({sessionId, title}) {
        const me = this;

        await Neo.Main.setRoute({value: '/fleet', windowId: me.windowId});

        return me.getReference('fleet-cockpit').getController().openMemoriesSession({sessionId, title})
    }

    /**
     * @summary Activates the System keeper-view from the route.
     */
    onSystemRoute() {
        this.activateRoute('/system')
    }

    /**
     * @summary Toggles the harness between the Neo dark and light themes, from the one on screen: with no
     * theme stored and no dark preference the boot sets none, and the viewport shows the app's first
     * configured theme, which `getTheme()` answers where the `theme` config is still unset.
     * @param {Object} [data] Click event; keyboard clicks (`detail: 0`) omit reveal coordinates so the
     * transition cross-fades instead of wiping from `0, 0`.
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

        // Native keyboard activation dispatches click with detail 0 and (0, 0); omitting reveal coordinates
        // lets WindowManager.startReveal cross-fade while genuine pointer clicks keep their viewport origin.
        try {
            await WindowManager.startReveal(reveal)
        } catch {
            // The reveal is decorative; a rejected transport call never blocks the theme switch.
        }

        me.isDestroyed || me.setTheme(newTheme)
    }

    /**
     * @summary Applies and persists the active harness theme.
     * @param {String} theme
     * @param {Boolean} [updateStorage=true]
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
}

export default Neo.setupClass(ViewportController);
