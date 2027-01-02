import fs   from 'node:fs';
import path from 'node:path';
import {
    expect,
    landSeatWindowBridge,
    readSeatWindowBridgeState,
    test,
    updateSeatWindowHost
} from '../../fixtures.mjs';

const CAPTURE_DIR = process.env.SEAT_WINDOW_CAPTURE_DIR || '';

const LIVE_SOURCES = {
    roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
    repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
    runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'},
    presence  : {source: 'fleet:presenceState', state: 'wired', confidence: 'observed'},
    wake      : {source: 'fleet:wakeState',     state: 'wired', confidence: 'observed'},
    throttle  : {source: 'fleet:throttleState', state: 'wired', confidence: 'observed'}
};

const BUILT_IN_DISPLAY = {
    displayUuid: 'uuid-builtin-retina',
    displayId  : 1,
    name       : 'Built-in Retina Display',
    isPrimary  : true,
    bounds     : {x: 0, y: 0, width: 1728, height: 1117},
    workArea   : {x: 0, y: 38, width: 1728, height: 1030}
};

const STUDIO_DISPLAY = {
    displayUuid: 'uuid-studio-display',
    displayId  : 2,
    name       : 'Studio Display',
    isPrimary  : false,
    bounds     : {x: 1728, y: 0, width: 2560, height: 1440},
    workArea   : {x: 1728, y: 25, width: 2560, height: 1415}
};

const SAMPLE_ROWS = [{
    id            : 'neo-opus-ada',
    displayName   : 'Ada',
    avatarUrl     : 'https://github.com/neo-opus-ada.png?size=80',
    githubUsername: 'neo-opus-ada',
    family        : 'claude',
    harnessType   : 'claude-desktop',
    lifecycle     : {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
    presence      : {source: 'fleet:presenceState', state: 'online', confidence: 'observed', lastSeenAt: '2027-01-02T03:00:00.000Z'},
    wake          : {source: 'fleet:wakeState', state: 'on', confidence: 'observed'},
    throttle      : {source: 'fleet:throttleState', state: 'none', confidence: 'observed'},
    sources       : LIVE_SOURCES
}, {
    id            : 'neo-opus-grace',
    displayName   : 'Grace',
    avatarUrl     : 'https://github.com/neo-opus-grace.png?size=80',
    githubUsername: 'neo-opus-grace',
    family        : 'gpt',
    harnessType   : 'codex-desktop',
    lifecycle     : {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
    presence      : {source: 'fleet:presenceState', state: 'online', confidence: 'observed', lastSeenAt: '2027-01-02T03:00:00.000Z'},
    wake          : {source: 'fleet:wakeState', state: 'on', confidence: 'observed'},
    throttle      : {source: 'fleet:throttleState', state: 'none', confidence: 'observed'},
    sources       : LIVE_SOURCES
}, {
    id            : 'neo-gpt-euclid',
    displayName   : 'Euclid',
    avatarUrl     : 'https://github.com/neo-gpt.png?size=80',
    githubUsername: 'neo-gpt-euclid',
    family        : 'claude',
    harnessType   : 'claude-code',
    lifecycle     : {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
    presence      : {source: 'fleet:presenceState', state: 'online', confidence: 'observed', lastSeenAt: '2027-01-02T03:00:00.000Z'},
    wake          : {source: 'fleet:wakeState', state: 'on', confidence: 'observed'},
    throttle      : {source: 'fleet:throttleState', state: 'none', confidence: 'observed'},
    sources       : LIVE_SOURCES
}];

const ADOPT_PLAN = {
    'neo-opus-ada'  : {displayUuid: STUDIO_DISPLAY.displayUuid,   rect: {x: 80, y: 40, width: 1200, height: 820}},
    'neo-opus-grace': {displayUuid: BUILT_IN_DISPLAY.displayUuid, rect: {x: 40, y: 24, width: 1080, height: 740}}
};

/**
 * @summary Captures a deterministic screenshot to Playwright's output path and, when configured,
 * to `SEAT_WINDOW_CAPTURE_DIR` for human review.
 * @param {Object} page
 * @param {Object} testInfo
 * @param {String} name
 * @returns {Promise<void>}
 */
async function captureScreen(page, testInfo, name) {
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('.neo-dashboard-dock-animating')).toHaveCount(0);
    await page.screenshot({animations: 'disabled', path: testInfo.outputPath(name)});

    if (CAPTURE_DIR) {
        fs.mkdirSync(CAPTURE_DIR, {recursive: true});
        await page.screenshot({animations: 'disabled', path: path.join(CAPTURE_DIR, name)})
    }
}

/**
 * @summary Mounted Fleet Manager E2E verification for external desktop-harness seat window places:
 * exercises Keep this place, Put window back, Forget place, persistence across seat switches and
 * page reload, missing-monitor and host-refusal plain-word copy without OS permission advice,
 * multi-seat isolation, older-Brain graceful fallback, and dark/light layout legibility.
 */
test.describe('AgentOS Fleet Manager — seat window place controls', () => {
    test.setTimeout(120000);

    test('completes the full multi-seat window place journey across reload, disconnected monitor, refusal, forget, and dark/light themes', async ({page}, testInfo) => {
        const pageErrors = [];

        page.on('pageerror', error => pageErrors.push(error.message));

    const
        avatarDir = path.resolve(import.meta.dirname, '../../fixture/avatars'),
        avatars   = new Map(fs.readdirSync(avatarDir)
            .filter(file => /\.(png|jpg)$/.test(file))
            .map(file => [`/${path.parse(file).name}.png`, path.join(avatarDir, file)]));

    await page.context().route(/^https:\/\/github\.com\/[^/?]+\.png(?:\?|$)/, route => {
        const file = avatars.get(new URL(route.request().url()).pathname);

        return file ? route.fulfill({path: file}) : route.abort()
    });

    await page.emulateMedia({reducedMotion: 'reduce'});
        await page.setViewportSize({width: 1440, height: 960});
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        await landSeatWindowBridge(page, {
            adoptPlan: ADOPT_PLAN,
            displays : [BUILT_IN_DISPLAY, STUDIO_DISPLAY],
            rows     : SAMPLE_ROWS
        });

        const
            adaCard    = page.locator('.fm-agent-card', {hasText: 'Ada'}),
            graceCard  = page.locator('.fm-agent-card', {hasText: 'Grace'}),
            euclidCard = page.locator('.fm-agent-card', {hasText: 'Euclid'}),
            section    = page.locator('.fm-seat-window-target'),
            statusLine = section.locator('.fm-seat-window-status'),
            feedback   = section.locator('.fm-seat-window-feedback'),
            keepBtn    = section.getByRole('button', {name: 'Keep this place'}),
            applyBtn   = section.getByRole('button', {name: 'Put window back'}),
            forgetBtn  = section.getByRole('button', {name: 'Forget place'});

        const selectCard = async card => {
            const openReveal = page.locator('.neo-dashboard-dock-reveal-overlay:not(.neo-dashboard-dock-reveal-overlay-hidden)');

            if (await openReveal.count()) {
                await page.locator('.fm-fleet-title').click();
                await expect(openReveal).toHaveCount(0)
            }

            await card.click()
        };

        await expect(adaCard).toBeVisible({timeout: 30000});
        await expect(graceCard).toBeVisible();
        await expect(euclidCard).toBeVisible();

        // CLI seat stays free of window-place chrome
        await selectCard(euclidCard);
        await expect(page.locator('.fm-agent-detail .fm-detail-name')).toHaveText('Euclid');
        await expect(section).toBeHidden();

        // Desktop seat (Ada) starts with no saved place, zero coordinate inputs, and Put/Forget disabled
        await selectCard(adaCard);
        await expect(page.locator('.fm-agent-detail .fm-detail-name')).toHaveText('Ada');
        await expect(section).toBeVisible();
        await expect(section.locator('input, textarea')).toHaveCount(0);
        await expect(statusLine).toHaveText('No saved place yet.');
        await expect(keepBtn).toBeEnabled();
        await expect(applyBtn).toBeDisabled();
        await expect(forgetBtn).toBeDisabled();

        expect(await section.evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBe(false);
        await captureScreen(page, testInfo, '01-before-no-target-dark.png');

        // 1. Keep this place on Ada
        await keepBtn.click();
        await expect(statusLine).toHaveText('Saved on Studio Display');
        await expect(feedback).toHaveText('Current window place saved.');
        await expect(applyBtn).toBeEnabled();
        await expect(forgetBtn).toBeEnabled();
        await captureScreen(page, testInfo, '02-after-saved-place-dark.png');

        // 2. Multi-seat isolation: switching to Grace shows her untouched empty place, then saves Grace independently
        await selectCard(graceCard);
        await expect(page.locator('.fm-agent-detail .fm-detail-name')).toHaveText('Grace');
        await expect(statusLine).toHaveText('No saved place yet.');
        await expect(applyBtn).toBeDisabled();

        await keepBtn.click();
        await expect(statusLine).toHaveText('Saved on Built-in Retina Display');
        await expect(feedback).toHaveText('Current window place saved.');

        // Capture persisted Brain state before a full page reload
        const persistedBeforeReload = await readSeatWindowBridgeState(page);

        expect(persistedBeforeReload.snapshot.targets['neo-opus-ada']?.displayUuid).toBe(STUDIO_DISPLAY.displayUuid);
        expect(persistedBeforeReload.snapshot.targets['neo-opus-grace']?.displayUuid).toBe(BUILT_IN_DISPLAY.displayUuid);

        // 3. Reload the cockpit and reconnect to the persisted server snapshot — both seats keep their independent places
        await page.reload();
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        await landSeatWindowBridge(page, {
            adoptPlan     : ADOPT_PLAN,
            displays      : [BUILT_IN_DISPLAY, STUDIO_DISPLAY],
            rows          : SAMPLE_ROWS,
            seatPlacements: persistedBeforeReload.snapshot.placements,
            seatTargets   : persistedBeforeReload.snapshot.targets
        });

        await expect(adaCard).toBeVisible({timeout: 30000});
        await selectCard(adaCard);
        await expect(statusLine).toHaveText('Saved on Studio Display');
        await expect(applyBtn).toBeEnabled();
        await expect(forgetBtn).toBeEnabled();

        // 4. Put window back on Ada — only touches Ada
        await applyBtn.click();
        await expect(feedback).toHaveText('Put window back on Studio Display.');

        const afterApply = await readSeatWindowBridgeState(page);

        expect(afterApply.calls.filter(call => call.method === 'applySeatWindowTarget')).toEqual([
            {method: 'applySeatWindowTarget', params: {agentId: 'neo-opus-ada'}}
        ]);

        // 5. Disconnect Studio Display -> Put window back shows plain-word missing-monitor status & keeps saved target
        await updateSeatWindowHost(page, {displays: [BUILT_IN_DISPLAY]});
        await applyBtn.click();
        await expect(statusLine).toHaveText('Saved place · monitor disconnected');
        await expect(feedback).toContainText('not connected');
        await expect(applyBtn).toBeEnabled();
        await expect(forgetBtn).toBeEnabled();
        await captureScreen(page, testInfo, '03-after-missing-monitor-dark.png');

        // Verify light theme legibility and zero horizontal overflow on the disconnected-monitor state
        const darkBg      = await page.locator('.fm-fleet-cockpit').evaluate(el => getComputedStyle(el).backgroundColor);
        const themeButton = page.locator('.agent-theme-button');

        await expect(themeButton).toBeVisible();
        await themeButton.focus();
        await page.keyboard.press('Enter');
        await themeButton.blur();
        await expect(page.locator('.agent-os-viewport.neo-theme-neo-light')).toBeVisible({timeout: 15000});
        await expect.poll(async () => page.locator('.fm-fleet-cockpit').evaluate(el => getComputedStyle(el).backgroundColor), {timeout: 15000}).not.toBe(darkBg);
        expect(await section.evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBe(false);
        await captureScreen(page, testInfo, '04-after-missing-monitor-light.png');

        // Reconnect Studio Display and switch to Grace in light theme to capture healthy saved place in light theme
        await updateSeatWindowHost(page, {displays: [BUILT_IN_DISPLAY, STUDIO_DISPLAY]});
        await selectCard(graceCard);
        await expect(statusLine).toHaveText('Saved on Built-in Retina Display');
        await captureScreen(page, testInfo, '05-after-saved-place-light.png');

        // 6. Host TCC refusal on Ada translates to honest plain words without Accessibility / Protection Override copy and retains target
        await selectCard(adaCard);
        await expect(statusLine).toHaveText('Saved on Studio Display');
        await updateSeatWindowHost(page, {
            applyPlan: {
                'neo-opus-ada': {
                    refused: true,
                    reason : 'osascript is not allowed assistive access (-25211)'
                }
            }
        });
        await applyBtn.click();
        await expect(feedback).toHaveText('This computer refused window control for this seat.');

        const sectionText = await section.innerText();

        expect(sectionText).not.toMatch(/accessibility|protection override|osascript|-25211/i);
        await expect(applyBtn).toBeEnabled();
        await expect(forgetBtn).toBeEnabled();

        // 7. Forget place on Ada clears ONLY Ada while leaving Grace's saved place intact
        await forgetBtn.click();
        await expect(statusLine).toHaveText('No saved place yet.');
        await expect(feedback).toHaveText('Saved place forgotten.');
        await expect(applyBtn).toBeDisabled();
        await expect(forgetBtn).toBeDisabled();

        const afterForget = await readSeatWindowBridgeState(page);

        expect(afterForget.calls.filter(call => call.method === 'setSeatWindowTarget')).toEqual([
            {method: 'setSeatWindowTarget', params: {agentId: 'neo-opus-ada', target: null}}
        ]);
        expect(afterForget.snapshot.targets['neo-opus-ada']).toBeNull();
        expect(afterForget.snapshot.targets['neo-opus-grace']?.displayUuid).toBe(BUILT_IN_DISPLAY.displayUuid);

        await selectCard(graceCard);
        await expect(statusLine).toHaveText('Saved on Built-in Retina Display');
        await expect(applyBtn).toBeEnabled();

        expect(pageErrors).toEqual([])
    });

    test('degrades cleanly on an older Brain without the four window-place verbs and throws no errors', async ({page}) => {
        const pageErrors = [];

        page.on('pageerror', error => pageErrors.push(error.message));

    const
        avatarDir = path.resolve(import.meta.dirname, '../../fixture/avatars'),
        avatars   = new Map(fs.readdirSync(avatarDir)
            .filter(file => /\.(png|jpg)$/.test(file))
            .map(file => [`/${path.parse(file).name}.png`, path.join(avatarDir, file)]));

    await page.context().route(/^https:\/\/github\.com\/[^/?]+\.png(?:\?|$)/, route => {
        const file = avatars.get(new URL(route.request().url()).pathname);

        return file ? route.fulfill({path: file}) : route.abort()
    });

    await page.emulateMedia({reducedMotion: 'reduce'});
        await page.setViewportSize({width: 1280, height: 800});
        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        await landSeatWindowBridge(page, {
            displays   : [BUILT_IN_DISPLAY],
            rows       : SAMPLE_ROWS,
            unsupported: true
        });

        const
            adaCard = page.locator('.fm-agent-card', {hasText: 'Ada'}),
            section = page.locator('.fm-seat-window-target');

        await expect(adaCard).toBeVisible({timeout: 30000});
        await adaCard.click();

        await expect(section).toBeVisible();
        await expect(section.locator('.fm-seat-window-status')).toHaveText('This Fleet does not offer window placement controls yet.');
        await expect(section.locator('.fm-seat-window-actions')).toBeHidden();
        expect(pageErrors).toEqual([])
    })
});
