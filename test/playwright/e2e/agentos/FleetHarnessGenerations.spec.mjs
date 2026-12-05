import {test, expect, degradeFleetRoster, landFleetRoster} from '../../fixtures.mjs';

const
    LONG_REFUSAL = 'probe-refused:app-contract-marker-missing:/Library/Managed Preferences/com.anthropic.claudefordesktop.plist',
    LIVE_SOURCES = {
        roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
        repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
        runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}
    },
    ROSTER_ROWS = [
        {
            agentId                  : 'neo-opus-ada',
            githubUsername           : 'neo-opus-ada',
            displayName              : 'Ada',
            engineTag                : 'opus-5',
            family                   : 'claude',
            harnessType              : 'claude-desktop',
            state                    : 'ok',
            participationStatus      : 'active',
            harnessGeneration        : {generationId: 'cd-6',  shortVersion: '6.6395.1',   buildVersion: '6395'},
            selectedHarnessGeneration: {generationId: 'cd-18', shortVersion: '18.35363.2', buildVersion: '35363'},
            harnessUpdateAvailable   : true,
            sources                  : LIVE_SOURCES
        },
        {
            agentId                  : 'neo-gemini-julia',
            githubUsername           : 'neo-gemini-julia',
            displayName              : 'Julia',
            engineTag                : 'gemini-4',
            family                   : 'gemini',
            harnessType              : 'antigravity',
            state                    : 'ok',
            participationStatus      : 'active',
            harnessGeneration        : {generationId: 'ag-238', shortVersion: '2.38.0', buildVersion: '23800'},
            selectedHarnessGeneration: {generationId: 'ag-238', shortVersion: '2.38.0', buildVersion: '23800'},
            harnessUpdateAvailable   : false,
            sources                  : LIVE_SOURCES
        }
    ],
    DEGRADED_GENERATIONS = [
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
            outcome         : 'rejected',
            lastCheckAt     : '2026-12-05T15:00:00.000Z',
            candidateVersion: '26.1205.50000',
            selectedVersion : '26.1201.41126',
            selected        : {generationId: 'cx-26', shortVersion: '26.1201.41126', buildVersion: '41126', at: '2026-12-01T10:00:00.000Z', provenAt: null},
            reason          : 'host-policy-missing:disable-auto-updates',
            ledgerError     : null,
            recentRejections: [
                {id: 'cx-r1', shortVersion: '26.1205.50000', buildVersion: '50000', at: '2026-12-05T15:00:00.000Z', reason: 'probe-refused:prior-check'}
            ]
        }
    ];

test.describe('Fleet cockpit — Harness Generations & seat drift end-to-end', () => {
    test('surfaces per-family rejections, seat drift on card and Agent Detail, and older-Brain fallback in dark and light themes', async ({page}, testInfo) => {
        await page.setViewportSize({width: 1440, height: 960});
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        // Cold boot keeps the harness generations bar hidden before any roster answers
        await expect(page.locator('.fm-harness-generations')).toBeHidden();

        // Land live roster with degraded Claude Desktop rejection, not-opted-in Codex, and drifted running seat Ada
        await landFleetRoster(page, ROSTER_ROWS, DEGRADED_GENERATIONS);

        await expect(page.locator('.fm-harness-generations.is-degraded')).toBeVisible({timeout: 30000});
        await expect(page.locator('.fm-harness-callout')).toContainText('Claude Desktop rejected 18.35363.2');
        await expect(page.locator('.fm-harness-callout')).toContainText(LONG_REFUSAL);
        await expect(page.locator('.fm-harness-details')).toBeHidden();

        // Running seat Ada lags selected generation -> card renders drift status without auto-restarting
        const adaCard = page.locator('.fm-agent-card', {hasText: 'Ada'});

        await expect(adaCard.locator('.fm-card-control-status.is-harness-drift')).toHaveText('running 6.6395.1 · 18.35363.2 ready on restart');

        // Current running seat Julia shows no drift status
        const juliaCard = page.locator('.fm-agent-card', {hasText: 'Julia'});

        await expect(juliaCard.locator('.fm-card-control-status')).toBeHidden();

        // Selecting Ada opens Agent Detail showing her harness generation drift in SeatRuntimeContainer
        await adaCard.locator('.fm-card-name').click();
        await expect(page.locator('.fm-seat-runtime .fm-runtime-harness.is-drifted')).toContainText(
            'Harness: running 6.6395.1 · 18.35363.2 ready on restart. Restart this seat to adopt the selected generation.'
        );

        await page.evaluate(() => document.fonts.ready);
        await testInfo.attach('cockpit-harness-degraded-dark', {
            body       : await page.screenshot(),
            contentType: 'image/png'
        });

        // Same-profile roster refresh failure turns the roster stale: panel, card, and Agent Detail all
        // qualify retained values as last reported and withhold unqualified restart guidance until recovery
        await degradeFleetRoster(page, 'bridge transport interrupted');

        await expect(page.locator('.fm-fleet-stale')).toHaveText('stale — reconnecting');
        await expect(page.locator('.fm-harness-generations.is-stale')).toBeVisible();
        await expect(page.locator('.fm-harness-stale')).toHaveText('last reported · stale');
        await expect(page.locator('.fm-harness-callout')).toContainText('Last reported (stale): ⚠ Claude Desktop rejected 18.35363.2');
        await expect(page.locator('.fm-harness-callout')).not.toContainText('Codex rejected');
        await expect(adaCard.locator('.fm-card-control-status.is-harness-drift.is-stale')).toHaveText(
            'last reported 6.6395.1 · selected 18.35363.2 (stale)'
        );
        await expect(page.locator('.fm-seat-runtime .fm-runtime-harness.is-stale')).toContainText(
            'Harness (last reported, stale): running 6.6395.1; selected 18.35363.2. Waiting for a fresh roster answer before confirming restart readiness.'
        );
        await testInfo.attach('cockpit-harness-stale-dark', {
            body       : await page.screenshot(),
            contentType: 'image/png'
        });

        // Recovery clears stale qualification across the panel, seat card, and Agent Detail
        await landFleetRoster(page, ROSTER_ROWS, DEGRADED_GENERATIONS);

        await expect(page.locator('.fm-harness-generations.is-stale')).toHaveCount(0);
        await expect(page.locator('.fm-harness-stale')).toBeHidden();
        await expect(adaCard.locator('.fm-card-control-status.is-harness-drift')).toHaveText(
            'running 6.6395.1 · 18.35363.2 ready on restart'
        );
        await expect(page.locator('.fm-seat-runtime .fm-runtime-harness.is-drifted')).toContainText(
            'Harness: running 6.6395.1 · 18.35363.2 ready on restart. Restart this seat to adopt the selected generation.'
        );

        // Dismiss the auto-hidden right-edge Agent Detail drawer before interacting with the right-aligned toggle
        await page.keyboard.press('Escape');
        await expect(page.locator('.fm-agent-detail')).toBeHidden();

        // Expanding Details shows all 3 family cards, preserved prior candidate on opted-out Codex,
        // recent rejections, host-gate reason, and /Applications/*.app hint
        await page.locator('.fm-harness-toggle').click();
        await expect(page.locator('.fm-harness-details')).toBeVisible();
        await expect(page.locator('.fm-harness-card')).toHaveCount(3);
        await expect(page.locator('.fm-harness-details')).toContainText('Prior candidate');
        await expect(page.locator('.fm-harness-details')).toContainText('26.1205.50000 (rejected)');
        await expect(page.locator('.fm-harness-hint')).toContainText('/Applications/*.app');

        await testInfo.attach('cockpit-harness-expanded-dark', {
            body       : await page.screenshot(),
            contentType: 'image/png'
        });

        // Verify light theme renders cleanly too
        await page.locator('.agent-theme-button').click();
        await expect(page.locator('body')).toHaveClass(/neo-theme-neo-light/);
        await testInfo.attach('cockpit-harness-expanded-light', {
            body       : await page.screenshot(),
            contentType: 'image/png'
        });

        // Older Brain omitting harnessGenerations falls back cleanly without breaking the roster
        await landFleetRoster(page, ROSTER_ROWS);
        await expect(page.locator('.fm-harness-generations.is-unsupported')).toBeVisible();
        await expect(page.locator('.fm-harness-unsupported')).toHaveText('unavailable on this Brain runtime');
        await expect(page.locator('.fm-agent-card')).toHaveCount(2)
    })
});
