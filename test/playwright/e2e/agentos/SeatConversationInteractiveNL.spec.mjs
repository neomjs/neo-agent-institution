import fs                       from 'node:fs';
import os                       from 'node:os';
import path                     from 'node:path';
import {fileURLToPath}          from 'node:url';
import {createFleetWireRequest} from 'neo-agent-brain/fleet-contract';
import {expect, loadAgentOsModule, test} from '../../fixtures.mjs';
import {
    authenticatedFleetOptions,
    E2E_FLEET_VIEWER,
    reloadRoster,
    wireAuthenticatedFleetBridge,
    wireRealFleetSources
} from './authenticatedFleetHarness.mjs';

const
    captureDir    = process.env.SEAT_CONVERSATION_INTERACTIVE_CAPTURE_DIR || '',
    agentFixture  = (() => {
        const runtimeRoot = process.env.NEO_AGENTOS_RUNTIME_ROOT;

        if (runtimeRoot) {
            const candidate = path.join(runtimeRoot, 'test/playwright/unit/ai/services/fleet/fixtures/acpAgent.mjs');

            if (fs.existsSync(candidate)) return candidate
        }

        return fileURLToPath(new URL('../../../../node_modules/neo-agent-brain/test/playwright/unit/ai/services/fleet/fixtures/acpAgent.mjs', import.meta.url))
    })();

/**
 * @summary Installs an executable wrapper around Brain's real ACP fixture agent inside `installRoot`.
 * @param {String}   installRoot
 * @param {String}   id
 * @param {String}   version
 * @param {String[]} [extraFlags=[]]
 */
function installFixtureAcpAgent(installRoot, id, version, extraFlags=[]) {
    const
        versionDir = path.join(installRoot, id, version),
        binPath    = path.join(versionDir, 'run-agent.mjs'),
        script     = [
            `#!${process.execPath}`,
            `import {spawn} from 'node:child_process';`,
            `const child = spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(agentFixture)}, ...${JSON.stringify(extraFlags)}, ...process.argv.slice(2)], {stdio: 'inherit'});`,
            `child.on('exit', (code, signal) => { if (signal) process.kill(process.pid, signal); else process.exit(code ?? 0); });`,
            `process.on('SIGTERM', () => child.kill('SIGTERM'));`,
            ''
        ].join('\n');

    fs.mkdirSync(versionDir, {recursive: true});
    fs.writeFileSync(binPath, script, {mode: 0o755});
    fs.writeFileSync(path.join(versionDir, 'install.json'), JSON.stringify({
        args            : [],
        checksumAgreed  : false,
        checksumProvided: false,
        cmdRelative     : 'run-agent.mjs',
        env             : {},
        id,
        installedAt     : '2027-01-02T00:00:00.000Z',
        method          : 'binary',
        schemaVersion   : 1,
        scriptsAllowed  : false,
        sha256          : null,
        skippedScripts  : [],
        source          : `https://example.test/${id}-${version}.tar.gz`,
        target          : null,
        version
    }, null, 2))
}

/**
 * @summary Starts an isolated in-process loopback Fleet bridge backed by Brain's real
 * `FleetControlBridge`, `FleetManager`, `FleetLifecycleService`, `SeatStreamHub`,
 * `PermissionService`, and `PromptService`, hosting real `acpAgent.mjs` processes.
 * @param {Object} [options={}]
 * @param {Boolean} [options.includeAuxSeats=true] Provision stopped + login-waiting sibling seats
 * @returns {Promise<Object>}
 */
async function startRealAcpFleetServer({includeAuxSeats = true} = {}) {
    await wireRealFleetSources();

    const [
        {default: FleetManager},
        {default: FleetRegistryService},
        {default: InstallService},
        {default: SeatStreamHub},
        {startFleetBridgeServer},
        {seedSeatCheckout}
    ] = await Promise.all([
        loadAgentOsModule('ai/services/fleet/FleetManager.mjs'),
        loadAgentOsModule('ai/services/fleet/FleetRegistryService.mjs'),
        loadAgentOsModule('ai/services/fleet/acp/InstallService.mjs'),
        loadAgentOsModule('ai/services/fleet/acp/SeatStreamHub.mjs'),
        loadAgentOsModule('ai/services/fleet/fleetBridgeServer.mjs'),
        loadAgentOsModule('ai/services/fleet/seatJourney.mjs')
    ]);

    const
        root               = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inst-acp-interactive-'))),
        fleetDir           = path.join(root, 'fleet'),
        agentsRoot         = path.join(root, 'agents'),
        installRoot        = path.join(root, 'acp-installs'),
        prevDataDir        = FleetRegistryService.dataDir,
        prevAgentsRoot     = FleetRegistryService.agentsRoot,
        prevManagedRoot    = FleetManager.managedRoot,
        prevInstallRoot    = InstallService.installRoot,
        lifecycle          = FleetManager.getLifecycleService(),
        prevSeatStreamHub  = lifecycle.seatStreamHub,
        seatStreamHub      = Neo.create(SeatStreamHub),
        startedSeatIds     = [];

    fs.mkdirSync(fleetDir,   {recursive: true});
    fs.mkdirSync(agentsRoot, {recursive: true});

    installFixtureAcpAgent(installRoot, 'amp-acp', '0.14.0');
    installFixtureAcpAgent(installRoot, 'gemini',  '0.14.0', ['--login']);

    FleetRegistryService.dataDir    = fleetDir;
    FleetRegistryService.agentsRoot = agentsRoot;
    FleetManager.managedRoot        = agentsRoot;
    InstallService.installRoot      = installRoot;
    lifecycle.seatStreamHub         = seatStreamHub;

    const
        options  = authenticatedFleetOptions({
            runsHere     : seatId => Boolean(lifecycle.getSeat(seatId)?.child),
            seatStreamHub
        }),
        server   = await startFleetBridgeServer(options),
        port     = server.address().port,
        endpoint = `http://127.0.0.1:${port}/fleet`,
        call     = async (method, params) => {
            const response = await fetch(endpoint, {
                body   : JSON.stringify(createFleetWireRequest(method, params)),
                headers: {
                    Authorization : `Bearer ${options.bearerToken}`,
                    'Content-Type': 'application/json',
                    Origin        : options.allowedOrigins[0]
                },
                method : 'POST'
            });

            return response.json()
        };

    const defineAndBind = async ({acpAgent, displayName, family, id}) => {
        const repoPath = seedSeatCheckout({agentId: id, managedRoot: agentsRoot, repoSlug: 'dev/seat'});
        const defined  = await call('defineAgent', {
            acpAgent,
            acpVersion    : '0.14.0',
            credential    : 'ghp_fixture_only',
            displayName,
            family,
            gitEmail      : `${id}@example.invalid`,
            gitName       : displayName,
            githubUsername: id,
            harnessType   : 'acp',
            id,
            launchOwner   : 'fleet',
            mcpServers    : {
                'github-workflow': false,
                'knowledge-base' : false,
                'memory-core'    : false,
                'neural-link'    : false
            }
        });

        expect(defined.ok, JSON.stringify(defined)).toBe(true);
        expect(defined.result?.id, JSON.stringify(defined)).toBe(id);

        const bound = await call('setRepo', {
            cloneUrl: 'https://example.invalid/dev/seat.git',
            id,
            repoSlug: 'dev/seat'
        });

        expect(bound.ok, JSON.stringify(bound)).toBe(true);
        return repoPath
    };

    const alphaRepoPath = await defineAndBind({
        acpAgent   : 'amp-acp',
        displayName: 'Alpha',
        family     : 'claude',
        id         : 'acp-alpha'
    });

    const alphaStarted = await call('startAgent', 'acp-alpha');

    expect(alphaStarted.ok, JSON.stringify(alphaStarted)).toBe(true);
    expect(alphaStarted.result?.running, JSON.stringify(alphaStarted)).toBe(true);
    startedSeatIds.push('acp-alpha');

    let loginRepoPath   = null,
        stoppedRepoPath = null;

    if (includeAuxSeats) {
        loginRepoPath = await defineAndBind({
            acpAgent   : 'gemini',
            displayName: 'Bravo Login',
            family     : 'gemini',
            id         : 'acp-login'
        });

        const loginStarted = await call('startAgent', 'acp-login');

        expect(loginStarted.ok, JSON.stringify(loginStarted)).toBe(true);
        expect(loginStarted.result?.running, JSON.stringify(loginStarted)).toBe(true);
        startedSeatIds.push('acp-login');

        await expect.poll(() => lifecycle.status('acp-login')?.authRequired, {timeout: 15000}).toBe(true);

        stoppedRepoPath = await defineAndBind({
            acpAgent   : 'amp-acp',
            displayName: 'Charlie Stopped',
            family     : 'gpt',
            id         : 'acp-stopped'
        })
    }

    return {
        alphaRepoPath,
        bearerToken: options.bearerToken,
        call,
        endpoint,
        loginRepoPath,
        stoppedRepoPath,
        async close() {
            for (const seatId of startedSeatIds) {
                try {
                    await call('stopAgent', seatId)
                } catch {/* best-effort teardown */}
            }

            try {
                seatStreamHub.destroy()
            } catch {/* best-effort teardown */}

            await new Promise(resolve => {
                server.close(resolve);
                server.closeAllConnections()
            });

            lifecycle.seatStreamHub         = prevSeatStreamHub;
            FleetRegistryService.dataDir    = prevDataDir;
            FleetRegistryService.agentsRoot = prevAgentsRoot;
            FleetManager.managedRoot        = prevManagedRoot;
            InstallService.installRoot      = prevInstallRoot;

            fs.rmSync(root, {force: true, recursive: true})
        }
    }
}

/**
 * @summary Adjusts the horizontal dock splitter between the Fleet roster (top) and Conversation
 * dock (bottom) via real pointer drag so visual captures show balanced room for both surfaces.
 * @param {import('@playwright/test').Page} page
 * @param {Number} targetY Viewport Y coordinate where the splitter should land
 */
async function positionDockSplitter(page, targetY) {
    const splitter = page.locator('.fm-fleet-cockpit .neo-dashboard-dock-splitter').first();

    if (!(await splitter.isVisible().catch(() => false))) return;

    const box = await splitter.boundingBox();

    if (!box) return;

    const cx = box.x + box.width / 2,
          cy = box.y + box.height / 2;

    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx, targetY, {steps: 10});
    await page.mouse.up();
    await page.waitForTimeout(300)
}

/**
 * @summary Switches the harness theme and waits for the circular reveal transition to complete so
 * visual captures reflect the settled dark or light palette without mid-reveal frames.
 * @param {import('@playwright/test').Page} page
 * @param {'dark'|'light'} targetTheme
 */
async function switchThemeAndSettle(page, targetTheme) {
    const themeClass = targetTheme === 'light' ? /\bneo-theme-neo-light\b/ : /\bneo-theme-neo-dark\b/;

    await page.locator('.agent-theme-button').click();
    await page.mouse.move(10, 10);
    await expect(page.locator('body')).toHaveClass(themeClass, {timeout: 10000});
    await page.waitForTimeout(800)
}

/**
 * @summary Captures a stabilized PNG into `captureDir` when capture output is requested.
 * @param {import('@playwright/test').Page|import('@playwright/test').Locator} target
 * @param {String} filename
 */
async function maybeCapture(target, filename) {
    if (!captureDir) return;

    const page = typeof target.page === 'function' ? target.page() : target;

    fs.mkdirSync(captureDir, {recursive: true});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await target.screenshot({path: path.join(captureDir, filename)})
}

/**
 * @summary Boots AgentOS, wires the real authenticated loopback bridge via Neural Link, reloads
 * the roster, opens the Conversation tab, and returns the live `nlApp` and conversation pane.
 * @param {import('@playwright/test').Page} page
 * @param {Object} neuralLink
 * @param {Object} fleet
 * @returns {Promise<{app: Object, pane: import('@playwright/test').Locator}>}
 */
async function bootLiveCockpit(page, neuralLink, fleet) {
    await page.setViewportSize({height: 960, width: 1440});
    await page.goto('/apps/agentos/index.html');
    await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

    const app = await neuralLink.connectToApp('AgentOS');

    await wireAuthenticatedFleetBridge({
        app,
        bearerToken: fleet.bearerToken,
        fleetUrl   : fleet.endpoint
    });
    await reloadRoster(app);

    await expect(page.locator('.fm-agent-card', {hasText: 'Alpha'}).first()).toBeVisible({timeout: 30000});

    const tab = page.getByRole('tab', {exact: true, name: 'Conversation'});

    await expect(tab).toBeVisible({timeout: 15000});
    await tab.click();

    const pane = page.locator('.fm-conversation-pane');

    await expect(pane).toBeVisible({timeout: 15000});
    await positionDockSplitter(page, 340);
    return {app, pane}
}

/**
 * @summary Selects a roster card by display name and dismisses any railed detail overlay while
 * keeping the seat selected in the Conversation pane.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} pane
 * @param {String} name
 */
async function selectSeat(page, pane, name) {
    const card = page.locator('.fm-agent-card', {hasText: name}).first();

    await expect(card).toBeVisible({timeout: 15000});
    await card.locator('.fm-card-name').first().click();
    await pane.locator('.fm-conversation-title').click();
    await page.waitForTimeout(200)
}

/**
 * @summary Reads the live Conversation StateProvider snapshot from the App Worker via Neural Link.
 * @param {Object} app
 * @returns {Promise<Object>}
 */
async function readConversationProviderState(app) {
    const [paneCmp] = await app.queryComponent({className: 'AgentOS.view.fleet.conversation.Container'}, ['id']);

    expect(paneCmp?.properties?.id).toBeTruthy();

    const props = await app.getComponent(paneCmp.properties.id, [
        'stateProvider.data.agentId',
        'stateProvider.data.canSubmitComposer',
        'stateProvider.data.draftText',
        'stateProvider.data.needsLogin',
        'stateProvider.data.pendingPermissionCount',
        'stateProvider.data.queuedCount',
        'stateProvider.data.turnRunning',
        'stateProvider.data.viewState'
    ]);

    return {
        agentId               : props['stateProvider.data.agentId'],
        canSubmitComposer     : props['stateProvider.data.canSubmitComposer'],
        draftText             : props['stateProvider.data.draftText'],
        needsLogin            : props['stateProvider.data.needsLogin'],
        pendingPermissionCount: props['stateProvider.data.pendingPermissionCount'],
        queuedCount           : props['stateProvider.data.queuedCount'],
        turnRunning           : props['stateProvider.data.turnRunning'],
        viewState             : props['stateProvider.data.viewState']
    }
}

test.describe('AgentOS Fleet Cockpit — Interactive Seat Conversation with real ACP fixture agent', () => {
    test.setTimeout(90000);

    test('composes prompts without duplication, answers deny then allow on disk, stops turns, queues follow-ups, and preserves drafts on stopped/login seats', async ({page, neuralLink}) => {
        const fleet = await startRealAcpFleetServer({includeAuxSeats: true});

        try {
            const {app, pane} = await bootLiveCockpit(page, neuralLink, fleet);

            await selectSeat(page, pane, 'Alpha');

            const
                textarea   = pane.locator('.fm-conversation-composer textarea'),
                sendButton = pane.locator('.fm-conversation-composer .neo-chat-composer-send'),
                stopButton = pane.locator('.fm-conversation-composer .fm-conversation-composer-stop'),
                notesFile  = path.join(fleet.alphaRepoPath, 'notes.txt');

            await expect(textarea).toBeVisible({timeout: 15000});

            // 1. Send a plain prompt and verify a single user bubble (never duplicated locally) plus live reply.
            await textarea.fill('say Hello from real ACP composer');
            await sendButton.click();

            await expect(pane).toContainText('Hello from real ACP composer', {timeout: 15000});
            await expect(pane.locator('.neo-chat-role-user')).toHaveCount(1);
            await expect(pane.locator('.neo-chat-role-assistant')).toHaveCount(1);

            // 2. Ask agent to write a file -> refuse permission -> verify nothing was written on disk.
            await textarea.fill('write denied-secret');
            await sendButton.click();

            const activeCard = pane.locator('.fm-conversation-interrupt[data-state="active"]').first();

            await expect(activeCard).toBeVisible({timeout: 15000});
            await expect(activeCard).toHaveAttribute('role', 'alert');

            // Verify dangerous allow button is NOT focused by default and accidental Enter/Space does not answer.
            const activeFocusedKind = await page.evaluate(() => document.activeElement?.getAttribute?.('data-option-kind') ?? null);

            expect(activeFocusedKind).not.toBe('allow_once');
            expect(activeFocusedKind).not.toBe('allow_always');

            await textarea.focus();
            await page.keyboard.press('Enter');
            await page.keyboard.press('Space');
            await page.waitForTimeout(200);
            await expect(activeCard).toBeVisible();

            const refuseBtn = activeCard.locator('button[data-option-kind="reject_once"]');

            await expect(refuseBtn).toHaveText('Refuse');
            await refuseBtn.click({timeout: 12000});

            await expect(pane.locator('.fm-conversation-interrupt[data-state="resolved"]').first()).toBeVisible({timeout: 15000});
            await expect(pane).toContainText('Refuse', {timeout: 10000});
            await expect.poll(async () => (await readConversationProviderState(app)).turnRunning, {timeout: 15000}).toBe(false);
            expect(fs.existsSync(notesFile), 'refused write must not create notes.txt').toBe(false);

            // 3. Ask again -> allow permission -> verify notes.txt was written on disk with exact content.
            await textarea.fill('write approved-secret');
            await sendButton.click();

            const secondCard = pane.locator('.fm-conversation-interrupt[data-state="active"]').first();

            await expect(secondCard).toBeVisible({timeout: 15000});
            await secondCard.locator('button[data-option-kind="allow_once"]').click({timeout: 12000});

            await expect.poll(() => fs.existsSync(notesFile), {timeout: 15000}).toBe(true);
            expect(fs.readFileSync(notesFile, 'utf8')).toBe('approved-secret');
            await expect.poll(async () => (await readConversationProviderState(app)).turnRunning, {timeout: 15000}).toBe(false);

            // 4. Start a running wait turn -> click Stop -> verify cancelSeatTurn cancels turn while agent stays running.
            await textarea.fill('wait');
            await sendButton.click();

            await expect(pane).toContainText('waiting', {timeout: 15000});
            await expect(stopButton).toBeVisible({timeout: 10000});
            await stopButton.click();

            await expect.poll(async () => (await readConversationProviderState(app)).turnRunning, {timeout: 15000}).toBe(false);
            await expect(stopButton).toBeHidden({timeout: 10000});

            await textarea.fill('say Alive after turn stop');
            await sendButton.click();
            await expect(pane).toContainText('Alive after turn stop', {timeout: 15000});
            await expect.poll(async () => (await readConversationProviderState(app)).turnRunning, {timeout: 15000}).toBe(false);

            // 5. Queue a follow-up prompt behind a held turn and verify queuedCount + automatic drain.
            const holdFlag = path.join(fleet.alphaRepoPath, 'release-hold.flag');

            await textarea.fill(`hold ${holdFlag}`);
            await sendButton.click();
            await expect(pane).toContainText('working', {timeout: 15000});
            await expect(sendButton).toContainText('Queue', {timeout: 10000});

            await textarea.fill('say Queued follow-up ran cleanly');
            await sendButton.click();

            await expect.poll(async () => (await readConversationProviderState(app)).queuedCount, {timeout: 10000}).toBe(1);
            await expect(pane.locator('.fm-conversation-composer-status')).toContainText('1 prompt queued');

            fs.writeFileSync(holdFlag, 'go');

            await expect(pane).toContainText('Queued follow-up ran cleanly', {timeout: 15000});
            await expect.poll(async () => {
                const st = await readConversationProviderState(app);

                return !st.turnRunning && st.queuedCount === 0
            }, {timeout: 15000}).toBe(true);

            // 6. Verify stopped and login-waiting seats preserve distinct drafts in StateProvider and explain what to do.
            await selectSeat(page, pane, 'acp-stopped');
            await expect(pane.locator('.fm-conversation-state-headline')).toContainText('is stopped', {timeout: 10000});
            await expect(pane.locator('.fm-conversation-composer-status')).toContainText('start');
            await expect(sendButton).toBeDisabled();

            await textarea.fill('Draft waiting for stopped seat restart');
            await textarea.press('Enter');
            await expect(textarea).toHaveValue('Draft waiting for stopped seat restart');

            const stoppedState = await readConversationProviderState(app);

            expect(stoppedState.canSubmitComposer).toBe(false);
            expect(stoppedState.draftText).toBe('Draft waiting for stopped seat restart');

            await selectSeat(page, pane, 'acp-login');
            await expect(textarea).toBeVisible({timeout: 10000});

            await textarea.fill('Draft saved while Bravo waits for login');
            await textarea.press('Enter');

            await expect.poll(async () => (await readConversationProviderState(app)).needsLogin, {timeout: 15000}).toBe(true);
            await expect(pane.locator('.fm-conversation-state-headline')).toContainText('waiting for sign-in', {timeout: 10000});
            await expect(pane.locator('.fm-conversation-composer-status')).toContainText('sign in');
            await expect(sendButton).toBeDisabled();
            await expect(textarea).toHaveValue('Draft saved while Bravo waits for login');

            const loginState = await readConversationProviderState(app);

            expect(loginState.canSubmitComposer).toBe(false);
            expect(loginState.draftText).toBe('Draft saved while Bravo waits for login');

            await maybeCapture(page, '05-desktop-dark-stopped-login-draft.png');

            // Switch back to acp-stopped and then back to acp-login — both drafts survive intact in StateProvider.
            await selectSeat(page, pane, 'acp-stopped');
            await expect(textarea).toHaveValue('Draft waiting for stopped seat restart', {timeout: 10000});
            expect((await readConversationProviderState(app)).draftText).toBe('Draft waiting for stopped seat restart');

            await selectSeat(page, pane, 'acp-login');
            await expect(textarea).toHaveValue('Draft saved while Bravo waits for login', {timeout: 10000});
            expect((await readConversationProviderState(app)).draftText).toBe('Draft saved while Bravo waits for login')
        } finally {
            await fleet.close()
        }
    });

    test('reveals invisible chars & full long commands/paths, handles cross-window attribution, navigates via Fleet Asking chip, and passes dark/light + 360px keyboard/ARIA checks', async ({page, neuralLink}) => {
        const fleet = await startRealAcpFleetServer({includeAuxSeats: false});

        try {
            const {app, pane} = await bootLiveCockpit(page, neuralLink, fleet);

            await selectSeat(page, pane, 'Alpha');

            const
                textarea    = pane.locator('.fm-conversation-composer textarea'),
                sendButton  = pane.locator('.fm-conversation-composer .neo-chat-composer-send'),
                longCommand = `echo "\u202Ebidi-override-payload" && echo "[U+202E]already-marked" && ${'verify-segment-'.repeat(24)}FULL_COMMAND_TAIL`,
                longPaths   = Array.from({length: 6}, (_, index) => `/workspace/module-${index + 1}/service-${index + 1}.mjs`),
                askPayload  = {
                    options: [
                        {kind: 'allow_always',  name: 'Allow always',  optionId: 'opt-allow-always'},
                        {kind: 'allow_once',    name: 'Allow once',    optionId: 'opt-allow-once'},
                        {kind: 'reject_always', name: 'Reject always', optionId: 'opt-reject-always'},
                        {kind: 'reject_once',   name: 'Reject once',   optionId: 'opt-reject-once'}
                    ],
                    toolCall: {
                        kind      : 'execute',
                        locations : longPaths.map(filePath => ({path: filePath})),
                        rawInput  : {command: longCommand},
                        title     : 'SPOOFED_INNOCENT_AGENT_TITLE',
                        toolCallId: 'call-rich-perm'
                    }
                };

            await expect(textarea).toBeVisible({timeout: 15000});

            // Trigger rich permission question with invisible bidi characters, long command, 6 paths, and all 4 option kinds.
            await textarea.fill(`ask-json ${JSON.stringify(askPayload)}`);
            await sendButton.click();

            const activeCard = pane.locator('.fm-conversation-interrupt[data-state="active"]').first();

            await expect(activeCard).toBeVisible({timeout: 15000});

            // Queue a follow-up prompt while permission is open so desktop & narrow captures show both queued + asking states.
            await textarea.fill('say Queued after cross-window decision');
            await sendButton.click();
            await expect.poll(async () => (await readConversationProviderState(app)).queuedCount, {timeout: 10000}).toBe(1);

            // Verify structured details without spoofed agent title, visible [U+202E] without double-escaping, and full content.
            await expect(activeCard).not.toContainText('SPOOFED_INNOCENT_AGENT_TITLE');
            await expect(activeCard).toContainText('execute');
            await expect(activeCard).toContainText('[U+202E]bidi-override-payload');
            await expect(activeCard).toContainText('[U+202E]already-marked');
            await expect(activeCard).not.toContainText('[[U+202E]]');
            await expect(activeCard).toContainText('FULL_COMMAND_TAIL');
            await expect(activeCard).toContainText('/workspace/module-6/service-6.mjs');
            await expect(activeCard.locator('.fm-permission-hidden-warning')).toBeVisible();

            // Verify safe button ordering: refusals first, allow_always strictly last.
            const optionKinds = await activeCard.locator('button.fm-permission-option').evaluateAll(buttons =>
                buttons.map(btn => ({
                    id  : btn.getAttribute('data-option-id'),
                    kind: btn.getAttribute('data-option-kind'),
                    text: btn.textContent?.trim()
                }))
            );

            expect(optionKinds).toEqual([
                {id: 'opt-reject-once',   kind: 'reject_once',   text: 'Reject once'},
                {id: 'opt-reject-always', kind: 'reject_always', text: 'Reject always'},
                {id: 'opt-allow-once',    kind: 'allow_once',    text: 'Allow once'},
                {id: 'opt-allow-always',  kind: 'allow_always',  text: 'Allow always'}
            ]);

            // Verify allow buttons are never focused by default and keyboard toggling expand buttons keeps focus intact.
            const focusedKind = await page.evaluate(() => document.activeElement?.getAttribute?.('data-option-kind') ?? null);

            expect(focusedKind).not.toBe('allow_once');
            expect(focusedKind).not.toBe('allow_always');

            const expandCmdBtn = activeCard.locator('.fm-permission-expand-btn[data-section="command"]');

            await expect(expandCmdBtn).toHaveAttribute('aria-expanded', 'false');
            await expandCmdBtn.focus();
            await page.keyboard.press('Enter');
            await expect(expandCmdBtn).toHaveAttribute('aria-expanded', 'true');
            await expect(expandCmdBtn).toBeFocused();
            await expect(expandCmdBtn).toHaveText('Collapse command');
            await page.keyboard.press('Space');
            await expect(expandCmdBtn).toHaveAttribute('aria-expanded', 'false');

            // Verify ARIA landmarks and labels.
            await expect(pane).toHaveAttribute('role', 'tabpanel');
            await expect(pane).toHaveAttribute('aria-label', 'Agent conversation');
            await expect(pane.locator('[role="log"]')).toHaveCount(1);
            await expect(pane.locator('.fm-conversation-composer-status[role="status"]')).toHaveCount(1);
            await expect(activeCard).toHaveAttribute('role', 'alert');

            // Verify Fleet card Asking indicator appears and clicking it jumps straight to Conversation.
            const askingChip = page.locator('.fm-agent-card', {hasText: 'Alpha'}).locator('.fm-card-asking');

            await expect(askingChip).toBeVisible({timeout: 15000});
            await expect(askingChip).toContainText('Asking');

            const activityTab = page.getByRole('tab', {exact: true, name: 'Activity'});

            if (await activityTab.isVisible()) {
                await activityTab.click();
                await expect(pane).toBeHidden({timeout: 10000});
                await askingChip.click();
                await expect(pane).toBeVisible({timeout: 15000})
            }

            // Desktop dark capture (1440x960) with Fleet Asking chip + Permission card + Queued + Stop/Queue composer.
            await positionDockSplitter(page, 340);
            await expect(page.locator('body')).toHaveClass(/\bneo-theme-neo-dark\b/, {timeout: 10000});
            await pane.locator('.neo-chat-message-rows').evaluate(el => {
                el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
            });
            await page.waitForTimeout(200);
            await maybeCapture(page, '01-desktop-dark-cockpit-asking-permission.png');

            const desktopDarkOverflow = await pane.evaluate(el => ({
                client: el.clientWidth,
                scroll: el.scrollWidth
            }));

            expect(desktopDarkOverflow.scroll).toBeLessThanOrEqual(desktopDarkOverflow.client + 1);

            // Desktop light capture (1440x960).
            await switchThemeAndSettle(page, 'light');
            await maybeCapture(page, '02-desktop-light-cockpit-asking-permission.png');

            // 360px narrow captures in BOTH light and dark themes + zero horizontal overflow assertions.
            await page.setViewportSize({height: 800, width: 360});
            await page.waitForTimeout(300);
            await positionDockSplitter(page, 140);
            await pane.locator('.neo-chat-message-rows').evaluate(el => {
                el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
            });
            await page.waitForTimeout(200);

            const narrowLightOverflow = await pane.evaluate(el => {
                const rows = el.querySelector('.neo-chat-message-rows');

                return {
                    paneClient: el.clientWidth,
                    paneScroll: el.scrollWidth,
                    rowsClient: rows ? rows.clientWidth : 0,
                    rowsScroll: rows ? rows.scrollWidth : 0
                }
            });

            expect(narrowLightOverflow.paneScroll).toBeLessThanOrEqual(narrowLightOverflow.paneClient + 1);
            expect(narrowLightOverflow.rowsScroll).toBeLessThanOrEqual(narrowLightOverflow.rowsClient + 1);
            await maybeCapture(pane, '04-narrow-360px-light-conversation.png');

            // Switch back to dark at 360px.
            await switchThemeAndSettle(page, 'dark');

            const narrowDarkOverflow = await pane.evaluate(el => {
                const rows = el.querySelector('.neo-chat-message-rows');

                return {
                    paneClient: el.clientWidth,
                    paneScroll: el.scrollWidth,
                    rowsClient: rows ? rows.clientWidth : 0,
                    rowsScroll: rows ? rows.scrollWidth : 0
                }
            });

            expect(narrowDarkOverflow.paneScroll).toBeLessThanOrEqual(narrowDarkOverflow.paneClient + 1);
            expect(narrowDarkOverflow.rowsScroll).toBeLessThanOrEqual(narrowDarkOverflow.rowsClient + 1);
            await maybeCapture(pane, '03-narrow-360px-dark-conversation.png');

            await page.setViewportSize({height: 960, width: 1440});
            await page.waitForTimeout(200);
            await positionDockSplitter(page, 340);

            // Cross-window resolution: a second client answers via POST /fleet directly.
            const pendingReply = await fleet.call('listPermissionRequests', {seatId: 'acp-alpha'});

            expect(pendingReply.ok).toBe(true);
            expect(pendingReply.result?.requests?.length).toBe(1);

            const
                requestId = pendingReply.result.requests[0].requestId,
                otherWin  = await fleet.call('answerPermission', {
                    confirmed: true,
                    optionId : 'opt-allow-once',
                    requestId
                });

            expect(otherWin.ok, JSON.stringify(otherWin)).toBe(true);
            expect(otherWin.result?.ok).toBe(true);

            // This window updates automatically with what was decided and by whom, with zero duplicate cards.
            await expect(pane.locator('.fm-conversation-interrupt[data-state="active"]')).toHaveCount(0, {timeout: 15000});
            await expect(pane.locator('.fm-conversation-interrupt[data-state="resolved"]')).toHaveCount(1, {timeout: 15000});
            await expect(pane.locator('.fm-conversation-interrupt[data-state="resolved"]').first()).toContainText('Allow once');
            await expect(pane.locator('.fm-conversation-interrupt[data-state="resolved"]').first()).toContainText(E2E_FLEET_VIEWER.agentIdentityNodeId);

            // Fleet Asking chip clears once resolved, and the queued follow-up turn runs automatically.
            await expect(askingChip).toBeHidden({timeout: 15000});
            await expect(pane).toContainText('Queued after cross-window decision', {timeout: 15000})
        } finally {
            await fleet.close()
        }
    })
});
