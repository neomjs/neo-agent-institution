import {setup} from '../../../../../../../setup.mjs';

const appName = 'ExternalPeerSectionTest';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        unitTestMode           : true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: appName
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import Instance       from '../../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';

// the roster list's animate plugin writes through the Stylesheet addon, which the setup() mocks lack
// (the roster container spec's own pattern), restored in afterAll
let priorInsertCssRules, priorDeleteCssRules;

test.beforeAll(() => {
    Neo.ns('Neo.main.addon.Stylesheet', true);

    priorInsertCssRules = Neo.main.addon.Stylesheet.insertCssRules;
    priorDeleteCssRules = Neo.main.addon.Stylesheet.deleteCssRules;

    Neo.main.addon.Stylesheet.insertCssRules = () => {};
    Neo.main.addon.Stylesheet.deleteCssRules = () => {}
});

test.afterAll(() => {
    Neo.main.addon.Stylesheet.insertCssRules = priorInsertCssRules;
    Neo.main.addon.Stylesheet.deleteCssRules = priorDeleteCssRules
});

/**
 * The section shows one card per declared peer and nothing without a declaration; mounted in the roster, the
 * peers stay out of everything that reads seats.
 */
test.describe('AgentOS.view.fleet.roster.peer.Container — the section under the seat cards', () => {
    let ExternalPeers, FleetAgent, FleetGrid, PeerSection, Store, healthCounts;

    const instances = [];

    const peers = rows => {
        const store = Neo.create(ExternalPeers, {data: rows});

        instances.push(store);

        return store
    };

    const section = store => {
        const instance = Neo.create(PeerSection, {appName, store});

        instances.unshift(instance);

        return instance
    };

    const cardsOf = instance => instance.getReference('peer-cards').items;

    test.beforeAll(async () => {
        ExternalPeers = (await import('../../../../../../../../../apps/agentos/store/ExternalPeers.mjs')).default;
        FleetAgent    = (await import('../../../../../../../../../apps/agentos/model/FleetAgent.mjs')).default;
        FleetGrid     = (await import('../../../../../../../../../apps/agentos/view/fleet/roster/Container.mjs')).default;
        PeerSection   = (await import('../../../../../../../../../apps/agentos/view/fleet/roster/peer/Container.mjs')).default;
        Store         = (await import('../../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default;
        healthCounts  = (await import('../../../../../../../../../apps/agentos/view/fleet/health/Container.mjs')).healthCounts
    });

    test.afterEach(() => {
        instances.splice(0).forEach(instance => !instance.isDestroyed && instance.destroy())
    });

    test('with no declared peer the section stays hidden and holds no card', () => {
        const empty = section(peers([])), unbound = section(null);

        expect(empty.hidden).toBe(true);
        expect(cardsOf(empty)).toHaveLength(0);
        expect(unbound.hidden, 'a roster mounted without the provider has no peer Store').toBe(true)
    });

    test('one card per declared peer, keyed by alias: a staying peer keeps its card, a leaving one takes it along', () => {
        const store = peers([{alias: 'ivy', channel: 'Forum #agents', exchangeState: 'none'}, {alias: 'kai', channel: 'Mailbox', exchangeState: 'none'}]),
              view  = section(store),
              ivy   = view.getCard('ivy');

        expect(view.hidden).toBe(false);
        expect(cardsOf(view).map(card => card.record.alias)).toEqual(['ivy', 'kai']);
        expect(ivy.id).toBe(view.getCardId('ivy'));

        store.data = [{alias: 'ivy', channel: 'Forum #agents', exchangeAt: '2026-12-11T21:40:00.000Z', exchangeBy: '@neo-opus-grace', exchangeState: 'recorded'}];

        expect(cardsOf(view).map(card => card.record.alias)).toEqual(['ivy']);
        expect(view.getCard('ivy'), 'the staying peer keeps its card instance').toBe(ivy);
        expect(ivy.vdom.cn[2].cls).toContain('is-recorded');

        store.data = [];

        expect(cardsOf(view)).toHaveLength(0);
        expect(view.hidden, 'an emptied declaration takes the section away again').toBe(true)
    });

    test('a field change on a held record re-renders its card (a profile switch retiring the exchange)', () => {
        const store = peers([{alias: 'ivy', channel: 'Forum #agents', exchangeAt: '2026-12-11T21:40:00.000Z', exchangeBy: '@neo-opus-grace', exchangeState: 'recorded'}]),
              view  = section(store);

        store.get('ivy').set({exchangeAt: null, exchangeBy: null, exchangeState: 'unavailable'});

        expect(view.getCard('ivy').vdom.cn[2].text).toBe('exchange record unavailable')
    });

    test('mounted in the roster, a peer reaches no seat reader: the title, the health tally and the seat list keep the fleet as it is', () => {
        const
            seats = Neo.create(Store, {keyProperty: 'agentId', model: FleetAgent, data: [
                {agentId: 'ada',   displayName: 'Ada',   githubUsername: 'neo-opus-ada',   state: 'ok'},
                {agentId: 'grace', displayName: 'Grace', githubUsername: 'neo-opus-grace', state: 'idle'}
            ]}),
            peerStore = peers([{alias: 'ivy', channel: 'Forum #agents', exchangeState: 'none'}]),
            grid      = Neo.create(FleetGrid, {appName, peerStore, store: seats}),
            peerView  = grid.getReference('external-peers');

        instances.unshift(grid);
        instances.push(seats);

        expect(peerView.store, 'the roster hands the plumbed Store to its section as given').toBe(peerStore);
        expect(cardsOf(peerView).map(card => card.record.alias)).toEqual(['ivy']);
        expect(grid.getReference('fleet-title').text).toBe('Fleet · 2 agents');
        expect(grid.getReference('roster-list').store).toBe(seats);
        expect(grid.getReference('fleet-health').store, 'the health bar tallies the seat Store alone').toBe(seats);
        expect(seats.getCount(), 'no peer row joins the seat Store the health bar, Start plan and selection read').toBe(2);
        expect(Object.values(healthCounts(seats.items)).reduce((sum, count) => sum + count, 0)).toBe(2)
    });
});
