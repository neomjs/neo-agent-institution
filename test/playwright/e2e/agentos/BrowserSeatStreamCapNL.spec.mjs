import {spawn, spawnSync}                     from 'node:child_process';
import crypto                                 from 'node:crypto';
import fs                                     from 'node:fs';
import net                                    from 'node:net';
import os                                     from 'node:os';
import path                                   from 'node:path';
import {expect, loadAgentOsModule, test}      from '../../fixtures.mjs';
import {wireAuthenticatedFleetBridge}         from './authenticatedFleetHarness.mjs';

const [
    {generateLocalBearerToken},
    {createFleetWireRequest}
] = await Promise.all([
    loadAgentOsModule('ai/mcp/server/shared/helpers/localBearer.mjs'),
    import('neo-agent-brain/fleet-contract')
]);

const
    BRAIN_ROOT   = process.env.NEO_AGENTOS_RUNTIME_ROOT,
    CAP_MESSAGE  = 'A browser can follow four agents at a time. Close one, or use the app.',
    CAPTURE_DIR  = process.env.BROWSER_CAP_CAPTURE_DIR || '',
    DRIVER_PATH  = '../../../../test/playwright/fixture/SeatStreamCapDriver.mjs',
    VIEWER_ID    = '@browser-cap-e2e-viewer';

/**
 * @summary Allocates one ephemeral loopback TCP port on `127.0.0.1`.
 * @returns {Promise<Number>}
 */
function allocatePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();

        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const {port} = srv.address();

            srv.close(() => resolve(port))
        })
    })
}

/**
 * @summary Gracefully stops a spawned child process with a bounded SIGKILL fallback.
 * @param {import('node:child_process').ChildProcess|null} child
 * @returns {Promise<void>}
 */
async function stopChild(child) {
    if (!child || child.exitCode !== null) return;

    child.kill('SIGTERM');
    await new Promise(resolve => {
        const timer = setTimeout(() => {
            try { child.kill('SIGKILL') } catch {/* best-effort */}
            resolve()
        }, 5000);

        child.once('exit', () => {
            clearTimeout(timer);
            resolve()
        })
    })
}

/**
 * @summary Seeds a short durable JSONL transcript for `seatId` under `agentsRoot` so
 * `devFleetServer.mjs` serves real history via `listTranscripts` and `readTranscript`.
 * @param {String} agentsRoot
 * @param {String} seatId
 * @param {String} sessionId
 */
function seedSeatTranscript(agentsRoot, seatId, sessionId) {
    const dir = path.join(agentsRoot, seatId, 'transcripts');

    fs.mkdirSync(dir, {mode: 0o700, recursive: true});

    const lines = [
        {
            agentId  : seatId,
            kind     : 'session_info',
            seq      : 1,
            sessionId,
            title    : 'Browser stream cap verification',
            ts       : '2027-01-01T12:00:00.000Z',
            turn     : 1
        },
        {
            agentId  : seatId,
            kind     : 'message',
            role     : 'user',
            seq      : 2,
            sessionId,
            text     : 'Report status while four sibling streams remain open.',
            ts       : '2027-01-01T12:00:01.000Z',
            turn     : 1
        },
        {
            agentId  : seatId,
            kind     : 'message',
            role     : 'agent',
            seq      : 3,
            sessionId,
            text     : 'Transcript history loaded cleanly over POST /fleet.',
            ts       : '2027-01-01T12:00:02.000Z',
            turn     : 1
        },
        {
            agentId   : seatId,
            kind      : 'turn_end',
            seq       : 4,
            sessionId,
            stopReason: 'end_turn',
            ts        : '2027-01-01T12:00:03.000Z',
            turn      : 1
        }
    ];

    fs.writeFileSync(
        path.join(dir, `${sessionId}.jsonl`),
        lines.map(entry => JSON.stringify(entry)).join('\n') + '\n',
        {mode: 0o600}
    )
}

test.describe('AgentOS Fleet Cockpit — browser four-stream cap against real devFleetServer', () => {
    test.setTimeout(120_000);

    test('caps browser seat streams at four while keeping listAgents responsive and recovering after close', async ({page, neuralLink}) => {
        const
            e2ePort    = Number(process.env.NEO_E2E_PORT) || 8080,
            root       = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inst-browser-cap-e2e-'))),
            fleetDir   = path.join(root, 'fleet'),
            agentsRoot = path.join(fleetDir, 'agents'),
            fleetPort  = await allocatePort(),
            devNlPort  = await allocatePort(),
            bearer     = generateLocalBearerToken(),
            keys       = crypto.generateKeyPairSync('ed25519'),
            seatIds    = ['acp-cap-1', 'acp-cap-2', 'acp-cap-3', 'acp-cap-4', 'acp-cap-5'];

        let devBridge = null,
            devFleet  = null,
            app       = null;

        fs.mkdirSync(fleetDir, {recursive: true});
        fs.mkdirSync(agentsRoot, {recursive: true});

        for (const seatId of seatIds) {
            seedSeatTranscript(agentsRoot, seatId, `sess-${seatId}`)
        }

        try {
            devBridge = spawn(process.execPath, [path.join(BRAIN_ROOT, 'ai/mcp/server/neural-link/run-bridge.mjs')], {
                cwd  : BRAIN_ROOT,
                stdio: ['ignore', 'ignore', 'ignore'],
                env  : {
                    HOME                       : process.env.HOME,
                    NEO_FLEET_BRIDGE_PUBLIC_KEY: keys.publicKey.export({format: 'pem', type: 'spki'}),
                    NEO_NL_PORT                : String(devNlPort),
                    PATH                       : process.env.PATH,
                    UNIT_TEST_MODE             : '1'
                }
            });

            const env = {
                HOME                    : process.env.HOME,
                LANG                    : 'C.UTF-8',
                NEO_AGENT_IDENTITY      : VIEWER_ID,
                NEO_AI_DB_PATH          : path.join(root, 'sqlite', 'memory-core-graph.sqlite'),
                NEO_AI_DEPLOYMENT_MODE  : 'local',
                NEO_AI_ORCHESTRATOR_DIR : path.join(root, 'orchestrator'),
                NEO_BACKUP_PATH         : path.join(root, 'backups'),
                NEO_CHROMA_DATA_DIR_TEST: path.join(root, 'chroma'),
                NEO_FLEET_AGENTS_ROOT   : agentsRoot,
                NEO_FLEET_BEARER        : bearer,
                NEO_FLEET_COCKPIT_ORIGIN: `http://localhost:${e2ePort},http://127.0.0.1:${e2ePort}`,
                NEO_FLEET_DATA_DIR      : fleetDir,
                NEO_FLEET_PORT          : String(fleetPort),
                NEO_FLEET_SIGNING_KEY   : keys.privateKey.export({format: 'pem', type: 'pkcs8'}),
                NEO_MEMORY_DB_PATH_TEST : path.join(root, 'sqlite', 'memory-core-graph.sqlite'),
                NEO_NL_PORT             : String(devNlPort),
                NEO_PLANE_DATA_ROOT     : path.join(root, 'plane'),
                NEO_REM_RUN_STATE_DIR   : path.join(root, 'rem-runs'),
                PATH                    : process.env.PATH,
                TMPDIR                  : os.tmpdir(),
                UNIT_TEST_MODE          : '1'
            };

            // Seed the host-mode viewer identity into this run's isolated graph database.
            const seeded = spawnSync(process.execPath, ['--input-type=module', '-e', [
                "import Neo from 'neo.mjs/src/Neo.mjs';",
                "import * as core from 'neo.mjs/src/core/_export.mjs';",
                "import InstanceManager from 'neo.mjs/src/manager/Instance.mjs';",
                "import {seedAgentIdentities} from './ai/scripts/setup/seedAgentIdentities.mjs';",
                `await seedAgentIdentities({identities: [{id: ${JSON.stringify(VIEWER_ID)}, name: 'Browser cap E2E viewer', type: 'AgentIdentity', description: 'E2E viewer', properties: {accountType: 'agent', displayName: 'Browser cap E2E viewer', githubLogin: ${JSON.stringify(VIEWER_ID)}}}], log: () => {}});`,
                'process.exit(0);'
            ].join('\n')], {cwd: BRAIN_ROOT, encoding: 'utf8', env, timeout: 60_000});

            expect(seeded.status, seeded.stderr).toBe(0);

            const fleetOutput = [];

            devFleet = spawn(process.execPath, [path.join(BRAIN_ROOT, 'ai/services/fleet/devFleetServer.mjs')], {
                cwd  : BRAIN_ROOT,
                env,
                stdio: ['ignore', 'pipe', 'pipe']
            });
            devFleet.stdout.on('data', chunk => fleetOutput.push(String(chunk)));
            devFleet.stderr.on('data', chunk => fleetOutput.push(String(chunk)));

            await expect.poll(() => fleetOutput.join(''), {
                message: () => fleetOutput.join('').slice(-3000),
                timeout: 60_000
            }).toContain('[fleet] authenticated app<->fleet transport listening');

            const fleetUrl = `http://127.0.0.1:${fleetPort}/fleet`;

            // Define five real ACP seats in devFleetServer so listAgents returns all five.
            for (const seatId of seatIds) {
                const reply = await (await fetch(fleetUrl, {
                    body   : JSON.stringify(createFleetWireRequest('defineAgent', {
                        acpAgent      : 'amp-acp',
                        credential    : 'ghp_fixture_only',
                        gitEmail      : `${seatId}@example.invalid`,
                        gitName       : seatId,
                        githubUsername: seatId,
                        harnessType   : 'acp',
                        id            : seatId,
                        launchOwner   : 'fleet',
                        mcpServers    : {'github-workflow': false, 'knowledge-base': false, 'memory-core': false, 'neural-link': false}
                    })),
                    headers: {Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json'},
                    method : 'POST'
                })).json();

                expect(reply.ok, JSON.stringify(reply)).toBe(true)
            }

            // Boot the real AgentOS cockpit in headless Chromium and wire the authenticated browser bridge.
            await page.setViewportSize({height: 960, width: 1280});
            await page.goto('/apps/agentos/index.html');
            await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60_000});

            app = await neuralLink.connectToApp('AgentOS');
            await wireAuthenticatedFleetBridge({app, bearerToken: bearer, fleetUrl});

            const [cockpitCmp] = await app.queryComponent({className: 'AgentOS.view.fleet.cockpit.Container'}, ['id']);
            const cockpitId    = cockpitCmp?.properties?.id;

            expect(cockpitId, 'mounted FleetCockpit must exist').toBeTruthy();
            await app.callMethod(cockpitId, 'controller.ensureViewerWakeStream');

            // Load our SharedWorker driver into the App Worker so streams share the cockpit's one browser bridge.
            const loaded = await page.evaluate(modPath => Neo.worker.App.loadModule({path: modPath}), DRIVER_PATH);

            expect(loaded?.success, JSON.stringify(loaded)).toBe(true);

            // Hold the cockpit's /fleet/events stream + four real seat SSE streams against devFleetServer (5 HTTP/1.1 streams).
            await app.callMethod('fm-seat-stream-cap-driver', 'openSeatStreams', [seatIds.slice(0, 4)]);

            await expect.poll(() => app.callMethod('fm-seat-stream-cap-driver', 'getStatus'), {
                message: 'wake stream and all four browser seat streams must connect live to devFleetServer',
                timeout: 15_000
            }).toEqual({
                readySeats   : expect.arrayContaining(seatIds.slice(0, 4)),
                wakeConnected: true
            });

            // Activate the Conversation tab and load the fifth ACP seat on the real mounted pane.
            const conversationTab = page.getByRole('tab', {exact: true, name: 'Conversation'});

            await expect(conversationTab).toBeVisible({timeout: 15_000});
            await conversationTab.click();

            const pane = page.locator('.fm-conversation-pane');

            await expect(pane).toBeVisible({timeout: 15_000});

            const [conversationCmp] = await app.queryComponent({className: 'AgentOS.view.fleet.conversation.Container'}, ['id']);
            const conversationId    = conversationCmp?.properties?.id;

            expect(conversationId, 'mounted ConversationContainer must exist').toBeTruthy();

            await app.setProperties(conversationId, {
                record: {
                    agentId    : 'acp-cap-5',
                    displayName: 'Cap Seat 5',
                    harnessType: 'acp',
                    state      : 'ok'
                }
            });

            // The fifth pane loads recorded history over POST /fleet and displays the permanent cap notice without retrying.
            await expect(pane).toContainText('Transcript history loaded cleanly over POST /fleet.', {timeout: 15_000});
            await expect(pane.locator('.fm-conversation-badge')).toHaveText('Stream paused', {timeout: 10_000});
            await expect(pane.locator('.fm-conversation-subtitle')).toContainText(CAP_MESSAGE, {timeout: 10_000});

            if (CAPTURE_DIR) {
                fs.mkdirSync(CAPTURE_DIR, {recursive: true});
                await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                await pane.screenshot({path: path.join(CAPTURE_DIR, 'fifth-conversation-capped.png')})
            }

            // Confirm zero HTTP request left the browser for the fifth seat stream even after the 2s reconnect floor.
            await page.waitForTimeout(2300);

            const fifthStreamFetches = await app.callMethod('fm-seat-stream-cap-driver', 'countResourceEntries', ['/fleet/seats/acp-cap-5/stream']);

            expect(fifthStreamFetches).toBe(0);
            await expect(pane.locator('.fm-conversation-subtitle')).toContainText(CAP_MESSAGE);

            // While four seat streams + /fleet/events remain open, listAgents still answers promptly over the remaining slot.
            const listDuringCap = await app.callMethod('fm-seat-stream-cap-driver', 'probeListAgents', [4000]);

            expect(listDuringCap.status, JSON.stringify(listDuringCap)).toBe('resolved');
            expect(listDuringCap.ids).toEqual(seatIds);
            expect(listDuringCap.ms).toBeLessThan(2000);

            // Closing one of the four streams releases its slot so the fifth conversation connects live immediately.
            const closedOne = await app.callMethod('fm-seat-stream-cap-driver', 'closeSeatStream', ['acp-cap-1']);

            expect(closedOne).toBe(true);
            await app.callMethod(conversationId, 'controller.onRetryClick');

            await expect(pane.locator('.fm-conversation-badge')).toHaveText('Live', {timeout: 10_000});
            await expect(pane.locator('.fm-conversation-subtitle')).not.toContainText(CAP_MESSAGE);

            const listAfterRecover = await app.callMethod('fm-seat-stream-cap-driver', 'probeListAgents', [4000]);

            expect(listAfterRecover.status, JSON.stringify(listAfterRecover)).toBe('resolved');
            expect(listAfterRecover.ids).toEqual(seatIds);
            expect(listAfterRecover.ms).toBeLessThan(2000)
        } finally {
            if (app) {
                await app.callMethod('fm-seat-stream-cap-driver', 'closeAll').catch(() => {})
            }
            await stopChild(devFleet);
            await stopChild(devBridge);
            fs.rmSync(root, {force: true, recursive: true})
        }
    })
});
