import Base                   from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import FleetAdmission         from './FleetAdmission.mjs';
import InstanceManager        from '../view/fleet/instances/ManagerContainer.mjs';
import {createFleetProfile}   from '../fleet/connectionProfiles.mjs';
import {
    establishFleetSessionCustody,
    resolveFleetUrl
} from '../fleet/fleetSessionCustody.mjs';
import {
    INSTANCE_ROSTER_STORAGE_KEY,
    reviveInstanceRoster,
    serializeInstanceRoster
} from '../fleet/instanceRosterStorage.mjs';

/**
 * @summary Browser-custody Fleet instance-roster controller helper: storage hydration/salvage,
 * closed-schema persistence, profile CRUD/probe/connect/retire/tenant-admission intents, deliberate
 * custody switching, and manage-drawer overlay lifecycle.
 *
 * Extracted from {@link AgentOS.view.ViewportController} along the browser-custody instance-roster
 * responsibility seam. Every method operates over the owning controller while honoring controller
 * override seams (`persistInstanceRoster`, `pushTearOutTitles`, `refreshInstanceViews`,
 * `resolveIntentSource`, `switchToProfile`, `syncBoundInstance`) so subclasses, `Neo.overwrites`,
 * and unit-test stand-ins keep full compatibility.
 *
 * @class AgentOS.util.FleetInstanceRoster
 * @extends Neo.core.Base
 * @singleton
 */
class FleetInstanceRoster extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.FleetInstanceRoster'
         * @protected
         */
        className: 'AgentOS.util.FleetInstanceRoster',
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

    /**
     * @summary Connect + switch: the bearer goes STRAIGHT into the deliberate custody establish —
     * entry to transport closure in one action, nothing stored, outcome from the verify verdict.
     * @param {AgentOS.view.ViewportController} controller           The owning viewport controller.
     * @param {Object}                          data                 The connect intent payload.
     * @param {String|null}                     [data.bearerToken]   Session-only fleet process bearer.
     * @param {String}                          data.profileId       Target profile id in `fleetInstances`.
     * @param {String|Neo.component.Base}       data.source          Firer component id or instance.
     * @returns {Promise<void>}
     */
    async connectInstance(controller, {bearerToken, profileId, source}) {
        let me     = this,
            record = controller.component.stateProvider.getStore('fleetInstances').get(profileId),
            verified;

        source = controller.resolveIntentSource
            ? controller.resolveIntentSource(source)
            : me.resolveIntentSource(source);

        if (!record) return;

        if (!bearerToken) {
            source && (source.notice = {tone: 'refused', text: 'a fleet process bearer is required to connect'});
            return
        }

        verified = await (controller.switchToProfile
            ? controller.switchToProfile(record, {bearerToken})
            : me.switchToProfile(controller, {bearerToken, record}));

        source && (source.notice = verified
            ? {tone: 'ok', text: 'connected — custody verified, ingress retired'}
            : {tone: 'refused', text: 'bearer refused or endpoint unreachable — the fail-closed bridge is published'})
    }

    /**
     * @summary Plane admission: the forge PAT rides the authenticated wire INBOUND
     * once through `connectTenant`; the outcome is the service's PUBLIC projection (closed
     * vocabulary, never the credential). Success re-drives the cockpit, whose identity re-read is
     * what clears the operator-seat conflation marker — the journey's visible proof.
     * @param {AgentOS.view.ViewportController} controller       The owning viewport controller.
     * @param {Object}                          data             The plane-admission payload.
     * @param {String}                          data.credential  Transient forge credential.
     * @param {String|Neo.component.Base}       data.source      Firer component id or instance.
     * @param {String}                          data.tenantUrl   Target tenant URL.
     * @returns {Promise<void>}
     */
    async connectPlane(controller, {credential, source, tenantUrl}) {
        let bridge = globalThis.AgentOS?.fleet?.registryBridge,
            result;

        source = controller.resolveIntentSource
            ? controller.resolveIntentSource(source)
            : this.resolveIntentSource(source);

        if (!bridge) {
            source && (source.notice = {tone: 'refused', text: 'no live instance bridge — connect the instance first'});
            return
        }

        result = await bridge.connectTenant({credential, tenantUrl})
            .catch(error => ({status: 'rejected', reason: error.message}));

        if (result?.status === 'connected') {
            source && (source.notice = {tone: 'ok', text: `tenant connected — ${result.id}`});
            controller.getReference?.('fleet-cockpit')?.reconnectFleet()
        } else {
            source && (source.notice = {tone: 'refused', text: result?.reason ?? 'tenant connection rejected'})
        }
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
     * @param {AgentOS.view.ViewportController} controller The owning viewport controller.
     * @returns {Promise<void>}
     */
    async initRoster(controller) {
        let me        = this,
            store     = controller.component.stateProvider.getStore('fleetInstances'),
            readError = null,
            bootProfile, damaged, dropped, envelope, records, seeded, value;

        try {
            ({value} = await Neo.main.addon.LocalStorage.readLocalStorageItem({
                key     : INSTANCE_ROSTER_STORAGE_KEY,
                windowId: controller.windowId
            }))
        } catch (error) {
            readError = error?.message ?? String(error);
            value     = null
        }

        if (controller.isDestroyed) return;

        ({records, dropped, envelope} = reviveInstanceRoster(value));

        dropped.forEach(({reason}) => console.warn(`fleet instance roster: dropped a stored row — ${reason}`));

        // Damage is distinct from absence and governs both warning and write suppression.
        damaged = Boolean(readError) || envelope === 'unparseable' || envelope === 'not-an-array';

        if (readError) {
            console.warn(`fleet instance roster: storage unreadable, showing none of your configured instances — ${readError}`)
        } else if (damaged) {
            console.warn(`fleet instance roster: stored value is ${envelope}, showing none of your configured instances — the value is still on disk under "${INSTANCE_ROSTER_STORAGE_KEY}" and recoverable`)
        }

        records.length > 0 && store.add(records.map(record => ({...record})));

        bootProfile = createFleetProfile({custodian: 'session-only', endpoint: resolveFleetUrl()});

        if (!store.get(bootProfile.profileId)) {
            store.add({...bootProfile});
            seeded = true
        }

        // Preserve damaged storage on disk for recovery; row-level drops still salvage survivors.
        if (!damaged && (seeded || dropped.length > 0)) {
            controller.persistInstanceRoster
                ? controller.persistInstanceRoster()
                : me.persistRoster(controller)
        }

        controller.syncBoundInstance
            ? controller.syncBoundInstance()
            : me.syncBoundInstance(controller)
    }

    /**
     * @summary Persists the roster Store's rows through the storage policy module. The projection
     * is explicit and omits empty optionals, so every stored row re-passes the closed-schema guard.
     * @param {AgentOS.view.ViewportController} controller The owning viewport controller.
     */
    persistRoster(controller) {
        let store = controller.component.stateProvider.getStore('fleetInstances'),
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
            windowId: controller.windowId
        })
    }

    /**
     * @summary Reachability probe for one instance endpoint — transport-level, credential-free.
     * ANY HTTP answer is "reachable" (401 named as auth-gated); only a network refusal is
     * "unreachable", and the wording owns the CORS ambiguity instead of hiding it.
     * @param {AgentOS.view.ViewportController} controller     The owning viewport controller.
     * @param {Object}                          data           The probe intent payload.
     * @param {String}                          data.profileId Target profile id in `fleetInstances`.
     * @param {String|Neo.component.Base}       data.source    Firer component id or instance.
     * @returns {Promise<void>}
     */
    async probeInstance(controller, {profileId, source}) {
        let record = controller.component.stateProvider.getStore('fleetInstances').get(profileId),
            response;

        source = controller.resolveIntentSource
            ? controller.resolveIntentSource(source)
            : this.resolveIntentSource(source);

        if (!record) return;

        try {
            response = await fetch(record.canonicalEndpoint);

            source && (source.notice = {
                tone: 'ok',
                text: `reachable — HTTP ${response.status}${response.status === 401 ? ' (authentication required)' : ''}`
            })
        } catch {
            source && (source.notice = {tone: 'refused', text: 'unreachable from this origin (network or CORS refused)'})
        }
    }

    /**
     * @summary Explicit post-mutation re-render of the two roster consumers — v1 keeps the render
     * trigger visible instead of hiding it behind store-mutation plumbing.
     * @param {AgentOS.view.ViewportController}               controller The owning viewport controller.
     * @param {AgentOS.view.fleet.instances.ManagerContainer} [manager]  Active manage-drawer instance.
     */
    refreshViews(controller, manager) {
        manager?.updateInstanceList?.();
        controller.getReference?.('instance-switcher')?.updateSwitcher()
    }

    /**
     * @summary The manager instance behind an intent's `source`. The engine's `fire` stamps the
     * firer's ID onto every object-format event, so a handler that writes a notice or clears the
     * editor resolves the instance first; an instance handed in directly (a test, a direct call)
     * passes through.
     * @param {String|Neo.component.Base} source Firer component id or instance.
     * @returns {Neo.component.Base|null}
     */
    resolveIntentSource(source) {
        return Neo.isString(source) ? Neo.getComponent(source) : source
    }

    /**
     * @summary Retire one instance row. The BOUND instance refuses — switch away first; an operator
     * must never saw off the branch the cockpit sits on without choosing where to land.
     * @param {AgentOS.view.ViewportController} controller     The owning viewport controller.
     * @param {Object}                          data           The retire intent payload.
     * @param {String}                          data.profileId Target profile id in `fleetInstances`.
     * @param {String|Neo.component.Base}       data.source    Firer component id or instance.
     */
    retireInstance(controller, {profileId, source}) {
        let me       = this,
            provider = controller.component.stateProvider,
            store    = provider.getStore('fleetInstances'),
            record   = store.get(profileId);

        source = controller.resolveIntentSource
            ? controller.resolveIntentSource(source)
            : me.resolveIntentSource(source);

        if (!record) return;

        if (profileId === provider.getData('boundProfileId')) {
            source && (source.notice = {tone: 'refused', text: 'the bound instance cannot retire — switch away first'});
            return
        }

        store.remove(record);
        source && source.selectedProfileId === profileId && (source.selectedProfileId = null);
        controller.persistInstanceRoster
            ? controller.persistInstanceRoster()
            : me.persistRoster(controller);
        source && (source.notice = {tone: 'ok', text: 'retired'});
        controller.refreshInstanceViews
            ? controller.refreshInstanceViews(source)
            : me.refreshViews(controller, source)
    }

    /**
     * @summary Create or label-edit one instance over the C1 module — the ONLY write authority.
     * Refusals surface the module's own message verbatim (its vocabulary is the contract).
     * @param {AgentOS.view.ViewportController} controller       The owning viewport controller.
     * @param {Object}                          data             The save intent payload.
     * @param {String}                          [data.endpoint]  Raw endpoint when creating a profile.
     * @param {String|null}                     [data.label]     Optional mutable display label.
     * @param {String|null}                     [data.profileId] Existing profile id when editing a label.
     * @param {String|Neo.component.Base}       data.source      Firer component id or instance.
     */
    saveInstance(controller, {endpoint, label, profileId, source}) {
        let me    = this,
            store = controller.component.stateProvider.getStore('fleetInstances'),
            record;

        source = controller.resolveIntentSource
            ? controller.resolveIntentSource(source)
            : me.resolveIntentSource(source);

        if (profileId) {
            // Label edit: the endpoint is the identity and never mutates on an existing row.
            record = store.get(profileId);

            if (record) {
                record.label = label || null;
                controller.persistInstanceRoster
                    ? controller.persistInstanceRoster()
                    : me.persistRoster(controller);
                source && (source.notice = {tone: 'ok', text: 'label saved'});
                controller.refreshInstanceViews
                    ? controller.refreshInstanceViews(source)
                    : me.refreshViews(controller, source)
            }
            return
        }

        try {
            record = createFleetProfile({custodian: 'session-only', endpoint, ...(label ? {label} : {})})
        } catch (error) {
            source && (source.notice = {tone: 'refused', text: error.message});
            return
        }

        if (store.get(record.profileId)) {
            source && (source.notice = {tone: 'refused', text: 'already configured — the endpoint IS the identity'});
            return
        }

        store.add({...record});
        controller.persistInstanceRoster
            ? controller.persistInstanceRoster()
            : me.persistRoster(controller);
        source?.onClearClick?.();
        source && (source.notice = {tone: 'ok', text: `added — ${record.profileId}`});
        controller.refreshInstanceViews
            ? controller.refreshInstanceViews(source)
            : me.refreshViews(controller, source)
    }

    /**
     * @summary Rebinds the cockpit to one profile through the C1 custody path — the switch arc:
     * deliberate establish (bearer-less publishes the chosen instance FAIL-CLOSED — honest state,
     * never the old instance impersonating the choice), bound-fact re-mirror, tear-out title push
     * (scope is a per-window fact), and the cockpit's own full re-drive behind its generation
     * fences and target binding. An endpoint the bridge refuses (remote, malformed) is a verdict,
     * not a crash: custody is established BEFORE any state is written, so a refusal binds nothing,
     * changes nothing and answers `false`.
     * @param {AgentOS.view.ViewportController} controller              The owning viewport controller.
     * @param {Object}                          [data={}]               Switch payload.
     * @param {String|null}                     [data.bearerToken=null] Session-only fleet bearer — used once, never stored.
     * @param {Object}                          data.record             A `fleetInstances` row.
     * @returns {Promise<Boolean>} Whether custody VERIFIED (authenticated whoami + ingress retire).
     */
    async switchToProfile(controller, {bearerToken = null, record} = {}) {
        let me       = this,
            provider = controller.component.stateProvider,
            cockpit, ok, verified;

        try {
            ({verified} = establishFleetSessionCustody({
                deliberate: true,
                fleetUrl  : record.canonicalEndpoint,
                redeemed  : bearerToken ? {bearerToken} : null
            }))
        } catch (error) {
            return false
        }

        // Presence, last toggle refusal, and in-flight writes belong to the plane left behind.
        provider.setData({instanceState: 'starting', operatorPresence: FleetAdmission.operatorPresenceOf(null)});
        controller.nightshiftWriteGeneration = (controller.nightshiftWriteGeneration ?? 0) + 1;
        controller.getReference?.('nightshift-button')?.set({writeError: null});

        controller.syncBoundInstance
            ? controller.syncBoundInstance()
            : me.syncBoundInstance(controller);
        controller.pushTearOutTitles
            ? controller.pushTearOutTitles()
            : controller.getReference?.('fleet-cockpit')?.pushVesselTitles();

        cockpit = controller.getReference?.('fleet-cockpit');
        cockpit?.reconnectFleet();

        ok = await verified;

        // The banner mirror owns the ongoing state word; this only settles the transition verdict.
        ok || provider.setData({instanceState: 'off'});

        return ok
    }

    /**
     * @summary Mirrors the published bridge's `profileId` — the bound-instance SSOT — into
     * provider data for the chrome to bind. A read-and-project, never a second store.
     * @param {AgentOS.view.ViewportController} controller The owning viewport controller.
     */
    syncBoundInstance(controller) {
        controller.component.stateProvider.setData({
            boundProfileId: globalThis.AgentOS?.fleet?.registryBridge?.profileId ?? null
        })
    }

    /**
     * @summary Mounts/unmounts the manage drawer as a viewport overlay (reveal/dismiss class —
     * dismissed chrome leaves the tree, per the §06 motion ladder).
     * @param {AgentOS.view.ViewportController} controller The owning viewport controller.
     * @param {Boolean}                         open       True to mount the overlay, false to remove it.
     */
    toggleManager(controller, open) {
        let viewport = controller.component,
            existing = controller.getReference('instance-manager');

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
}

export default Neo.setupClass(FleetInstanceRoster);
