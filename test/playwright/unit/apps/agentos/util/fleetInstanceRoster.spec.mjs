import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'FleetInstanceRosterUnitTest'
    }
});

import {test, expect}         from '@playwright/test';
import Neo                    from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core              from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                             '../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import                             '../../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import FleetAdmission         from '../../../../../../apps/agentos/util/FleetAdmission.mjs';
import FleetInstanceRoster    from '../../../../../../apps/agentos/util/FleetInstanceRoster.mjs';
import InstanceManager        from '../../../../../../apps/agentos/view/fleet/instances/ManagerContainer.mjs';
import {createFleetProfile}   from '../../../../../../apps/agentos/fleet/connectionProfiles.mjs';
import {
    INSTANCE_ROSTER_STORAGE_KEY,
    reviveInstanceRoster,
    serializeInstanceRoster
} from '../../../../../../apps/agentos/fleet/instanceRosterStorage.mjs';

/**
 * @summary In-memory stand-in for the `fleetInstances` Store used to verify `FleetInstanceRoster`
 * methods directly without coupling to `ViewportController`.
 * @param {Object[]} [initialRecords=[]]
 * @returns {Object}
 */
function createStoreStub(initialRecords = []) {
    const items = initialRecords.map(record => ({...record}));

    return {
        items,
        add(entry) {
            const rows = Array.isArray(entry) ? entry : [entry];

            rows.forEach(row => items.push({...row}))
        },
        get(profileId) {
            return items.find(item => item.profileId === profileId) ?? null
        },
        remove(record) {
            const index = items.indexOf(record);

            index >= 0 && items.splice(index, 1)
        }
    }
}

/**
 * @summary Minimal controller stand-in without controller-level override methods, exercising
 * `FleetInstanceRoster`'s direct orchestration and internal fallback paths.
 * @param {Object} [options]
 * @returns {Object}
 */
function createMinimalController({
    boundProfileId = null,
    initialRecords = [],
    refs           = {},
    viewportCalls  = [],
    windowId       = 11
} = {}) {
    const store  = createStoreStub(initialRecords),
          writes = [],
          data   = {boundProfileId};

    const controller = {
        windowId,
        component: {
            add   : config => viewportCalls.push(['add', config]),
            remove: (item, destroy) => viewportCalls.push(['remove', item, destroy]),
            stateProvider: {
                getData : key => data[key] ?? null,
                getStore: name => name === 'fleetInstances' ? store : null,
                setData : patch => {
                    Object.assign(data, patch);
                    writes.push(patch)
                }
            }
        },
        getReference: reference => refs[reference] ?? null
    };

    return {controller, data, store, writes}
}

test.describe('AgentOS.util.FleetInstanceRoster', () => {
    test('registers as an AgentOS.util singleton exposing all roster orchestration methods', () => {
        expect(FleetInstanceRoster.className).toBe('AgentOS.util.FleetInstanceRoster');
        expect(FleetInstanceRoster.singleton).toBe(true);
        expect(Neo.ns('AgentOS.util.FleetInstanceRoster')).toBe(FleetInstanceRoster);

        [
            'connectInstance',
            'connectPlane',
            'initRoster',
            'persistRoster',
            'probeInstance',
            'refreshViews',
            'resolveIntentSource',
            'retireInstance',
            'saveInstance',
            'switchToProfile',
            'syncBoundInstance',
            'toggleManager'
        ].forEach(method => {
            expect(typeof FleetInstanceRoster[method], method).toBe('function')
        })
    });

    test('resolveIntentSource resolves registered component ids and passes direct instances through', () => {
        const direct   = {notice: null},
              instance = Neo.create(Neo.ns('Neo.component.Base'), {id: 'fleet-roster-unit-source'});

        try {
            expect(FleetInstanceRoster.resolveIntentSource(instance.id)).toBe(instance);
            expect(FleetInstanceRoster.resolveIntentSource('fleet-roster-unit-missing')).toBeNull();
            expect(FleetInstanceRoster.resolveIntentSource(direct)).toBe(direct);
            expect(FleetInstanceRoster.resolveIntentSource(null)).toBeNull()
        } finally {
            instance.destroy()
        }
    });

    test('syncBoundInstance mirrors the published bridge profileId or null when unbound', () => {
        const original              = globalThis.AgentOS,
              {controller, writes} = createMinimalController();

        try {
            globalThis.AgentOS = {fleet: {registryBridge: {profileId: 'fleet-profile:v1:http://127.0.0.1:8083/fleet'}}};
            FleetInstanceRoster.syncBoundInstance(controller);

            globalThis.AgentOS = {fleet: {}};
            FleetInstanceRoster.syncBoundInstance(controller)
        } finally {
            globalThis.AgentOS = original
        }

        expect(writes).toEqual([
            {boundProfileId: 'fleet-profile:v1:http://127.0.0.1:8083/fleet'},
            {boundProfileId: null}
        ])
    });

    test('persistRoster projects closed-schema rows, omitting empty optionals and stripping extra fields', () => {
        const originalLS = Neo.main?.addon?.LocalStorage,
              updates    = [],
              primary    = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8083/fleet'}),
              labeled    = createFleetProfile({custodian: 'env-indirection', endpoint: 'https://fleet.example/api', label: 'prod', bearerEnvVar: 'FLEET_PROD_TOKEN'}),
              {controller} = createMinimalController({
                  initialRecords: [
                      {...primary, label: '', extraTransient: 'drop-me'},
                      {...labeled, extraTransient: 'drop-me-too'}
                  ],
                  windowId: 19
              });

        Neo.ns('Neo.main.addon', true).LocalStorage = {
            updateLocalStorageItem: payload => updates.push(payload)
        };

        try {
            FleetInstanceRoster.persistRoster(controller)
        } finally {
            Neo.main.addon.LocalStorage = originalLS
        }

        expect(updates).toHaveLength(1);
        expect(updates[0].key).toBe(INSTANCE_ROSTER_STORAGE_KEY);
        expect(updates[0].windowId).toBe(19);

        const parsed = JSON.parse(updates[0].value);

        expect(parsed).toEqual([
            {
                canonicalEndpoint: primary.canonicalEndpoint,
                contractVersion  : primary.contractVersion,
                custodian        : primary.custodian,
                generation       : primary.generation,
                profileId        : primary.profileId
            },
            {
                bearerEnvVar     : 'FLEET_PROD_TOKEN',
                canonicalEndpoint: labeled.canonicalEndpoint,
                contractVersion  : labeled.contractVersion,
                custodian        : labeled.custodian,
                generation       : labeled.generation,
                label            : 'prod',
                profileId        : labeled.profileId
            }
        ]);
        expect(reviveInstanceRoster(updates[0].value).dropped).toEqual([])
    });

    test.describe('initRoster hydration, salvage, and damage protection', () => {
        const bootProfile  = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8083/fleet'}),
              extraProfile = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8091/fleet', label: 'staging'});

        async function runInit({value = null, readError = null, destroyedAfterRead = false, bridgeProfileId = null} = {}) {
            const warnings     = [],
                  persisted    = [],
                  originalLS   = Neo.main?.addon?.LocalStorage,
                  originalWarn = console.warn,
                  originalAOS  = globalThis.AgentOS,
                  originalUrl  = Neo.config.url,
                  harness      = createMinimalController();

            Neo.config.url     = {search: ''};
            globalThis.AgentOS = bridgeProfileId ? {fleet: {registryBridge: {profileId: bridgeProfileId}}} : {};
            console.warn       = (...args) => warnings.push(args.join(' '));

            Neo.ns('Neo.main.addon', true).LocalStorage = {
                readLocalStorageItem: async () => {
                    if (destroyedAfterRead) {
                        harness.controller.isDestroyed = true
                    }

                    if (readError) {
                        throw readError
                    }

                    return {value}
                },
                updateLocalStorageItem: payload => persisted.push(payload)
            };

            try {
                await FleetInstanceRoster.initRoster(harness.controller)
            } finally {
                console.warn                = originalWarn;
                Neo.main.addon.LocalStorage = originalLS;
                Neo.config.url              = originalUrl;
                globalThis.AgentOS          = originalAOS
            }

            return {...harness, persisted, warnings}
        }

        test('hydrates stored records, seeds boot profile when absent, persists once, and syncs boundProfileId', async () => {
            const {persisted, store, warnings, writes} = await runInit({
                value          : serializeInstanceRoster([extraProfile]),
                bridgeProfileId: bootProfile.profileId
            });

            expect(warnings).toEqual([]);
            expect(store.items.map(row => row.profileId)).toEqual([extraProfile.profileId, bootProfile.profileId]);
            expect(persisted).toHaveLength(1);
            expect(writes).toEqual([{boundProfileId: bootProfile.profileId}])
        });

        test('skips redundant persistence when boot profile is already stored and no rows dropped', async () => {
            const {persisted, store, warnings} = await runInit({
                value: serializeInstanceRoster([bootProfile, extraProfile])
            });

            expect(warnings).toEqual([]);
            expect(store.items).toHaveLength(2);
            expect(persisted).toEqual([])
        });

        test('salvages valid rows while warning and re-persisting when an individual stored row fails schema validation', async () => {
            const mixedEnvelope = JSON.stringify([
                      extraProfile,
                      {profileId: 'bad', canonicalEndpoint: 'http://remote.invalid', custodian: 'session-only', contractVersion: 1, generation: 1}
                  ]),
                  {persisted, store, warnings} = await runInit({value: mixedEnvelope});

            expect(warnings.some(line => /dropped a stored row/.test(line))).toBe(true);
            expect(store.items.map(row => row.profileId)).toEqual([extraProfile.profileId, bootProfile.profileId]);
            expect(persisted).toHaveLength(1)
        });

        test('preserves disk on unreadable or malformed storage while warning and seeding in memory only', async () => {
            const unreadable = await runInit({readError: new Error('permission denied')}),
                  malformed  = await runInit({value: '{broken'});

            expect(unreadable.warnings.some(line => /storage unreadable/.test(line))).toBe(true);
            expect(unreadable.store.items.map(row => row.profileId)).toEqual([bootProfile.profileId]);
            expect(unreadable.persisted).toEqual([]);

            expect(malformed.warnings.some(line => /stored value is unparseable/.test(line))).toBe(true);
            expect(malformed.store.items.map(row => row.profileId)).toEqual([bootProfile.profileId]);
            expect(malformed.persisted).toEqual([])
        });

        test('aborts cleanly if the controller is destroyed while storage read is in flight', async () => {
            const {persisted, store, writes} = await runInit({
                value             : serializeInstanceRoster([extraProfile]),
                destroyedAfterRead: true
            });

            expect(store.items).toEqual([]);
            expect(persisted).toEqual([]);
            expect(writes).toEqual([])
        })
    });

    test('toggleManager mounts the overlay once with bindings and listeners, and removes it on close', () => {
        const viewportCalls = [],
              mountedDrawer = {id: 'existing-manager'},
              refs          = {};

        const {controller} = createMinimalController({refs, viewportCalls});

        FleetInstanceRoster.toggleManager(controller, true);
        expect(viewportCalls).toHaveLength(1);
        expect(viewportCalls[0][0]).toBe('add');
        expect(viewportCalls[0][1]).toMatchObject({
            module   : InstanceManager,
            reference: 'instance-manager',
            listeners: {
                closemanager   : 'onCloseManager',
                connectinstance: 'onConnectInstance',
                connectplane   : 'onConnectPlane',
                probeinstance  : 'onProbeInstance',
                retireinstance : 'onRetireInstance',
                saveinstance   : 'onSaveInstance'
            }
        });
        expect(viewportCalls[0][1].bind.instanceStore).toBe('stores.fleetInstances');
        expect(viewportCalls[0][1].bind.boundProfileId({boundProfileId: 'p1'})).toBe('p1');

        // Re-opening while mounted is a no-op; closing removes and destroys the overlay
        refs['instance-manager'] = mountedDrawer;
        FleetInstanceRoster.toggleManager(controller, true);
        expect(viewportCalls).toHaveLength(1);

        FleetInstanceRoster.toggleManager(controller, false);
        expect(viewportCalls[1]).toEqual(['remove', mountedDrawer, true]);

        // Closing when absent is a no-op
        delete refs['instance-manager'];
        FleetInstanceRoster.toggleManager(controller, false);
        expect(viewportCalls).toHaveLength(2)
    });

    test('refreshViews re-renders both the manage drawer and the toolbar switcher when present', () => {
        const calls   = [],
              manager = {updateInstanceList: () => calls.push('manager')},
              refs    = {'instance-switcher': {updateSwitcher: () => calls.push('switcher')}},
              {controller} = createMinimalController({refs});

        FleetInstanceRoster.refreshViews(controller, manager);
        expect(calls).toEqual(['manager', 'switcher']);

        calls.length = 0;
        FleetInstanceRoster.refreshViews(controller, null);
        expect(calls).toEqual(['switcher'])
    });

    test('saveInstance covers create, duplicate refusal, invalid endpoint refusal, and label edit', () => {
        const originalLS = Neo.main?.addon?.LocalStorage,
              persisted  = [],
              events     = [],
              switcher   = {updateSwitcher: () => events.push('switcher')},
              manager    = {
                  notice            : null,
                  onClearClick      : () => events.push('clear'),
                  updateInstanceList: () => events.push('manager')
              },
              {controller, store} = createMinimalController({refs: {'instance-switcher': switcher}});

        Neo.ns('Neo.main.addon', true).LocalStorage = {
            updateLocalStorageItem: payload => persisted.push(payload)
        };

        try {
            // Invalid remote http endpoint is refused verbatim without touching store or storage
            FleetInstanceRoster.saveInstance(controller, {endpoint: 'http://remote.example/fleet', source: manager});
            expect(manager.notice.tone).toBe('refused');
            expect(manager.notice.text).toMatch(/https endpoint/);
            expect(store.items).toEqual([]);
            expect(persisted).toEqual([]);

            // Valid create adds record, persists, clears form, and refreshes views
            FleetInstanceRoster.saveInstance(controller, {endpoint: 'http://127.0.0.1:8096/fleet', label: 'secondary', source: manager});
            expect(store.items).toHaveLength(1);
            expect(store.items[0].label).toBe('secondary');
            expect(manager.notice).toEqual({tone: 'ok', text: `added — ${store.items[0].profileId}`});
            expect(events).toEqual(['clear', 'manager', 'switcher']);
            expect(persisted).toHaveLength(1);

            // Duplicate endpoint refuses
            events.length = 0;
            FleetInstanceRoster.saveInstance(controller, {endpoint: 'http://127.0.0.1:8096/fleet/', label: 'dup', source: manager});
            expect(manager.notice).toEqual({tone: 'refused', text: 'already configured — the endpoint IS the identity'});
            expect(store.items).toHaveLength(1);
            expect(persisted).toHaveLength(1);

            // Label edit updates existing row, clears empty label to null, and refreshes without clearing editor
            const profileId = store.items[0].profileId;

            FleetInstanceRoster.saveInstance(controller, {profileId, label: 'renamed', source: manager});
            expect(store.items[0].label).toBe('renamed');
            expect(manager.notice).toEqual({tone: 'ok', text: 'label saved'});
            expect(events).toEqual(['manager', 'switcher']);
            expect(persisted).toHaveLength(2);

            FleetInstanceRoster.saveInstance(controller, {profileId, label: '', source: manager});
            expect(store.items[0].label).toBeNull();
            expect(persisted).toHaveLength(3)
        } finally {
            Neo.main.addon.LocalStorage = originalLS
        }
    });

    test('retireInstance removes unbound rows, clears matching selection, and refuses the bound row', () => {
        const originalLS = Neo.main?.addon?.LocalStorage,
              persisted  = [],
              events     = [],
              bound      = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8083/fleet'}),
              unbound    = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8092/fleet'}),
              manager    = {
                  notice            : null,
                  selectedProfileId : unbound.profileId,
                  updateInstanceList: () => events.push('manager')
              },
              {controller, store} = createMinimalController({
                  boundProfileId: bound.profileId,
                  initialRecords: [bound, unbound],
                  refs          : {'instance-switcher': {updateSwitcher: () => events.push('switcher')}}
              });

        Neo.ns('Neo.main.addon', true).LocalStorage = {
            updateLocalStorageItem: payload => persisted.push(payload)
        };

        try {
            // Bound row refuses
            FleetInstanceRoster.retireInstance(controller, {profileId: bound.profileId, source: manager});
            expect(manager.notice).toEqual({tone: 'refused', text: 'the bound instance cannot retire — switch away first'});
            expect(store.items).toHaveLength(2);
            expect(persisted).toEqual([]);

            // Unbound row retires cleanly and clears matching selectedProfileId
            FleetInstanceRoster.retireInstance(controller, {profileId: unbound.profileId, source: manager});
            expect(store.items.map(row => row.profileId)).toEqual([bound.profileId]);
            expect(manager.selectedProfileId).toBeNull();
            expect(manager.notice).toEqual({tone: 'ok', text: 'retired'});
            expect(events).toEqual(['manager', 'switcher']);
            expect(persisted).toHaveLength(1)
        } finally {
            Neo.main.addon.LocalStorage = originalLS
        }
    });

    test('probeInstance reports HTTP 200, HTTP 401 auth-gated, and network/CORS refusal verdicts', async () => {
        const priorFetch = globalThis.fetch,
              profile    = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8095/fleet'}),
              source     = {},
              {controller} = createMinimalController({initialRecords: [profile]});

        try {
            globalThis.fetch = async () => ({status: 200});
            await FleetInstanceRoster.probeInstance(controller, {profileId: profile.profileId, source});
            expect(source.notice).toEqual({tone: 'ok', text: 'reachable — HTTP 200'});

            globalThis.fetch = async () => ({status: 401});
            await FleetInstanceRoster.probeInstance(controller, {profileId: profile.profileId, source});
            expect(source.notice).toEqual({tone: 'ok', text: 'reachable — HTTP 401 (authentication required)'});

            globalThis.fetch = async () => { throw new TypeError('Failed to fetch') };
            await FleetInstanceRoster.probeInstance(controller, {profileId: profile.profileId, source});
            expect(source.notice).toEqual({tone: 'refused', text: 'unreachable from this origin (network or CORS refused)'})
        } finally {
            globalThis.fetch = priorFetch
        }
    });

    test('switchToProfile settles fail-closed switches, updates bound state + titles, and refuses shell custody', async () => {
        const original = globalThis.AgentOS,
              calls    = [],
              toggle   = {writeError: 'stale refusal', set(values) { Object.assign(this, values) }},
              cockpit  = {
                  pushVesselTitles: () => calls.push('pushVesselTitles'),
                  reconnectFleet  : () => calls.push('reconnectFleet')
              },
              record   = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8083/fleet'}),
              {controller, writes} = createMinimalController({
                  refs: {
                      'fleet-cockpit'    : cockpit,
                      'nightshift-button': toggle
                  }
              });

        controller.nightshiftWriteGeneration = 2;

        try {
            globalThis.AgentOS = {};

            await expect(FleetInstanceRoster.switchToProfile(controller, {record})).resolves.toBe(false);

            expect(controller.nightshiftWriteGeneration).toBe(3);
            expect(toggle.writeError).toBeNull();
            expect(calls).toEqual(['pushVesselTitles', 'reconnectFleet']);
            expect(writes).toEqual([
                {instanceState: 'starting', operatorPresence: FleetAdmission.operatorPresenceOf(null)},
                {boundProfileId: record.profileId},
                {instanceState: 'off'}
            ]);

            // Under shell custody, switchToProfile refuses and touches nothing
            calls.length  = 0;
            writes.length = 0;
            const shell = {credentialIngress: 'shell', profileId: null};

            globalThis.AgentOS = {fleet: {registryBridge: shell}};
            await expect(FleetInstanceRoster.switchToProfile(controller, {record})).resolves.toBe(false);
            expect(globalThis.AgentOS.fleet.registryBridge).toBe(shell);
            expect(calls).toEqual([]);
            expect(writes).toEqual([])
        } finally {
            globalThis.AgentOS = original
        }
    });

    test('connectInstance requires a bearer and translates switch verification into manager notices', async () => {
        const profile      = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8095/fleet'}),
              source       = {},
              switchCalls  = [],
              {controller} = createMinimalController({initialRecords: [profile]});

        let verifyResult = true;

        controller.switchToProfile = async (record, opts) => {
            switchCalls.push([record.profileId, opts.bearerToken]);
            return verifyResult
        };

        await FleetInstanceRoster.connectInstance(controller, {profileId: profile.profileId, bearerToken: '', source});
        expect(switchCalls).toEqual([]);
        expect(source.notice).toEqual({tone: 'refused', text: 'a fleet process bearer is required to connect'});

        await FleetInstanceRoster.connectInstance(controller, {profileId: profile.profileId, bearerToken: 'token-ok', source});
        expect(switchCalls).toEqual([[profile.profileId, 'token-ok']]);
        expect(source.notice).toEqual({tone: 'ok', text: 'connected — custody verified, ingress retired'});

        verifyResult = false;
        await FleetInstanceRoster.connectInstance(controller, {profileId: profile.profileId, bearerToken: 'token-bad', source});
        expect(source.notice).toEqual({tone: 'refused', text: 'bearer refused or endpoint unreachable — the fail-closed bridge is published'})
    });

    test('connectPlane handles absent bridge, connected tenant, rejected status, and thrown errors', async () => {
        const original     = globalThis.AgentOS,
              calls        = [],
              source       = {},
              {controller} = createMinimalController({
                  refs: {'fleet-cockpit': {reconnectFleet: () => calls.push('reconnectFleet')}}
              });

        try {
            globalThis.AgentOS = {};
            await FleetInstanceRoster.connectPlane(controller, {credential: 'pat', source, tenantUrl: 'https://forge.example/org'});
            expect(source.notice).toEqual({tone: 'refused', text: 'no live instance bridge — connect the instance first'});
            expect(calls).toEqual([]);

            globalThis.AgentOS = {fleet: {registryBridge: {connectTenant: async () => ({status: 'connected', id: 'tenant-42'})}}};
            await FleetInstanceRoster.connectPlane(controller, {credential: 'pat', source, tenantUrl: 'https://forge.example/org'});
            expect(source.notice).toEqual({tone: 'ok', text: 'tenant connected — tenant-42'});
            expect(calls).toEqual(['reconnectFleet']);

            globalThis.AgentOS = {fleet: {registryBridge: {connectTenant: async () => ({status: 'rejected', reason: 'invalid scope'})}}};
            await FleetInstanceRoster.connectPlane(controller, {credential: 'pat', source, tenantUrl: 'https://forge.example/org'});
            expect(source.notice).toEqual({tone: 'refused', text: 'invalid scope'});
            expect(calls).toEqual(['reconnectFleet']);

            globalThis.AgentOS = {fleet: {registryBridge: {connectTenant: async () => { throw new Error('upstream timeout') }}}};
            await FleetInstanceRoster.connectPlane(controller, {credential: 'pat', source, tenantUrl: 'https://forge.example/org'});
            expect(source.notice).toEqual({tone: 'refused', text: 'upstream timeout'});

            globalThis.AgentOS = {fleet: {registryBridge: {connectTenant: async () => ({status: 'rejected'})}}};
            await FleetInstanceRoster.connectPlane(controller, {credential: 'pat', source, tenantUrl: 'https://forge.example/org'});
            expect(source.notice).toEqual({tone: 'refused', text: 'tenant connection rejected'})
        } finally {
            globalThis.AgentOS = original
        }
    })
});
