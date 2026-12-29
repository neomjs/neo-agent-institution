import path from 'node:path';
import {
    expect,
    landAcpGallery,
    landAgentDefinitions,
    landFleetSample,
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
    await expect(page.locator('.agent-panel-accounts .fm-agent-gallery')).toBeVisible({timeout: 30000});
    await expect(page.locator('.agent-panel-accounts .fm-gallery-card')).toHaveCount(46, {timeout: 30000})
}

test.describe('AgentOS ACP Agent Gallery (#1380)', () => {
    test.setTimeout(120000);

    test('AC-1, AC-2, AC-5: keyboard-only search for Cursor among 46 agents, accessible card names, zero foreign requests', async ({page}) => {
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
        await expect(detail.locator('.fm-gallery-detail-facts')).toContainText('cursor.com');
        await expect(detail.locator('.fm-gallery-detail-facts')).toContainText('MB');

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

        // AC-2: zero foreign requests left the page across the entire flow
        expect(foreignRequests).toEqual([])
    });

    test('AC-3: hostile script-bearing SVGs render sanitized or fall back to a letter with zero script execution', async ({page}) => {
        await page.setViewportSize({width: 1280, height: 800});
        const foreignRequests = await blockForeignNetwork(page);

        await openAccountsGallery(page, {
            iconOverrides: {
                'amp-acp': ONLY_SCRIPT_SVG,
                cursor   : HOSTILE_SCRIPT_SVG
            }
        });

        const cursorImg = page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="cursor"] img.fm-gallery-card-icon');
        await expect(cursorImg).toBeVisible({timeout: 15000});

        const cursorSrc = await cursorImg.getAttribute('src');
        expect(cursorSrc).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);

        const decodedSvg = decodeURIComponent(cursorSrc.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
        expect(decodedSvg).toContain('<circle');
        expect(decodedSvg.toLowerCase()).not.toContain('<script');
        expect(decodedSvg.toLowerCase()).not.toContain('onload');

        // Script-only SVG falls back to letter avatar with no <img>
        const ampCard = page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="amp-acp"]');
        await expect(ampCard.locator('.fm-gallery-card-letter')).toHaveText('A');
        await expect(ampCard.locator('img')).toHaveCount(0);

        const xssState = await page.evaluate(() => ({
            onload    : globalThis.__acpSvgOnloadRan ?? null,
            onlyScript: globalThis.__acpSvgOnlyScriptRan ?? null,
            script    : globalThis.__acpSvgScriptRan ?? null
        }));
        expect(xssState).toEqual({onload: null, onlyScript: null, script: null});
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

    test('AC-4: 46 cards layout cleanly with zero horizontal overflow at 1280x800 and 390x844 in both dark and light skins', async ({page}) => {
        const foreignRequests = await blockForeignNetwork(page);

        await page.setViewportSize({width: 1280, height: 800});
        await openAccountsGallery(page);

        // Open Cursor detail panel so visual evidence shows cards + detail panel together
        await page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="cursor"]').click();
        await expect(page.locator('.agent-panel-accounts .fm-agent-gallery-detail .fm-gallery-detail-name')).toHaveText('Cursor');

        // Wait for icons to load so cards show real pictures
        await expect(page.locator('.agent-panel-accounts .fm-gallery-card[data-agent-id="cursor"] img.fm-gallery-card-icon')).toBeVisible({timeout: 15000});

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

        // 1. Desktop Dark (1280x800)
        await assertNoGalleryOverflow('desktop-dark');
        if (CAPTURE_DIR) {
            await page.screenshot({fullPage: true, path: path.join(CAPTURE_DIR, '1380-desktop-dark.png')})
        }

        // 2. Desktop Light (1280x800) — press Enter on the theme button (detail: 0 skips radial reveal)
        await page.locator('.agent-theme-button').focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('.agent-os-viewport')).toHaveClass(/neo-theme-neo-light/, {timeout: 15000});
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(0, 0);
        await page.waitForTimeout(450);
        await assertNoGalleryOverflow('desktop-light');
        if (CAPTURE_DIR) {
            await page.screenshot({fullPage: true, path: path.join(CAPTURE_DIR, '1380-desktop-light.png')})
        }

        // 3. Phone Light (390x844)
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForTimeout(300);
        await assertNoGalleryOverflow('phone-light');
        if (CAPTURE_DIR) {
            await page.screenshot({fullPage: true, path: path.join(CAPTURE_DIR, '1380-phone-light.png')})
        }

        // 4. Phone Dark (390x844)
        await page.locator('.agent-theme-button').focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('.agent-os-viewport')).toHaveClass(/neo-theme-neo-dark/, {timeout: 15000});
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(0, 0);
        await page.waitForTimeout(450);
        await assertNoGalleryOverflow('phone-dark');
        if (CAPTURE_DIR) {
            await page.screenshot({fullPage: true, path: path.join(CAPTURE_DIR, '1380-phone-dark.png')})
        }

        expect(foreignRequests).toEqual([])
    });
});
