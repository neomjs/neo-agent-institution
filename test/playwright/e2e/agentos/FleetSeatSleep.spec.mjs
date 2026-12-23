import {expect, landFleetRoster, landFleetSample, test} from '../../fixtures.mjs';
import {sampleRoster}                                   from '../../fixture/fleetSample.mjs';

/**
 * @summary CI-executed browser E2E for sleeping seats in Fleet Manager: verifies that
 * awake rosters render zero sleeping chrome, while structured (`{wakeAt, wakeEarly, reason}`) and
 * operator-only (`'operator'`) sleep windows render calm resting badges on roster cards and in
 * Agent Detail across dark and light skins without horizontal overflow.
 *
 * @see apps/agentos/util/SeatSleep.mjs
 * @see apps/agentos/view/fleet/detail/SeatSleepContainer.mjs
 */
test.describe('AgentOS Fleet Manager — sleeping seat display (#1239)', () => {
    test.setTimeout(120000);

    test('renders calm sleeping badges on roster cards and Agent Detail across dark and light skins', async ({page}, testInfo) => {
        await page.emulateMedia({reducedMotion: 'reduce'});
        await page.setViewportSize({width: 1440, height: 960});
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});
        await landFleetSample(page);

        const cards = page.locator('.fm-fleet-cards .fm-agent-card');

        await expect(cards).toHaveCount(sampleRoster.length);
        await expect(page.locator('.fm-card-sleep:visible')).toHaveCount(0);

        const settled = async () => {
            await page.evaluate(() => document.fonts.ready);
            await expect(page.locator('.neo-dashboard-dock-animating')).toHaveCount(0);
            await expect.poll(async () => {
                const boxes = await Promise.all([0, 1, 2, 3, 4].map(i => cards.nth(i).boundingBox()));
                const first = boxes[0];
                const below = boxes.find(box => box && first && box.y > first.y + 10);

                return first && below ? below.y - (first.y + first.height) : -1
            }, {timeout: 15000}).toBeGreaterThanOrEqual(0)
        };

        await settled();
        await page.screenshot({path: testInfo.outputPath('before-fleet-dark.png')});

        const wiredRuntime = row => ({
            ...row.sources,
            runtime: {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed', reason: null}
        });

        // Awake roster keeps the compact 5-swatch bar (no sleeping swatch when count is 0)
        await expect(page.locator('.fm-health-swatch.fm-state-sleeping')).toHaveCount(0);

        const sleepingRows = sampleRoster.map((row, index) => {
            if (index === 0) {
                return {
                    ...row,
                    state  : 'ok',
                    sources: wiredRuntime(row),
                    sleep  : {
                        wakeAt   : '2026-12-15T08:00:00.000Z',
                        wakeEarly: false,
                        reason   : 'budget',
                        source   : 'seat_sleep'
                    }
                }
            }

            if (index === 1) {
                return {
                    ...row,
                    state  : 'ok',
                    sources: wiredRuntime(row),
                    sleep  : 'operator'
                }
            }

            if (index === 2) {
                return {
                    ...row,
                    state  : 'ok',
                    sources: wiredRuntime(row),
                    sleep  : null
                }
            }

            return row
        });

        await landFleetRoster(page, sleepingRows);
        await settled();

        const
            adaCard     = page.locator('.fm-fleet-cards .fm-agent-card', {hasText: 'Ada'}),
            graceCard   = page.locator('.fm-fleet-cards .fm-agent-card', {hasText: 'Grace'}),
            vegaCard    = page.locator('.fm-fleet-cards .fm-agent-card', {hasText: 'Vega'}),
            clioCard    = page.locator('.fm-fleet-cards .fm-agent-card', {hasText: 'Clio'}),
            firstBadge  = adaCard.locator('.fm-card-sleep'),
            secondBadge = graceCard.locator('.fm-card-sleep'),
            thirdBadge  = clioCard.locator('.fm-card-sleep');

        await expect(firstBadge).toBeVisible();
        await expect(firstBadge).toContainText('Sleeping until');
        await expect(firstBadge).toContainText('budget');
        await expect(firstBadge).toContainText('early wakes muted');

        // Running sleeping seats show steady sleeping dot + word, never pulsing green working (#1292)
        await expect(adaCard.locator('.fm-state-dot')).toHaveClass(/fm-state-sleeping/);
        await expect(adaCard.locator('.fm-state-dot')).not.toHaveClass(/fm-state-ok|fm-live/);
        await expect(adaCard.locator('.fm-card-state')).toHaveText('sleeping');

        await expect(secondBadge).toBeVisible();
        await expect(secondBadge).toContainText('Sleeping until operator');
        await expect(graceCard.locator('.fm-state-dot')).toHaveClass(/fm-state-sleeping/);
        await expect(graceCard.locator('.fm-card-state')).toHaveText('sleeping');

        // Awake wired running seat keeps working; HealthBar tallies 2 sleeping and 1 working
        await expect(vegaCard.locator('.fm-state-dot')).toHaveClass(/fm-state-ok/);
        await expect(vegaCard.locator('.fm-card-state')).toHaveText('working');
        await expect(page.locator('.fm-health-swatch.fm-state-sleeping')).toBeVisible();
        await expect(page.locator('.fm-health-swatch.fm-state-sleeping .fm-sw-count')).toHaveText('2');
        await expect(page.locator('.fm-health-swatch.fm-state-ok .fm-sw-count')).toHaveText('1');

        await expect(thirdBadge).toBeHidden();

        // Card layout stays free of horizontal overflow in dark skin
        const darkOverflow = await adaCard.evaluate(el => el.scrollWidth > el.clientWidth + 1);
        expect(darkOverflow).toBe(false);

        // Open Agent Detail for the structured-sleep seat and verify calm resting dot, ledger, and section
        await adaCard.click();

        const
            detail          = page.locator('.fm-agent-detail'),
            detailDot       = detail.locator('.fm-detail-header .fm-state-dot'),
            detailSleepPill = page.locator('.fm-detail-ledger .fm-freshness.is-sleeping'),
            sleepSection    = page.locator('.fm-seat-sleep');

        await expect(detailDot).toHaveClass(/fm-state-sleeping/);
        await expect(detailDot).not.toHaveClass(/fm-state-ok|fm-live/);
        await expect(detailSleepPill.first()).toBeVisible();
        await expect(detailSleepPill.first()).toHaveText('sleeping');
        await expect(detailSleepPill.nth(1)).toContainText('muted');
        await expect(sleepSection).toBeVisible();
        await expect(sleepSection.locator('.fm-seat-sleep-status.is-sleeping')).toContainText('budget');
        await expect(sleepSection.locator('.fm-seat-sleep-status.is-sleeping')).toContainText('early high-priority wakes muted');
        // Unwired sample plane renders read-only status with no write buttons
        await expect(sleepSection.getByRole('button', {name: 'Wake now'})).toBeHidden();
        await expect.poll(async () => page.locator('.fm-agent-detail').evaluate(el => {
            const style = getComputedStyle(el);

            return Number(style.opacity) === 1 && style.transform === 'none'
        }), {timeout: 10000}).toBe(true);

        const darkBg = await page.locator('.fm-fleet-cockpit').evaluate(el => getComputedStyle(el).backgroundColor);

        await page.screenshot({path: testInfo.outputPath('after-fleet-detail-sleep-dark.png')});

        // Switch to light skin and verify sleeping surfaces stay legible and unclipped
        const themeButton = page.locator('.agent-theme-button');

        await expect(themeButton).toBeVisible();
        await themeButton.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('.agent-os-viewport.neo-theme-neo-light')).toBeVisible({timeout: 15000});
        await expect.poll(async () => page.locator('.fm-fleet-cockpit').evaluate(el => getComputedStyle(el).backgroundColor), {timeout: 15000}).not.toBe(darkBg);
        await page.evaluate(() => Promise.all([
            document.fonts.ready,
            ...document.getAnimations({subtree: true}).map(anim => anim.finished.catch(() => {}))
        ]));

        const lightOverflow = await adaCard.evaluate(el => el.scrollWidth > el.clientWidth + 1);
        expect(lightOverflow).toBe(false);
        await page.screenshot({animations: 'disabled', path: testInfo.outputPath('after-fleet-detail-sleep-light.png')})
    })
});
