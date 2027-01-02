import {test, expect, loadAgentOsModule} from '../../fixtures.mjs';
import {
    authenticatedFleetOptions,
    fleetE2EFailure,
    fleetE2ESuccess,
    wireAuthenticatedFleetBridge
} from './authenticatedFleetHarness.mjs';

const
    embBytes  = Math.round(1.2 * 1024 ** 3),
    chatBytes = Math.round(15.7 * 1024 ** 3);

const sampleDeploymentState = () => {
    const now = Date.now();

    return {
        state      : 'ok',
        reason     : null,
        generatedAt: now - 12_000,
        ageMs      : 12_000,
        services   : [{
            serviceKey    : 'chroma',
            observedAt    : now - 10_000,
            status        : 'available',
            memoryPressure: {disposition: 'below', reason: null},
            restartChurn  : {baseline: 'available', detecting: false},
            classification: {serviceClass: 'store', serviceClassDeclared: true, appliedMemoryThreshold: 80, sampleCount: 12},
            diagnosis     : {status: 'healthy', actionClass: null, recoveryClass: null, confidence: null}
        }, {
            serviceKey    : 'mc-server',
            observedAt    : now - 10_000,
            status        : 'available',
            memoryPressure: {disposition: 'below', reason: null},
            restartChurn  : {baseline: 'available', detecting: false},
            classification: {serviceClass: 'transient', serviceClassDeclared: true, appliedMemoryThreshold: 90, sampleCount: 12},
            diagnosis     : {status: 'healthy', actionClass: null, recoveryClass: null, confidence: null}
        }],
        maintenance: {
            backup    : {phase: 'healthy', lastSuccessAgeMs: 3_600_000, health: {status: 'healthy', reasonCodes: []}},
            starvation: {posture: 'healthy', breachCount: 0}
        }
    }
};

/**
 * @summary Starts a loopback Fleet bridge serving configurable `getModelLaneState` and `setModelLaneState`
 * responses plus a clean deployment-state snapshot so System view renders end-to-end.
 * @returns {Promise<Object>}
 */
async function startModelLanesBridge() {
    const
        {startFleetBridgeServer} = await loadAgentOsModule('ai/services/fleet/fleetBridgeServer.mjs'),
        requests                 = [],
        yesterdayIso             = new Date(Date.now() - 86_400_000).toISOString();

    const controller = {
        failRead      : false,
        nextSetHandler: null,
        yesterdayIso,
        state         : {
            applicable  : true,
            reason      : null,
            recordHealth: {status: 'ok', error: null},
            brokenRecord: false,
            lmsReachable: true,
            observedAt  : new Date().toISOString(),
            lanes       : {
                embedding: {
                    enabled              : true,
                    since                : null,
                    model                : 'text-embedding-qwen3-embedding-8b',
                    loaded               : true,
                    memoryBytes          : embBytes,
                    status               : 'idle',
                    queued               : 0,
                    lastUsedTime         : Date.now() - 10_000,
                    pendingUnload        : false,
                    loadedAgainstDecision: false
                },
                chat: {
                    enabled              : true,
                    since                : null,
                    model                : 'google/gemma-4-26b-a4b',
                    loaded               : true,
                    memoryBytes          : chatBytes,
                    status               : 'idle',
                    queued               : 0,
                    lastUsedTime         : Date.now() - 10_000,
                    pendingUnload        : false,
                    loadedAgainstDecision: false
                }
            }
        }
    };

    const options = authenticatedFleetOptions({
        dispatch: async request => {
            requests.push(request);

            if (request.method === 'getModelLaneState') {
                if (controller.failRead) {
                    return fleetE2EFailure('fleet: model lane probe failed')
                }

                return fleetE2ESuccess(structuredClone(controller.state))
            }

            if (request.method === 'setModelLaneState') {
                if (typeof controller.nextSetHandler === 'function') {
                    const handler = controller.nextSetHandler;
                    controller.nextSetHandler = null;
                    return handler(request.params)
                }

                const {lane, enabled} = request.params;

                controller.state.lanes[lane] = {
                    ...controller.state.lanes[lane],
                    enabled,
                    since        : yesterdayIso,
                    loaded       : enabled,
                    memoryBytes  : enabled ? (lane === 'chat' ? chatBytes : embBytes) : 0,
                    pendingUnload: false
                };

                return fleetE2ESuccess({
                    ok     : true,
                    status : 'ok',
                    changed: true,
                    lane,
                    enabled,
                    ...structuredClone(controller.state)
                })
            }

            if (request.method === 'fleetDeploymentState') {
                return fleetE2ESuccess(sampleDeploymentState())
            }

            if (request.method === 'fleetRoster') {
                return fleetE2ESuccess({rows: []})
            }

            if (request.method === 'fleetOpenWork') {
                return fleetE2ESuccess({state: 'ok', coverage: 'complete', seats: {}})
            }

            if (['listAgents', 'fleetStatus', 'fleetRuntimeStatus', 'fleetWakeRoutes', 'fleetTasks', 'fleetActivity'].includes(request.method)) {
                return fleetE2ESuccess(request.method === 'fleetActivity' ? {events: []} : [])
            }

            return fleetE2EFailure(`fleet: unexpected test method '${request.method}'`)
        }
    });

    const server = await startFleetBridgeServer(options);

    return {
        bearerToken: options.bearerToken,
        close      : () => new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections()
        }),
        controller,
        endpoint   : `http://127.0.0.1:${server.address().port}/fleet`,
        requests
    }
}

/**
 * @summary Triggers a fresh read on the mounted LocalModelsContainer against the wired Fleet bridge.
 * @param {Object} app Neural Link app handle.
 * @returns {Promise<String>} LocalModelsContainer instance id.
 */
async function refreshLocalModels(app) {
    const [panel] = await app.queryComponent({className: 'AgentOS.view.system.LocalModelsContainer'}, ['id']);

    expect(panel?.properties?.id).toBeTruthy();
    await app.callMethod(panel.properties.id, 'refresh');
    return panel.properties.id
}

test.describe('System keeper-view — local embedding & chat model switches', () => {
    test.setTimeout(90000);

    test('renders loaded GiB models, hung-model danger state, keyboard focus retention, broken-record visual disable, reload persistence, not-applicable, and unknown', async ({page, neuralLink}) => {
        const fleet = await startModelLanesBridge();

        try {
            await page.setViewportSize({width: 1440, height: 900});
            await page.goto('/apps/agentos/index.html#/system');
            await expect(page.locator('.fm-system-view')).toBeVisible({timeout: 60000});

            await expect(page.locator('.fm-system-chip')).toHaveText('services: observe-only');
            await expect(page.locator('.fm-system-services-title')).toHaveText('Services');
            await expect(page.locator('.fm-system-services-scope')).toHaveText('this plane · observe-only');

            const app = await neuralLink.connectToApp('AgentOS');

            await wireAuthenticatedFleetBridge({app, fleetUrl: fleet.endpoint, bearerToken: fleet.bearerToken});
            await refreshLocalModels(app);

            const
                section    = page.locator('.fm-local-models'),
                embRow     = section.locator('.fm-local-model-row').nth(0),
                chatRow    = section.locator('.fm-local-model-row').nth(1),
                embButton  = embRow.getByRole('button', {name: 'Turn off Embedding model'}),
                chatButton = chatRow.getByRole('button', {name: 'Turn off Chat model'});

            // Loaded state with GiB + accurate Chat/Embedding copy
            await expect(embRow).toContainText('Embedding: finds memories and documents by meaning');
            await expect(embRow).toContainText('Loaded · 1.2 GiB');
            await expect(embRow).toContainText('searches by meaning fail and new memories wait. Catches up by itself once it is on again.');
            await expect(chatRow).toContainText('Chat: writes the summaries and answers questions');
            await expect(chatRow).toContainText('Loaded · 15.7 GiB');
            await expect(chatRow).toContainText('When off: questions fail, summaries wait. Catches up by itself once it is on again.');
            await expect(embButton).toHaveText('Turn off');
            await expect(chatButton).toHaveText('Turn off');
            await expect(section.locator('.fm-local-models-scope')).toHaveText('this host · operator control');

            const loadedGeometry = await page.evaluate(() => ({
                headHeights  : [...document.querySelectorAll('.fm-local-model-head')].map(el => el.getBoundingClientRect().height),
                rowHeights   : [...document.querySelectorAll('.fm-local-model-row')].map(el => el.getBoundingClientRect().height),
                sectionHeight: document.querySelector('.fm-local-models').getBoundingClientRect().height
            }));

            // Two-read busy -> stalled classification: first busy read on a rested model stays in hint tone
            const panelId = await refreshLocalModels(app),
                  t0      = Date.parse('2027-01-02T16:00:00Z');

            await app.setProperties(panelId, {now: t0});
            fleet.controller.state.lanes.chat = {
                ...fleet.controller.state.lanes.chat,
                status      : 'processingPrompt',
                queued      : 1,
                lastUsedTime: t0 - 10 * 60_000
            };
            await refreshLocalModels(app);
            await expect(chatRow).toHaveClass(/\bis-warn\b/);
            await expect(chatRow).not.toHaveClass(/\bis-bad\b/);
            await expect(chatRow).not.toHaveClass(/\bis-loaded\b/);
            await expect(chatRow).toContainText('Loaded, busy · last answer');
            await expect(chatButton).toBeEnabled();

            // Same lastUsedTime still processingPrompt 15 min later -> trouble styling (is-bad) keeping last answer and live Turn off
            await app.setProperties(panelId, {now: t0 + 900_000});
            await refreshLocalModels(app);
            await expect(chatRow).toHaveClass(/\bis-bad\b/);
            await expect(chatRow).not.toHaveClass(/\bis-loaded\b/);
            await expect(chatRow).toContainText('Loaded, no answer for 15 min · last answer');
            await expect(chatButton).toBeEnabled();

            // Advancing lastUsedTime while busy resets the clock back to busy in hint tone
            await app.setProperties(panelId, {now: t0 + 910_000});
            fleet.controller.state.lanes.chat = {
                ...fleet.controller.state.lanes.chat,
                lastUsedTime: t0 + 909_000
            };
            await refreshLocalModels(app);
            await expect(chatRow).toHaveClass(/\bis-warn\b/);
            await expect(chatRow).not.toHaveClass(/\bis-bad\b/);
            await expect(chatRow).toContainText('Loaded, busy · last answer');

            // Restore live clock and healthy idle before toggle flow
            await app.setProperties(panelId, {now: null});
            fleet.controller.state.lanes.chat = {
                ...fleet.controller.state.lanes.chat,
                status      : 'idle',
                queued      : 0,
                lastUsedTime: Date.now() - 5_000
            };
            await refreshLocalModels(app);

            // Broken record disables BOTH buttons with neo-disabled preserved across two consecutive refreshes
            fleet.controller.state.brokenRecord = true;
            fleet.controller.state.recordHealth = {status: 'broken', error: 'invalid JSON'};
            await refreshLocalModels(app);
            await refreshLocalModels(app);
            await expect(embButton).toBeDisabled();
            await expect(chatButton).toBeDisabled();
            await expect(embButton).toHaveClass(/\bneo-disabled\b/);
            await expect(chatButton).toHaveClass(/\bneo-disabled\b/);

            fleet.controller.state.brokenRecord = false;
            fleet.controller.state.recordHealth = {status: 'ok', error: null};
            await refreshLocalModels(app);

            // Keyboard Enter keeps focus on the button while in flight (aria-disabled/aria-busy, never native disabled)
            // and ignores a second Enter cleanly
            let releaseEmb;
            const embGate         = new Promise(resolve => { releaseEmb = resolve }),
                  setCountBefore  = fleet.requests.filter(r => r.method === 'setModelLaneState').length;

            fleet.controller.nextSetHandler = async () => {
                await embGate;
                return fleetE2ESuccess({ok: false, status: 'not-confirmed'})
            };
            await embButton.focus();
            await expect(embButton).toBeFocused();
            await page.keyboard.press('Enter');

            const embSwitch = embRow.locator('.fm-local-model-switch');
            await expect(embSwitch).toHaveText('Turning off…');
            await expect(embSwitch).toHaveJSProperty('disabled', false);
            await expect(embSwitch).toHaveAttribute('aria-disabled', 'true');
            await expect(embSwitch).toHaveAttribute('aria-busy', 'true');
            await expect(embSwitch).toBeFocused();

            // Second Enter while in flight is ignored
            await page.keyboard.press('Enter');
            expect(fleet.requests.filter(r => r.method === 'setModelLaneState')).toHaveLength(setCountBefore + 1);

            releaseEmb();
            await expect(embRow.locator('.fm-local-model-notice')).toHaveText('Not confirmed — nothing changed.');
            await expect(embButton).toBeEnabled();
            await expect(embButton).not.toHaveAttribute('aria-disabled', 'true');
            await expect(embButton).not.toHaveAttribute('aria-busy', 'true');
            await expect(embButton).toBeFocused();

            // Keyboard Enter on Chat -> tab away while in flight -> reply settling MUST NOT yank focus back
            let releaseUnload;
            const unloadGate = new Promise(resolve => { releaseUnload = resolve });

            fleet.controller.nextSetHandler = async () => {
                await unloadGate;
                fleet.controller.state.lanes.chat = {
                    ...fleet.controller.state.lanes.chat,
                    enabled      : false,
                    since        : fleet.controller.yesterdayIso,
                    loaded       : true,
                    pendingUnload: true
                };
                return fleetE2ESuccess({
                    ok     : true,
                    status : 'ok',
                    changed: true,
                    lane   : 'chat',
                    enabled: false,
                    ...structuredClone(fleet.controller.state)
                })
            };

            await chatButton.focus();
            await expect(chatButton).toBeFocused();
            await page.keyboard.press('Enter');

            const chatSwitch = chatRow.locator('.fm-local-model-switch');
            await expect(chatRow).toContainText('Turning off…');
            await expect(chatSwitch).toHaveJSProperty('disabled', false);
            await expect(chatSwitch).toHaveAttribute('aria-disabled', 'true');
            await expect(chatSwitch).toHaveAttribute('aria-busy', 'true');
            await expect(chatSwitch).toBeFocused();

            // Move focus elsewhere while the toggle is in flight
            await embButton.focus();
            await expect(embButton).toBeFocused();

            releaseUnload();
            await expect(chatRow).toContainText('Unloading… · 15.7 GiB');

            fleet.controller.state.lanes.chat = {
                ...fleet.controller.state.lanes.chat,
                loaded       : false,
                memoryBytes  : 0,
                pendingUnload: false
            };

            const turnOnChatBtn = chatRow.getByRole('button', {name: 'Turn on Chat model'});
            await expect(chatRow).toContainText('Off since yesterday,');
            await expect(turnOnChatBtn).toBeEnabled();
            await expect(turnOnChatBtn).not.toHaveAttribute('aria-disabled', 'true');
            await expect(turnOnChatBtn).not.toHaveAttribute('aria-busy', 'true');
            await expect(embButton).toBeFocused();
            await expect(section.locator('.fm-sr-only')).toHaveText('Chat model is now off.');

            // Reload page — persisted off state survives restart
            await page.reload();
            await expect(page.locator('.fm-system-view')).toBeVisible({timeout: 60000});

            const app2 = await neuralLink.connectToApp('AgentOS');
            await wireAuthenticatedFleetBridge({app: app2, fleetUrl: fleet.endpoint, bearerToken: fleet.bearerToken});
            await refreshLocalModels(app2);

            await expect(page.locator('.fm-local-model-row').nth(1)).toContainText('Off since yesterday,');
            await expect(page.locator('.fm-local-model-row').nth(1).getByRole('button', {name: 'Turn on Chat model'})).toBeVisible();

            // applicable: false explains plainly and renders no switches
            fleet.controller.state = {applicable: false, reason: 'not-applicable'};
            await refreshLocalModels(app2);
            await expect(page.locator('.fm-local-models-scope')).toHaveText('this host');
            await expect(page.locator('.fm-local-models-na')).toBeVisible();
            await expect(page.locator('.fm-local-model-switch:visible')).toHaveCount(0);

            // Read error -> honest unknown, zero switches, and 0px card height jump
            fleet.controller.failRead = true;
            await refreshLocalModels(app2);
            await expect(page.locator('.fm-local-model-row').nth(0)).toContainText('Unknown · the host has not answered; asked again with the next snapshot');
            await expect(page.locator('.fm-local-model-switch:visible')).toHaveCount(0);

            const unknownGeometry = await page.evaluate(() => ({
                headHeights  : [...document.querySelectorAll('.fm-local-model-head')].map(el => el.getBoundingClientRect().height),
                rowHeights   : [...document.querySelectorAll('.fm-local-model-row')].map(el => el.getBoundingClientRect().height),
                sectionHeight: document.querySelector('.fm-local-models').getBoundingClientRect().height
            }));

            expect(unknownGeometry.headHeights.map(Math.round)).toEqual(loadedGeometry.headHeights.map(Math.round));
            expect(unknownGeometry.rowHeights.map(Math.round)).toEqual(loadedGeometry.rowHeights.map(Math.round));
            expect(Math.round(unknownGeometry.sectionHeight)).toBe(Math.round(loadedGeometry.sectionHeight))
        } finally {
            await fleet.close()
        }
    })
});
