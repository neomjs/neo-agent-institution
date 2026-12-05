import {test, expect} from '@playwright/test';

const
    PANEL     = '../../../../apps/agentos/view/fleet/roster/HarnessGenerationsContainer.mjs',
    FIXED_NOW = Date.parse('2026-12-05T16:30:00.000Z'),
    LONG_REFUSAL = 'probe-refused:app-contract-marker-missing:/Library/Managed Preferences/com.anthropic.claudefordesktop.plist',
    HEALTHY_ENTRIES = [
        {
            family          : 'antigravity',
            optedIn         : true,
            optInReason     : null,
            state           : 'checked',
            outcome         : 'up-to-date',
            lastCheckAt     : '2026-12-05T16:15:00.000Z',
            candidateVersion: '2.38.0',
            selectedVersion : '2.38.0',
            selected        : {generationId: 'ag-238', shortVersion: '2.38.0', buildVersion: '23800', at: '2026-12-05T12:00:00.000Z', provenAt: '2026-12-05T12:01:00.000Z'},
            reason          : null,
            ledgerError     : null,
            recentRejections: []
        },
        {
            family          : 'claude-desktop',
            optedIn         : true,
            optInReason     : null,
            state           : 'checked',
            outcome         : 'admitted',
            lastCheckAt     : '2026-12-05T16:20:00.000Z',
            candidateVersion: '18.35363.2',
            selectedVersion : '18.35363.2',
            selected        : {generationId: 'cd-18', shortVersion: '18.35363.2', buildVersion: '35363', at: '2026-12-05T16:20:00.000Z', provenAt: '2026-12-05T16:20:30.000Z'},
            reason          : null,
            ledgerError     : null,
            recentRejections: []
        },
        {
            family          : 'codex-desktop',
            optedIn         : true,
            optInReason     : null,
            state           : 'checked',
            outcome         : 'up-to-date',
            lastCheckAt     : '2026-12-05T16:25:00.000Z',
            candidateVersion: '26.1201.41126',
            selectedVersion : '26.1201.41126',
            selected        : {generationId: 'cx-26', shortVersion: '26.1201.41126', buildVersion: '41126', at: '2026-12-04T09:00:00.000Z', provenAt: '2026-12-04T09:01:00.000Z'},
            reason          : null,
            ledgerError     : null,
            recentRejections: []
        }
    ],
    DEGRADED_ENTRIES = [
        HEALTHY_ENTRIES[0],
        {
            family          : 'claude-desktop',
            optedIn         : true,
            optInReason     : null,
            state           : 'checked',
            outcome         : 'rejected',
            lastCheckAt     : '2026-12-05T16:10:00.000Z',
            candidateVersion: '18.35363.2',
            selectedVersion : '6.6395.1',
            selected        : {generationId: 'cd-6', shortVersion: '6.6395.1', buildVersion: '6395', at: '2026-11-18T10:00:00.000Z', provenAt: '2026-11-18T10:01:00.000Z'},
            reason          : LONG_REFUSAL,
            ledgerError     : null,
            recentRejections: [
                {id: 'r2', shortVersion: '18.35363.2', buildVersion: '35363', at: '2026-12-05T16:10:00.000Z', reason: LONG_REFUSAL},
                {id: 'r1', shortVersion: '6.28899.2',  buildVersion: '28899', at: '2026-11-20T08:00:00.000Z', reason: LONG_REFUSAL}
            ]
        },
        {
            family          : 'codex-desktop',
            optedIn         : false,
            optInReason     : 'host-policy-missing:disable-auto-updates',
            state           : 'not-opted-in',
            outcome         : null,
            lastCheckAt     : null,
            candidateVersion: null,
            selectedVersion : '26.1201.41126',
            selected        : {generationId: 'cx-26', shortVersion: '26.1201.41126', buildVersion: '41126', at: '2026-12-01T10:00:00.000Z', provenAt: null},
            reason          : 'host-policy-missing:disable-auto-updates',
            ledgerError     : null,
            recentRejections: []
        }
    ];

let panelId = null;

/**
 * @summary Real-browser verification of `AgentOS.view.fleet.roster.HarnessGenerationsContainer`
 * across healthy, rejected-candidate + not-opted-in, and older-Brain unsupported states at both
 * narrow vessel and wide desktop cockpit widths. Ensures long refusal codes wrap cleanly with
 * zero horizontal clipping and that toggling Details updates DOM and ARIA state cleanly.
 */
test.describe('AgentOS.view.fleet.roster.HarnessGenerationsContainer — rendered states & wrapping', () => {
    test.beforeEach(async ({page}) => {
        await page.setViewportSize({width: 1440, height: 1000});
        await page.goto('test/playwright/component/apps/empty-viewport/index.html');
        await page.waitForSelector('#component-test-viewport', {state: 'attached'});
        await page.evaluate(() => {
            document.body.classList.remove('neo-theme-light');
            document.body.classList.add('neo-theme-neo-dark')
        })
    });

    test.afterEach(async ({page}) => {
        if (panelId) {
            await page.evaluate(id => Neo.worker.App.destroyNeoInstance(id), panelId);
            panelId = null
        }
    });

    for (const width of [290, 960]) {
        test(`at ${width}px, rejected candidate and long refusal code wrap without horizontal overflow`, async ({page}, testInfo) => {
            const result = await page.evaluate(config => Neo.worker.App.createNeoInstance(config), {
                additionalThemeFiles: ['AgentOS.view.Viewport'],
                expanded            : true,
                harnessGenerations  : {entries: DEGRADED_ENTRIES, state: 'live'},
                importPath          : PANEL,
                now                 : FIXED_NOW,
                ntype               : 'fm-harness-generations',
                parentId            : 'component-test-viewport',
                width
            });

            expect(result.success, result.error?.message ?? '').toBe(true);
            panelId = result.id;

            await expect(page.locator('.fm-harness-generations.is-degraded')).toBeVisible({timeout: 30000});
            await expect(page.locator('.fm-harness-card')).toHaveCount(3, {timeout: 30000});
            await page.evaluate(() => document.fonts.ready);

            await expect(page.locator('.fm-harness-callout')).toContainText('Claude Desktop rejected 18.35363.2');
            await expect(page.locator('.fm-harness-callout')).toContainText(LONG_REFUSAL);
            await expect(page.locator('.fm-harness-card.is-bad .fm-harness-card-alert')).toContainText(LONG_REFUSAL);
            await expect(page.locator('.fm-harness-card-optin')).toContainText('host-policy-missing:disable-auto-updates');
            await expect(page.locator('.fm-harness-hint')).toContainText('/Applications/*.app');

            const geometry = await page.evaluate(() => {
                const root = document.querySelector('.fm-harness-generations');
                const rect = root.getBoundingClientRect();

                return {
                    rootOverflow   : root.scrollWidth - root.clientWidth,
                    calloutOverflow: document.querySelector('.fm-harness-callout').scrollWidth - document.querySelector('.fm-harness-callout').clientWidth,
                    cards          : [...root.querySelectorAll('.fm-harness-card')].map(card => ({
                        family  : card.querySelector('.fm-harness-card-family')?.textContent,
                        overflow: card.scrollWidth - card.clientWidth,
                        rightGap: Math.round(card.getBoundingClientRect().right - rect.right)
                    }))
                }
            });

            await testInfo.attach(`harness-generations-degraded-${width}px`, {
                body       : await page.locator('.fm-harness-generations').screenshot(),
                contentType: 'image/png'
            });

            expect(geometry.rootOverflow).toBeLessThanOrEqual(0);
            expect(geometry.calloutOverflow).toBeLessThanOrEqual(0);

            for (const card of geometry.cards) {
                expect(card.overflow, `${card.family} wraps inside card`).toBeLessThanOrEqual(0);
                expect(card.rightGap, `${card.family} stays within root`).toBeLessThanOrEqual(1)
            }

            // Clicking Hide details collapses the cards while keeping the warning callout visible
            const toggle = page.locator('.fm-harness-toggle');

            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
            await toggle.click();
            await expect(toggle).toHaveAttribute('aria-expanded', 'false');
            await expect(page.locator('.fm-harness-details')).toBeHidden();
            await expect(page.locator('.fm-harness-callout')).toBeVisible()
        })
    }

    test('transitions cleanly between healthy, unsupported older-Brain fallback, and expanded healthy details', async ({page}, testInfo) => {
        const result = await page.evaluate(config => Neo.worker.App.createNeoInstance(config), {
            additionalThemeFiles: ['AgentOS.view.Viewport'],
            harnessGenerations  : {entries: HEALTHY_ENTRIES, state: 'live'},
            importPath          : PANEL,
            now                 : FIXED_NOW,
            ntype               : 'fm-harness-generations',
            parentId            : 'component-test-viewport',
            width               : 960
        });

        expect(result.success, result.error?.message ?? '').toBe(true);
        panelId = result.id;

        await expect(page.locator('.fm-harness-generations')).toBeVisible({timeout: 30000});
        await expect(page.locator('.fm-harness-chip')).toHaveCount(3);
        await expect(page.locator('.fm-harness-callout')).toBeHidden();
        await expect(page.locator('.fm-harness-details')).toBeHidden();

        await page.locator('.fm-harness-toggle').click();
        await expect(page.locator('.fm-harness-details')).toBeVisible();
        await expect(page.locator('.fm-harness-card')).toHaveCount(3);

        await testInfo.attach('harness-generations-healthy-960px', {
            body       : await page.locator('.fm-harness-generations').screenshot(),
            contentType: 'image/png'
        });

        // Switch to older-Brain unsupported envelope
        await page.evaluate(id => Neo.worker.App.setConfigs({
            id,
            harnessGenerations: {entries: [], state: 'unsupported'}
        }), panelId);

        await expect(page.locator('.fm-harness-generations.is-unsupported')).toBeVisible();
        await expect(page.locator('.fm-harness-unsupported')).toContainText('unavailable on this Brain runtime');
        await expect(page.locator('.fm-harness-toggle')).toBeHidden();
        await expect(page.locator('.fm-harness-details')).toBeHidden()
    })
});
