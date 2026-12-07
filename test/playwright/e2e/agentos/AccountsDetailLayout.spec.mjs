import {test, expect, landAgentDefinitions} from '../../fixtures.mjs';

const NINE_REPO_AGENT = [{
    id            : 'neo-opus-ada',
    githubUsername: 'neo-opus-ada',
    displayName   : 'Ada',
    harnessType   : 'claude-desktop',
    launchOwner   : 'fleet',
    mcpServers    : null,
    mcpTarget     : null,
    metadata      : {
        repo : {repoSlug: 'neomjs/neo', cloneUrl: 'https://github.com/neomjs/neo.git'},
        repos: [
            {repoSlug: 'neomjs/neo-agent-brain',       cloneUrl: 'https://github.com/neomjs/neo-agent-brain.git'},
            {repoSlug: 'neomjs/neo-agent-institution', cloneUrl: 'https://github.com/neomjs/neo-agent-institution.git'},
            {repoSlug: 'neomjs/neo-agent-skills',      cloneUrl: 'https://github.com/neomjs/neo-agent-skills.git'},
            {repoSlug: 'neomjs/devindex',              cloneUrl: 'https://github.com/neomjs/devindex.git'},
            {repoSlug: 'neomjs/benchmarks',            cloneUrl: 'https://github.com/neomjs/benchmarks.git'},
            {repoSlug: 'neomjs/create-app',            cloneUrl: 'https://github.com/neomjs/create-app.git'},
            {repoSlug: 'neomjs/pages',                 cloneUrl: 'https://github.com/neomjs/pages.git'},
            {repoSlug: 'neomjs/github-content-sync',   cloneUrl: 'https://github.com/neomjs/github-content-sync.git'}
        ]
    }
}];

/**
 * @summary Verifies the Accounts detail pane geometry and omitted unread read-back rows:
 * config and repositories cards share one row when the detail holds two 28rem cards plus the gap
 * (fitting nine repositories at 1966x1290 with no vertical scroll), stack cleanly below that width,
 * and leave the add-agent form at its single 28rem measure.
 *
 * Run: npx playwright test agentos/AccountsDetailLayout -c test/playwright/playwright.config.e2e.mjs --workers=1
 *
 * @see apps/agentos/view/accounts/Panel.mjs
 * @see resources/css/src/apps/agentos/accounts/Panel.css
 */
test.describe('AgentOS Accounts — detail card layout and single-measure add form', () => {
    test.setTimeout(90000);

    test('cards sit side by side at wide detail with 9 repos and no vertical scroll, stack below two-card width, and add form keeps its measure', async ({page}) => {
        await page.setViewportSize({width: 1966, height: 1290});
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.agent-shell')).toBeVisible({timeout: 60000});

        await landAgentDefinitions(page, NINE_REPO_AGENT);
        await page.locator('.agent-shell').getByText('Accounts', {exact: true}).click();

        const panel = page.locator('.agent-panel-accounts');

        await expect(panel).toBeVisible({timeout: 30000});
        await expect(panel.locator('.fm-agent-config-card')).toBeVisible();
        await expect(panel.locator('.fm-agent-repos-card')).toBeVisible();

        // Both read-back fields are unobserved (null), so the Operations section stays absent
        await expect(panel.locator('.fm-agent-config-card')).not.toContainText('Operations · read back');
        await expect(panel.locator('.fm-agent-config-card')).not.toContainText('Not read back yet');

        const measureDetail = () => page.evaluate(() => {
            const detail = document.querySelector('.agent-panel-accounts .fm-accounts-detail'),
                  config = detail.querySelector('.fm-agent-config-card'),
                  repos  = detail.querySelector('.fm-agent-repos-card'),
                  form   = detail.querySelector('.fm-add-agent-form'),
                  rect   = el => el && el.getClientRects().length ? el.getBoundingClientRect().toJSON() : null;

            return {
                detail: {
                    ...detail.getBoundingClientRect().toJSON(),
                    clientHeight: detail.clientHeight,
                    clientWidth : detail.clientWidth,
                    scrollHeight: detail.scrollHeight,
                    scrollWidth : detail.scrollWidth
                },
                config: rect(config),
                repos : rect(repos),
                form  : rect(form)
            }
        });

        const wide = await measureDetail();

        // Side by side on one row, contained within detail, and 9 repositories fit without vertical scroll
        expect(Math.abs(wide.config.top - wide.repos.top), 'config and repos cards share a row').toBeLessThanOrEqual(1);
        expect(wide.repos.left, 'repos card sits to the right of config card').toBeGreaterThanOrEqual(wide.config.right);
        expect(wide.config.left, 'config card stays inside detail left bound').toBeGreaterThanOrEqual(wide.detail.left - 1);
        expect(wide.repos.right, 'repos card stays inside detail right bound').toBeLessThanOrEqual(wide.detail.right + 1);
        expect(wide.detail.scrollWidth, 'no horizontal scroll at wide viewport').toBeLessThanOrEqual(wide.detail.clientWidth + 1);
        expect(wide.detail.scrollHeight, '9 repositories need no vertical scroll at 1966x1290').toBeLessThanOrEqual(wide.detail.clientHeight);
        expect(wide.config.width, 'config card keeps 28rem measure').toBeGreaterThanOrEqual(440);
        expect(wide.config.width).toBeLessThanOrEqual(452);

        // Add form keeps its single 28rem measure at wide viewport
        await panel.locator('.fm-accounts-add').click();
        await expect(panel.locator('.fm-add-agent-form')).toBeVisible();

        const addingWide = await measureDetail();

        expect(addingWide.form.width, 'add form keeps single 28rem measure').toBeGreaterThanOrEqual(440);
        expect(addingWide.form.width).toBeLessThanOrEqual(452);
        expect(addingWide.form.right).toBeLessThanOrEqual(addingWide.detail.right + 1);

        // Return to the selected account and shrink below two card widths + gap: cards stack
        await panel.locator('.fm-accounts-list .neo-list-item').first().click();
        await expect(panel.locator('.fm-agent-config-card')).toBeVisible();
        await page.setViewportSize({width: 1000, height: 640});

        await expect.poll(async () => {
            const narrow = await measureDetail();
            return narrow.repos.top >= narrow.config.bottom
        }).toBe(true);

        const narrow = await measureDetail();

        expect(narrow.repos.top, 'cards stack below two-card width').toBeGreaterThanOrEqual(narrow.config.bottom);
        expect(narrow.config.right, 'stacked config card stays inside detail').toBeLessThanOrEqual(narrow.detail.right + 1);
        expect(narrow.repos.right, 'stacked repos card stays inside detail').toBeLessThanOrEqual(narrow.detail.right + 1);
        expect(narrow.detail.scrollWidth, 'no horizontal scroll when stacked').toBeLessThanOrEqual(narrow.detail.clientWidth + 1)
    })
});
