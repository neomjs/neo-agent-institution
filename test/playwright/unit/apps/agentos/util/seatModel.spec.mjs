import {setup} from '../../../../setup.mjs';

setup({
    neoConfig: {unitTestMode: true},
    appConfig: {name: 'SeatModelTest'}
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import SeatModel      from '../../../../../../apps/agentos/util/SeatModel.mjs';

test.describe('AgentOS.util.SeatModel — the Seat group\'s words for a seat\'s model and effort', () => {
    const
        row       = facts => SeatModel.row({field: 'model', harnessType: 'codex-desktop', declared: null, configured: null, ...facts}),
        effortRow = facts => SeatModel.row({field: 'reasoningEffort', harnessType: 'claude-desktop', declared: null, configured: null, ...facts});

    test('a Desktop model stays app-owned while an unobserved model remains readable', () => {
        expect(row({harnessType: 'claude-desktop'})).toEqual({actions: [], text: 'set per session in the app · not read back yet'});
        expect(row({harnessType: 'claude-desktop', observed: 'claude-opus-5-5'})).toEqual({actions: [], text: 'claude-opus-5-5 · set per session in the app'});
    });

    test('Desktop effort shows its app default or labelled declaration without adopting configured values', () => {
        expect(effortRow({})).toEqual({actions: ['change'], text: 'app default'});
        expect(effortRow({declared: 'max'})).toEqual({actions: ['change'], text: 'declared Max'});
        expect(effortRow({declared: 'xhigh'})).toEqual({actions: ['change'], text: 'declared Extra'});
        expect(effortRow({declared: 'ultra'})).toEqual({actions: ['change'], text: 'declared ultra'});
        expect(effortRow({declared: 'constructor'})).toEqual({actions: ['change'], text: 'declared constructor'});
        expect(effortRow({declared: 'medium', configured: {reasoningEffort: 'max'}})).toEqual({actions: ['change'], text: 'declared Medium'});
        expect(effortRow({configured: {reasoningEffort: 'high'}})).toEqual({actions: ['change'], text: 'app default'});
        expect(effortRow({declared: 'max', refused: 'reasoning effort max is not available'})).toEqual({
            actions: ['change'],
            text   : 'declared Max · start refused: reasoning effort max is not available'
        });
    });

    test('nothing declared reads the configured value as derived, or the harness default before a read', () => {
        expect(row({configured: {model: 'gpt-6-astra', reasoningEffort: null}})).toEqual({actions: ['change'], text: 'derived · reads gpt-6-astra (configured on disk)'});
        expect(row({})).toEqual({actions: ['change'], text: 'derived from the harness default'});
        expect(row({configured: {model: null, reasoningEffort: 'ultra'}}).text, 'a config without the key').toBe('derived from the harness default');
    });

    test('a declaration shows alone where the config agrees or was not read, and beside a different value otherwise', () => {
        expect(row({declared: 'gpt-6-sol', configured: {model: 'gpt-6-sol'}})).toEqual({actions: ['change'], text: 'declared gpt-6-sol'});
        expect(row({declared: 'gpt-6-sol'})).toEqual({actions: ['change'], text: 'declared gpt-6-sol'});
        // running or stopped alike: the harness reads its config when it launches
        expect(row({declared: 'gpt-6-sol', configured: {model: 'gpt-6-astra'}})).toEqual({
            actions: ['change', 'adopt'],
            text   : 'declared gpt-6-sol · reads gpt-6-astra (configured on disk) · applies at next start'
        });
    });

    test('a start refused for the declaration says so in the Fleet\'s words, never what the next start applies', () => {
        expect(row({declared: 'gpt-6-astra', configured: {model: 'gpt-6-luna'}, refused: 'model gpt-6-astra is not available'})).toEqual({
            actions: ['change'],
            text   : 'declared gpt-6-astra · start refused: model gpt-6-astra is not available'
        });
        expect(row({refused: 'model gpt-6-astra is not available'}).text, 'nothing declared, nothing refused').toBe('derived from the harness default');
    });

    test('the effort row reads its own key', () => {
        expect(SeatModel.row({field: 'reasoningEffort', harnessType: 'codex', declared: 'max', configured: {model: 'gpt-6-sol', reasoningEffort: 'ultra'}}).text)
            .toBe('declared max · reads ultra (configured on disk) · applies at next start');
    });

    test('a Claude seat\'s context window reads back from its checkout; a harness without one has no row (#1279)', () => {
        const windowRow = facts => SeatModel.row({field: 'compactWindow', harnessType: 'claude-desktop', declared: null, configured: null, ...facts});

        expect(windowRow({})).toEqual({actions: ['change'], text: 'app default · compacts before the 750k handover'});
        expect(windowRow({configured: {compactWindow: 850000}})).toEqual({actions: ['change'], text: 'derived · reads 850k (configured on disk)'});
        expect(windowRow({declared: 1000000, configured: {compactWindow: 1000000}})).toEqual({actions: ['change'], text: 'declared 1M'});
        expect(windowRow({declared: 850000, configured: {compactWindow: 1000000}})).toEqual({
            actions: ['change', 'adopt'],
            text   : 'declared 850k · reads 1M (configured on disk) · applies at next start'
        });

        expect(windowRow({harnessType: 'claude-code', configured: {compactWindow: 850000}}).text).toBe('derived · reads 850k (configured on disk)');
        expect([windowRow({harnessType: 'codex-desktop', configured: {model: 'gpt-6-sol'}}), windowRow({harnessType: null})]).toEqual([null, null]);
    });

    test('the last chip names what handing a field back leaves (#1279)', () => {
        const text = facts => SeatModel.handBackText({field: 'compactWindow', harnessType: 'claude-desktop', declared: null, configured: null, ...facts});

        expect(text({configured: {compactWindow: 850000, compactWindowDefault: 850000}})).toBe('Use the value on disk (850k)');
        expect(text({configured: {compactWindow: 850000, compactWindowDefault: null}}), 'set by hand in the seat\'s own file').toBe('Use the value on disk (850k)');
        // with a declaration the file holds that value, so only the repository's own size says what is left without it
        expect(text({declared: 1000000, configured: {compactWindow: 1000000, compactWindowDefault: 850000}})).toBe('Use the repository default (850k)');
        expect(text({declared: 1000000, configured: {compactWindow: 1000000, compactWindowDefault: null}})).toBe('Use app default');
        expect(text({})).toBe('Use app default');
        expect([text({field: 'reasoningEffort'}), text({field: 'model', harnessType: 'codex'})]).toEqual(['Use app default', 'Use the harness default']);
    });

    test('no context window on offer compacts a seat before its handover (#1279)', () => {
        expect(SeatModel.contextWindows.map(size => SeatModel.valueText('compactWindow', 'claude-desktop', size))).toEqual(['850k', '1M']);
        expect(Math.min(...SeatModel.contextWindows)).toBeGreaterThan(SeatModel.handoverAt);
    });

    test('the card speaks only for a refused start: the reason on its line, where to change it in the title', () => {
        expect(SeatModel.refusal({state: 'refused', reason: 'model gpt-x is not available'})).toEqual({
            text : 'start refused: model gpt-x is not available',
            title: 'start refused: model gpt-x is not available — change it in Detail › Configuration'
        });
        expect(SeatModel.refusal({state: 'complete'})).toBeNull();
        expect(SeatModel.refusal({state: 'partial', reason: 'rate limited'}), 'a read that could not say refused nothing').toBeNull();
        expect(SeatModel.refusal(null)).toBeNull();
    });

    test('a model value names its catalog entry by id or slug, as the Brain reads a declaration', () => {
        const catalog = {models: [{id: 'gpt-6-luna-2026-09', slug: 'gpt-6-luna'}, {id: 'gpt-6-sol'}]};

        expect([SeatModel.findModel(catalog, 'gpt-6-luna')?.id, SeatModel.findModel(catalog, 'gpt-6-luna-2026-09')?.id, SeatModel.findModel(catalog, 'gpt-6-sol')?.id])
            .toEqual(['gpt-6-luna-2026-09', 'gpt-6-luna-2026-09', 'gpt-6-sol']);
        expect([SeatModel.findModel(catalog, 'gpt-x'), SeatModel.findModel(catalog, null), SeatModel.findModel(null, 'gpt-6-sol')]).toEqual([null, null, null]);
    });

    test('a refusal speaks for the declaration it was given, never for one changed since', () => {
        const refused = {state: 'refused', model: 'gpt-6-astra', reasoningEffort: null, reason: 'model gpt-6-astra is not available'};

        expect(SeatModel.refusedReason(refused, {model: 'gpt-6-astra', reasoningEffort: null})).toBe('model gpt-6-astra is not available');
        expect(SeatModel.refusedReason(refused, {model: 'gpt-6-sol', reasoningEffort: null}), 'the model changed').toBeNull();
        expect(SeatModel.refusedReason(refused, {model: 'gpt-6-astra', reasoningEffort: 'max'}), 'an effort added').toBeNull();
        expect(SeatModel.refusedReason({...refused, state: 'complete'}, {model: 'gpt-6-astra'})).toBeNull();
        expect(SeatModel.refusedReason(null, null)).toBeNull();
    });

    test('declarability follows the shared catalog per setting, never a list of the cockpit\'s own', () => {
        expect([
            ['codex', 'model'], ['codex', 'reasoningEffort'],
            ['codex-desktop', 'model'], ['codex-desktop', 'reasoningEffort'],
            ['claude-code', 'model'], ['claude-code', 'reasoningEffort'],
            ['claude-desktop', 'model'], ['claude-desktop', 'reasoningEffort'],
            ['opencode', 'model'], ['opencode', 'reasoningEffort'],
            ['unknown', 'reasoningEffort'], ['claude-desktop', 'other'],
            ['claude-code', 'compactWindow'], ['claude-desktop', 'compactWindow'], ['codex-desktop', 'compactWindow']
        ].map(([harnessType, field]) => SeatModel.declarable(harnessType, field)))
            .toEqual([true, true, true, true, true, true, false, true, false, false, false, false, true, true, false]);
    });
});
