import {test, expect}  from '@playwright/test';
import fs              from 'node:fs';
import path            from 'node:path';
import {fileURLToPath} from 'node:url';

/**
 * Contract witness: both FM theme skins in the paired `theme-neo` stylesheet bind `--fm-font-sans`
 * directly to the Engine's `--neo-font-family-sans` token rather than declaring a separate
 * `system-ui` font stack.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

test.describe('AgentOS FM theme tokens — --fm-font-sans aliases --neo-font-family-sans', () => {
    const cssPath = path.join(ROOT, 'resources/css/theme-neo/apps/agentos/Viewport.css');

    test('paired theme-neo/apps/agentos/Viewport.css declares exactly two --fm-font-sans bindings with zero system-ui fallback', () => {
        const
            css     = fs.readFileSync(cssPath, 'utf8'),
            matches = [...css.matchAll(/--fm-font-sans\s*:\s*([^;]+);/g)];

        expect(matches, 'Viewport.css declares exactly 2 --fm-font-sans declarations').toHaveLength(2);

        for (const [, value] of matches) {
            expect(value.trim(), '--fm-font-sans binds solely to var(--neo-font-family-sans)').toBe('var(--neo-font-family-sans)');
            expect(value, '--fm-font-sans carries no system-ui fallback').not.toContain('system-ui')
        }
    });

    for (const selector of [':root .neo-theme-neo-dark', ':root .neo-theme-neo-light']) {
        test(`${selector} block in theme-neo/apps/agentos/Viewport.css binds --fm-font-sans to var(--neo-font-family-sans)`, () => {
            const
                css        = fs.readFileSync(cssPath, 'utf8'),
                escaped    = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                blockRegex = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'g'),
                blocks     = [...css.matchAll(blockRegex)].map(match => match[1]),
                decls      = blocks.flatMap(block => [...block.matchAll(/--fm-font-sans\s*:\s*([^;]+);/g)]);

            expect(decls, `${selector} declares --fm-font-sans`).toHaveLength(1);
            expect(decls[0][1].trim(), `${selector} binds --fm-font-sans solely to var(--neo-font-family-sans)`).toBe('var(--neo-font-family-sans)');
            expect(decls[0][1], `${selector} carries no fallback font stack`).not.toContain('system-ui')
        })
    }
});
