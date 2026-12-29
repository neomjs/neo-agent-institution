import {setup} from '../../../setup.mjs';

setup({
    appConfig: {
        name: 'AgentOSAcpGalleryTest'
    }
});

import {test, expect}         from '@playwright/test';
import Neo                    from '../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core              from '../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import AcpGalleryFlow         from '../../../../../apps/agentos/util/AcpGalleryFlow.mjs';
import AcpRegistryAgents      from '../../../../../apps/agentos/store/AcpRegistryAgents.mjs';
import AddAgentFlow           from '../../../../../apps/agentos/util/AddAgentFlow.mjs';
import AddAgentForm           from '../../../../../apps/agentos/view/fleet/instances/AddAgentForm.mjs';
import AgentGalleryContainer  from '../../../../../apps/agentos/view/fleet/instances/AgentGalleryContainer.mjs';
import {
    buildSampleAgentSvg,
    createSampleAcpGalleryCatalog,
    createSampleAcpIconResponse,
    createSampleAcpInspectResponse,
    encodeSvgDataUri,
    SAMPLE_ACP_GALLERY_FETCHED_AT,
    sampleAcpGalleryAgents
} from '../../../fixture/acpGallerySample.mjs';

test.describe('AgentOS ACP Agent Gallery — store, contract, provider, and form handoff (#1380)', () => {
    test('store sorters order installed → free-to-start → rest, alphabetical by name inside each group', () => {
        const store = Neo.create(AcpRegistryAgents, {
            data: [
                {id: 'z-other',   name: 'Zebra',    group: 'other',     runnable: true},
                {id: 'a-other',   name: 'Alpha',    group: 'other',     runnable: true},
                {id: 'm-free',    name: 'MidFree',  group: 'free',      freeToStart: true, runnable: true},
                {id: 'b-free',    name: 'BetaFree', group: 'free',      freeToStart: true, runnable: true},
                {id: 'w-inst',    name: 'Wren',     group: 'installed', alreadyInstalled: true, runnable: true},
                {id: 'c-inst',    name: 'Cedar',    group: 'installed', alreadyInstalled: true, runnable: true},
                {id: 'g-unavail', name: 'Goose',    group: 'other',     runnable: false, reason: 'not available for Windows'}
            ]
        });

        expect(store.items.map(r => r.id)).toEqual([
            'c-inst',
            'w-inst',
            'b-free',
            'm-free',
            'a-other',
            'g-unavail',
            'z-other'
        ]);

        // Filter-as-you-type narrows live via store filters and restores cleanly on empty query
        store.setSearchQuery('goo');
        expect(store.items.map(r => r.id)).toEqual(['g-unavail']);

        store.setSearchQuery('');
        expect(store.getCount()).toBe(7);

        store.destroy()
    });

    test('normalizeIconDataUri admits only Fleet-cleaned data:image/svg+xml URIs and rejects foreign/unsafe inputs (RA-3, RA-8a)', () => {
        // Foreign URLs and non-data schemes are refused outright — zero external image loads
        expect(AcpGalleryFlow.normalizeIconDataUri('https://cdn.agentclientprotocol.com/registry/v1/latest/cursor.svg')).toBeNull();
        expect(AcpGalleryFlow.normalizeIconDataUri('http://127.0.0.1:8083/fleet/acp/registry/icons/cursor.svg')).toBeNull();
        expect(AcpGalleryFlow.normalizeIconDataUri('javascript:alert(1)')).toBeNull();
        expect(AcpGalleryFlow.normalizeIconDataUri('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>')).toBeNull();
        expect(AcpGalleryFlow.normalizeIconDataUri('data:image/svg+xml;charset=utf-8,<svg>")url(https://evil.example)')).toBeNull();

        // Sample SVGs draw strictly with currentColor (no hardcoded hex palette colors)
        for (let i = 0; i < 4; i++) {
            const svg = buildSampleAgentSvg({id: `sample-${i}`}, i);

            expect(svg).toContain('currentColor');
            expect(svg).not.toMatch(/#[0-9a-f]{3,6}\b/i)
        }

        const base64Uri = encodeSvgDataUri(buildSampleAgentSvg({id: 'cursor'}, 0));

        expect(base64Uri).toMatch(/^data:image\/svg\+xml;base64,/);
        expect(AcpGalleryFlow.normalizeIconDataUri(base64Uri)).toBe(base64Uri)
    });

    test('accessibleNameFor pairs card name and state (AC-5)', () => {
        expect(AcpGalleryFlow.accessibleNameFor({id: 'goose', name: 'Goose', runnable: false, reason: 'not available for Windows'}))
            .toBe('Goose, not available for Windows');
        expect(AcpGalleryFlow.accessibleNameFor({id: 'claude-acp', name: 'Claude Agent', alreadyInstalled: true, runnable: true}))
            .toBe('Claude Agent, already installed');
        expect(AcpGalleryFlow.accessibleNameFor({id: 'opencode', name: 'OpenCode', group: 'free', freeToStart: true, runnable: true}))
            .toBe('OpenCode, free to start');
        expect(AcpGalleryFlow.accessibleNameFor({id: 'cursor', name: 'Cursor', group: 'other', runnable: true}))
            .toBe('Cursor, available')
    });

    test('offline banner shows ONLY on non-empty lastError (not source=cache/bundled) and stale triggers one refresh:true retry (RA-4)', async () => {
        // Fresh cache and bundled snapshots with lastError: null are NOT offline
        for (const source of ['cache', 'bundled']) {
            const normalized = AcpGalleryFlow.normalizeCatalog(createSampleAcpGalleryCatalog({
                lastError: null,
                source,
                stale    : false
            }));

            expect(normalized.isOffline, `source=${source} with lastError=null`).toBe(false);
            expect(normalized.offlineLine, `source=${source} offlineLine`).toBe('')
        }

        // Non-empty lastError surfaces the offline banner with the cached date
        const errored = AcpGalleryFlow.normalizeCatalog(createSampleAcpGalleryCatalog({
            fetchedAt: SAMPLE_ACP_GALLERY_FETCHED_AT,
            lastError: 'network unreachable',
            source   : 'cache',
            stale    : true
        }));

        expect(errored.isOffline).toBe(true);
        expect(errored.offlineLine).toContain('27 Dec 2026');

        // Stale initial catalog triggers exactly one follow-up {refresh: true} call (no infinite loop even if still stale)
        const
            catalogCalls = [],
            gallery      = Neo.create(AgentGalleryContainer, {
                appName       : 'AgentOSAcpGalleryTest',
                bridgeResolver: () => ({
                    getAcpRegistryIcon   : async ({agentId}) => createSampleAcpIconResponse(agentId),
                    listAcpRegistryAgents: async params => {
                        catalogCalls.push(params);

                        if (params?.refresh) {
                            return createSampleAcpGalleryCatalog({
                                fetchedAt: '2026-12-28T00:00:00.000Z',
                                lastError: null,
                                source   : 'live',
                                stale    : true
                            })
                        }

                        return createSampleAcpGalleryCatalog({
                            fetchedAt: SAMPLE_ACP_GALLERY_FETCHED_AT,
                            lastError: null,
                            source   : 'cache',
                            stale    : true
                        })
                    }
                })
            });

        await gallery.loadCatalog();
        await gallery.controller.pendingRefresh;

        expect(catalogCalls).toEqual([{}, {refresh: true}]);
        expect(gallery.getStateProvider().getData('galleryMeta.isOffline')).toBe(false);
        expect(gallery.getReference('gallery-offline-banner').hidden).toBe(true);

        // When lastError is non-empty, offline banner becomes visible with date
        gallery.applyCatalog(createSampleAcpGalleryCatalog({
            fetchedAt: SAMPLE_ACP_GALLERY_FETCHED_AT,
            offline  : true
        }));
        expect(gallery.getStateProvider().getData('galleryMeta.isOffline')).toBe(true);
        expect(gallery.getStateProvider().getData('galleryMeta.offlineLine')).toContain('27 Dec 2026');
        expect(gallery.getReference('gallery-offline-banner').hidden).toBe(false);

        gallery.destroy()
    });

    test('sample list entries omit size/sourceUrl and inspectAgent requests probeSize:true so binary size resolves after inspect (RA-5)', async () => {
        for (const entry of sampleAcpGalleryAgents) {
            expect(Object.hasOwn(entry, 'sizeBytes')).toBe(false);
            expect(Object.hasOwn(entry, 'sizeKnown')).toBe(false);
            expect(Object.hasOwn(entry, 'sourceUrl')).toBe(false)
        }

        const
            inspectCalls = [],
            gallery      = Neo.create(AgentGalleryContainer, {
                appName       : 'AgentOSAcpGalleryTest',
                bridgeResolver: () => ({
                    getAcpRegistryIcon     : async ({agentId}) => createSampleAcpIconResponse(agentId),
                    inspectAcpRegistryAgent: async params => {
                        inspectCalls.push(params);
                        return createSampleAcpInspectResponse(params.agentId, {probeSize: params.probeSize})
                    },
                    listAcpRegistryAgents  : async () => createSampleAcpGalleryCatalog()
                })
            });

        await gallery.loadCatalog();

        const
            store  = gallery.getStateProvider().getStore('acpRegistryAgents'),
            cursor = store.get('cursor');

        // Before inspect resolves, list entry has no probed size
        expect(cursor.sizeBytes).toBeNull();
        expect(cursor.sizeKnown).toBe(false);
        expect(cursor.sourceUrl).toBeNull();

        gallery.controller.onGalleryCardSelect({record: cursor});
        await Promise.resolve();
        await Promise.resolve();

        expect(inspectCalls).toEqual([{agentId: 'cursor', probeSize: true}]);
        expect(gallery.getStateProvider().getData('selectedAgent.sizeLabel')).toBe('27.1 MB');
        expect(gallery.getStateProvider().getData('selectedAgent.sourceLabel')).toBe('downloads.cursor.com');
        expect(gallery.getStateProvider().getData('selectedAgent.sourceOpens')).toBe(false);

        gallery.destroy()
    });

    test('external links open ONLY for github.com; non-github URLs and binary archive hosts render as copyable plain text (RA-6)', () => {
        const gallery = Neo.create(AgentGalleryContainer, {
            appName       : 'AgentOSAcpGalleryTest',
            initialCatalog: createSampleAcpGalleryCatalog()
        });

        const detail = gallery.getReference('gallery-detail');

        // Case 1: Agent with github.com license + repository AND non-github website + separate archive host
        const openCodeProjected = AcpGalleryFlow.projectSelectedAgent({
            ...sampleAcpGalleryAgents.find(a => a.id === 'opencode'),
            sizeBytes: 22020096,
            sizeKnown: true,
            sourceUrl: 'https://releases.opencode.ai/v2.6.7/opencode-darwin-arm64.tar.gz'
        });

        expect(openCodeProjected.licenseOpens).toBe(true);
        expect(openCodeProjected.websiteOpens).toBe(false);
        expect(openCodeProjected.sourceOpens).toBe(true);
        expect(openCodeProjected.sourceUrl).toBe('https://github.com/anomalyco/opencode');
        expect(openCodeProjected.sourceArchiveHost).toBe('releases.opencode.ai');

        detail.selectedAgent = openCodeProjected;
        const openCodeRows = detail.getReference('detail-facts').vdom.cn;

        // Licence -> github.com anchor
        expect(openCodeRows[0].cn[1].cn[0].tag).toBe('a');
        expect(openCodeRows[0].cn[1].cn[0].href).toBe('https://github.com/anomalyco/opencode/blob/dev/LICENSE');
        // Website -> non-github copyable span (never <a>)
        expect(openCodeRows[1].cn[1].cn[0].tag).toBe('span');
        expect(openCodeRows[1].cn[1].cn[0].text).toBe('opencode.ai');
        // Source -> github.com repository anchor + plain copyable archive host subtext (never linking archive URL!)
        expect(openCodeRows[3].cn[1].cn[0].tag).toBe('a');
        expect(openCodeRows[3].cn[1].cn[0].href).toBe('https://github.com/anomalyco/opencode');
        expect(openCodeRows[3].cn[1].cn[1].tag).toBe('span');
        expect(openCodeRows[3].cn[1].cn[1].text).toBe('releases.opencode.ai');

        // Case 2: Cursor (no repository, non-github license/website, binary archive download URL)
        const cursorProjected = AcpGalleryFlow.projectSelectedAgent(
            createSampleAcpInspectResponse('cursor', {probeSize: true})
        );

        expect(cursorProjected.licenseOpens).toBe(false);
        expect(cursorProjected.websiteOpens).toBe(false);
        expect(cursorProjected.sourceOpens).toBe(false);
        expect(cursorProjected.sourceUrl).toBeNull();
        expect(cursorProjected.sourceLabel).toBe('downloads.cursor.com');

        detail.selectedAgent = cursorProjected;
        const cursorRows = detail.getReference('detail-facts').vdom.cn;

        for (const rowIndex of [0, 1, 3]) {
            expect(cursorRows[rowIndex].cn[1].cn[0].tag).toBe('span');
            expect(cursorRows[rowIndex].cn[1].cn.some(node => node.tag === 'a')).toBe(false)
        }

        expect(cursorRows[3].cn[1].cn[0].text).toBe('downloads.cursor.com');

        gallery.destroy()
    });

    test('late gallery response stays on AddAgentForm when operator already started typing (RA-7)', async () => {
        let resolveCatalog;

        const
            bridge = {
                defineAgent            : async () => ({}),
                fleetMemoryCandidates  : async () => ({capability: {state: 'wired'}, candidates: [], count: 0}),
                getAcpRegistryIcon     : async ({agentId}) => createSampleAcpIconResponse(agentId),
                inspectAcpRegistryAgent: async ({agentId, probeSize}) => createSampleAcpInspectResponse(agentId, {probeSize}),
                listAcpRegistryAgents  : () => new Promise(resolve => { resolveCatalog = resolve })
            },
            form   = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAcpGalleryTest',
                bridgeResolver: () => bridge
            });

        const loadPromise = form.loadGallery();

        expect(form.step).toBe('form');

        // Operator starts typing into Username before the gallery catalog arrives
        const usernameField = form.getReference('field-username');

        usernameField.value = 'neo-early-bird';
        form.onUsernameChange({value: 'neo-early-bird'});

        // Late catalog resolves now
        resolveCatalog(createSampleAcpGalleryCatalog());
        await loadPromise;

        // Form stays active, typed input preserved, and "Choose from gallery" becomes available
        expect(form.hasGalleryAgents).toBe(true);
        expect(form.step).toBe('form');
        expect(form.cls).not.toContain('is-gallery-step');
        expect(usernameField.value).toBe('neo-early-bird');
        expect(form.getReference('open-gallery-button').hidden).toBe(false);

        form.destroy()
    });

    test('consumer customization hooks ([mergeFrom]) and reactive state updates preserve selection and state', () => {
        const gallery = Neo.create(AgentGalleryContainer, {
            appName          : 'AgentOSAcpGalleryTest',
            initialCatalog   : createSampleAcpGalleryCatalog(),
            searchFieldConfig: {placeholderText: 'Custom search prompt…'}
        });

        expect(gallery.getReference('gallery-search').placeholderText).toBe('Custom search prompt…');

        const store = gallery.getStateProvider().getStore('acpRegistryAgents');
        expect(store.getCount()).toBe(46);

        // Select Cursor and verify provider bindings + detail panel
        const cursor = store.get('cursor');
        gallery.controller.onGalleryCardSelect({record: cursor});

        expect(gallery.getStateProvider().getData('selectedAgent.id')).toBe('cursor');
        expect(gallery.getReference('give-seat-button').disabled).toBe(false);

        // Mutating reactive config preserves selection
        gallery.allowSkip = false;
        expect(gallery.getReference('skip-gallery-button').hidden).toBe(true);
        expect(gallery.getStateProvider().getData('selectedAgent.id')).toBe('cursor');

        // Selecting an unavailable agent keeps card inspectable and disables Give it a seat
        const goose = store.get('goose');
        gallery.controller.onGalleryCardSelect({record: goose});
        expect(gallery.getStateProvider().getData('selectedAgent.reason')).toBe('not available for Windows');
        expect(gallery.getReference('give-seat-button').disabled).toBe(true);

        gallery.destroy()
    });

    test('choosing Cursor from the gallery preselects ACP on AddAgentForm and submits acpAgent + acpVersion', async () => {
        const
            calls  = [],
            bridge = {
                defineAgent            : async payload => {
                    calls.push(payload);
                    return {
                        acpAgent      : payload.acpAgent,
                        acpVersion    : payload.acpVersion,
                        githubUsername: payload.githubUsername,
                        harnessType   : payload.harnessType,
                        id            : 'neo-cursor-1',
                        updatedAt     : '2026-12-29T00:00:00.000Z'
                    }
                },
                fleetMemoryCandidates  : async () => ({capability: {state: 'wired'}, candidates: [], count: 0}),
                getAcpRegistryIcon     : async ({agentId}) => createSampleAcpIconResponse(agentId),
                inspectAcpRegistryAgent: async ({agentId, probeSize}) => createSampleAcpInspectResponse(agentId, {probeSize}),
                listAcpRegistryAgents  : async () => createSampleAcpGalleryCatalog()
            },
            form   = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAcpGalleryTest',
                bridgeResolver: () => bridge
            });

        await form.loadGallery();
        await form.readMemory();

        expect(form.hasGalleryAgents).toBe(true);
        expect(form.step).toBe('gallery');
        expect(form.cls).toContain('is-gallery-step');

        const gallery = form.getReference('agent-gallery');
        gallery.controller.onSearchChange({value: 'cur'});

        const store = gallery.getStateProvider().getStore('acpRegistryAgents');
        expect(store.items.some(record => record.id === 'cursor')).toBe(true);

        gallery.controller.onGalleryCardSelect({record: store.get('cursor')});
        gallery.controller.onGiveSeatClick();

        expect(form.step).toBe('form');
        expect(form.cls).not.toContain('is-gallery-step');
        expect(form.harnessType).toBe('acp');
        expect(form.acpAgent).toBe('cursor');
        expect(form.acpVersion).toBe('2026.12.23');
        expect(form.getReference('acp-choice-banner').hidden).toBe(false);
        expect(form.getReference('acp-choice-name').text).toBe('Cursor');

        (await form.getField('githubUsername')).value = 'neo-cursor-1';
        (await form.getField('credential')).value     = 'github_pat_11TESTACP_12345';

        await form.onSubmitClick();

        expect(form.flowStatus.state).toBe('readback-confirmed');
        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual({
            acpAgent      : 'cursor',
            acpVersion    : '2026.12.23',
            credential    : 'github_pat_11TESTACP_12345',
            githubUsername: 'neo-cursor-1',
            harnessType   : 'acp',
            launchOwner   : 'fleet',
            memoryImport  : 'none'
        });

        // Switching to a built-in product clears acpAgent and acpVersion
        const codexChip = form.getReference('product-row').items.find(item => item.product === 'codex');
        form.onProductChipClick({component: codexChip});
        expect(form.harnessType).toBe('codex');
        expect(form.acpAgent).toBeNull();
        expect(form.acpVersion).toBeNull();
        expect(form.getReference('acp-choice-banner').hidden).toBe(true);

        // Clicking the ACP chip without a selection opens the gallery; skipping it restores a built-in harness
        const acpChip = form.getReference('product-row').items.find(item => item.product === 'acp');

        if (acpChip) {
            form.onProductChipClick({component: acpChip});
            expect(form.step).toBe('gallery');
            form.onGallerySkipped();
            expect(form.step).toBe('form');
            expect(form.harnessType).not.toBe('acp')
        }

        // validateDefinePayload refuses harnessType='acp' without acpAgent
        expect(AddAgentFlow.validateDefinePayload({
            credential    : 'github_pat_11TEST',
            githubUsername: 'neo-acp',
            harnessType   : 'acp'
        }).valid).toBe(false);

        form.destroy()
    });
});
