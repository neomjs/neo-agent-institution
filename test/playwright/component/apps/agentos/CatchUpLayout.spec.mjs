import {test, expect} from '@playwright/test';

let paneId;

const WINDOW = {
    semantics  : 'half-open',
    windowStart: '2026-07-17T12:00:00.000Z',
    windowEnd  : '2026-07-18T12:00:00.000Z'
};

/**
 * @summary Mounted Catch up pane layout and scroll witness: with two source cards and 20 citations
 * inside a 660 px high pane, `.fm-catch-up-sources` scrolls vertically so both cards and every
 * citation can be scrolled into view within the scrolling container's bounds, card children keep
 * their natural content height instead of stretching via `flex: 1 1 0%`, a retrieval failure renders
 * as the card body rather than an empty window, and Refresh displays one in-flight reading line
 * until the next snapshot (including unavailable) arrives.
 *
 * Run: npx playwright test -c test/playwright/playwright.config.component.mjs test/playwright/component/apps/agentos/CatchUpLayout.spec.mjs
 *
 * @see apps/agentos/view/fleet/catchup/Container.mjs
 * @see resources/css/src/apps/agentos/fleet/catchup/Container.css
 */
test.describe('AgentOS.view.fleet.catchup.Container — scroll, natural card height, failed-read truth, and reading line', () => {
    test.beforeEach(async ({page}) => {
        await page.goto('test/playwright/component/apps/empty-viewport/index.html');
        await page.waitForSelector('#component-test-viewport', {state: 'attached'});
    });

    test.afterEach(async ({page}) => {
        if (paneId) {
            await page.evaluate(id => Neo.worker.App.destroyNeoInstance(id), paneId);
            paneId = null
        }
    });

    test('two cards and 20 citations scroll cleanly inside a 660px pane with natural child heights and honest failure/reading states', async ({page}) => {
        const citations = Array.from({length: 20}, (_, index) => ({
            type     : 'pull-request',
            id       : `pull:${23000 + index}`,
            drillDown: {operation: 'get_conversation', arguments: {pr_number: 23000 + index}}
        }));

        const initialSnapshot = {
            capability         : {state: 'degraded', capturedAt: WINDOW.windowEnd},
            needsFirstUseWindow: false,
            partition          : 'unified',
            viewerState        : {lastSeen: null, lastVisitAt: WINDOW.windowEnd},
            window             : WINDOW,
            sources            : {
                memory: {
                    source           : 'memory',
                    state            : 'available',
                    unavailableReason: null,
                    envelope         : {
                        notAuthority      : true,
                        generatedAt       : WINDOW.windowEnd,
                        sourceManifestHash: 'a1b2c3d4',
                        coverage          : {totalResolved: 20, included: 20, degraded: false, degradedReason: null},
                        citations,
                        synthesisAvailable: true,
                        synthesis         : [
                            'Memory synthesis across twenty turns covering visual baseline verification, Fleet setup auth alignment, and dock layout repairs.',
                            '1. Accounts view omitted dead read-back rows and moved config and repositories cards onto one row at wide viewports.',
                            '2. Catch up restored honest failure bodies, natural child heights, and vertical scrolling inside the sources container.',
                            '3. Nightshift added four-hour and six-hour duration spans while keeping existing open, eight-hour, and twelve-hour choices.',
                            '4. Memories retired the legacy thought wire alias once the pinned Brain revision advanced past the rename.',
                            '5. Follow-up design sweeps remain tracked against the installed candidate before closing the view epic.'
                        ].join('\n\n')
                    }
                },
                pullRequests: {
                    source           : 'pull-requests',
                    state            : 'degraded',
                    unavailableReason: null,
                    envelope         : {
                        notAuthority              : true,
                        generatedAt               : WINDOW.windowEnd,
                        sourceManifestHash        : 'd4c3b2a1',
                        coverage                  : {totalResolved: 0, included: 0, degraded: true, degradedReason: 'retrieval-failed: Could not authenticate with GitHub'},
                        citations                 : [],
                        synthesisAvailable        : false,
                        synthesisUnavailableReason: 'coverage-degraded',
                        synthesis                 : null
                    }
                }
            }
        };

        const created = await page.evaluate(config => Neo.worker.App.createNeoInstance(config), {
            importPath: '../../../../apps/agentos/view/fleet/catchup/Container.mjs',
            ntype     : 'fm-catch-up-pane',
            parentId  : 'component-test-viewport',
            height    : 660,
            width     : 900,
            snapshot  : initialSnapshot
        });

        if (!created.success) {
            throw new Error(`Component creation failed: ${created.error.message}`);
        }

        paneId = created.id;

        // Land the snapshot explicitly to clear the initial onConstructed historyRequest reading state
        await page.evaluate(([id, snap]) => Neo.worker.App.setConfigs({id, snapshot: {...snap}}), [paneId, initialSnapshot]);

        const pane    = page.locator('.fm-catch-up-pane'),
              sources = pane.locator('.fm-catch-up-sources'),
              cards   = sources.locator('.fm-catch-up-source'),
              rows    = sources.locator('.fm-catch-up-citation'),
              reading = pane.locator('.fm-catch-up-reading');

        await expect(cards).toHaveCount(2);
        await expect(rows).toHaveCount(20);
        await expect(reading).toBeHidden();

        // AC-1: retrieval-failed with totalResolved 0 shows the failure as the card body, never the empty-window sentence
        await expect(cards.nth(1).locator('.fm-catch-up-source-body')).toHaveText('retrieval-failed: Could not authenticate with GitHub');
        await expect(cards.nth(1)).not.toContainText('No source records in this window.');

        // AC-2: .fm-catch-up-sources scrolls vertically inside the 660px pane, every card child keeps natural height
        const geometry = await page.evaluate(() => {
            const scroller  = document.querySelector('.fm-catch-up-sources'),
                  paneEl    = document.querySelector('.fm-catch-up-pane'),
                  style     = getComputedStyle(scroller),
                  cardEls   = [...scroller.querySelectorAll('.fm-catch-up-source')],
                  childInfo = cardEls.flatMap(card => [...card.children].map(child => ({
                      cls         : child.className,
                      flex        : getComputedStyle(child).flex,
                      height      : child.getBoundingClientRect().height,
                      scrollHeight: child.scrollHeight
                  }))),
                  citationEls = [...scroller.querySelectorAll('.fm-catch-up-citation')].map(el => ({
                      flex        : getComputedStyle(el).flex,
                      height      : el.getBoundingClientRect().height,
                      scrollHeight: el.scrollHeight
                  }));

            return {
                paneHeight  : paneEl.getBoundingClientRect().height,
                overflowY   : style.overflowY,
                clientHeight: scroller.clientHeight,
                scrollHeight: scroller.scrollHeight,
                childInfo,
                citationEls
            }
        });

        expect(Math.round(geometry.paneHeight)).toBe(660);
        expect(geometry.overflowY).toBe('auto');
        expect(geometry.scrollHeight, 'two cards + 20 citations overflow the 660px pane and require scroll').toBeGreaterThan(geometry.clientHeight);

        for (const child of geometry.childInfo) {
            expect(child.flex, `card child ${child.cls} must not flex-1 stretch`).toBe('0 0 auto');
            expect(child.height, `card child ${child.cls} must keep natural content height`).toBeLessThanOrEqual(child.scrollHeight + 1)
        }

        for (const citation of geometry.citationEls) {
            expect(citation.flex, 'citation row must not flex-1 stretch').toBe('0 0 auto');
            expect(citation.height, 'citation row must keep natural content height').toBeLessThanOrEqual(citation.scrollHeight + 1)
        }

        // Scroll every citation and the second card into view and assert containment against .fm-catch-up-sources
        const assertContainedInScroller = async locator => {
            await locator.scrollIntoViewIfNeeded();
            const bounds = await locator.evaluate(el => {
                const scroller = el.closest('.fm-catch-up-sources').getBoundingClientRect(),
                      box      = el.getBoundingClientRect();

                return {
                    boxTop       : box.top,
                    boxBottom    : box.bottom,
                    scrollerTop  : scroller.top,
                    scrollerBot  : scroller.bottom,
                    scrollTop    : el.closest('.fm-catch-up-sources').scrollTop
                }
            });

            expect(bounds.boxTop).toBeGreaterThanOrEqual(bounds.scrollerTop - 1);
            expect(bounds.boxBottom).toBeLessThanOrEqual(bounds.scrollerBot + 1);

            return bounds
        };

        for (let i = 0; i < 20; i++) {
            await assertContainedInScroller(rows.nth(i))
        }

        const secondCardBounds = await assertContainedInScroller(cards.nth(1));
        expect(secondCardBounds.scrollTop, 'scrolling to the second card actually scrolled the sources container').toBeGreaterThan(0);

        // AC-3: clicking Refresh displays one in-flight reading line under the head; landing an unavailable answer clears it
        await pane.getByRole('button', {name: 'Refresh'}).click();
        await expect(reading).toBeVisible();
        await expect(reading).toHaveText('Reading history…');

        await page.evaluate(id => Neo.worker.App.setConfigs({
            id,
            snapshot: {
                capability         : {state: 'unavailable', reason: 'fleet history read failed'},
                needsFirstUseWindow: false,
                partition          : 'unified',
                viewerState        : {lastSeen: null, lastVisitAt: null},
                window             : null,
                sources            : null
            }
        }), paneId);

        await expect(reading).toBeHidden();
        await expect(sources).toContainText('Catch-up source unavailable.')
    })
});
