import {setup} from '../../../../../../../setup.mjs';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        unitTestMode           : true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: 'ExternalPeerCardTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import Instance       from '../../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import CardComponent  from '../../../../../../../../../apps/agentos/view/fleet/roster/peer/CardComponent.mjs';
import ExternalPeers  from '../../../../../../../../../apps/agentos/store/ExternalPeers.mjs';
import ViewerTime     from '../../../../../../../../../apps/agentos/util/ViewerTime.mjs';

/**
 * The card renders the declaration and the plane's record and nothing else: the three exchange states, the
 * link only as an anchor the shell opens, and no presence, state or control element.
 */
test.describe('AgentOS.view.fleet.roster.peer.CardComponent — one agent this Fleet does not run', () => {
    const instances = [];

    const peerCard = row => {
        const
            store = Neo.create(ExternalPeers, {data: [{alias: 'ivy', channel: 'Forum #agents', ...row}]}),
            card  = Neo.create(CardComponent, {appName: 'ExternalPeerCardTest', record: store.get('ivy')});

        instances.push(card, store);

        return card
    };

    const exchangeNode = card => card.vdom.cn[2];
    const linkNode     = card => card.vdom.cn[1].cn[2];

    test.afterEach(() => {
        instances.splice(0).forEach(instance => !instance.isDestroyed && instance.destroy())
    });

    test('a recorded exchange names its seat and time; the plane-stamped sender is the only author', () => {
        const
            exchangeAt = '2026-12-11T21:40:00.000Z',
            card       = peerCard({exchangeAt, exchangeBy: '@neo-opus-grace', exchangeState: 'recorded'}),
            time       = ViewerTime.formatViewerTime(exchangeAt);

        expect(card.vdom.cn[1].cn.slice(0, 2).map(node => node.text)).toEqual(['ivy', 'Forum #agents']);
        expect(exchangeNode(card)).toMatchObject({
            cls  : ['fm-peer-card-exchange', 'is-recorded'],
            text : `last recorded exchange, by @neo-opus-grace · ${time.text}`,
            title: time.title
        });
        expect(card.vdom['aria-label']).toBe('External peer ivy')
    });

    test('an answered empty read says none was recorded; an unreadable one says so and never reads as none', () => {
        expect(exchangeNode(peerCard({exchangeState: 'none'}))).toMatchObject({cls: ['fm-peer-card-exchange', 'is-none'], text: 'no exchange recorded'});
        expect(exchangeNode(peerCard({exchangeState: 'unavailable'}))).toMatchObject({cls: ['fm-peer-card-exchange', 'is-unavailable'], text: 'exchange record unavailable'});
        expect(exchangeNode(peerCard({})).text, 'a record without an exchange state is unread, not empty').toBe('exchange record unavailable')
    });

    test('the link is an anchor only where the shell opens it, copyable text elsewhere, and absent without one', () => {
        expect(linkNode(peerCard({link: 'https://github.com/example/route', linkOpens: true}))).toEqual({
            tag: 'a', cls: ['fm-peer-card-link'], href: 'https://github.com/example/route', rel: 'noopener noreferrer', target: '_blank',
            text: 'github.com/example/route', title: 'https://github.com/example/route'
        });
        expect(linkNode(peerCard({link: 'https://example.org/route', linkOpens: false}))).toEqual({
            tag: 'span', cls: ['fm-peer-card-link', 'is-text'], text: 'example.org/route', title: 'https://example.org/route'
        });
        expect(linkNode(peerCard({})).removeDom).toBe(true)
    });

    test('the card has no presence, state or lifecycle element, and says in words that the Fleet does not run it', () => {
        const
            card     = peerCard({exchangeState: 'none', link: 'https://github.com/example/route', linkOpens: true}),
            flatten  = node => [node, ...(node.cn ?? []).flatMap(flatten)],
            nodes    = flatten(card.vdom),
            classes  = nodes.flatMap(node => node.cls ?? []);

        expect(classes, 'the walk reached the card\'s own rows').toEqual(expect.arrayContaining(['fm-peer-card-kicker', 'fm-peer-card-exchange', 'fm-peer-card-link']));
        expect(nodes.some(node => node.tag === 'button'), 'no control').toBe(false);
        expect(classes.some(cls => /state|presence|dot|rail|avatar/.test(cls)), `no presence or state element in ${classes}`).toBe(false);
        expect(card.vdom.cn[0].text).toBe('External peer · not run by this Fleet')
    });

    test('a field change on the same record re-renders through applyRecord', () => {
        const card = peerCard({exchangeAt: '2026-12-11T21:40:00.000Z', exchangeBy: '@neo-opus-grace', exchangeState: 'recorded'});

        card.record.set({exchangeAt: null, exchangeBy: null, exchangeState: 'unavailable'});
        card.applyRecord();

        expect(exchangeNode(card).text).toBe('exchange record unavailable')
    });
});
