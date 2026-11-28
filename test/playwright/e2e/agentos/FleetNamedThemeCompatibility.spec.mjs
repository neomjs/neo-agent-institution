import {test, expect} from '@playwright/test';

for (const scheme of ['dark', 'light']) {
    test('Fleet migrates the previously saved Neo ' + scheme + ' scheme', async ({page}) => {
        await page.addInitScript(scheme => localStorage.setItem('agentosTheme', 'neo-theme-neo-' + scheme), scheme);
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('body')).toHaveClass(new RegExp('neo-theme-fleet-' + scheme), {timeout: 30000});
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible();
    });
    test('Fleet stores a rollback-compatible ' + scheme + ' scheme when switching themes', async ({page}) => {
        const otherScheme = scheme === 'dark' ? 'light' : 'dark';

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible();
        await page.evaluate(value => localStorage.setItem('agentosTheme', value), 'neo-theme-fleet-' + scheme);

        await page.reload();
        await expect(page.locator('body')).toHaveClass(new RegExp('neo-theme-fleet-' + scheme), {timeout: 30000});
        await expect.poll(() => page.evaluate(() => localStorage.getItem('agentosTheme'))).toBe('neo-theme-neo-' + scheme);

        await page.locator('.agent-theme-button').click();
        await expect(page.locator('body')).toHaveClass(new RegExp('neo-theme-fleet-' + otherScheme), {timeout: 30000});
        await expect.poll(() => page.evaluate(() => localStorage.getItem('agentosTheme'))).toBe('neo-theme-neo-' + otherScheme);

        await page.reload();
        await expect(page.locator('body')).toHaveClass(new RegExp('neo-theme-fleet-' + otherScheme), {timeout: 30000});
    });
    test('Fleet Widget opens old Neo ' + scheme + ' links in its named theme', async ({page}) => {
        await page.goto('/apps/agentos/childapps/widget/index.html?theme=neo-theme-neo-' + scheme);
        await expect(page.locator('body')).toHaveClass(new RegExp('neo-theme-fleet-' + scheme), {timeout: 30000});
    });
}
