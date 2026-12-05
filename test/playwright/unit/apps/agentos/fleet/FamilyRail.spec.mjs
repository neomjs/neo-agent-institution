import {setup} from '../../../../setup.mjs';

setup({appConfig: {name: 'FleetFamilyTokensTest'}});

import {expect, test} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import FamilyTokens   from '../../../../../../apps/agentos/util/FamilyTokens.mjs';

// Pure family-token resolvers — imported directly, no component instantiation needed.

test.describe('FamilyRail family token mapping (#15621)', () => {
    test('kimi is a first-class family: known, mapped to its own token and rail class', () => {
        expect(FamilyTokens.isKnownFamily('kimi')).toBe(true);
        expect(FamilyTokens.familyToken('kimi')).toBe('--fm-family-kimi');
        expect(FamilyTokens.familyClass('kimi')).toBe('fm-family-kimi');
    });

    test('the closed set still holds: unknown or absent families degrade neutral, never to a guessed family', () => {
        expect(FamilyTokens.isKnownFamily('chatgpt')).toBe(false);
        expect(FamilyTokens.familyToken('chatgpt')).toBe('--fm-state-off');
        expect(FamilyTokens.familyClass('chatgpt')).toBeNull();
        expect(FamilyTokens.familyClass(undefined)).toBeNull();
        expect(FamilyTokens.isKnownFamily('toString')).toBe(false); // prototype-shaped keys cannot leak
    });

    test('every previously known family still resolves (no regression from the kimi addition)', () => {
        for (const [family, cls] of [['claude', 'fm-family-claude'], ['gpt', 'fm-family-gpt'], ['gemini', 'fm-family-gemini'], ['human', 'fm-family-human']]) {
            expect(FamilyTokens.familyClass(family)).toBe(cls);
        }
    });

    test('resolveDisplayFamily prefers plane-admitted family over harnessType (era-swap / anti-lock-in)', () => {
        expect(FamilyTokens.resolveDisplayFamily('gpt', 'claude-desktop')).toBe('gpt');
        expect(FamilyTokens.resolveDisplayFamily('claude', 'codex-desktop')).toBe('claude');
        expect(FamilyTokens.resolveDisplayFamily('human', 'antigravity')).toBe('human');
        expect(FamilyTokens.resolveDisplayFamily('kimi', 'opencode')).toBe('kimi');
    });

    test('resolveDisplayFamily falls back to single-vendor harnessType when plane family is unclassified', () => {
        const cases = [
            ['claude-code',    'claude'],
            ['claude-desktop', 'claude'],
            ['codex',          'gpt'],
            ['codex-desktop',  'gpt'],
            ['antigravity',    'gemini'],
            ['kimi-code',      'kimi']
        ];

        for (const [harnessType, expected] of cases) {
            expect(FamilyTokens.resolveDisplayFamily('unknown', harnessType), `unknown + ${harnessType}`).toBe(expected);
            expect(FamilyTokens.resolveDisplayFamily(null, harnessType), `null + ${harnessType}`).toBe(expected);
            expect(FamilyTokens.resolveDisplayFamily(undefined, harnessType), `undefined + ${harnessType}`).toBe(expected);
        }
    });

    test('resolveDisplayFamily leaves multi-provider, unknown, and prototype-shaped harnesses unclassified', () => {
        for (const harnessType of ['opencode', 'native-neo', 'custom-harness', null, undefined, 'toString', '__proto__']) {
            expect(FamilyTokens.resolveDisplayFamily('unknown', harnessType), `unknown + ${String(harnessType)}`).toBeNull();
            expect(FamilyTokens.resolveDisplayFamily(null, harnessType), `null + ${String(harnessType)}`).toBeNull();
        }
    });
});
