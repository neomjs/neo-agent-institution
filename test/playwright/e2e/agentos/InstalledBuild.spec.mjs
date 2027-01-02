import {expect, test} from '@playwright/test';
import {projectDeploymentStateForFleet} from '../../../../node_modules/neo-agent-brain/ai/services/fleet/projectDeploymentStateForFleet.mjs';

const
    checkedAt = '2026-12-23T08:37:05.256Z',
    sha = letter => letter.repeat(40),
    owner = (letter, behindBy) => ({revision: sha(letter), committedAt: checkedAt,
        comparison: {aheadBy: 0, behindBy, checkedAt, upstream: behindBy ? sha('f') : sha(letter), source: 'github'}}),
    build = {state: 'available', owners: {product: owner('c', 0), brain: owner('b', 11), engine: owner('e', 3)}},
    generatedAt = 1790000000000,
    picture = projectDeploymentStateForFleet({generatedAt,
        services: ['mc-server', 'kb-server', 'chroma', 'fleet-server', 'orchestrator', 'embedding'].map((serviceKey, index) => ({
            serviceKey, status: 'available', observedAt: generatedAt,
            memoryPressure: {disposition: 'below'},
            restartChurn: {baseline: 'available', detecting: false},
            classification: {serviceClass: 'store', appliedMemoryThreshold: 85, sampleCount: 120},
            diagnosis: {status: 'healthy'},
            ...(index < 2 ? {runtimeRevision: {revision: sha(index ? 'b' : 'a'), behindBy: index ? 11 : 49,
                checkedAt, comparedTo: 'dev', reason: null}} : {})
        }))}, {ageMs: 12000});

for (const width of [1552, 700]) {
    test(`independent local/plane revisions and reachable service cards at ${width}px`, async ({page}) => {
        await page.setViewportSize({width, height: 850});
        await page.addInitScript(receipt => {
            window.neoShell = {installedBuild: async () => receipt, seatRootStatus: async () => ({packaged: false}),
                seatRootPlan: async () => null, seatRootConsent: async () => null}
        }, build);
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.agent-shell')).toBeVisible({timeout: 60000});
        await page.evaluate(() => { location.hash = '#/system' });
        await expect(page.locator('.fm-system-view')).toBeVisible();
        const result = await page.evaluate(({picture, width}) => Neo.worker.App.loadModule({
            path: `../../../../test/playwright/visual/systemPlanes.driver.mjs?picture=${encodeURIComponent(JSON.stringify(picture))}&t=${width}`
        }), {picture, width});
        expect(result.success).toBe(true);
        await expect(page.getByText(`Brain: ${sha('b')} ·`, {exact: false}).first()).toContainText('11 commits behind dev');
        await expect(page.getByText(`Memory Core Brain: ${sha('a')} ·`, {exact: false})).toContainText('49 commits behind dev');
        await expect(page.getByText(`Knowledge Base Brain: ${sha('b')} ·`, {exact: false})).toContainText('11 commits behind dev');
        await expect(page.locator('.fm-plane-card')).toHaveCount(6);
        const reach = await page.locator('.fm-system-view').evaluate(el => ({
            planeHeight: el.querySelector('.fm-plane-list').getBoundingClientRect().height,
            overflow: el.scrollWidth - el.clientWidth
        }));
        expect(reach.planeHeight).toBeGreaterThanOrEqual(200);
        expect(reach.overflow).toBeLessThanOrEqual(1);
        const lastCard = page.locator('.fm-plane-card').last();
        await lastCard.scrollIntoViewIfNeeded();
        await expect(lastCard).toBeInViewport();
        const logs = page.locator('.fm-system-logs');
        await logs.scrollIntoViewIfNeeded();
        await expect(logs).toBeInViewport()
    })
}
