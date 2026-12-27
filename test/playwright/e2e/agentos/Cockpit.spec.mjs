import {expect, landFleetOpenWork, landFleetRoster, landFleetSample, test} from '../../fixtures.mjs';
import {sampleOpenWork, sampleRoster}                                      from '../../fixture/fleetSample.mjs';

/**
 * @summary Verifies the AgentOS harness shell boots to the left-rail keeper-view nav with the Fleet
 * cockpit as the default surface, and that the keeper views are reachable via the rail.
 *
 * The app boots to the header chrome + the left-rail nav (Home / Fleet / Accounts / Chat)
 * with Fleet active — the CARD cockpit (fleet grid + health bar + activity stream). The retired
 * settings panel must be GONE everywhere: no mounted surface, no Control rail tab — lifecycle
 * lives on the cards (B4), setup lives in the S5 zone + Accounts.
 *
 * @see apps/agentos/view/Viewport.mjs
 */
test.describe('AgentOS harness shell — left-rail keeper-view nav', () => {
    test.setTimeout(120000);

    test('boots to the Fleet cockpit default; the retired Control surface is gone; Accounts reachable via the rail', async ({page}) => {
        await page.goto('/apps/agentos/index.html');

        // boots end-to-end: the header chrome + the left-rail keeper-view shell
        await expect(page.locator('.agent-top-toolbar')).toBeVisible({timeout: 60000});
        await expect(page.locator('.agent-shell')).toBeVisible({timeout: 60000});

        // Fleet is the default keeper-view: the CARD cockpit (fleet grid + health bar + activity stream)
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});
        await landFleetSample(page);
        await expect(page.locator('.fm-agent-card').first()).toBeVisible({timeout: 60000});
        expect(await page.locator('.fm-agent-card').count()).toBeGreaterThan(0);
        await expect(page.locator('.fm-health-bar')).toBeVisible();
        await expect(page.locator('.fm-activity-stream')).toBeVisible();

        // the retired settings panel is gone WHOLE: no mounted surface and no rail entry —
        // its grid was the FleetGrid's duplicate, lifecycle belongs to the card controls, and
        // add-agent belongs to the S5 rail zone
        await expect(page.locator('.agent-panel-settings')).toHaveCount(0);
        await expect(page.locator('.agent-shell').getByText('Control', {exact: true})).toHaveCount(0);

        // Accounts keeper-view reachable via the rail → with no definitions it opens on the shared
        // add-agent form and says why: no Fleet here answers its registry read, which is not an empty registry
        await page.locator('.agent-shell').getByText('Accounts', {exact: true}).click();
        await expect(page.locator('.agent-panel-accounts .fm-add-agent-form')).toBeVisible({timeout: 30000});
        await expect(page.locator('.agent-panel-accounts .fm-accounts-empty')).toContainText('The Fleet has not answered yet')
    });

    test('the sample fleet renders calm — zero per-card source alarms (#17210)', async ({page}) => {
        await page.goto('/apps/agentos/index.html');

        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});
        await landFleetSample(page);

        // the topology gate: the fixture landed as the fleet's answer, so the head reads live — a run
        // measuring the app's seed or a degraded read would be the wrong topology
        await expect(page.locator('.fm-fleet-head')).toHaveClass(/is-live/, {timeout: 30000});

        // the retired defect: one red "Roster not nominal · malformed source fact" strip per card for
        // the sample's unobserved source facts. Declared absence earns zero pixels — every strip stays hidden.
        expect(await page.locator('.fm-agent-card').count()).toBeGreaterThan(0);
        await expect(page.locator('.fm-card-strip:visible')).toHaveCount(0)
    });

    test('the sample fleet avatars load from fixtures, not GitHub (#635)', async ({page}) => {
        const githubRequests = [];

        // registered before the fixture route: Playwright matches the newest route first, so the
        // fixture answers the avatars and every other GitHub request lands here and is aborted
        await page.context().route('https://github.com/**', route => {
            githubRequests.push(route.request().url());
            return route.abort()
        });

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});
        await landFleetSample(page);

        await expect.poll(async () => page.evaluate(() => {
            const imgs = [...document.querySelectorAll('.fm-fleet-cards .fm-agent-card img.fm-card-avatar')];
            return imgs.length === 11 && imgs.every(img => img.complete && img.naturalWidth > 0)
        }), {message: 'all eleven sample cards show a loaded avatar', timeout: 15000, intervals: [250]}).toBe(true);

        expect(githubRequests, 'no avatar request reached GitHub').toEqual([])
    });

    test('a sample avatar login without a fixture file fails locally, never reaching the network (#635)', async ({page}) => {
        const githubRequests = [];

        await page.context().route('https://github.com/**', route => {
            githubRequests.push(route.request().url());
            return route.abort()
        });

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});
        await landFleetSample(page, {roster: false});
        await landFleetRoster(page, [{
            ...sampleRoster[0],
            agentId       : 'neo-no-such-login',
            githubUsername: 'neo-no-such-login',
            avatarUrl     : 'https://github.com/neo-no-such-login.png?size=80'
        }]);

        await expect.poll(async () => page.evaluate(() => {
            const img = document.querySelector('.fm-fleet-cards .fm-agent-card img.fm-card-avatar');
            return Boolean(img && img.complete && img.naturalWidth === 0)
        }), {message: 'the unfixtured avatar fails to load', timeout: 15000, intervals: [250]}).toBe(true);

        expect(githubRequests, 'the unfixtured login never reached the network').toEqual([])
    });

    test('the product bar spaces its controls on the 8px step, wide and narrow, in both themes', async ({page}) => {
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.agent-nightshift-button')).toBeVisible({timeout: 60000});

        /** @summary The distance between two product bar items' borders, read from their DOM rects. */
        const gap = (left, right) => page.evaluate(([l, r]) => {
            const rect = selector => document.querySelector(`.agent-top-toolbar ${selector}`).getBoundingClientRect();

            return rect(r).left - rect(l).right
        }, [left, right]);

        for (const theme of ['dark', 'light']) {
            if (theme === 'light') {
                // the band's own control, the app's theme API: never a class flipped on the root
                await page.locator('.agent-theme-button').click();
                await expect(page.locator('.agent-theme-button .fa-moon')).toHaveCount(1);
            }

            await page.setViewportSize({width: 1280, height: 800});
            await expect.poll(() => gap('.agent-nightshift-button', '.agent-theme-button'), `${theme}: Nightshift → theme switch`).toBeCloseTo(8, 1);
            expect(await gap('.agent-shell-title', '.fm-instance-switcher'), `${theme}: title → instance switcher`).toBeCloseTo(8, 1);
            expect(await gap('.agent-logo', '.agent-shell-title'), `${theme}: logo → title`).toBeCloseTo(15, 1);

            // ≤ 560px: the title hides and the toggle shows its glyph only
            await page.setViewportSize({width: 520, height: 800});
            await expect.poll(() => gap('.agent-nightshift-button', '.agent-theme-button'), `${theme}, narrow: Nightshift → theme switch`).toBeCloseTo(8, 1);
            expect(await gap('.agent-logo', '.fm-instance-switcher'), `${theme}, narrow: logo → instance switcher`).toBeCloseTo(8, 1)
        }
    });

    test('Fleet roster header, controls, harnesses bar, and cards align on one vertical rail with unclipped focus ring (#1182)', async ({page}) => {
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        const harnessGenerations = [{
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
        }];

        await landFleetRoster(page, sampleRoster, harnessGenerations);
        await landFleetOpenWork(page, sampleOpenWork);
        await expect(page.locator('.fm-harness-generations')).toBeVisible({timeout: 30000});
        await expect(page.locator('.fm-fleet-head .fm-awaiting-merge')).toBeVisible({timeout: 30000});
        await expect(page.locator('.fm-fleet-cards .fm-agent-card').first()).toBeVisible({timeout: 30000});

        const measureRails = () => page.evaluate(() => {
            const
                head         = document.querySelector('.fm-fleet-head'),
                title        = head.querySelector('.fm-fleet-title'),
                awaitingBtn  = head.querySelector('.fm-awaiting-merge'),
                controls     = document.querySelector('.fm-fleet-controls'),
                controlBtns  = [...controls.querySelectorAll('.neo-button')].filter(el => el.offsetParent !== null),
                harnesses    = document.querySelector('.fm-harness-generations'),
                list         = document.querySelector('.fm-fleet-cards'),
                cards        = [...list.querySelectorAll(':scope > .neo-list-item > .fm-agent-card')].map(el => ({
                    rect: el.getBoundingClientRect()
                })).filter(c => c.rect.width > 0 && c.rect.height > 0),
                minCardLeft  = Math.min(...cards.map(c => c.rect.left)),
                minCardTop   = Math.min(...cards.map(c => c.rect.top)),
                maxCardRight = Math.max(...cards.map(c => c.rect.right)),
                firstRow     = cards.filter(c => Math.abs(c.rect.top - minCardTop) <= 1).sort((a, b) => a.rect.left - b.rect.left),
                firstCol     = cards.filter(c => Math.abs(c.rect.left - minCardLeft) <= 1).sort((a, b) => a.rect.top - b.rect.top),
                colGap       = firstRow.length >= 2 ? firstRow[1].rect.left - firstRow[0].rect.right : null,
                rowGap       = firstCol.length >= 2 ? firstCol[1].rect.top  - firstCol[0].rect.bottom : null,
                listRect     = list.getBoundingClientRect(),
                scrollbarW   = list.offsetWidth - list.clientWidth;

            return {
                headLeft        : head.getBoundingClientRect().left,
                titleLeft       : title.getBoundingClientRect().left,
                controlsLeft    : controlBtns[0].getBoundingClientRect().left,
                harnessesLeft   : harnesses.getBoundingClientRect().left,
                cardLeft        : minCardLeft,
                headRight       : head.getBoundingClientRect().right,
                awaitingRight   : awaitingBtn.getBoundingClientRect().right,
                awaitingWrapped : awaitingBtn.getBoundingClientRect().top > title.getBoundingClientRect().bottom - 1,
                controlsRight   : controlBtns.at(-1).getBoundingClientRect().right,
                controlsWrapped : controlBtns.at(-1).getBoundingClientRect().top > controlBtns[0].getBoundingClientRect().bottom - 1,
                harnessesRight  : harnesses.getBoundingClientRect().right,
                cardRight       : maxCardRight,
                cardRightTarget : listRect.right - scrollbarW,
                cardTopDelta    : minCardTop - listRect.top,
                colCount        : firstRow.length,
                colGap,
                rowGap,
                horizontalScroll: list.scrollWidth > list.clientWidth
            }
        });

        for (const viewport of [
            {name: 'desktop', width: 1440, height: 960, expectWrapped: false},
            {name: 'split',   width: 960,  height: 820, expectWrapped: false},
            {name: 'narrow',  width: 480,  height: 820, expectWrapped: true},
            {name: 'vessel',  width: 314,  height: 820, expectWrapped: true}
        ]) {
            await page.setViewportSize({width: viewport.width, height: viewport.height});
            await expect.poll(async () => {
                const m = await measureRails();
                return Math.max(
                    Math.abs(m.titleLeft     - m.headLeft),
                    Math.abs(m.controlsLeft  - m.headLeft),
                    Math.abs(m.harnessesLeft - m.headLeft),
                    Math.abs(m.cardLeft      - m.headLeft)
                )
            }, `${viewport.name}: left rail alignment across all 4 bands`).toBeLessThanOrEqual(1);

            await expect.poll(async () => {
                const m = await measureRails();
                return Math.max(
                    Math.abs(m.cardRight - m.cardRightTarget),
                    m.rowGap === null ? 0 : Math.abs(m.rowGap - 10)
                )
            }, `${viewport.name}: rightmost card rail and inter-card row gutter settled`).toBeLessThanOrEqual(2);

            const m = await measureRails();

            expect(m.awaitingWrapped,                             `${viewport.name}: awaiting-merge wrap state`).toBe(viewport.expectWrapped);
            expect(m.controlsWrapped,                             `${viewport.name}: trailing filter wrap state`).toBe(viewport.expectWrapped);
            expect(Math.abs(m.awaitingRight  - m.headRight),      `${viewport.name}: awaiting-merge right rail`).toBeLessThanOrEqual(1);
            expect(Math.abs(m.controlsRight  - m.headRight),      `${viewport.name}: controls right rail`).toBeLessThanOrEqual(1);
            expect(Math.abs(m.harnessesRight - m.headRight),      `${viewport.name}: harnesses right rail`).toBeLessThanOrEqual(1);
            expect(Math.abs(m.cardTopDelta),                      `${viewport.name}: row-0 card flush with list top`).toBeLessThanOrEqual(1);
            expect(m.horizontalScroll,                            `${viewport.name}: zero horizontal overflow`).toBe(false);
            if (m.colGap !== null) {
                expect(m.colGap, `${viewport.name}: inter-card column gutter`).toBeCloseTo(10, 0)
            }
            if (m.rowGap !== null) {
                expect(m.rowGap, `${viewport.name}: inter-card row gutter`).toBeCloseTo(10, 0)
            }
        }

        // Keyboard focus ring on column-0 / top-row and rightmost top-row card stays fully inside `.fm-fleet-cards` (unclipped)
        await page.setViewportSize({width: 1440, height: 960});
        await expect.poll(async () => (await measureRails()).colCount, 'desktop viewport renders multiple columns').toBeGreaterThanOrEqual(2);
        const desktopMetrics = await measureRails();

        const measureFocusRing = () => page.evaluate(() => {
            const
                list       = document.querySelector('.fm-fleet-cards'),
                listRect   = list.getBoundingClientRect(),
                activeItem = document.activeElement?.closest('.neo-list-item'),
                card       = activeItem?.querySelector(':scope > .fm-agent-card'),
                cardRect   = card.getBoundingClientRect(),
                style      = getComputedStyle(card),
                width      = parseFloat(style.outlineWidth) || 0,
                offset     = parseFloat(style.outlineOffset) || 0,
                outset     = Math.max(0, width + offset);

            return {
                outlineStyle : style.outlineStyle,
                outlineWidth : width,
                outlineOffset: offset,
                clippedLeft  : (cardRect.left   - outset) < listRect.left - 0.5,
                clippedTop   : (cardRect.top    - outset) < listRect.top  - 0.5,
                clippedRight : (cardRect.right  + outset) > (listRect.left + list.clientWidth) + 0.5,
                clippedBottom: (cardRect.bottom + outset) > (listRect.top + list.scrollHeight) + 0.5
            }
        });

        const firstItem = page.locator('.fm-fleet-cards > .neo-list-item').first();
        await firstItem.focus();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowLeft');

        const firstCardRing = await measureFocusRing();
        expect(firstCardRing.outlineStyle).toBe('solid');
        expect(firstCardRing.outlineWidth).toBeGreaterThanOrEqual(2);
        expect(firstCardRing.clippedLeft,   'col-0 focus ring not clipped on left edge').toBe(false);
        expect(firstCardRing.clippedTop,    'col-0 focus ring not clipped on top edge').toBe(false);
        expect(firstCardRing.clippedRight,  'col-0 focus ring not clipped on right edge').toBe(false);
        expect(firstCardRing.clippedBottom, 'col-0 focus ring not clipped on bottom edge').toBe(false);

        for (let step = 1; step < desktopMetrics.colCount; step++) {
            await page.keyboard.press('ArrowRight')
        }

        const rightmostCardRing = await measureFocusRing();
        expect(rightmostCardRing.outlineStyle).toBe('solid');
        expect(rightmostCardRing.outlineWidth).toBeGreaterThanOrEqual(2);
        expect(rightmostCardRing.clippedLeft,   'rightmost focus ring not clipped on left edge').toBe(false);
        expect(rightmostCardRing.clippedTop,    'rightmost focus ring not clipped on top edge').toBe(false);
        expect(rightmostCardRing.clippedRight,  'rightmost focus ring not clipped on right edge').toBe(false);
        expect(rightmostCardRing.clippedBottom, 'rightmost focus ring not clipped on bottom edge').toBe(false)
    });
});
