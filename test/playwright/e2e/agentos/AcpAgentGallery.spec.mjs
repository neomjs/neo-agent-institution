import path from 'node:path';
import {
    expect,
    landAcpGallery,
    landAgentDefinitions,
    landFleetSample,
    readAcpGalleryBridgeCalls,
    releaseDelayedAcpGallery,
    test
} from '../../fixtures.mjs';
import {
    HOSTILE_SCRIPT_SVG,
    ONLY_SCRIPT_SVG,
    SAMPLE_ACP_GALLERY_FETCHED_AT
} from '../../fixture/acpGallerySample.mjs';

const CAPTURE_DIR = process.env.ACP_GALLERY_CAPTURE_DIR || '';

/**
 * @summary Blocks and records every non-localhost request leaving the browser page (AC-2).
 * @param {Object} page Playwright page
 * @returns {Promise<String[]>} Live array collecting any attempted foreign URLs
 */
async function blockForeignNetwork(page) {
    const foreign = [];

    await page.route('**/*', route => {
        const url = new URL(route.request().url());

        if (['data:', 'blob:', 'about:'].includes(url.protocol)) {
            return route.continue()
        }

        if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]') {
            return route.continue()
        }

        foreign.push(url.href);
        return route.abort()
    });

    return foreign
}

/**
 * @summary Boots AgentOS, lands the 46-agent gallery + sample definitions, and opens Accounts → New agent.
 * @param {Object} page Playwright page
 * @param {Object} [galleryOptions={}] Options forwarded to `landAcpGallery`
 */
async function openAccountsGallery(page, galleryOptions = {}) {
    await page.goto('/apps/agentos/index.html');
    await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

    await landFleetSample(page, {roster: false, activity: false});
    await landAgentDefinitions(page);
    await landAcpGallery(page, galleryOptions);

    await page.getByRole('tab', {name: 'Accounts'}).click();
    await expect(page.locator('.agent-panel-accounts')).toBeVisible({timeout: 30000});

    await page.locator('.fm-accounts-add').click();

    if (!galleryOptions.delayCatalog) {
        await expect(page.locator('.agent-panel-accounts .fm-agent-gallery')).toBeVisible({timeout: 30000});
        await expect(page.locator('.agent-panel-accounts .fm-gallery-card')).toHaveCount(46, {timeout: 30000})
    }
}

/**
 * @summary Computes WCAG-2.1 contrast ratio between two `rgb(...)` CSS colors inside the page.
 * @param {Object} page Playwright page
 * @param {String} iconSelector Selector for the masked monochrome icon element
 * @param {String} bgSelector   Selector for its background container
 * @returns {Promise<{contrast: Number, fg: String, bg: String, maskImage: String}>}
 */
async function measureMaskedIconContrast(page, iconSelector, bgSelector) {
    return page.evaluate(({iconSel, bgSel}) => {
        const toRgb = value => {
            const
                canvas = document.createElement('canvas'),
                ctx    = canvas.getContext('2d');

            canvas.width  = 1;
            canvas.height = 1;
            ctx.fillStyle = value;
            ctx.fillRect(0, 0, 1, 1);

            const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;

            return [r, g, b]
        };
        const luminance = ([r, g, b]) => {
            const lin = [r, g, b].map(c => {
                const s = c / 255;
                return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
            });

            return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
        };

        const
            iconEl    = document.querySelector(iconSel),
            bgEl      = document.querySelector(bgSel),
            iconStyle = iconEl ? getComputedStyle(iconEl) : null,
            bgStyle   = bgEl ? getComputedStyle(bgEl) : null,
            fg        = iconStyle?.backgroundColor || '',
            bg        = bgStyle?.backgroundColor || '',
            l1        = luminance(toRgb(fg)),
            l2        = luminance(toRgb(bg)),
            contrast  = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

        return {
            bg,
            contrast : Number(contrast.toFixed(2)),
            fg,
            maskImage: iconStyle?.maskImage || iconStyle?.webkitMaskImage || ''
        }
    }, {bgSel: bgSelector, iconSel: iconSelector})
}

/**
 * @summary Asserts that both the detail inspector panel and its "Give it a seat" CTA button sit
 * visibly inside the current viewport.
 * @param {Object} page  Playwright page
 * @param {String} label Diagnostic label for failure output
 */
async function assertDetailAndCtaInViewport(page, label) {
    const
        viewport  = page.viewportSize(),
        detail    = page.locator('.agent-panel-accounts .fm-agent-gallery-detail'),
        cta       = detail.locator('.fm-gallery-cta'),
        detailBox = await detail.boundingBox(),
        ctaBox    = await cta.boundingBox();

    expect(detailBox, `${label}: detail boundingBox`).not.toBeNull();
    expect(ctaBox, `${label}: CTA boundingBox`).not.toBeNull();

    expect(detailBox.x, `${label}: detail left >= 0`).toBeGreaterThanOrEqual(-1);
    expect(detailBox.x + detailBox.width, `${label}: detail right <= viewport`).toBeLessThanOrEqual(viewport.width + 1);
    expect(detailBox.y, `${label}: detail top >= 0`).toBeGreaterThanOrEqual(-1);
    expect(detailBox.y, `${label}: detail top < viewport height`).toBeLessThan(viewport.height);

    expect(ctaBox.x, `${label}: CTA left >= 0`).toBeGreaterThanOrEqual(0);
    expect(ctaBox.x + ctaBox.width, `${label}: CTA right <= viewport`).toBeLessThanOrEqual(viewport.width + 1);
    expect(ctaBox.y, `${label}: CTA top >= 0`).toBeGreaterThanOrEqual(0);
    expect(ctaBox.y + ctaBox.height, `${label}: CTA bottom <= viewport`).toBeLessThanOrEqual(viewport.height + 1)
}

test.describe('AgentOS ACP Agent Gallery (#1380)', () => {
    test.setTimeout(120000);

    test('AC-1, AC-2, AC-5, RA-5, RA-6, RA-8c: keyboard-only search for Cursor, single probeSize inspect, link policy, zero foreign requests', async ({page}) => {
        await page.setViewportSize({width: 1280, height: 800});
        const foreignRequests = await blockForeignNetwork(page);

        await openAccountsGallery(page);

        // Tier ordering check: installed agents appear first, then free-to-start (OpenCode), then rest A-Z
        const firstThreeIds = await page.locator('.agent-panel-accounts .fm-gallery-card').evaluateAll(
            nodes => nodes.slice(0, 3).map(node => node.dataset.agentId)
        );
        expect(firstThreeIds).toEqual(['claude-acp', 'codex-acp', 'opencode']);

        // AC-5: accessible name includes name and state; unavailable card is greyed, visible, and shows reason
        const gooseCard = page.locator('.agent-panel-accounts').getByRole('option', {name: 'Goose, not available for Windows'});
        await expect(gooseCard).toBeVisible();
        await expect(gooseCard).toHaveClass(/\bis-unavailable\b/);
        await expect(gooseCard.locator('.fm-gallery-card-reason')).toHaveText('not available for Windows');

        // AC-1: find Cursor by typing "cur", open detail, and reach AddAgentForm with keyboard alone
        const searchInput = page.locator('.agent-panel-accounts .fm-gallery-search input');
        await searchInput.focus();
        await page.keyboard.type('cur');

        const visibleCards = page.locator('.agent-panel-accounts .fm-gallery-card');
        await expect(visibleCards.first()).toHaveAttribute('data-agent-id', 'cursor', {timeout: 15000});
        expect(await visibleCards.count()).toBeLessThan(10);

        // Tab from search input directly onto the Cursor card, then Enter to open detail panel
        await page.keyboard.press('Tab');
        await expect(visibleCards.first()).toBeFocused();
        await page.keyboard.press('Enter');

        const detail = page.locator('.agent-panel-accounts .fm-agent-gallery-detail');
        await expect(detail).toBeVisible({timeout: 15000});
        await expect(detail.locator('.fm-gallery-detail-name')).toHaveText('Cursor');
        await expect(detail.locator('.fm-gallery-detail-facts')).toContainText('proprietary');
        await expect(detail.locator('.fm-gallery-detail-facts')).toContainText('cursor.com/docs/cli/acp');
        await expect(detail.locator('.fm-gallery-detail-facts')).toContainText('27.1 MB');
        await expect(detail.locator('.fm-gallery-detail-facts')).toContainText('downloads.cursor.com');

        // Non-github Website/License and binary archive host render as copyable text, zero <a> anchors on Cursor
        await expect(detail.locator('.fm-gallery-detail-facts a')).toHaveCount(0);

        // Inspect fires once with probeSize: true so download size resolves on demand
        const calls = await readAcpGalleryBridgeCalls(page);
        expect(calls.inspect).toEqual([{agentId: 'cursor', probeSize: true}]);

        // Tab from the selected card onto "Give it a seat", then Enter to reach AddAgentForm preselected
        await page.keyboard.press('Tab');
        const cta = detail.locator('.fm-gallery-cta');
        await expect(cta).toBeFocused();
        await expect(cta).toHaveText('Give it a seat');
        await page.keyboard.press('Enter');

        const form = page.locator('.agent-panel-accounts .fm-add-agent-form');
        await expect(form.locator('input[name="githubUsername"]')).toBeVisible({timeout: 15000});
        await expect(form.locator('.fm-add-acp-choice')).toBeVisible();
        await expect(form.locator('.fm-add-acp-choice-name')).toHaveText('Cursor');
        await expect(form.locator('.fm-add-acp-choice-meta')).toContainText('v2026.12.23');
        // AddAgentForm banner icon uses CSS mask, never <img>
        await expect(form.locator('.fm-add-acp-choice-icon')).toBeVisible();
        await expect(form.locator('.fm-add-acp-choice img')).toHaveCount(0);

        // AC-2: zero foreign requests left the page across the entire flow
        expect(foreignRequests).toEqual([])
    });

    test('RA-2: first and last card selections keep detail panel and Give it a seat visible at 1280x800 and 390x844', async ({page}) => {
        const foreignRequests = await blockForeignNetwork(page);

        await page.setViewportSize({width: 1280, height: 800});
        await openAccountsGallery(page);

        const
            cards  = page.locator('.agent-panel-accounts .fm-gallery-card'),
            detail = page.locator('.agent-panel-accounts .fm-agent-gallery-detail');

        // 1. Desktop (1280x800) — first card
        await cards.first().click();
        await expect(detail.locator('.fm-gallery-detail-name')).toHaveText('Claude Agent');
        await assertDetailAndCtaInViewport(page, '1280x800 first card');

        // 2. Desktop (1280x800) — last card (VT Code)
        await cards.last().scrollIntoViewIfNeeded();
        await cards.last().click();
        await expect(detail.locator('.fm-gallery-detail-name')).toHaveText('VT Code');
        await assertDetailAndCtaInViewport(page, '1280x800 last card');

        // VT Code (github.com repository + license + website) renders clickable <a> anchors
        await expect(detail.locator('.fm-gallery-detail-facts a')).toHaveCount(3);

        // 3. Mobile (390x844) — first card
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForTimeout(250);
        await cards.first().scrollIntoViewIfNeeded();
        await cards.first().click();
        await expect(detail.locator('.fm-gallery-detail-name')).toHaveText('Claude Agent');
        await assertDetailAndCtaInViewport(page, '390x844 first card');

        // 4. Mobile (390x844) — last card
        await cards.last().scrollIntoViewIfNeeded();
        await cards.last().click();
        await expect(detail.locator('.fm-gallery-detail-name')).toHaveText('VT Code');
        await assertDetailAndCtaInViewport(page, '390x844 last card');

        expect(foreignRequests).toEqual([])
    });

    test('AC-3, RA-3: Fleet-sanitized SVGs render via CSS mask with zero script execution and script-only falls back to letter', async ({page}) => {
        await page.setViewportSize({width: 1280, height: 800});
        const foreignRequests = await blockForeignNetwork(page);

        await openAccountsGallery(page, {
            iconOverrides: {
                'amp-acp': ONLY_SCRIPT_SVG,
                cursor   : HOSTILE_SCRIPT_SVG
            }
        });

        // Hostile SVG passed through Brain svgSanitizer renders as a masked <span> (never <img>)
        const cursorIcon = page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="cursor"] span.fm-gallery-card-icon');
        await expect(cursorIcon).toBeVisible({timeout: 15000});
        await expect(page.locator('.agent-panel-accounts .fm-gallery-card img')).toHaveCount(0);

        const iconMask = await cursorIcon.evaluate(el => el.style.getPropertyValue('--fm-acp-icon'));
        expect(iconMask).toMatch(/^url\("data:image\/svg\+xml;base64,/);

        const base64Body = iconMask.replace(/^url\("data:image\/svg\+xml;base64,/, '').replace(/"\)$/, '');
        const decodedSvg = Buffer.from(base64Body, 'base64').toString('utf8');
        expect(decodedSvg).toContain('<circle');
        expect(decodedSvg.toLowerCase()).not.toContain('<script');
        expect(decodedSvg.toLowerCase()).not.toContain('onload');

        // Script-only SVG is rejected by Brain svgSanitizer -> falls back to letter avatar
        const ampCard = page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="amp-acp"]');
        await expect(ampCard.locator('.fm-gallery-card-letter')).toHaveText('A');
        await expect(ampCard.locator('.fm-gallery-card-icon')).toHaveCount(0);

        const xssState = await page.evaluate(() => ({
            onload    : globalThis.__acpSvgOnloadRan ?? null,
            onlyScript: globalThis.__acpSvgOnlyScriptRan ?? null,
            script    : globalThis.__acpSvgScriptRan ?? null
        }));
        expect(xssState).toEqual({onload: null, onlyScript: null, script: null});
        expect(foreignRequests).toEqual([])
    });

    test('RA-7: late gallery catalog response does not steal focus or hide AddAgentForm once operator starts typing', async ({page}) => {
        await page.setViewportSize({width: 1280, height: 800});
        const foreignRequests = await blockForeignNetwork(page);

        await openAccountsGallery(page, {delayCatalog: true});

        const
            form          = page.locator('.agent-panel-accounts .fm-add-agent-form'),
            usernameInput = form.locator('input[name="githubUsername"]');

        await expect(usernameInput).toBeVisible({timeout: 15000});
        await usernameInput.focus();
        await page.keyboard.type('neo-early-bird');
        await expect(usernameInput).toHaveValue('neo-early-bird');
        await expect(usernameInput).toBeFocused();

        // Now resolve the delayed gallery response
        await releaseDelayedAcpGallery(page);

        // "Choose from gallery" becomes visible, but the form stays active with focus & input intact
        await expect(form.locator('.fm-add-gallery-trigger')).toBeVisible({timeout: 15000});
        await expect(page.locator('.agent-panel-accounts .fm-agent-gallery')).toBeHidden();
        await expect(usernameInput).toBeFocused();
        await expect(usernameInput).toHaveValue('neo-early-bird');

        expect(foreignRequests).toEqual([])
    });

    test('AC-7: offline cached list displays its date, and existing seats + edit form work unchanged', async ({page}) => {
        await page.setViewportSize({width: 1280, height: 800});
        const foreignRequests = await blockForeignNetwork(page);

        await openAccountsGallery(page, {
            fetchedAt: SAMPLE_ACP_GALLERY_FETCHED_AT,
            offline  : true
        });

        const offlineBanner = page.locator('.agent-panel-accounts .fm-gallery-offline');
        await expect(offlineBanner).toBeVisible();
        await expect(offlineBanner).toContainText('27 Dec 2026');
        await expect(page.locator('.agent-panel-accounts .fm-gallery-card')).toHaveCount(46);

        // Picking an existing seat returns to the edit configuration card unchanged
        const firstSeat = page.locator('.agent-panel-accounts .fm-accounts-list .neo-list-item').first();
        await firstSeat.click();

        await expect(page.locator('.agent-panel-accounts .fm-agent-config-card')).toBeVisible({timeout: 15000});
        await expect(page.locator('.agent-panel-accounts .fm-agent-config-card .fm-config-harness .fm-chip').first()).toBeVisible();
        await expect(page.locator('.agent-panel-accounts .fm-agent-gallery')).toBeHidden();
        expect(foreignRequests).toEqual([])
    });

    test('AC-4, RA-3: 46 cards layout cleanly with high-contrast monochrome icons at 1280x800 and 390x844 in dark and light skins', async ({page}) => {
        const foreignRequests = await blockForeignNetwork(page);

        await page.setViewportSize({width: 1280, height: 800});
        await openAccountsGallery(page);

        // Choose Claude Agent (first card) so visual evidence shows cards + detail panel + CTA on screen
        await page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="claude-acp"]').click();
        await expect(page.locator('.agent-panel-accounts .fm-agent-gallery-detail .fm-gallery-detail-name')).toHaveText('Claude Agent');

        // Wait for masked monochrome icons to load
        await expect(page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="claude-acp"] span.fm-gallery-card-icon')).toBeVisible({timeout: 15000});
        await expect(page.locator('.agent-panel-accounts .fm-agent-gallery-detail span.fm-gallery-detail-icon')).toBeVisible({timeout: 15000});

        const assertNoGalleryOverflow = async label => {
            const metrics = await page.evaluate(() => {
                const
                    gallery = document.querySelector('.agent-panel-accounts .fm-agent-gallery'),
                    list    = gallery?.querySelector('.fm-agent-gallery-list'),
                    cards   = [...(gallery?.querySelectorAll('.fm-gallery-card') ?? [])],
                    bounds  = gallery?.getBoundingClientRect();

                return {
                    cardCount   : cards.length,
                    galleryOver : gallery ? gallery.scrollWidth > gallery.clientWidth + 1 : true,
                    listOver    : list ? list.scrollWidth > list.clientWidth + 1 : true,
                    clippedCards: cards.filter(card => {
                        const rect = card.getBoundingClientRect();
                        return bounds && (rect.left < bounds.left - 2 || rect.right > bounds.right + 2)
                    }).length
                }
            });

            expect(metrics, `gallery overflow check (${label})`).toEqual({
                cardCount   : 46,
                clippedCards: 0,
                galleryOver : false,
                listOver    : false
            })
        };

        // 1. Desktop Dark (1280x800) + verify monochrome icon contrast >= 11
        await assertNoGalleryOverflow('desktop-dark');
        await assertDetailAndCtaInViewport(page, 'desktop-dark');
        const darkContrast = await measureMaskedIconContrast(
            page,
            '.agent-panel-accounts .fm-gallery-card[data-agent-id="claude-acp"] span.fm-gallery-card-icon',
            '.agent-panel-accounts .fm-gallery-card[data-agent-id="claude-acp"] .fm-gallery-card-media'
        );
        expect(darkContrast.maskImage).toContain('data:image/svg+xml');
        expect(darkContrast.contrast, `dark icon contrast (${darkContrast.fg} on ${darkContrast.bg})`).toBeGreaterThanOrEqual(11);
        if (CAPTURE_DIR) {
            await page.screenshot({path: path.join(CAPTURE_DIR, 'head-desktop-dark-1280x800.png')})
        }

        // 2. Desktop Light (1280x800) — press Enter on the theme button (detail: 0 skips radial reveal)
        await page.locator('.agent-theme-button').focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('.agent-os-viewport')).toHaveClass(/neo-theme-neo-light/, {timeout: 15000});
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(0, 0);
        await page.waitForTimeout(450);
        await assertNoGalleryOverflow('desktop-light');
        await assertDetailAndCtaInViewport(page, 'desktop-light');
        const lightContrast = await measureMaskedIconContrast(
            page,
            '.agent-panel-accounts .fm-gallery-card[data-agent-id="claude-acp"] span.fm-gallery-card-icon',
            '.agent-panel-accounts .fm-gallery-card[data-agent-id="claude-acp"] .fm-gallery-card-media'
        );
        expect(lightContrast.maskImage).toContain('data:image/svg+xml');
        expect(lightContrast.contrast, `light icon contrast (${lightContrast.fg} on ${lightContrast.bg})`).toBeGreaterThanOrEqual(11);
        if (CAPTURE_DIR) {
            await page.screenshot({path: path.join(CAPTURE_DIR, 'head-desktop-light-1280x800.png')})
        }

        // 3. Phone Light (390x844)
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForTimeout(300);
        await assertNoGalleryOverflow('phone-light');
        await assertDetailAndCtaInViewport(page, 'phone-light');
        if (CAPTURE_DIR) {
            await page.screenshot({path: path.join(CAPTURE_DIR, 'head-mobile-light-390x844.png')})
        }

        // 4. Phone Dark (390x844)
        await page.locator('.agent-theme-button').focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('.agent-os-viewport')).toHaveClass(/neo-theme-neo-dark/, {timeout: 15000});
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(0, 0);
        await page.waitForTimeout(450);
        await assertNoGalleryOverflow('phone-dark');
        await assertDetailAndCtaInViewport(page, 'phone-dark');
        if (CAPTURE_DIR) {
            await page.screenshot({path: path.join(CAPTURE_DIR, 'head-mobile-dark-390x844.png')})
        }

        expect(foreignRequests).toEqual([])
    });
});
