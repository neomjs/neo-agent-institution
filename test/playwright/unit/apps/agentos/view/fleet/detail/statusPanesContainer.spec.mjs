import {setup} from '../../../../../../setup.mjs';

const appName = 'FleetStatusPanesContainerTest';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: appName
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

/**
 * @summary Unit tests for AgentOS.view.fleet.detail.StatusPanesContainer standalone behavior,
 * declarative child customization hooks, and AgentDetail delegation / reference lookup parity.
 */
test.describe('AgentOS.view.fleet.detail.StatusPanesContainer (#1329)', () => {
    let AgentDetail, FleetAgent, OpenWorkSeat, StatusPanesContainer, Store;

    const
        NOW             = Date.parse('2026-07-12T00:00:00.000Z'),
        observedSources = {
            lane      : {source: 'memory-core:mailbox', state: 'wired', confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
            roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}
        },
        stores          = [];

    const makeRecord = data => {
        const
            row   = {
                githubUsername: data.githubUsername === undefined ? `neo-${data.agentId}` : data.githubUsername,
                sources       : data.sources === undefined ? observedSources : data.sources,
                ...data
            },
            store = Neo.create(Store, {keyProperty: 'agentId', model: FleetAgent, data: [row]});

        stores.push(store);

        return store.get(data.agentId)
    };

    test.beforeAll(async () => {
        AgentDetail          = (await import('../../../../../../../../apps/agentos/view/fleet/detail/Container.mjs')).default;
        FleetAgent           = (await import('../../../../../../../../apps/agentos/model/FleetAgent.mjs')).default;
        OpenWorkSeat         = (await import('../../../../../../../../apps/agentos/util/OpenWorkSeat.mjs')).default;
        StatusPanesContainer = (await import('../../../../../../../../apps/agentos/view/fleet/detail/StatusPanesContainer.mjs')).default;
        Store                = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    test.afterEach(() => {
        while (stores.length) stores.pop().destroy()
    });

    test('standalone mount stays idle without record and renders all four panes reactively once seated', () => {
        const panes = Neo.create(StatusPanesContainer, {appName, now: NOW});

        expect(panes.cls).toContain('fm-detail-panes');
        expect(panes.cls).toContain('neo-container');
        expect(panes.getReference('seat-runtime')).toBeTruthy();
        expect(panes.getReference('seat-sleep')).toBeTruthy();
        expect(panes.getReference('seat-window-target')).toBeTruthy();
        expect(panes.getReference('pr-list')).toBeFalsy();
        expect(panes.getReference('turn-list')).toBeFalsy();
        expect(panes.getReference('detail-repo-copy').hidden).toBe(true);

        const
            observedAt = new Date(NOW - 60_000).toISOString(),
            record     = makeRecord({
                agentId      : 'vega',
                laneClaimedAt: new Date(NOW - 120_000).toISOString(),
                laneLine     : 'Extracting StatusPanesContainer',
                openLaneCount: 2,
                openWorkHeld : OpenWorkSeat.held({
                    observedAt,
                    seats: {
                        '@neo-vega': {
                            authored : [{ci: 'red', holder: {ids: ['@neo-vega'], role: 'author'}, number: 1329, observedAt, repo: 'neomjs/neo-agent-institution'}],
                            reviewing: []
                        }
                    },
                    state: 'ok'
                }, '@neo-vega'),
                repoPath     : '/seats/vega/neomjs/neo-agent-institution',
                repoSlug     : 'neomjs/neo-agent-institution',
                state        : 'ok'
            });

        panes.set({
            recentTurns     : {
                capability   : {capturedAt: observedAt, state: 'wired'},
                count        : 1,
                memorySharing: {clamped: false, policy: 'team'},
                nextCursor   : null,
                page         : {before: null, limit: 20},
                target       : '@neo-vega',
                turns        : [{id: 't1', projectionPending: false, sessionId: 's1', summary: 'Split status panes cleanly.', summaryFallback: false, timestamp: observedAt}],
                viewer       : '@operator'
            },
            record,
            rosterObservedAt: NOW - 10_000,
            rosterState     : 'stale'
        });

        expect(panes.getReference('seat-runtime').rosterState).toBe('stale');
        expect(panes.getReference('seat-sleep').rosterState).toBe('stale');
        expect(panes.getReference('seat-window-target').rosterState).toBe('stale');
        expect(panes.getReference('pane-repo-freshness').text).toBe('updated 10s ago');
        expect(panes.getReference('pane-lane-freshness').text).toBe('updated 10s ago');
        expect(panes.getReference('pane-lane-body').text).toBe('Extracting StatusPanesContainer · claimed 2m ago · 2 open lanes');
        expect(panes.getReference('detail-repo-copy').hidden).toBe(false);
        expect(panes.getReference('detail-repo-field').vdom.value).toBe('/seats/vega/neomjs/neo-agent-institution');
        expect(panes.getReference('pr-list').hidden).toBe(false);
        expect(panes.getReference('pr-list').store.getCount()).toBe(1);
        expect(panes.getReference('turn-list').hidden).toBe(false);
        expect(panes.getReference('turn-list').store.getCount()).toBe(1);

        // Same-record in-place mutation repaints through updateRecord without changing identity
        record.set({laneLine: 'Updated lane line', openLaneCount: 1});
        panes.updateRecord(record);
        expect(panes.getReference('pane-lane-body').text).toBe('Updated lane line · claimed 2m ago · 1 open lane');

        // Advancing clock ages freshness chips in place
        panes.now = NOW + 5 * 60_000;
        expect(panes.getReference('pane-thought-stream-freshness').cls).toContain('is-stale');

        // Explicit pane ledger overrides derived source
        panes.paneLedgers = {repo: {lost: true}};
        expect(panes.getReference('pane-repo-freshness').cls).toContain('is-lost');

        panes.destroy()
    });

    test('standalone Copy path button resolves declarative up.onCopyRepoPath handler', async () => {
        const
            record = makeRecord({agentId: 'vega', repoPath: '/seats/vega/neomjs/neo', repoSlug: 'neomjs/neo', state: 'ok'}),
            panes  = Neo.create(StatusPanesContainer, {appName, now: NOW, record}),
            copy   = panes.getReference('detail-repo-copy'),
            field  = panes.getReference('detail-repo-field'),
            calls  = [],
            main   = Neo.main ?? (Neo.main = {}),
            saved  = main.DomAccess;

        main.DomAccess = {
            execCommand: async ({command})           => calls.push(['execCommand', command]),
            focus      : async ({id, modality, preventScroll}) => calls.push(['focus', id, modality, preventScroll]),
            selectNode : async ({id})                => calls.push(['select', id])
        };

        try {
            copy.callHandler({detail: 0});
            await expect.poll(() => calls).toEqual([
                ['select', field.id],
                ['execCommand', 'copy'],
                ['focus', copy.id, 'keyboard', true]
            ])
        } finally {
            main.DomAccess = saved;
            panes.destroy()
        }
    });

    test('exposes [mergeFrom] child hooks and keyed items merging for consumer customization', () => {
        const panes = Neo.create(StatusPanesContainer, {
            appName,
            items                 : {'pane-lane': {cls: ['custom-lane-pane', 'fm-detail-pane', 'fm-detail-pane-lane']}},
            seatRuntimeConfig     : {cls: ['custom-runtime']},
            seatSleepConfig       : {cls: ['custom-sleep']},
            seatWindowTargetConfig: {cls: ['custom-window-target']}
        });

        expect(panes.getReference('seat-runtime').cls).toContain('custom-runtime');
        expect(panes.getReference('seat-sleep').cls).toContain('custom-sleep');
        expect(panes.getReference('seat-window-target').cls).toContain('custom-window-target');
        expect(panes.getReference('pane-lane').cls).toContain('custom-lane-pane');

        panes.destroy()
    });

    test('AgentDetail keeps full getReference parity and delegates resolvePaneSource, applyPaneFreshness, renderPaneBody, and onCopyRepoPath', async () => {
        const
            record = makeRecord({
                agentId : 'vega',
                laneLine: 'Delegation check',
                repoPath: '/seats/vega/neomjs/neo',
                repoSlug: 'neomjs/neo',
                state   : 'ok'
            }),
            detail = Neo.create(AgentDetail, {appName, now: NOW, record, rosterObservedAt: NOW - 5_000}),
            panes  = detail.getReference('detail-panes');

        expect(panes).toBeInstanceOf(StatusPanesContainer);

        // Every nested reference resolves identically from AgentDetail and StatusPanesContainer
        for (const ref of [
            'seat-runtime',
            'seat-sleep',
            'seat-window-target',
            'pane-thought-stream-freshness',
            'pane-thought-stream-body',
            'pane-lane-freshness',
            'pane-lane-body',
            'pane-repo-freshness',
            'pane-repo-body',
            'detail-repo-copy',
            'detail-repo-field',
            'pane-prs-freshness',
            'pane-prs-body',
            'prs-none',
            'pr-list',
            'turn-list'
        ]) {
            expect(detail.getReference(ref), `AgentDetail.getReference('${ref}')`).toBe(panes.getReference(ref));
            expect(detail.getReference(ref), `reference '${ref}' must exist`).toBeTruthy()
        }

        // Positional and options-object resolvePaneSource parity
        const
            positional = detail.resolvePaneSource('repo', null, record),
            byOptions  = detail.resolvePaneSource({explicitLedger: null, key: 'repo', record}),
            direct     = panes.resolvePaneSource({explicitLedger: null, key: 'repo', record});

        expect(positional).toEqual(direct);
        expect(byOptions).toEqual(direct);
        expect(positional.ledger).toEqual({observedAt: new Date(NOW - 5_000).toISOString()});

        // Direct renderPaneBody delegation
        const alternate = makeRecord({agentId: 'ada', laneLine: 'Rendered via delegate', openLaneCount: 3, state: 'ok'});

        detail.renderPaneBody('lane', alternate);
        expect(detail.getReference('pane-lane-body').text).toBe('Rendered via delegate · 3 open lanes');

        // Direct applyPaneFreshness delegation restores the seated record's lane body
        detail.applyPaneFreshness();
        expect(detail.getReference('pane-lane-body').text).toBe('Delegation check');

        // Direct onCopyRepoPath delegation
        const
            calls = [],
            main  = Neo.main ?? (Neo.main = {}),
            saved = main.DomAccess;

        main.DomAccess = {
            execCommand: async ({command}) => calls.push(['execCommand', command]),
            focus      : async ({id})      => calls.push(['focus', id]),
            selectNode : async ({id})      => calls.push(['select', id])
        };

        try {
            await detail.onCopyRepoPath({detail: 1});
            expect(calls).toEqual([
                ['select', detail.getReference('detail-repo-field').id],
                ['execCommand', 'copy'],
                ['focus', detail.getReference('detail-repo-copy').id]
            ])
        } finally {
            main.DomAccess = saved;
            detail.destroy()
        }
    })
});
