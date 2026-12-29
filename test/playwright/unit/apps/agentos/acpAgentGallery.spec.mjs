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
    createSampleAcpGalleryCatalog,
    createSampleAcpIconResponse,
    HOSTILE_SCRIPT_SVG,
    ONLY_SCRIPT_SVG,
    SAMPLE_ACP_GALLERY_FETCHED_AT,
    sampleAcpGalleryAgents
} from '../../../fixture/acpGallerySample.mjs';

test.describe('AgentOS ACP Agent Gallery — store, sanitizer, provider, and form handoff (#1380)', () => {
    test('store sorters order installed → free-to-start → rest, alphabetical by name inside each group', () => {
        const store = Neo.create(AcpRegistryAgents, {
            data: [
                {id: 'z-other',    name: 'Zebra',      group: 'other',     runnable: true},
                {id: 'a-other',    name: 'Alpha',      group: 'other',     runnable: true},
                {id: 'm-free',     name: 'MidFree',    group: 'free',      freeToStart: true, runnable: true},
                {id: 'b-free',     name: 'BetaFree',   group: 'free',      freeToStart: true, runnable: true},
                {id: 'w-inst',     name: 'Wren',       group: 'installed', alreadyInstalled: true, runnable: true},
                {id: 'c-inst',     name: 'Cedar',      group: 'installed', alreadyInstalled: true, runnable: true},
                {id: 'g-unavail',  name: 'Goose',      group: 'other',     runnable: false, reason: 'not available for Windows'}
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

    test('sanitizeSvgDataUri strips scripts/event handlers, rejects foreign URLs, and falls back to null on script-only SVGs (AC-2, AC-3)', () => {
        // Foreign URLs are refused outright — zero external image loads
        expect(AcpGalleryFlow.sanitizeSvgDataUri('https://cdn.agentclientprotocol.com/registry/v1/latest/cursor.svg')).toBeNull();
        expect(AcpGalleryFlow.sanitizeSvgDataUri('http://127.0.0.1:8083/fleet/acp/registry/icons/cursor.svg')).toBeNull();
        expect(AcpGalleryFlow.sanitizeSvgDataUri('javascript:alert(1)')).toBeNull();

        // Hostile SVG carrying <script> and onload= is sanitized cleanly to a data URI without scripts or handlers
        const cleanedUri = AcpGalleryFlow.sanitizeSvgDataUri(HOSTILE_SCRIPT_SVG);
        expect(cleanedUri).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);

        const decoded = decodeURIComponent(cleanedUri.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
        expect(decoded).toContain('<circle');
        expect(decoded.toLowerCase()).not.toContain('<script');
        expect(decoded.toLowerCase()).not.toContain('onload');

        // Script-only SVG has no drawable geometry left -> null (letter fallback)
        expect(AcpGalleryFlow.sanitizeSvgDataUri(ONLY_SCRIPT_SVG)).toBeNull();

        // External <image>/<use> hrefs, foreignObject, weird closing script tags, and nested script tricks are neutralized
        const withExternal = '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>evil</div></foreignObject><script>bad()</script\t\n bar><use href="https://evil.example/x.svg"/><rect width="10" height="10"/></svg>';
        const cleanExternal = AcpGalleryFlow.sanitizeSvgDataUri(withExternal);
        expect(cleanExternal).not.toBeNull();
        const decodedExternal = decodeURIComponent(cleanExternal);
        expect(decodedExternal).not.toContain('foreignObject');
        expect(decodedExternal).not.toContain('script');
        expect(decodedExternal).not.toContain('evil.example');
        expect(decodedExternal).toContain('<rect')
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

    test('offline catalog retains the last known list and surfaces its cached date', async () => {
        const
            offlineCatalog = createSampleAcpGalleryCatalog({offline: true, fetchedAt: SAMPLE_ACP_GALLERY_FETCHED_AT}),
            gallery        = Neo.create(AgentGalleryContainer, {
                appName       : 'AgentOSAcpGalleryTest',
                bridgeResolver: () => ({
                    listAcpRegistryAgents: async () => offlineCatalog,
                    getAcpRegistryIcon   : async ({agentId}) => createSampleAcpIconResponse(agentId)
                })
            });

        const outcome = await gallery.loadCatalog();

        expect(outcome.state).toBe('loaded');
        expect(outcome.agents).toHaveLength(46);
        expect(gallery.getStateProvider().getData('galleryMeta.isOffline')).toBe(true);
        expect(gallery.getStateProvider().getData('galleryMeta.offlineLine')).toContain('27 Dec 2026');
        expect(gallery.getReference('gallery-offline-banner').hidden).toBe(false);

        gallery.destroy()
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
                inspectAcpRegistryAgent: async ({agentId}) => ({
                    agentId,
                    found: true,
                    ...sampleAcpGalleryAgents.find(item => item.id === agentId)
                }),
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
