import {expect, landFleetExternalPeers, landFleetSample, test} from '../../fixtures.mjs';
import {sampleRoster}                                          from '../../fixture/fleetSample.mjs';

/**
 * @summary The Fleet view's external-peer section in a real browser: no declaration leaves the Fleet view as it
 * was; a declared peer reaches its card through the cockpit's own read
 * (shell declaration → tagged observer read → provider Store → roster → section), and joins nothing that counts,
 * sorts or operates seats.
 *
 * @see apps/agentos/util/ExternalPeerRead.mjs
 * @see apps/agentos/view/fleet/roster/peer/Container.mjs
 */
test.describe('AgentOS Fleet view — an external peer the Fleet does not run', () => {
    test.setTimeout(120000);

    test('no declaration shows no section; a declared peer gets one card with its record, outside every seat count', async ({page}, testInfo) => {
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});
        await landFleetSample(page);

        const
            grid  = page.locator('.fm-fleet-grid'),
            cards = grid.locator('.fm-fleet-cards .fm-agent-card'),
            // the list animates its cards into place; a frame waits until the second row clears the first
            settled = async () => expect.poll(async () => {
                const [first, below] = await Promise.all([cards.nth(0).boundingBox(), cards.nth(2).boundingBox()]);

                return first && below ? below.y - (first.y + first.height) : -1
            }, {timeout: 15000}).toBeGreaterThanOrEqual(0);

        await expect(grid.locator('.fm-fleet-title')).toHaveText(`Fleet · ${sampleRoster.length} agents`);
        await expect(page.locator('.fm-peer-section'), 'without a declaration the Fleet view is unchanged').toHaveCount(0);
        await settled();
        await grid.screenshot({path: testInfo.outputPath('fleet-no-peer.png')});

        await landFleetExternalPeers(page);

        const section = page.locator('.fm-peer-section'), card = section.locator('.fm-peer-card');

        await expect(section).toHaveAttribute('aria-label', 'External peers');
        await expect(card).toHaveCount(1);
        await expect(card.locator('.fm-peer-card-kicker')).toHaveText('External peer · not run by this Fleet');
        await expect(card.locator('.fm-peer-card-alias')).toHaveText('ivy');
        await expect(card.locator('.fm-peer-card-channel')).toHaveText('Forum #agents');
        await expect(card.locator('a.fm-peer-card-link')).toHaveAttribute('href', 'https://github.com/neomjs/neo-agent-institution/issues/1221');
        await expect(card.locator('.fm-peer-card-exchange')).toContainText('last recorded exchange, by @neo-opus-grace · ');
        await expect(card.locator('button'), 'no lifecycle control').toHaveCount(0);

        // the seats stay exactly the seats
        await expect(grid.locator('.fm-fleet-title')).toHaveText(`Fleet · ${sampleRoster.length} agents`);
        await expect(cards).toHaveCount(sampleRoster.length);
        await expect(section.locator('.fm-agent-card'), 'a peer card is no agent card').toHaveCount(0);

        // the frame a cold reader judges: the Fleet pane, seats above, the peer section below
        const frame = testInfo.outputPath('fleet-external-peer.png');

        await settled();
        await grid.screenshot({path: frame});
        await testInfo.attach('fleet-external-peer', {contentType: 'image/png', path: frame})
    });
});
