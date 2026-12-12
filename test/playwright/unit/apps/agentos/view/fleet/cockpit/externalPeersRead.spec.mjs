import {setup} from '../../../../../../setup.mjs';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: 'FleetCockpitExternalPeersReadTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                     '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';

/**
 * Covers the cockpit-owned external-peer read (`loadExternalPeers`): the shell's declaration joined with each
 * peer's newest tagged record, the read laws (bounded wires counted in flight, the generation fence, an
 * unreadable record that never reads as none), target binding, and that nothing lands outside the peer Store.
 * Prototype-call harness, the shell stubbed on `Neo.main.addon.ShellPlane`, the bridge on `AgentOS.fleet`.
 */
test.describe('Fleet cockpit — the external-peer read (loadExternalPeers)', () => {
    let ExternalPeers, FleetCockpitController, LivenessCadence, Store;

    const instances = [];

    let priorShellPlane;

    test.beforeAll(async () => {
        ExternalPeers          = (await import('../../../../../../../../apps/agentos/store/ExternalPeers.mjs')).default;
        FleetCockpitController = (await import('../../../../../../../../apps/agentos/view/fleet/cockpit/Controller.mjs')).default;
        LivenessCadence        = (await import('../../../../../../../../apps/agentos/util/LivenessCadence.mjs')).default;
        Store                  = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default;

        Neo.ns('Neo.main.addon', true);
        priorShellPlane = Neo.main.addon.ShellPlane
    });

    test.afterEach(() => {
        Neo.main.addon.ShellPlane = priorShellPlane;
        delete globalThis.AgentOS?.fleet;
        instances.splice(0).forEach(instance => !instance.isDestroyed && instance.destroy())
    });

    const declare      = peers => { Neo.main.addon.ShellPlane = {externalPeers: async () => ({peers})} };
    const setBridge    = bridge => { (globalThis.AgentOS ??= {}).fleet = {registryBridge: bridge} };
    const peer         = (alias, extra = {}) => ({alias, channel: `${alias} channel`, link: null, linkOpens: false, ...extra});
    const tagOf        = params => params.taggedConcepts[1];
    const recordOf     = (from, sentAt) => ({messages: [{messageId: `MESSAGE:${from}`, from, sentAt, subject: 'asked ivy for the release notes', to: 'AGENT:*'}], totalCount: 1, truncated: false});

    const makeHost = () => {
        const
            peers  = Neo.create(ExternalPeers),
            roster = Neo.create(Store, {keyProperty: 'agentId', data: [{agentId: 'ada'}]});

        instances.push(peers, roster);

        return Object.assign(Object.create(FleetCockpitController.prototype), {
            component                  : {livenessReadTimeout: 500},
            externalPeersProfileId     : null,
            externalPeersReadGeneration: 0,
            externalPeersReadInFlight  : 0,
            isDestroyed                : false,
            peers,
            resolveProviderStore       : key => ({externalPeers: peers, fleetRoster: roster})[key] ?? null,
            roster,
            windowId                   : 1
        })
    };

    test('the cadence launches the read through the cockpit controller, and caps it on its own in-flight count', () => {
        const {load, inFlight, cap} = LivenessCadence.READS.externalPeers;

        expect(typeof FleetCockpitController.prototype[load]).toBe('function');
        expect(makeHost()[inFlight]).toBe(0);
        expect(cap).toBe(1);
        expect(LivenessCadence.DEFAULT_INTERVALS.externalPeers).toBeGreaterThan(0)
    });

    test('each declared peer lands with its newest record: recorded, none, or unavailable — one tagged observer read per alias', async () => {
        const reads = [];

        declare([peer('ivy'), peer('kai'), peer('lee')]);
        setBridge({fleetMailboxMirror: async params => {
            reads.push(params);

            return {
                'external-peer:ivy': recordOf('@neo-opus-grace', '2026-12-11T21:40:00.000Z'),
                'external-peer:kai': {messages: [], totalCount: 0},
                'external-peer:lee': {status: 'rejected', reason: 'fleet: observer is invalid'}
            }[tagOf(params)]
        }});

        const host = makeHost(), rows = await host.loadExternalPeers();

        expect(reads).toEqual(['ivy', 'kai', 'lee'].map(alias => ({
            limit: 20, observer: {scope: 'all'}, projection: 'compact', taggedConcepts: ['external-peer-exchange', `external-peer:${alias}`]
        })));
        expect(rows.map(({alias, exchangeAt, exchangeBy, exchangeState}) => ({alias, exchangeAt, exchangeBy, exchangeState}))).toEqual([
            {alias: 'ivy', exchangeAt: '2026-12-11T21:40:00.000Z', exchangeBy: '@neo-opus-grace', exchangeState: 'recorded'},
            {alias: 'kai', exchangeAt: null,                       exchangeBy: null,              exchangeState: 'none'},
            {alias: 'lee', exchangeAt: null,                       exchangeBy: null,              exchangeState: 'unavailable'}
        ]);
        expect(host.peers.getCount()).toBe(3);
        expect(host.peers.get('ivy').exchangeBy).toBe('@neo-opus-grace');
        expect(host.roster.getCount(), 'nothing lands in the seat Store').toBe(1);
        expect(host.externalPeersReadInFlight, 'every wire released its slot').toBe(0)
    });

    test('the record is the newest broadcast carrying both tags: newer direct messages and alias-only rows are skipped, and a page that may hide a broadcast reads unavailable', async () => {
        // The Brain observer's contract: every tag required, direct messages admitted, newest first, the limit applied
        // after the filter, and `truncated` when rows lie beyond the page. Its rows carry `to`, never their tags.
        const
            both    = ['external-peer-exchange', 'external-peer:ivy'],
            row     = (from, minute, to, tags = both) => ({from, sentAt: `2026-12-11T21:${String(minute).padStart(2, '0')}:00.000Z`, tags, to}),
            observe = rows => ({limit, taggedConcepts}) => {
                const hits = rows.filter(({tags}) => taggedConcepts.every(tag => tags.includes(tag))).sort((a, b) => b.sentAt.localeCompare(a.sentAt));

                return {messages: hits.slice(0, limit).map(({tags, ...message}) => message), totalCount: hits.length, truncated: hits.length > limit}
            },
            stateOf = async rows => {
                setBridge({fleetMailboxMirror: observe(rows)});
                await host.loadExternalPeers();

                const {exchangeAt, exchangeBy, exchangeState} = host.peers.get('ivy');

                return {exchangeAt, exchangeBy, exchangeState}
            },
            host    = makeHost();

        declare([peer('ivy')]);

        expect(await stateOf([
            row('@neo-opus-grace', 40, 'AGENT:*'),
            row('@neo-opus-ada',   50, '@neo-gpt-emmy'),
            row('@neo-opus-vega',  55, 'AGENT:*', ['external-peer:ivy'])
        ]), 'a newer direct message with both tags, and a newer broadcast missing the exchange tag, are no record').toEqual({
            exchangeAt: '2026-12-11T21:40:00.000Z', exchangeBy: '@neo-opus-grace', exchangeState: 'recorded'
        });

        expect((await stateOf([row('@neo-opus-ada', 50, '@neo-gpt-emmy')])).exchangeState, 'a page holding every match, and no broadcast').toBe('none');

        const directs = Array.from({length: 20}, (_, minute) => row('@neo-opus-ada', 20 + minute, '@neo-gpt-emmy'));

        expect((await stateOf([...directs, row('@neo-opus-grace', 1, 'AGENT:*')])).exchangeState, 'a broadcast beyond a full page of direct messages').toBe('unavailable')
    });

    test('a bridge without the mirror verb, or a read that throws, leaves each record unavailable — never "none"', async () => {
        declare([peer('ivy')]);

        const unwired = makeHost();
        await unwired.loadExternalPeers();
        expect(unwired.peers.get('ivy').exchangeState).toBe('unavailable');

        setBridge({fleetMailboxMirror: () => { throw new Error('boom') }});

        const throwing = makeHost();
        await throwing.loadExternalPeers();
        expect(throwing.peers.get('ivy').exchangeState).toBe('unavailable');
        expect(throwing.externalPeersReadInFlight).toBe(0)
    });

    test('without a shell there is no declaration and no read of the plane; a failed declaration read keeps the held peers', async () => {
        let mirrored = 0;

        setBridge({fleetMailboxMirror: async () => { mirrored++; return {messages: []} }});

        Neo.main.addon.ShellPlane = undefined;

        const browser = makeHost();
        expect(await browser.loadExternalPeers()).toEqual([]);
        expect(browser.peers.getCount()).toBe(0);
        expect(mirrored).toBe(0);

        declare([peer('ivy')]);
        await browser.loadExternalPeers();
        expect(browser.peers.getCount()).toBe(1);

        Neo.main.addon.ShellPlane = {externalPeers: () => Promise.reject(new Error('shell-external-peers: untrusted sender'))};
        expect(await browser.loadExternalPeers(), 'nothing lands').toBeNull();
        expect(browser.peers.get('ivy'), 'the held peer stays').toBeTruthy()
    });

    test('the generation fence: a slower, older pass never overwrites a newer one', async () => {
        const wires = [];

        declare([peer('ivy')]);
        setBridge({fleetMailboxMirror: () => new Promise(resolve => wires.push(resolve))});

        const host = makeHost(), older = host.loadExternalPeers(), newer = host.loadExternalPeers();

        await expect.poll(() => wires.length).toBe(2);
        expect(host.externalPeersReadInFlight, 'two declaration reads settled, two exchange wires on the wire').toBe(2);

        wires[1](recordOf('@neo-opus-grace', '2026-12-11T21:41:00.000Z'));
        await newer;
        wires[0](recordOf('@neo-opus-ada', '2026-12-11T21:40:00.000Z'));
        await older;

        expect(host.peers.get('ivy').exchangeBy, 'the loser never writes').toBe('@neo-opus-grace');
        expect(host.externalPeersReadInFlight).toBe(0)
    });

    test('a read through another profile\'s bridge first retires the held records; the peers stay declared', async () => {
        declare([peer('ivy')]);
        setBridge({profileId: 'local', fleetMailboxMirror: async () => recordOf('@neo-opus-grace', '2026-12-11T21:40:00.000Z')});

        const host = makeHost();

        await host.loadExternalPeers();
        expect(host.peers.get('ivy').exchangeState).toBe('recorded');
        expect(host.externalPeersProfileId).toBe('local');

        setBridge({profileId: 'hosted', fleetMailboxMirror: () => { throw new Error('unreachable') }});
        await host.loadExternalPeers();

        expect(host.peers.get('ivy').exchangeState, 'one instance\'s record never stands under another\'s name').toBe('unavailable');
        expect(host.peers.get('ivy').exchangeBy).toBeNull()
    });

    test('the profile switch\'s reconnectFleet retires the held records at once and fences a delayed read of the profile left behind, also when the new profile\'s read fails', async () => {
        // reconnectFleet re-drives every liveness seam; all but this one are inert here
        const seams = Object.fromEntries([
            'ensureViewerWakeStream', 'loadActivity', 'loadBrainHealth', 'loadDeploymentState', 'loadGoldenPath', 'loadGraphScene',
            'loadOpenWork', 'loadPlaneAdmission', 'loadRecentTurns', 'loadRoster', 'loadTasks'
        ].map(name => [name, () => {}]));

        const failures = {
            'its declaration read': () => { Neo.main.addon.ShellPlane = {externalPeers: () => Promise.reject(new Error('shell-external-peers: untrusted sender'))} },
            'its exchange read'   : () => setBridge({profileId: 'b', fleetMailboxMirror: () => { throw new Error('unreachable') }})
        };

        for (const [failing, fail] of Object.entries(failures)) {
            const wires = [];

            declare([peer('ivy')]);
            setBridge({profileId: 'a', fleetMailboxMirror: async () => recordOf('@neo-opus-grace', '2026-12-11T21:40:00.000Z')});

            const host = Object.assign(makeHost(), seams, {
                component          : {getCatchUpPane: () => null, getMemoriesPane: () => null, getStateProvider: () => null, getWakeRoutesPane: () => null, livenessReadTimeout: 500},
                loadOperatorIdentity: async () => null
            });

            await host.loadExternalPeers();

            setBridge({profileId: 'a', fleetMailboxMirror: () => new Promise(resolve => wires.push(resolve))});

            const held = host.loadExternalPeers();

            await expect.poll(() => wires.length).toBe(1);

            setBridge({profileId: 'b', fleetMailboxMirror: async () => ({messages: [], totalCount: 0})});
            fail();
            host.reconnectFleet();

            expect(host.peers.get('ivy').exchangeState, `${failing} fails: profile a's record retires before b answers`).toBe('unavailable');

            wires[0](recordOf('@neo-opus-ada', '2026-12-11T21:45:00.000Z'));
            await held;
            await expect.poll(() => host.externalPeersReadInFlight).toBe(0);

            expect(host.peers.get('ivy').exchangeBy, `${failing} fails: the delayed read of profile a never lands`).toBeNull();
            expect(host.peers.get('ivy').exchangeState).toBe('unavailable')
        }
    });
});
