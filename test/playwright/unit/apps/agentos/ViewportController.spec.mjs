import {setup} from '../../../setup.mjs';

setup({
    appConfig: {
        name: 'AgentOSViewportControllerRouteTest'
    }
});

import {readFileSync}         from 'node:fs';
import {test, expect}         from '@playwright/test';
import Neo                    from '../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core              from '../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                             '../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import WindowManager          from '../../../../../node_modules/neo.mjs/src/manager/Window.mjs';
import {resolveStartTheme}    from '../../../../../node_modules/neo.mjs/src/util/Theme.mjs';
import BaseContainer          from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import Controller             from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import StateProvider          from '../../../../../node_modules/neo.mjs/src/state/Provider.mjs';
import AgentDefinitions       from '../../../../../apps/agentos/store/AgentDefinitions.mjs';
import CockpitStateProvider   from '../../../../../apps/agentos/view/fleet/cockpit/StateProvider.mjs';
import ConnectContainer       from '../../../../../apps/agentos/view/setup/ConnectContainer.mjs';
import FleetAdmission         from '../../../../../apps/agentos/util/FleetAdmission.mjs';
import FleetCockpit           from '../../../../../apps/agentos/view/fleet/cockpit/Container.mjs';
import FleetRoster            from '../../../../../apps/agentos/store/FleetRoster.mjs';
import FleetTenants           from '../../../../../apps/agentos/store/FleetTenants.mjs';
import {createFleetProfile, deriveFleetProfileId} from '../../../../../apps/agentos/fleet/connectionProfiles.mjs';
import FleetInstanceRoster  from '../../../../../apps/agentos/util/FleetInstanceRoster.mjs';
import SetupPanel             from '../../../../../apps/agentos/view/setup/Panel.mjs';
import SpineAction            from '../../../../../apps/agentos/util/SpineAction.mjs';
import Viewport               from '../../../../../apps/agentos/view/Viewport.mjs';
import ViewportController     from '../../../../../apps/agentos/view/ViewportController.mjs';

test.describe('AgentOS.view.ViewportController — route → keeper-view tab', () => {
    function createController() {
        const tabButtons = [
            {route: '/home',        index: 0},
            {route: '/fleet',       index: 1},
            {route: '/observatory', index: 2},
            {route: '/system',      index: 3},
            {route: '/accounts',    index: 4}
        ];

        const shell = {
            activeIndex: null,
            getTabBar  : () => ({items: tabButtons})
        };

        const controller = Object.create(ViewportController.prototype);

        controller.getReference = reference => reference === 'shell' ? shell : null;

        return {controller, shell}
    }

    test('declares routes for each left-rail keeper-view', () => {
        expect(ViewportController.config.routes).toEqual({
            '/accounts'       : 'onAccountsRoute',
            '/fleet'          : 'onFleetRoute',
            '/fleet/add-agent': 'onAddAgentRoute',
            '/home'           : 'onHomeRoute',
            '/observatory'    : 'onObservatoryRoute',
            '/system'         : 'onSystemRoute'
        })
    });

    test('the route the shell starts on after the setup connected it opens the cockpit\'s Add Agent pane (#1452 AC-1)', () => {
        const {controller, shell} = createController(), {getReference} = controller, opened = [];

        controller.getReference = reference => reference === 'fleet-cockpit'
            ? {getController: () => ({onAddAgentRequest: () => opened.push(shell.activeIndex)})}
            : getReference(reference);

        controller.onAddAgentRoute();

        expect(opened, 'once, in the Fleet view').toEqual([1])
    });

    test('activates the Fleet keeper-view from the fleet route without a hardcoded array lookup', () => {
        const {controller, shell} = createController();

        controller.onFleetRoute();

        expect(shell.activeIndex).toBe(1)
    });

    test('activates every shell route by matching the tab header route', () => {
        const {controller, shell} = createController();

        controller.onHomeRoute();
        expect(shell.activeIndex).toBe(0);

        controller.onObservatoryRoute();
        expect(shell.activeIndex).toBe(2);

        controller.onSystemRoute();
        expect(shell.activeIndex).toBe(3);

        controller.onAccountsRoute();
        expect(shell.activeIndex).toBe(4)
    });

    test('leaves the active shell view unchanged for /chat and any unknown route', async () => {
        const {controller, shell} = createController(),
              live                = Neo.create(ViewportController, {component: {parent: null, on() {}, un() {}}, windowId: 7});

        try {
            live.getReference = reference => reference === 'shell' ? shell : null;
            shell.activeIndex = 1;

            expect(ViewportController.config.routes['/chat']).toBeUndefined();
            expect(typeof ViewportController.prototype.onChatRoute).toBe('undefined');

            // Control: a registered route moves the active shell tab on the same controller instance
            await live.onHashChange({hashString: '/accounts', windowId: 7}, null);
            expect(shell.activeIndex).toBe(4);

            // Unregistered /chat matches no route and leaves the active view unchanged, same as /unknown
            await live.onHashChange({hashString: '/chat', windowId: 7}, null);
            expect(shell.activeIndex).toBe(4);

            await live.onHashChange({hashString: '/unknown', windowId: 7}, null);
            expect(shell.activeIndex).toBe(4);

            controller.activateRoute('/chat');
            expect(shell.activeIndex).toBe(4);

            controller.activateRoute('/unknown');
            expect(shell.activeIndex).toBe(4)
        } finally {
            live.destroy()
        }
    });

    test('a visit signal survives the arrival at its route and aborts when the shell leaves it (#948)', () => {
        const
            {controller, shell} = createController(),
            listeners           = new Set();

        shell.on = (name, fn) => name === 'activeIndexChange' && listeners.add(fn);
        shell.un = (name, fn) => listeners.delete(fn);

        const
            change = value => listeners.forEach(fn => fn({oldValue: null, value})),
            visit  = controller.visitSignal('/fleet');

        change(1);
        expect(visit.signal.aborted, 'arriving at Fleet keeps the visit').toBe(false);

        change(0);
        expect(visit.signal.aborted, 'Home ends the Fleet visit').toBe(true);

        visit.release();
        expect(listeners.size, 'release stops listening to the shell').toBe(0)
    });

    test('keeps the authored shell header routes aligned with the controller routes', () => {
        const shellConfig = Viewport.config.items.find(item => item.reference === 'shell'),
              routes      = shellConfig.items.map(item => item.header.route);

        expect(routes).toEqual(['/home', '/fleet', '/observatory', '/system', '/accounts']);
        expect(routes.sort(), 'a route below a view has no header').toEqual(Object.keys(ViewportController.config.routes).filter(route => route.lastIndexOf('/') === 0).sort())
    })
});

test.describe('AgentOS.view.ViewportController — the plane-setup card mounts only when the shell needs a plane', () => {
    test.afterEach(() => {
        delete Neo.main?.addon?.ShellPlane
    });

    async function mountWith(planeStatus, act = controller => controller.mountPlaneSetup()) {
        const
            shell      = {},
            inserted   = [],
            published  = [],
            controller = Object.create(ViewportController.prototype);

        if (planeStatus) {
            Neo.ns('Neo.main.addon', true).ShellPlane = {planeStatus}
        }

        controller.component = {
            items        : [{}, shell],
            insert       : (index, config) => inserted.push({index, config}),
            stateProvider: {setData: data => published.push(data)}
        };
        controller.getReference = reference => reference === 'shell' ? shell : null;
        controller.windowId     = 7;

        await act(controller);

        return {inserted, published}
    }

    /**
     * The card's inserted config, with the door the shell's status chose: the listeners are the
     * controller's own handlers by name.
     */
    const cardConfig = activeDoor => ({
        module   : SetupPanel,
        activeDoor,
        flex     : 'none',
        listeners: {addAgent: 'onSetupAddAgent', connected: 'onSetupConnected', firstPersistence: 'onSetupFirstPersistence', openMemories: 'onSetupOpenMemories'},
        reference: 'plane-setup'
    });

    test('a packaged shell with no plane gets the card, above the shell, on the Create door', async () => {
        const {inserted} = await mountWith(async () => ({available: true, packaged: true, configured: false}));

        expect(inserted).toEqual([{index: 1, config: cardConfig('create')}])
    });

    test('a plane already running on this machine opens the Connect door first (one plane per host)', async () => {
        const {inserted} = await mountWith(async () => ({available: true, packaged: true, configured: false}), async controller => {
            Neo.main.addon.ShellPlane.setupProbe = async () => ({ok: true, probe: {runningPlane: {project: 'neo-local-agent-os'}}});
            await controller.mountPlaneSetup()
        });

        expect(inserted).toEqual([{index: 1, config: cardConfig('connect')}])
    });

    test('Home learns whether the shell has a plane: false and true only for a packaged shell, null otherwise (#244)', async () => {
        const cases = [
            [async () => ({available: true, packaged: true,  configured: false}), false],
            [async () => ({available: true, packaged: true,  configured: true}),  true],
            [async () => ({available: true, packaged: false, configured: false}), null],
            [async () => ({available: false}),                                    null],
            [async () => { throw new Error('remote gone') },                      null],
            [null,                                                                null]
        ];

        for (const [planeStatus, configured] of cases) {
            expect((await mountWith(planeStatus)).published, String(planeStatus)).toEqual([{shellPlaneConfigured: configured}])
        }
    });

    test('a browser, an unpackaged shell, a configured shell and a failed read create nothing', async () => {
        const cases = [
            null,
            async () => ({available: false}),
            async () => ({available: true, packaged: false, configured: false}),
            async () => ({available: true, packaged: true,  configured: true}),
            async () => { throw new Error('remote gone') }
        ];

        for (const planeStatus of cases) {
            expect((await mountWith(planeStatus)).inserted, String(planeStatus)).toEqual([])
        }
    });

    test('the banner\'s Connect brings a dismissed card back, and mounts one this boot never created', async () => {
        const
            card       = {hidden: true},
            controller = Object.create(ViewportController.prototype);

        controller.getReference = reference => reference === 'plane-setup' ? card : null;

        await controller.showPlaneSetup();
        expect(card.hidden, 'the dismissed card shows again').toBe(false);

        const mounts = [];

        controller.getReference   = () => null;
        controller.mountPlaneSetup = async options => { mounts.push(options) };

        await controller.showPlaneSetup();
        expect(mounts, 'no card yet: it mounts on request, configured plane or not').toEqual([{door: null, force: true}]);

        // a request can name the door: a shown card switches, a mounted one opens on it
        card.hidden = true;
        controller.getReference = reference => reference === 'plane-setup' ? card : null;
        await controller.showPlaneSetup({door: 'connect'});
        expect(card, 'the named door opens on the shown card').toMatchObject({activeDoor: 'connect', hidden: false})
    });

    test('a request mounts the card for a configured shell too, on the Connect door: another plane, or one that refused this shell (#241)', async () => {
        const {inserted} = await mountWith(
            async () => ({available: true, packaged: true, configured: true, planeBase: 'http://127.0.0.1:3102'}),
            controller => controller.showPlaneSetup()
        );

        expect(inserted).toEqual([{index: 1, config: cardConfig('connect')}]);

        expect((await mountWith(async () => ({available: false}), controller => controller.showPlaneSetup())).inserted, 'a browser still gets none').toEqual([])
    });

    test('the shell switcher\'s attach intent opens the card on Connect (#241, #1364)', () => {
        const calls = [];

        const controller = Object.assign(Object.create(ViewportController.prototype), {showPlaneSetup: options => calls.push(options)});

        controller.onAttachPlane();
        expect(calls).toEqual([{door: 'connect'}])
    });

    test('a setup that finished on screen stays until it is left for the first agent; one that was done before never shows', async () => {
        const
            card       = {hidden: false},
            opened     = [],
            original   = Neo.Main,
            controller = Object.assign(Object.create(ViewportController.prototype), {
                getReference: name => name === 'plane-setup' ? card : {getController: () => ({onAddAgentRequest: () => opened.push('add agent')})},
                windowId    : 7
            });

        controller.onSetupFirstPersistence({finishedHere: true});
        expect(card.hidden).toBe(false);

        try {
            Neo.Main = {setRoute: async ({value}) => { opened.push(value) }};
            await controller.onSetupAddAgent()
        } finally {
            Neo.Main = original
        }

        expect(card.hidden).toBe(true);
        expect(opened, 'the cockpit first, then its pane').toEqual(['/fleet', 'add agent']);

        card.hidden = false;
        controller.onSetupFirstPersistence({finishedHere: false});
        expect(card.hidden).toBe(true)
    });

    test('under shell custody the switcher mirrors the shell\'s binding: custody at once, then the plane main attached (#241)', async () => {
        const
            writes     = [],
            controller = Object.assign(Object.create(ViewportController.prototype), {
                component: {stateProvider: {setData: data => writes.push(data)}},
                windowId : 7
            });

        Neo.ns('Neo.main.addon', true).ShellPlane = {
            planeStatus: async () => ({available: true, packaged: true, configured: true, attached: true, planeBase: 'http://127.0.0.1:3102'})
        };

        await controller.syncShellBinding();

        expect(writes).toEqual([{shellCustody: true}, {shellPlaneBase: 'http://127.0.0.1:3102'}])
    });

    test('the shell skips the browser-custody roster; a browser hydrates it (#241)', () => {
        const
            calls        = [],
            original     = globalThis.AgentOS,
            addon        = Neo.ns('Neo.main.addon', true),
            localStorage = addon.LocalStorage,
            make         = () => Object.assign(Object.create(ViewportController.prototype), {
                initInstanceRoster: () => calls.push('roster'),
                mountPlaneSetup   : () => calls.push('card'),
                syncShellBinding  : () => calls.push('shell'),
                windowId          : 7
            });

        addon.LocalStorage = {readLocalStorageItem: async () => ({value: null})};

        try {
            globalThis.AgentOS = {fleet: {registryBridge: {credentialIngress: 'shell'}}};
            make().onComponentConstructed();

            globalThis.AgentOS = {fleet: {registryBridge: {credentialIngress: 'worker'}}};
            make().onComponentConstructed()
        } finally {
            globalThis.AgentOS = original;
            addon.LocalStorage = localStorage
        }

        expect(calls).toEqual(['shell', 'card', 'roster', 'card'])
    })
});

test.describe('AgentOS.view.ViewportController — setup card lifecycle across Connect and the banner', () => {
    test.afterEach(() => {
        delete Neo.main?.addon?.ShellPlane
    });

    /**
     * @summary Mounts a real ViewportController host with the real SetupPanel (Create + Connect
     * doors), a FleetCockpit stand-in, and a child controller wired through `SpineAction.run`.
     * @param {Object} [options]
     * @param {Function} [options.attachPlane] Mock implementation for `ShellPlane.attachPlane`.
     * @param {String} [options.door='connect'] Initial door on the mounted setup card.
     * @returns {Promise<Object>}
     */
    async function createSetupFlowHost({attachPlane, door = 'connect'} = {}) {
        const
            calls         = [],
            originalFleet = globalThis.AgentOS?.fleet;

        Neo.ns('AgentOS', true).fleet = {registryBridge: {credentialIngress: 'shell', profileId: null}};

        let host;

        try {
            host = Neo.create(BaseContainer, {
                controller   : ViewportController,
                stateProvider: {
                    module: StateProvider,
                    data  : {
                        shellCustody        : true,
                        shellPlaneBase      : null,
                        shellPlaneConfigured: null,
                        spineBanner         : {action: 'connect-plane'}
                    }
                },
                windowId: 7,
                items   : [{
                    module   : BaseContainer,
                    reference: 'shell',
                    items    : [{
                        module    : BaseContainer,
                        controller: Controller,
                        reference : 'fleet-cockpit',
                        reconnectFleet() {
                            calls.push('reconnectFleet')
                        }
                    }]
                }]
            });

            await Promise.resolve();
            await Promise.resolve();

            Neo.ns('Neo.main.addon', true).ShellPlane = {
                attachPlane,
                planeStatus: async () => ({available: true, configured: false, packaged: true})
            };

            const controller = host.getController();

            await controller.mountPlaneSetup({door});

            const cockpit = controller.getReference('fleet-cockpit');

            cockpit.getController().onSpineAction = function () {
                return SpineAction.run(this)
            };

            return {
                calls,
                card      : controller.getReference('plane-setup'),
                cockpit,
                controller,
                host,
                cleanup   : () => {
                    host.destroy();

                    if (originalFleet === undefined) {
                        delete globalThis.AgentOS.fleet
                    } else {
                        globalThis.AgentOS.fleet = originalFleet
                    }
                }
            }
        } catch (error) {
            host?.destroy();

            if (originalFleet === undefined) {
                delete globalThis.AgentOS.fleet
            } else {
                globalThis.AgentOS.fleet = originalFleet
            }

            throw error
        }
    }

    test('a successful Connect without relaunch hides the setup card, reconnects the fleet, and the banner Connect reopens it', async () => {
        let reply = {ok: false, reason: 'rejected', relaunching: false};

        const {calls, card, cockpit, cleanup} = await createSetupFlowHost({
            attachPlane: async () => reply
        });

        try {
            const connectDoor = card.getReference('connect-door');

            expect(card.hidden).toBe(false);
            expect(card.activeDoor).toBe('connect');

            // Failed Connect keeps the card open, shows the refusal reason, and does not reconnect.
            await connectDoor.onConnectClick();

            expect(card.hidden).toBe(false);
            expect(connectDoor.getReference('status-line').text).toBe(ConnectContainer.reasonText.rejected);
            expect(calls).toEqual([]);

            // Successful Connect without relaunch hides the card and reconnects the fleet.
            reply = {ok: true, reason: null, relaunching: false};
            await connectDoor.onConnectClick();

            expect(card.hidden).toBe(true);
            expect(calls).toEqual(['reconnectFleet']);

            // The banner's Connect action reopens the hidden card on the Connect door.
            await cockpit.getController().onSpineAction();

            expect(card.hidden).toBe(false);
            expect(card.activeDoor).toBe('connect')
        } finally {
            cleanup()
        }
    });

    test('with the card hidden on Create, the switcher\'s Connect and the banner\'s Connect both open it on Connect and focus the address field (#1364)', async () => {
        const {card, cockpit, controller, host, cleanup} = await createSetupFlowHost({door: 'create'}),
              originalFocus = Neo.main.DomAccess.focus,
              focused       = [];

        Neo.main.DomAccess.focus = data => focused.push(data.id);

        try {
            const
                field = card.getReference('connect-door').getReference('plane-base-field');

            expect(card.activeDoor).toBe('create');

            // the field follows the Viewport provider through the card's nesting
            host.getStateProvider().setData({shellPlaneBase: 'https://team.example:8443'});
            expect(field.value, 'the connected address prefills the field').toBe('https://team.example:8443');
            host.getStateProvider().setData({shellPlaneBase: null});
            expect(field.value, 'without a binding the default stands').toBe('http://127.0.0.1:3102');

            card.hidden = true;
            controller.onAttachPlane();
            await Promise.resolve();

            expect(card.hidden, 'the switcher\'s Connect shows the card').toBe(false);
            expect(card.activeDoor, 'the switcher\'s Connect opens the Connect door').toBe('connect');
            expect(focused, 'the address field takes the focus').toEqual([field.getInputElId()]);

            card.activeDoor = 'create';
            card.hidden     = true;
            focused.length  = 0;

            await cockpit.getController().onSpineAction();

            expect(card.hidden, 'the banner\'s Connect shows the card').toBe(false);
            expect(card.activeDoor, 'the banner\'s Connect opens the Connect door').toBe('connect');
            expect(focused, 'the address field takes the focus').toEqual([field.getInputElId()])
        } finally {
            Neo.main.DomAccess.focus = originalFocus;
            cleanup()
        }
    })
});

test.describe('AgentOS.view.Viewport — accepted-definition composition boundary', () => {
    test('hosts the exact shared definition and public-tenant Stores at the Viewport provider root', () => {
        const stores = Viewport.config.stateProvider.stores;

        expect(stores.agentDefinitions).toEqual({module: AgentDefinitions});
        expect(stores.fleetTenants).toEqual({module: FleetTenants})
    });

    test('hosts the roster store and its surface truths at the Viewport, with no twin on the cockpit provider to shadow them (#244)', () => {
        const
            {data, stores} = Viewport.config.stateProvider,
            gridKeys       = ['gridAdapterState', 'gridConnection', 'gridDegradedReason'];

        expect(stores.fleetRoster).toEqual({module: FleetRoster});
        expect(gridKeys.map(key => data[key])).toEqual(['cold', {state: null, reason: null}, null]);
        expect(Object.hasOwn(CockpitStateProvider.config.stores, 'fleetRoster'), 'the cockpit declares no roster store').toBe(false);
        gridKeys.forEach(key => expect(Object.hasOwn(CockpitStateProvider.config.data, key), `the cockpit declares no ${key}`).toBe(false))
    });

    test('authors the Accounts intent listener and FleetCockpit reference at the shared owner', () => {
        const
            shellConfig  = Viewport.config.items.find(item => item.reference === 'shell'),
            fleetConfig  = shellConfig.items.find(item => item.header.route === '/fleet'),
            accountsHost = shellConfig.items.find(item => item.header.route === '/accounts'),
            accounts     = accountsHost.items.find(item => item.reference === 'accounts');

        expect(fleetConfig.reference).toBe('fleet-cockpit');
        expect(accounts.listeners).toEqual({
            agentDefinitionAccepted   : 'up.onAgentDefinitionAccepted',
            repositoryOperationSettled: 'up.onRepositoryOperationSettled'
        })
    });

    test('refreshes the separate Fleet roster only for a valid accepted definition', async () => {
        const
            calls   = [],
            // the REAL cockpit's surface over a stubbed controller: a hand-written cockpit once kept
            // answering for a method the class had lost, and the handler failed closed on every call
            cockpit = Object.assign(Object.create(FleetCockpit.prototype), {
                getController: () => ({loadRoster: async () => calls.push('loadRoster')})
            }),
            stub    = {getReference: reference => reference === 'fleet-cockpit' ? cockpit : null};

        await expect(Viewport.prototype.onAgentDefinitionAccepted.call(stub, {agent: {id: 'resident-42'}}))
            .resolves.toBe(true);
        expect(calls).toEqual(['loadRoster']);

        await expect(Viewport.prototype.onAgentDefinitionAccepted.call(stub, {agent: {}}))
            .resolves.toBe(false);
        expect(calls).toEqual(['loadRoster'])
    });

    /**
     * @summary Drives the PRODUCTION `initInstanceRoster()` against one stored value and reports both
     * observable effects — what the operator was told, and whether the boot seed was written back.
     *
     * The pair is the point. A reviewer falsifier on the first head deleted the warning branch and
     * left every arm green, because the arms exercised the helper's classification and the caller's
     * read failure but never the edge between them — and the warning itself promised the value was
     * "still on disk" while this same function overwrote it. Splitting those two facts across
     * separate stubs is what let both defects hide.
     * @param {Object} [options]
     * @param {String|null} [options.value=null] Stored value, or `null` for an unset key.
     * @param {Error|null} [options.readError=null] Thrown by the storage read instead of returning.
     * @returns {Promise<{persisted: Boolean, warnings: String[]}>}
     */
    async function runInitInstanceRoster({value = null, readError = null} = {}) {
        const warnings     = [],
              originalLS   = Neo.main?.addon?.LocalStorage,
              originalWarn = console.warn;

        let persisted = false;

        // `resolveFleetUrl()` reads `Neo.config.url.search` when it seeds the boot profile, which the
        // unit harness does not set. Harness scaffolding, downstream of the behaviour under test.
        Neo.config.url              = Neo.config.url || {search: ''};
        Neo.main                    = Neo.main       || {};
        Neo.main.addon              = Neo.main.addon || {};
        Neo.main.addon.LocalStorage = {
            readLocalStorageItem: async () => {
                if (readError) {
                    throw readError
                }

                return {value}
            }
        };
        console.warn = (...args) => warnings.push(args.join(' '));

        const stub = {
            windowId : 1,
            component: {stateProvider: {getStore: () => ({add() {}, get: () => null})}},
            persistInstanceRoster() { persisted = true },
            syncBoundInstance() {}
        };

        try {
            await ViewportController.prototype.initInstanceRoster.call(stub)
        } finally {
            console.warn                = originalWarn;
            Neo.main.addon.LocalStorage = originalLS
        }

        return {persisted, warnings}
    }

    test('#17368: an UNREADABLE store warns, and does not write over the roster it calls recoverable', async () => {
        // The worse half of the defect. The caller collapsed a storage-read failure into `value = null`,
        // which is also what an unset key looks like — so the roster is intact on disk, maximally
        // recoverable, and the operator is told nothing while the UI seeds one instance and appears
        // completely normal.
        const {persisted, warnings} = await runInitInstanceRoster({readError: new Error('storage denied')});

        expect(warnings.some(line => /storage unreadable/.test(line))).toBe(true);
        // The message must tell the operator their instances are missing, not merely that a read
        // failed — the actionable fact is what they are no longer seeing.
        expect(warnings.some(line => /configured instances/.test(line))).toBe(true);
        expect(persisted).toBe(false)
    });

    test('#17368: BOTH malformed envelope shapes reach the operator, and neither is written over', async () => {
        const unparseable = await runInitInstanceRoster({value: '{not json'}),
              notAnArray  = await runInitInstanceRoster({value: '{"profiles":[]}'});

        expect(unparseable.warnings.some(line => /stored value is unparseable/ .test(line))).toBe(true);
        expect(notAnArray .warnings.some(line => /stored value is not-an-array/.test(line))).toBe(true);

        // Both messages promise the value survives. These two assertions are what make that promise
        // true: without them the seed write lands milliseconds after the sentence, and the warning
        // becomes a receipt for the destruction rather than a route to recovery.
        expect(unparseable.persisted).toBe(false);
        expect(notAnArray .persisted).toBe(false);

        // A stored empty string is a value somebody WROTE, and `JSON.parse('')` throws. Admitting it
        // to the absent branch would rebuild the conflation this change removes, one state over.
        const emptyString = await runInitInstanceRoster({value: ''});

        expect(emptyString.warnings.some(line => /stored value is unparseable/.test(line))).toBe(true);
        expect(emptyString.persisted).toBe(false)
    });

    test('#17368 CONTROL: an absent key and a valid empty roster stay quiet AND still seed to disk', async () => {
        // Two controls in one, guarding opposite over-corrections. Without the quiet half, the arms
        // above are satisfied by a build that warns at every startup. Without the persisted half,
        // they are satisfied by a build that simply stopped writing — which would break first-boot
        // seeding outright while every damage assertion above still went green.
        const absent = await runInitInstanceRoster({value: null}),
              // Valid JSON, valid array, zero rows: the honest empty roster. `null` alone cannot
              // separate "no key" from "nothing readable", so the empty ARRAY is the real control.
              empty  = await runInitInstanceRoster({value: '[]'});

        expect(absent.warnings.filter(line => /instance roster/.test(line))).toEqual([]);
        expect(empty .warnings.filter(line => /instance roster/.test(line))).toEqual([]);
        expect(absent.persisted).toBe(true);
        expect(empty .persisted).toBe(true)
    });

    test('fails closed when the Fleet cockpit is absent', async () => {
        const stub = {getReference: () => null};

        await expect(Viewport.prototype.onAgentDefinitionAccepted.call(stub, {agent: {id: 'resident-42'}}))
            .resolves.toBe(false)
    });

    test('switchToProfile answers an endpoint the bridge refuses as a verdict: a remote row resolves false and touches no state — never a throw that strands the switcher in "starting"', async () => {
        const
            writes     = [],
            controller = Object.assign(Object.create(ViewportController.prototype), {
                component   : {stateProvider: {setData: data => writes.push(data)}},
                getReference: () => null
            });

        await expect(controller.switchToProfile({canonicalEndpoint: 'https://switcher-test.example/fleet'}))
            .resolves.toBe(false);

        expect(writes, 'nothing was bound, so nothing changes').toEqual([])
    });

    /**
     * @summary A controller over the REAL cockpit's surface: only the cockpit's `getController` and
     * the controller's own collaborators are stubbed, so a method the class lacks throws here as it
     * does in the app.
     * @param {Object} options
     * @param {String[]} options.calls  Receives the cockpit-side calls.
     * @param {Object[]} options.writes Receives the provider writes.
     * @returns {Object} The controller.
     */
    function createControllerOverRealCockpit({calls, writes}) {
        const cockpit = Object.assign(Object.create(FleetCockpit.prototype), {
            getController: () => ({reconnectFleet: () => calls.push('reconnectFleet')})
        });

        return Object.assign(Object.create(ViewportController.prototype), {
            component                : {stateProvider: {setData: data => writes.push(data)}},
            getReference             : reference => reference === 'fleet-cockpit' ? cockpit : null,
            nightshiftWriteGeneration: 0,
            pushTearOutTitles        : () => calls.push('pushTearOutTitles'),
            syncBoundInstance        : () => calls.push('syncBoundInstance')
        })
    }

    test('an instance switch re-drives the cockpit and settles its verdict — it never stays "starting"', async () => {
        const
            calls      = [],
            writes     = [],
            controller = createControllerOverRealCockpit({calls, writes}),
            original   = globalThis.AgentOS;

        try {
            // bearer-less and deliberate: the fail-closed bridge is published, verification answers false
            await expect(controller.switchToProfile({canonicalEndpoint: 'http://127.0.0.1:8083/fleet'}))
                .resolves.toBe(false)
        } finally {
            globalThis.AgentOS = original
        }

        expect(calls).toEqual(['syncBoundInstance', 'pushTearOutTitles', 'reconnectFleet']);
        // the switch also retires the operator presence the left target answered
        expect(writes).toEqual([{instanceState: 'starting', operatorPresence: FleetAdmission.operatorPresenceOf(null)}, {instanceState: 'off'}])
    });

    test('under shell custody a switch or a connect answers false and the shell bridge stays published (#241)', async () => {
        const
            calls      = [],
            writes     = [],
            controller = createControllerOverRealCockpit({calls, writes}),
            original   = globalThis.AgentOS,
            shell      = {credentialIngress: 'shell', profileId: null},
            record     = {canonicalEndpoint: 'http://127.0.0.1:8083/fleet', profileId: 'fleet-profile:v1:http://127.0.0.1:8083/fleet'},
            source     = {};

        controller.component.stateProvider.getStore = () => ({get: () => record});

        try {
            globalThis.AgentOS = {fleet: {registryBridge: shell}};

            await expect(controller.switchToProfile(record)).resolves.toBe(false);
            await controller.onConnectInstance({profileId: record.profileId, bearerToken: 'a'.repeat(43), source});

            expect(globalThis.AgentOS.fleet.registryBridge).toBe(shell)
        } finally {
            globalThis.AgentOS = original
        }

        expect(source.notice?.tone).toBe('refused');
        expect(calls, 'nothing re-drives: nothing was bound').toEqual([]);
        expect(writes).toEqual([])
    });

    test('a connected tenant re-drives the cockpit after its success notice', async () => {
        const
            calls      = [],
            controller = createControllerOverRealCockpit({calls, writes: []}),
            original   = globalThis.AgentOS,
            source     = {};

        globalThis.AgentOS = {fleet: {registryBridge: {connectTenant: async () => ({id: 'tenant-7', status: 'connected'})}}};

        try {
            await controller.onConnectPlane({credential: 'forge-credential', source, tenantUrl: 'https://forge.example/acme'})
        } finally {
            globalThis.AgentOS = original
        }

        expect(source.notice).toEqual({tone: 'ok', text: 'tenant connected — tenant-7'});
        expect(calls).toEqual(['reconnectFleet'])
    });

    test('a PAT the shell put to use without a relaunch re-drives the cockpit and hides a mounted setup card', () => {
        const
            calls      = [],
            writes     = [],
            card       = {hidden: false},
            controller = createControllerOverRealCockpit({calls, writes}),
            baseGetRef = controller.getReference;

        controller.getReference = reference => reference === 'plane-setup' ? card : baseGetRef.call(controller, reference);

        controller.onSetupConnected();

        expect(calls).toEqual(['reconnectFleet']);
        expect(card.hidden).toBe(true);
        expect(writes, 'the shell holds a record now').toEqual([{shellPlaneConfigured: true}]);

        controller.getReference = baseGetRef;
        controller.onSetupConnected();

        expect(calls).toEqual(['reconnectFleet', 'reconnectFleet'])
    });

    test('every method the Viewport and its controller call on the cockpit exists on the real class', () => {
        ['getDetachedWindowIds', 'loadRoster', 'pushVesselTitles', 'reconnectFleet', 'syncVesselTheme'].forEach(method => {
            expect(typeof FleetCockpit.prototype[method], method).toBe('function')
        })
    });

    /**
     * The engine's `fire` stamps the firer's ID onto every object-format event, so the manager's
     * intents reach these handlers with `source` as a STRING; each handler writes its notice onto
     * the instance, so it resolves it first. A registered stand-in is the manager: `Neo.getComponent`
     * must find it by id, exactly as it finds the real drawer.
     */
    test.describe('instance manager intents — `source` arrives as the firer\'s id', () => {
        let manager;

        const makeController = ({calls, records = {}, boundProfileId = null, verified = true}) => Object.assign(Object.create(ViewportController.prototype), {
            component: {stateProvider: {
                getData : key => key === 'boundProfileId' ? boundProfileId : null,
                getStore: name => name === 'fleetInstances' ? {
                    get   : id => records[id] ?? null,
                    add   : record => calls.push(['add', record.profileId]),
                    remove: record => calls.push(['remove', record.profileId])
                } : null
            }},
            getReference         : () => null,
            persistInstanceRoster: () => calls.push(['persist']),
            switchToProfile      : async (record, opts) => { calls.push(['switch', record.profileId, opts.bearerToken]); return verified }
        });

        test.beforeEach(() => {
            manager = Neo.create(Neo.ns('Neo.component.Base'), {id: 'seam-instance-manager'});
            manager.onClearClick       = () => manager.cleared = (manager.cleared ?? 0) + 1;
            manager.updateInstanceList = () => manager.refreshed = (manager.refreshed ?? 0) + 1
        });

        test.afterEach(() => {
            manager.destroy();
            manager = null
        });

        test('Add: the row is added, the editor cleared and the notice lands on the manager instance', () => {
            const calls = [], controller = makeController({calls});

            controller.onSaveInstance({endpoint: 'http://127.0.0.1:8096/fleet', label: 'second', source: manager.id});

            expect(calls.map(call => call[0])).toEqual(['add', 'persist']);
            expect(manager.cleared, 'the editor cleared through the instance').toBe(1);
            expect(manager.refreshed, 'the roster consumers re-rendered through the instance').toBe(1);
            expect(manager.notice?.tone).toBe('ok');
            expect(manager.notice?.text).toMatch(/^added — /)
        });

        test('Connect + switch: the bearer reaches the custody switch and the verdict lands on the instance', async () => {
            const calls = [], records = {p1: {profileId: 'p1', canonicalEndpoint: 'http://127.0.0.1:8095/fleet'}};

            await makeController({calls, records}).onConnectInstance({profileId: 'p1', bearerToken: 'process-bearer', source: manager.id});

            expect(calls).toEqual([['switch', 'p1', 'process-bearer']]);
            expect(manager.notice).toEqual({tone: 'ok', text: 'connected — custody verified, ingress retired'});

            // no bearer: refused on the instance, no switch attempted
            calls.length = 0;
            await makeController({calls, records}).onConnectInstance({profileId: 'p1', bearerToken: null, source: manager.id});

            expect(calls).toEqual([]);
            expect(manager.notice?.tone).toBe('refused')
        });

        test('Retire: an unbound row leaves, the bound one refuses — both notices on the instance', () => {
            const calls = [], records = {p1: {profileId: 'p1'}};

            makeController({calls, records}).onRetireInstance({profileId: 'p1', source: manager.id});

            expect(calls).toEqual([['remove', 'p1'], ['persist']]);
            expect(manager.notice).toEqual({tone: 'ok', text: 'retired'});
            expect(manager.refreshed).toBe(1);

            calls.length = 0;
            makeController({calls, records, boundProfileId: 'p1'}).onRetireInstance({profileId: 'p1', source: manager.id});

            expect(calls).toEqual([]);
            expect(manager.notice?.tone).toBe('refused')
        });

        test('Probe: the reachability verdict lands on the instance', async () => {
            const priorFetch = globalThis.fetch, records = {p1: {profileId: 'p1', canonicalEndpoint: 'http://127.0.0.1:8095/fleet'}};

            globalThis.fetch = async () => ({status: 401});

            try {
                await makeController({calls: [], records}).onProbeInstance({profileId: 'p1', source: manager.id})
            } finally {
                globalThis.fetch = priorFetch
            }

            expect(manager.notice).toEqual({tone: 'ok', text: 'reachable — HTTP 401 (authentication required)'})
        });

        test('Plane admission: the tenant verdict lands on the instance (the instance form still passes through)', async () => {
            const original = globalThis.AgentOS, direct = {};

            globalThis.AgentOS = {fleet: {registryBridge: {connectTenant: async () => ({status: 'rejected', reason: 'forge said no'})}}};

            try {
                const controller = makeController({calls: []});

                await controller.onConnectPlane({credential: 'c', source: manager.id, tenantUrl: 'https://forge.example/acme'});
                await controller.onConnectPlane({credential: 'c', source: direct, tenantUrl: 'https://forge.example/acme'})
            } finally {
                globalThis.AgentOS = original
            }

            expect(manager.notice).toEqual({tone: 'refused', text: 'forge said no'});
            expect(direct.notice).toEqual({tone: 'refused', text: 'forge said no'})
        })
    });

    test('wireFleetBridge stamps the endpoint\'s canonical profile identity onto the injected bridge; an explicit identity passes through', () => {
        const
            original    = globalThis.AgentOS,
            bearerToken = 'A'.repeat(43),
            url         = 'http://127.0.0.1:8095/fleet',
            controller  = Object.create(ViewportController.prototype);

        try {
            expect(controller.wireFleetBridge({url, bearerToken})).toBe(true);
            expect(globalThis.AgentOS.fleet.registryBridge.profileId, 'the custody switch\'s own identity contract').toBe(deriveFleetProfileId(url));
            expect(globalThis.AgentOS.fleet.registryBridge.selected).toBe(true);

            // the same endpoint wired again is the same target — one identity, not a new one
            controller.wireFleetBridge({url, bearerToken});
            expect(globalThis.AgentOS.fleet.registryBridge.profileId).toBe(deriveFleetProfileId(url));

            // a caller that already holds the identity keeps it
            controller.wireFleetBridge({url, bearerToken, profileId: 'fleet-profile:v1:explicit'});
            expect(globalThis.AgentOS.fleet.registryBridge.profileId).toBe('fleet-profile:v1:explicit')
        } finally {
            globalThis.AgentOS = original
        }
    })
});

test.describe('AgentOS.view.ViewportController — the Nightshift toggle writes the plane\'s record (#929)', () => {
    const
        since  = '2026-11-12T06:02:00.000Z',
        until  = '2026-11-12T14:02:00.000Z',
        record = {mode: 'away', since, until, setBy: 'AGENT:@tobiu'};

    /**
     * @summary A controller over recording stand-ins: the provider's writes, the cockpit's re-read and the
     * toggle's refusal, with the bridge installed on the global slot the controller reads.
     * @param {Object|null} registryBridge
     * @returns {{calls: String[], controller: AgentOS.view.ViewportController, toggle: Object, writes: Object[]}}
     */
    function makeController(registryBridge) {
        const
            calls  = [],
            writes = [],
            toggle = {writeError: null, set(values) { Object.assign(this, values) }},
            refs   = {
                'fleet-cockpit'    : {loadRoster: () => calls.push('loadRoster'), reconnectFleet: () => calls.push('reconnectFleet')},
                'nightshift-button': toggle
            };

        globalThis.AgentOS = {fleet: {registryBridge}};

        return {
            calls,
            toggle,
            writes,
            controller: Object.assign(Object.create(ViewportController.prototype), {
                component                : {stateProvider: {setData: data => writes.push(data)}},
                getReference             : reference => refs[reference] ?? null,
                nightshiftWriteGeneration: 0
            })
        }
    }

    let original;

    test.beforeEach(() => {
        original = globalThis.AgentOS
    });

    test.afterEach(() => {
        globalThis.AgentOS = original
    });

    test('the product bar seats the toggle left of the theme switch, bound to the provider record, its intent routed here', () => {
        const
            bar    = Viewport.config.items.find(item => item.ntype === 'toolbar'),
            index  = bar.items.findIndex(item => item.reference === 'nightshift-button'),
            toggle = bar.items[index];

        expect(bar.items[index + 1].reference, 'the theme switch closes the bar').toBe('theme-switch-button');
        expect(toggle.bind.operatorPresence({operatorPresence: 'the leaf'})).toBe('the leaf');
        expect(toggle.listeners).toEqual({nightshiftchange: 'onNightshiftChange'});
        expect(typeof ViewportController.prototype.onNightshiftChange).toBe('function');

        // the declared leaf is the blank the roster admission and a target retirement write
        expect(Viewport.config.stateProvider.data.operatorPresence).toEqual(FleetAdmission.operatorPresenceOf(null))
    });

    test('a write lands: one verb call, the answered record shown at once, then the roster re-read', async () => {
        const requests = [];
        const {calls, controller, toggle, writes} = makeController({
            setOperatorPresence: async params => { requests.push(params); return {operatorPresence: record, changed: true, notice: {messageId: 'm'}} }
        });

        expect(await controller.onNightshiftChange({mode: 'away', until})).toBe(true);

        expect(requests).toEqual([{mode: 'away', until}]);
        expect(writes).toEqual([{operatorPresence: {expired: false, mode: 'away', since, until}}]);
        expect(calls, 'the re-read fences any answer read before the click').toEqual(['loadRoster']);
        expect(toggle.writeError).toBeNull();

        // switching off carries no `until`
        await controller.onNightshiftChange({mode: 'present'});

        expect(requests[1]).toEqual({mode: 'present'})
    });

    test('a write that does not land leaves the record as it was and names why on the toggle', async () => {
        const cases = [
            [null,                                                                                        'this Fleet does not offer it yet'],
            [{setOperatorPresence: async () => { throw Object.assign(new Error('Authorization: Bearer secret'), {fleetWireState: 'refused'}) }}, 'the Fleet refused it'],
            [{setOperatorPresence: async () => ({status: 'not-wired', reason: 'fleet: operator presence writer not wired'})}, 'the Fleet has no plane writer for it'],
            [{setOperatorPresence: async () => ({changed: true})},                                       'the Fleet answered without the record']
        ];

        for (const [bridge, refusal] of cases) {
            const {calls, controller, toggle, writes} = makeController(bridge);

            expect(await controller.onNightshiftChange({mode: 'away'})).toBe(false);
            expect(toggle.writeError).toBe(refusal);
            expect(writes, refusal).toEqual([]);
            expect(calls, refusal).toEqual([])
        }
    });

    test('an answer overtaken by a later click or by a switch to another target lands nowhere', async () => {
        const
            pending = [],
            bridge  = {setOperatorPresence: () => new Promise(resolve => pending.push(resolve))},
            {calls, controller, toggle, writes} = makeController(bridge);

        // two clicks in flight: the later answer lands, the earlier one arriving after it changes nothing
        const
            first  = controller.onNightshiftChange({mode: 'away'}),
            second = controller.onNightshiftChange({mode: 'present'});

        pending[1]({operatorPresence: {mode: 'present', since: null, until: null}, changed: true});
        pending[0]({operatorPresence: record, changed: true});

        expect(await second).toBe(true);
        expect(await first, 'the overtaken answer').toBe(false);
        expect(writes).toEqual([{operatorPresence: FleetAdmission.operatorPresenceOf({mode: 'present'})}]);

        // a refusal and a record from a target the cockpit has left: neither lands
        const away = controller.onNightshiftChange({mode: 'away'});

        globalThis.AgentOS = {fleet: {registryBridge: {setOperatorPresence: bridge.setOperatorPresence}}};
        pending[2]({operatorPresence: record, changed: true});

        expect(await away).toBe(false);
        expect(writes).toHaveLength(1);
        expect(calls).toEqual(['loadRoster']);
        expect(toggle.writeError).toBeNull()
    });

    test('a switch to another target retires the record and the last refusal', async () => {
        const {controller, toggle, writes} = makeController(null);

        await controller.onNightshiftChange({mode: 'away'});
        expect(toggle.writeError, 'this Fleet offers no verb').toBe('this Fleet does not offer it yet');

        // bearer-less and deliberate: the fail-closed bridge is published and verification answers false
        Object.assign(controller, {pushTearOutTitles: () => {}, syncBoundInstance: () => {}});
        await controller.switchToProfile({canonicalEndpoint: 'http://127.0.0.1:8083/fleet'});

        expect(toggle.writeError).toBeNull();
        expect(writes[0]).toEqual({instanceState: 'starting', operatorPresence: FleetAdmission.operatorPresenceOf(null)})
    });

    test('the locked Fleet contract carries the verb the toggle writes through', async () => {
        const {installFleetBridge} = await import('../../../../../apps/agentos/fleet/installFleetBridge.mjs');

        expect(typeof installFleetBridge({credentialIngress: 'shell', send: async () => ({}), target: {}}).setOperatorPresence).toBe('function')
    })
});

test.describe('AgentOS.view.ViewportController — cross-window theme reveal and boot themeStorageKey (#1312)', () => {
    /**
     * @summary Builds a controller over a real `FleetCockpit` prototype whose detached vessel registry
     * mixes live `AgentOSWidget` windows (with a duplicate across owners and connections), a destroyed
     * vessel, and an unrelated app, so `getDetachedWindowIds()` and `syncVesselTheme()` run real code.
     * @param {Object} [options]
     * @param {String} [options.initialTheme='neo-theme-neo-dark']
     * @returns {Object}
     */
    function createThemeHarness({initialTheme = 'neo-theme-neo-dark'} = {}) {
        let currentTheme = initialTheme;

        const
            events       = [],
            vesselViews  = {
                liveA    : {isDestroyed: false, theme: initialTheme},
                liveB    : {isDestroyed: false, theme: initialTheme},
                destroyed: {isDestroyed: true,  theme: initialTheme},
                otherApp : {isDestroyed: false, theme: initialTheme}
            },
            injectedApps = {
                'win-vessel-1' : {name: 'AgentOSWidget', mainView: vesselViews.liveA},
                'win-vessel-2' : {name: 'AgentOSWidget', mainView: vesselViews.liveB},
                'win-destroyed': {name: 'AgentOSWidget', mainView: vesselViews.destroyed},
                'win-other-app': {name: 'OtherApp',      mainView: vesselViews.otherApp}
            },
            priorApps    = Object.fromEntries(Object.keys(injectedApps).map(id => [id, Neo.apps[id]])),
            cockpit      = Object.create(FleetCockpit.prototype, {
                id           : {value: 'cockpit-theme-test'},
                nativeWindows: {value: {
                    ownerEntries     : id => id === 'cockpit-theme-test'
                        ? [['k1', {windowId: 'win-vessel-1'}], ['k2', {windowId: 'win-destroyed'}], ['k3', {windowId: 'win-other-app'}]]
                        : [],
                    connectionEntries: id => id === 'cockpit-theme-test'
                        ? [['k1', {windowId: 'win-vessel-1'}], ['k4', {windowId: 'win-vessel-2'}]]
                        : []
                }}
            }),
            controller   = Object.assign(Object.create(ViewportController.prototype), {
                component   : {getTheme: () => currentTheme},
                getReference: reference => reference === 'fleet-cockpit' ? cockpit : null,
                setTheme    : theme => {
                    currentTheme = theme;
                    events.push(['setTheme', theme]);
                    cockpit.syncVesselTheme(theme)
                },
                windowId    : 'win-main'
            });

        Object.assign(Neo.apps, injectedApps);

        return {
            cockpit,
            controller,
            events,
            vesselViews,
            cleanup: () => {
                for (const [id, value] of Object.entries(priorApps)) {
                    if (value === undefined) {
                        delete Neo.apps[id]
                    } else {
                        Neo.apps[id] = value
                    }
                }
            }
        }
    }

    test('onSwitchTheme delegates to WindowManager.startReveal with detached AgentOSWidget windowIds and coordinates, then flips theme', async () => {
        const
            harness       = createThemeHarness(),
            originalStart = WindowManager.startReveal;

        WindowManager.startReveal = async params => {
            harness.events.push(['startReveal', params]);
            return true
        };

        try {
            await harness.controller.onSwitchTheme({detail: 1, clientX: 420, clientY: 24, pointerType: 'mouse'});

            expect(harness.events).toStrictEqual([
                ['startReveal', {delay: 100, windowId: 'win-main', windowIds: ['win-vessel-1', 'win-vessel-2'], x: 420, y: 24}],
                ['setTheme', 'neo-theme-neo-light']
            ]);
            expect(harness.vesselViews.liveA.theme).toBe('neo-theme-neo-light');
            expect(harness.vesselViews.liveB.theme).toBe('neo-theme-neo-light');
            expect(harness.vesselViews.destroyed.theme, 'destroyed vessel is skipped').toBe('neo-theme-neo-dark');
            expect(harness.vesselViews.otherApp.theme, 'unrelated app is skipped').toBe('neo-theme-neo-dark');

            // Absent coordinates omit both x and y so the reveal cross-fades cleanly
            harness.events.length = 0;
            await harness.controller.onSwitchTheme({});

            expect(harness.events).toStrictEqual([
                ['startReveal', {delay: 100, windowId: 'win-main', windowIds: ['win-vessel-1', 'win-vessel-2']}],
                ['setTheme', 'neo-theme-neo-dark']
            ])
        } finally {
            WindowManager.startReveal = originalStart;
            harness.cleanup()
        }
    });

    test('onSwitchTheme omits reveal coordinates for detail: 0 keyboard clicks while retaining genuine pointer clicks at (0, 0)', async () => {
        const
            harness       = createThemeHarness(),
            originalStart = WindowManager.startReveal;

        WindowManager.startReveal = async params => {
            harness.events.push(['startReveal', params]);
            return true
        };

        try {
            // Native Enter/Space activation on a button dispatches click with detail 0 and (0, 0)
            await harness.controller.onSwitchTheme({detail: 0, clientX: 0, clientY: 0, pointerType: ''});

            const [, keyboardReveal] = harness.events[0];

            expect(keyboardReveal).toStrictEqual({
                delay    : 100,
                windowId : 'win-main',
                windowIds: ['win-vessel-1', 'win-vessel-2']
            });
            expect(Object.hasOwn(keyboardReveal, 'x')).toBe(false);
            expect(Object.hasOwn(keyboardReveal, 'y')).toBe(false);
            expect(harness.events[1]).toEqual(['setTheme', 'neo-theme-neo-light']);

            // Genuine pointer click at viewport origin (0, 0) preserves both coordinates
            harness.events.length = 0;
            await harness.controller.onSwitchTheme({detail: 1, clientX: 0, clientY: 0, pointerType: 'mouse'});

            expect(harness.events).toStrictEqual([
                ['startReveal', {delay: 100, windowId: 'win-main', windowIds: ['win-vessel-1', 'win-vessel-2'], x: 0, y: 0}],
                ['setTheme', 'neo-theme-neo-dark']
            ]);

            // Any detail: 0 activation omits coordinates even if non-zero client coordinates arrive
            harness.events.length = 0;
            await harness.controller.onSwitchTheme({detail: 0, clientX: 120, clientY: 40, pointerType: ''});

            expect(harness.events).toStrictEqual([
                ['startReveal', {delay: 100, windowId: 'win-main', windowIds: ['win-vessel-1', 'win-vessel-2']}],
                ['setTheme', 'neo-theme-neo-light']
            ])
        } finally {
            WindowManager.startReveal = originalStart;
            harness.cleanup()
        }
    });

    test('onSwitchTheme honors prefersReducedMotion natively without calling DomAccess.startViewTransition, and still flips theme', async () => {
        const
            harness             = createThemeHarness(),
            originalReduced     = Neo.config.prefersReducedMotion,
            originalMain        = Neo.main,
            originalDomAccess   = Neo.main?.DomAccess;

        let transitionCalls = 0;

        Neo.config.prefersReducedMotion = true;
        Neo.main                        = Neo.main || {};
        Neo.main.DomAccess              = {
            startViewTransition: async () => {
                transitionCalls++;
                return true
            }
        };

        try {
            expect(await WindowManager.startReveal({delay: 100, windowId: 'win-main', windowIds: ['win-vessel-1'], x: 10, y: 20})).toBe(false);

            await harness.controller.onSwitchTheme({clientX: 120, clientY: 30});

            expect(transitionCalls).toBe(0);
            expect(harness.events).toEqual([['setTheme', 'neo-theme-neo-light']])
        } finally {
            Neo.config.prefersReducedMotion = originalReduced;

            if (originalMain === undefined) {
                delete Neo.main
            } else if (originalDomAccess === undefined) {
                delete Neo.main.DomAccess
            } else {
                Neo.main.DomAccess = originalDomAccess
            }

            harness.cleanup()
        }
    });

    test('onSwitchTheme catches a rejected WindowManager.startReveal transport call and still flips theme', async () => {
        const
            harness       = createThemeHarness(),
            originalStart = WindowManager.startReveal;

        WindowManager.startReveal = async () => {
            throw new Error('window transport unavailable')
        };

        try {
            await harness.controller.onSwitchTheme({clientX: 80, clientY: 16});

            expect(harness.events).toEqual([['setTheme', 'neo-theme-neo-light']])
        } finally {
            WindowManager.startReveal = originalStart;
            harness.cleanup()
        }
    });

    test('apps/agentos/neo-config.json declares themeStorageKey=agentosTheme and resolveStartTheme boots dark-first or stored light', () => {
        const
            configPath = new URL('../../../../../apps/agentos/neo-config.json', import.meta.url),
            appConfig  = JSON.parse(readFileSync(configPath, 'utf8'));

        expect(appConfig.themeStorageKey).toBe('agentosTheme');
        expect(appConfig.themes).toEqual(['neo-theme-neo-dark', 'neo-theme-neo-light']);

        // Fresh profile boots dark-first regardless of OS preference
        expect(resolveStartTheme({prefersDarkTheme: false, storedTheme: null, themes: appConfig.themes})).toBe('neo-theme-neo-dark');
        expect(resolveStartTheme({prefersDarkTheme: true,  storedTheme: null, themes: appConfig.themes})).toBe('neo-theme-neo-dark');

        // Returning light-theme preference resolves before first paint even on a dark OS
        expect(resolveStartTheme({prefersDarkTheme: false, storedTheme: 'neo-theme-neo-light', themes: appConfig.themes})).toBe('neo-theme-neo-light');
        expect(resolveStartTheme({prefersDarkTheme: true,  storedTheme: 'neo-theme-neo-light', themes: appConfig.themes})).toBe('neo-theme-neo-light');

        // onComponentConstructed uses synchronous storedTheme when themeStorageKey is active without redundant LocalStorage IPC
        const
            originalWindowConfigs = Neo.windowConfigs,
            addon                 = Neo.ns('Neo.main.addon', true),
            originalLS            = addon.LocalStorage,
            applied               = [];

        let storageReads = 0;

        addon.LocalStorage = {
            readLocalStorageItem: async () => {
                storageReads++;
                return {value: null}
            }
        };
        Neo.windowConfigs = {...(originalWindowConfigs || {})};

        const runConstruct = windowConfig => {
            Neo.windowConfigs['win-boot-test'] = windowConfig;
            const controller = Object.assign(Object.create(ViewportController.prototype), {
                component         : {getTheme: () => resolveStartTheme(windowConfig)},
                initInstanceRoster: () => {},
                mountPlaneSetup   : () => {},
                setTheme          : (theme, updateStorage) => applied.push([theme, updateStorage]),
                syncShellBinding  : () => {},
                windowId          : 'win-boot-test'
            });

            controller.onComponentConstructed()
        };

        try {
            // Fresh profile with light OS: leaves dark-first boot baseline untouched (no visual-golden icon drift)
            runConstruct({prefersDarkTheme: false, storedTheme: null, themes: appConfig.themes, themeStorageKey: appConfig.themeStorageKey});
            expect(applied).toEqual([]);
            expect(storageReads).toBe(0);

            // Stored light theme: synced immediately without writing back or triggering async LocalStorage IPC
            runConstruct({prefersDarkTheme: true, storedTheme: 'neo-theme-neo-light', themes: appConfig.themes, themeStorageKey: appConfig.themeStorageKey});
            expect(applied).toEqual([['neo-theme-neo-light', false]]);
            expect(storageReads).toBe(0)
        } finally {
            addon.LocalStorage = originalLS;
            Neo.windowConfigs  = originalWindowConfigs
        }
    })
});

test.describe('AgentOS.view.ViewportController — switchToProfile positional record authority', () => {
    test('keeps the first positional profile authoritative over competing or undefined opts.record while forwarding bearerToken and preserving controller overrides', async () => {
        const primary   = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8083/fleet'}),
              competing = createFleetProfile({custodian: 'session-only', endpoint: 'http://127.0.0.1:8099/fleet'}),
              original  = FleetInstanceRoster.switchToProfile,
              forwarded = [],
              controller = Object.create(ViewportController.prototype);

        FleetInstanceRoster.switchToProfile = async (owner, payload) => {
            forwarded.push({owner, payload});
            return true
        };

        try {
            await expect(controller.switchToProfile(primary)).resolves.toBe(true);
            await expect(controller.switchToProfile(primary, {})).resolves.toBe(true);
            await expect(controller.switchToProfile(primary, {bearerToken: 'tok-1'})).resolves.toBe(true);
            await expect(controller.switchToProfile(primary, {bearerToken: 'tok-2', record: competing, extra: 'ignored'})).resolves.toBe(true);
            await expect(controller.switchToProfile(primary, {record: undefined})).resolves.toBe(true);

            expect(forwarded).toEqual([
                {owner: controller, payload: {bearerToken: undefined, record: primary}},
                {owner: controller, payload: {bearerToken: undefined, record: primary}},
                {owner: controller, payload: {bearerToken: 'tok-1',   record: primary}},
                {owner: controller, payload: {bearerToken: 'tok-2',   record: primary}},
                {owner: controller, payload: {bearerToken: undefined, record: primary}}
            ])
        } finally {
            FleetInstanceRoster.switchToProfile = original
        }

        // End-to-end through the real helper: positional primary wins over opts.record and controller hooks still run
        const originalGlobal = globalThis.AgentOS,
              hookCalls      = [],
              writes         = [],
              realController = Object.assign(Object.create(ViewportController.prototype), {
                  component: {
                      stateProvider: {
                          setData: data => writes.push(data)
                      }
                  },
                  getReference   : ref => ref === 'fleet-cockpit' ? {reconnectFleet: () => hookCalls.push('reconnectFleet')} : null,
                  pushTearOutTitles: () => hookCalls.push('pushTearOutTitles'),
                  syncBoundInstance: () => hookCalls.push('syncBoundInstance')
              });

        try {
            globalThis.AgentOS = {};

            await expect(realController.switchToProfile(primary, {record: competing})).resolves.toBe(false);
            expect(globalThis.AgentOS.fleet.registryBridge.profileId).toBe(primary.profileId);
            expect(hookCalls).toEqual(['syncBoundInstance', 'pushTearOutTitles', 'reconnectFleet']);
            expect(writes[0]).toEqual({instanceState: 'starting', operatorPresence: FleetAdmission.operatorPresenceOf(null)});

            hookCalls.length   = 0;
            globalThis.AgentOS = {};

            await expect(realController.switchToProfile(primary, {record: undefined})).resolves.toBe(false);
            expect(globalThis.AgentOS.fleet.registryBridge.profileId).toBe(primary.profileId);
            expect(hookCalls).toEqual(['syncBoundInstance', 'pushTearOutTitles', 'reconnectFleet'])
        } finally {
            globalThis.AgentOS = originalGlobal
        }
    })
});
