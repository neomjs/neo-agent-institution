import {setup} from '../../../../../setup.mjs';

setup({
    neoConfig: {allowVdomUpdatesInTests: true, useDomApiRenderer: true, unitTestMode: true},
    appConfig: {name: 'SetupConnectContainerTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                     '../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import BaseContainer  from '../../../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import StateProvider  from '../../../../../../../node_modules/neo.mjs/src/state/Provider.mjs';
import ConnectContainer    from '../../../../../../../apps/agentos/view/setup/ConnectContainer.mjs';
import PlaneVerdict   from '../../../../../../../apps/agentos/util/PlaneVerdict.mjs';

/**
 * Installs a stand-in for the `WS/ShellPlane` main addon's attach remote, recording every request.
 */
function stubAttachPlane(reply) {
    const requests = [];

    Neo.ns('Neo.main.addon', true).ShellPlane = {
        attachPlane: async request => { requests.push(request); return reply }
    };

    return requests
}

/**
 * The door lives inside the card inside the Viewport, so it is created inside a host here too: a root
 * component would try to mount itself on `document.body` when shown.
 */
function createDoor() {
    const host = Neo.create(BaseContainer, {windowId: 7, items: [{module: ConnectContainer, reference: 'connect-door'}]});

    return {host, door: host.getReference('connect-door')}
}

test.describe('AgentOS.view.setup.ConnectContainer — the setup card\'s connect-to-a-plane door', () => {
    test.afterEach(() => {
        delete Neo.main?.addon?.ShellPlane
    });

    test('the address field follows the shell binding: the connected plane, else the default (#1364)', () => {
        const host = Neo.create(BaseContainer, {
            stateProvider: {
                module: StateProvider,
                data  : {shellPlaneBase: 'https://team.example:8443'}
            },
            items: [{module: ConnectContainer, reference: 'connect-door'}]
        });

        try {
            const
                door  = host.getReference('connect-door'),
                field = door.getReference('plane-base-field');

            expect(field.value).toBe('https://team.example:8443');

            // an empty binding keeps today's address
            host.getStateProvider().setData({shellPlaneBase: null});
            expect(field.value).toBe('http://127.0.0.1:3102');

            // what someone typed stays until the app is connected somewhere else
            field.value = 'http://127.0.0.1:49152';
            expect(field.value).toBe('http://127.0.0.1:49152');

            host.getStateProvider().setData({shellPlaneBase: 'https://other.example:9000'});
            expect(field.value).toBe('https://other.example:9000')
        } finally {
            host.destroy()
        }
    });

    test('a refusal renders its line and re-enables Connect; the request carries only the plane base', async () => {
        const requests     = stubAttachPlane({ok: false, reason: 'rejected', relaunching: false});
        const {host, door} = createDoor();

        await door.onConnectClick();

        expect(requests).toEqual([{planeBase: 'http://127.0.0.1:3102', windowId: 7}]);
        expect(door.getReference('status-line').text).toBe(ConnectContainer.reasonText.rejected);
        expect(door.getReference('connect-button').disabled).toBe(false);
        host.destroy()
    });

    test('an unreachable plane gives a next step and preserves the address for another attempt', async () => {
        const address      = 'http://127.0.0.1:49152',
              requests     = stubAttachPlane({ok: false, reason: 'unreachable', relaunching: false}),
              {host, door} = createDoor(),
              field        = door.getReference('plane-base-field');

        try {
            field.value = address;
            await door.onConnectClick();

            expect(door.getReference('status-line').text)
                .toBe('No plane answered at that address. Bring the plane back or enter another address, then select Connect again.');
            expect(field.value).toBe(address);
            expect(door.getReference('connect-button').disabled).toBe(false);
            expect(requests).toEqual([{planeBase: address, windowId: 7}]);
        } finally {
            host.destroy()
        }
    });

    test('without a shell Connect answers instead of throwing', async () => {
        const {host, door} = createDoor();

        await door.onConnectClick();

        expect(door.getReference('status-line').text).toBe('The plane could not be attached.');
        expect(door.getReference('connect-button').disabled).toBe(false);
        host.destroy()
    });

    test('the addon\'s own no-shell refusal names the browser path', async () => {
        stubAttachPlane({ok: false, reason: 'no-shell', relaunching: false});

        const {host, door} = createDoor();

        await door.onConnectClick();

        expect(door.getReference('status-line').text).toBe(ConnectContainer.reasonText['no-shell']);
        host.destroy()
    });

    test('a PAT the shell put to use without a relaunch says so, fires connected, and re-enables Connect (#843)', async () => {
        stubAttachPlane({ok: true, reason: null, relaunching: false});

        const
            {host, door} = createDoor(),
            heard        = [];

        door.on('connected', () => heard.push('connected'));
        await door.onConnectClick();

        expect(door.getReference('status-line').text).toBe('Connected. The new PAT is in use, and Neo Agent Institution keeps running.');
        expect(door.getReference('connect-button').disabled).toBe(false);
        expect(heard).toEqual(['connected']);
        host.destroy()
    });

    test('a PAT for another account names both accounts; a Fleet that keeps its PAT says so (#843)', async () => {
        stubAttachPlane({expectedIdentity: '@fixture-operator', identity: '@someone-else', ok: false, reason: 'another-account', relaunching: false});

        const {host, door} = createDoor();

        await door.onConnectClick();

        expect(door.getReference('status-line').text).toBe('The plane names that PAT as @someone-else, not @fixture-operator. Nothing was stored.');
        expect(door.getReference('connect-button').disabled).toBe(false);

        stubAttachPlane({ok: false, reason: 'fleet-refused', relaunching: false});
        await door.onConnectClick();

        expect(door.getReference('status-line').text).toBe(ConnectContainer.reasonText['fleet-refused']);

        stubAttachPlane({ok: false, reason: 'fleet-closed', relaunching: false});
        await door.onConnectClick();

        expect(door.getReference('status-line').text, 'a Fleet that can no longer take one names the way to use it')
            .toBe('The running Fleet can no longer take a new PAT and keeps its current one. Nothing was stored. To use this PAT, reopen Neo Agent Institution and connect it again.');
        expect(door.getReference('connect-button').disabled).toBe(false);
        host.destroy()
    });

    test('a successful attach keeps Connect disabled while the shell relaunches', async () => {
        stubAttachPlane({ok: true, reason: null, relaunching: true});

        const {host, door} = createDoor();

        await door.onConnectClick();

        expect(door.getReference('status-line').text).toBe('Connected. The shell restarts to attach.');
        expect(door.getReference('connect-button').disabled).toBe(true);
        host.destroy()
    });

    test('a plane\'s own verdicts read the sentences the spine banner shares, word for word as before', () => {
        expect(ConnectContainer.reasonText).toMatchObject({
            'no-identity': 'The plane accepted that PAT but named no identity for it. Nothing was stored.',
            'not-a-plane': 'That address is not a Neo plane. Nothing was stored.',
            rejected     : 'The plane refused that PAT. Nothing was stored.'
        });

        for (const [verdict, sentence] of Object.entries(PlaneVerdict.sentences)) {
            expect(ConnectContainer.reasonText[verdict].startsWith(sentence), verdict).toBe(true)
        }
    })
});
