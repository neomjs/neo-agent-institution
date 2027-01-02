import {test, expect, loadAgentOsModule} from '../../fixtures.mjs';
import {
    authenticatedFleetOptions,
    fleetE2EFailure,
    fleetE2ESuccess,
    wireAuthenticatedFleetBridge
} from './authenticatedFleetHarness.mjs';

const
    embBytes  = Math.round(1.2 * 1024 ** 3),
    chatBytes = Math.round(15.8 * 1024 ** 3),
    fixedNow  = Date.parse('2026-10-02T16:00:00Z');

const sampleDeploymentState = () => ({
    state      : 'ok',
    reason     : null,
    generatedAt: fixedNow - 12_000,
    ageMs      : 12_000,
    services   : [{
        serviceKey    : 'chroma',
        observedAt    : fixedNow - 10_000,
        status        : 'available',
        memoryPressure: {disposition: 'below', reason: null},
        restartChurn  : {baseline: 'available', detecting: false},
        classification: {serviceClass: 'store', serviceClassDeclared: true, appliedMemoryThreshold: 80, sampleCount: 12},
        diagnosis     : {status: 'healthy', actionClass: null, recoveryClass: null, confidence: null}
    }, {
        serviceKey    : 'mc-server',
        observedAt    : fixedNow - 10_000,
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
});

/**
 * @summary Starts a loopback Fleet bridge serving configurable `getModelLaneState` and `setModelLaneState`
 * responses plus a clean deployment-state snapshot so System view renders end-to-end.
 * @returns {Promise<Object>}
 */
async function startModelLanesBridge() {
    const
        {startFleetBridgeServer} = await loadAgentOsModule('ai/services/fleet/fleetBridgeServer.mjs'),
        requests                 = [];

    const controller = {
        failRead      : false,
        nextSetHandler: null,
        state         : {
            applicable  : true,
            reason      : null,
            recordHealth: {status: 'ok', error: null},
            brokenRecord: false,
            lmsReachable: true,
            host        : 'http://127.0.0.1:1234',
            observedAt  : '2026-10-02T15:59:50Z',
            lanes       : {
                embedding: {
                    lane                 : 'embedding',
                    enabled              : true,
                    since                : null,
                    by                   : null,
                    reason               : null,
                    model                : 'text-embedding-qwen3-embedding-8b',
                    loaded               : true,
                    memoryBytes          : embBytes,
                    pendingUnload        : false,
                    loadedAgainstDecision: false
                },
                chat: {
                    lane                 : 'chat',
                    enabled              : true,
                    since                : null,
                    by                   : null,
                    reason               : null,
                    model                : 'qwen/qwen3.5-35b-a3b',
                    loaded               : true,
                    memoryBytes          : chatBytes,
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
                    since        : '2026-10-01T14:30:00Z',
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
 * @summary Pins deterministic clock and tight settle timings on the mounted LocalModelsContainer
 * through Neural Link, then triggers a fresh read against the wired Fleet bridge.
 * @param {Object} app Neural Link app handle.
 * @returns {Promise<String>} LocalModelsContainer instance id.
 */
async function refreshLocalModels(app) {
    const [panel] = await app.queryComponent({className: 'AgentOS.view.system.LocalModelsContainer'}, ['id']);

    expect(panel?.properties?.id).toBeTruthy();

    await app.setProperties(panel.properties.id, {
        now            : fixedNow,
        settlePollMs   : 60,
        settleTimeoutMs: 2000
    });
    await app.callMethod(panel.properties.id, 'refresh');
    return panel.properties.id
}

test.describe('System keeper-view — local embedding & chat model switches', () => {
    test.setTimeout(90000);

    test('renders loaded models, handles keyboard Turn off -> unloading -> off since, not-confirmed, busy, reload persistence, not-applicable, and unknown', async ({page, neuralLink}) => {
        const fleet = await startModelLanesBridge();

        try {
            await page.setViewportSize({width: 1440, height: 900});
            await page.goto('/apps/agentos/index.html#/system');
            await expect(page.locator('.fm-system-view')).toBeVisible({timeout: 60000});

            // AC-5: Services keep their observe-only chip
            await expect(page.locator('.fm-system-chip')).toHaveText('services: observe-only');

            const app = await neuralLink.connectToApp('AgentOS');

            await wireAuthenticatedFleetBridge({app, fleetUrl: fleet.endpoint, bearerToken: fleet.bearerToken});
            await refreshLocalModels(app);

            const
                section   = page.locator('.fm-local-models'),
                embRow    = section.locator('.fm-local-model-row').nth(0),
                chatRow   = section.locator('.fm-local-model-row').nth(1),
                embButton = embRow.getByRole('button', {name: 'Turn off Embedding model'}),
                chatButton = chatRow.getByRole('button', {name: 'Turn off Chat model'});

            // AC-1: Loaded state with memory size + purpose + pre-click cost lines
            await expect(embRow).toContainText('Embedding: finds memories and documents by meaning');
            await expect(embRow).toContainText('Loaded · 1.2 GB');
            await expect(embRow).toContainText('searches by meaning fail and new memories wait. Catches up by itself once it is on again.');
            await expect(chatRow).toContainText('Chat: writes the summaries');
            await expect(chatRow).toContainText('Loaded · 15.8 GB');
            await expect(chatRow).toContainText('summaries wait. Catches up by itself once it is on again.');
            await expect(embButton).toHaveText('Turn off');
            await expect(chatButton).toHaveText('Turn off');
            await expect(section.locator('.fm-local-models-scope')).toHaveText('this host · operator control');

            // No horizontal clipping or overflow at 1440px
            const overflow1440 = await section.locator('.fm-local-model-row').evaluateAll(els => els.map(el => el.scrollWidth - el.clientWidth));
            expect(overflow1440.every(delta => delta <= 1)).toBe(true);

            // Capture switch-present card & head heights to assert 0px vertical jump when switches disappear
            const loadedGeometry = await page.evaluate(() => ({
                buttonHeight : document.querySelector('.fm-local-model-switch').getBoundingClientRect().height,
                headHeights  : [...document.querySelectorAll('.fm-local-model-head')].map(el => el.getBoundingClientRect().height),
                rowHeights   : [...document.querySelectorAll('.fm-local-model-row')].map(el => el.getBoundingClientRect().height),
                sectionHeight: document.querySelector('.fm-local-models').getBoundingClientRect().height
            }));

            // AC-2: not-confirmed keeps state unchanged with plain notice
            fleet.controller.nextSetHandler = async () => fleetE2ESuccess({ok: false, status: 'not-confirmed'});
            await embButton.click();
            await expect(embRow.locator('.fm-local-model-notice')).toHaveText('Not confirmed — nothing changed.');
            await expect(embRow).toContainText('Loaded · 1.2 GB');
            await expect(embButton).toBeEnabled();

            // AC-2: busy keeps state unchanged with plain notice
            fleet.controller.nextSetHandler = async () => fleetE2ESuccess({ok: false, status: 'busy'});
            await embButton.click();
            await expect(embRow.locator('.fm-local-model-notice')).toContainText('Another confirmation window is already open');
            await expect(embButton).toBeEnabled();

            // AC-2 + AC-6: Keyboard activation on Chat -> pending -> unloading -> off since
            let releaseUnload;
            const unloadGate = new Promise(resolve => { releaseUnload = resolve });

            fleet.controller.nextSetHandler = async () => {
                await unloadGate;
                fleet.controller.state.lanes.chat = {
                    ...fleet.controller.state.lanes.chat,
                    enabled      : false,
                    since        : '2026-10-01T14:30:00Z',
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

            await expect(chatRow).toContainText('Turning off…');
            await expect(chatRow.locator('.fm-local-model-switch')).toBeDisabled();

            // Host confirms decision saved while model still unloads
            releaseUnload();
            await expect(chatRow).toContainText('Unloading… · 15.8 GB');

            // Host finishes unloading
            fleet.controller.state.lanes.chat = {
                ...fleet.controller.state.lanes.chat,
                loaded       : false,
                memoryBytes  : 0,
                pendingUnload: false
            };

            await expect(chatRow).toContainText('Off since yesterday, 14:30');
            await expect(chatRow.getByRole('button', {name: 'Turn on Chat model'})).toBeEnabled();
            await expect(section.locator('.fm-sr-only')).toHaveText('Chat model is now off.');

            // Off status uses readable primary ink (--fm-ink), not dim ink
            const offInkCheck = await page.evaluate(() => {
                const statusEl = document.querySelectorAll('.fm-local-model-row')[1].querySelector('.fm-local-model-status'),
                      probe    = statusEl.parentElement.appendChild(document.createElement('span'));

                probe.style.color = 'var(--fm-ink)';
                const expectedInk = getComputedStyle(probe).color,
                      actualInk   = getComputedStyle(statusEl).color;

                probe.remove();
                return {actualInk, expectedInk}
            });
            expect(offInkCheck.actualInk).toBe(offInkCheck.expectedInk);

            // AC-3: Reload page — persisted off state survives restart
            await page.reload();
            await expect(page.locator('.fm-system-view')).toBeVisible({timeout: 60000});

            const app2 = await neuralLink.connectToApp('AgentOS');
            await wireAuthenticatedFleetBridge({app: app2, fleetUrl: fleet.endpoint, bearerToken: fleet.bearerToken});
            await refreshLocalModels(app2);

            await expect(page.locator('.fm-local-model-row').nth(1)).toContainText('Off since yesterday, 14:30');
            await expect(page.locator('.fm-local-model-row').nth(1).getByRole('button', {name: 'Turn on Chat model'})).toBeVisible();

            // AC-4: applicable: false explains plainly, drops operator control from scope, and renders no switches
            fleet.controller.state = {applicable: false, reason: 'not-applicable'};
            await refreshLocalModels(app2);
            await expect(page.locator('.fm-local-models-scope')).toHaveText('this host');
            await expect(page.locator('.fm-local-models-na')).toBeVisible();
            await expect(page.locator('.fm-local-models-na')).toHaveText(
                'Local model switches do not apply to this connection. They appear when the plane and its local models run on this machine.'
            );
            await expect(page.locator('.fm-local-model-switch:visible')).toHaveCount(0);

            // AC-1: read error -> unknown naming reason + next step, no active switches, and 0px card height jump
            fleet.controller.failRead = true;
            await refreshLocalModels(app2);
            await expect(page.locator('.fm-local-models-na')).toBeHidden();
            await expect(page.locator('.fm-local-models-scope')).toHaveText('this host · operator control');
            await expect(page.locator('.fm-local-model-row').nth(0)).toContainText('Unknown · the host has not answered; asked again with the next snapshot');
            await expect(page.locator('.fm-local-model-row').nth(1)).toContainText('Unknown · the host has not answered; asked again with the next snapshot');
            await expect(page.locator('.fm-local-model-switch:visible')).toHaveCount(0);

            const unknownGeometry = await page.evaluate(() => ({
                headHeights  : [...document.querySelectorAll('.fm-local-model-head')].map(el => el.getBoundingClientRect().height),
                rowHeights   : [...document.querySelectorAll('.fm-local-model-row')].map(el => el.getBoundingClientRect().height),
                sectionHeight: document.querySelector('.fm-local-models').getBoundingClientRect().height
            }));

            expect(
                unknownGeometry.headHeights.map(Math.round),
                `head heights (button=${loadedGeometry.buttonHeight}, loaded=${loadedGeometry.headHeights}, unknown=${unknownGeometry.headHeights})`
            ).toEqual(loadedGeometry.headHeights.map(Math.round));
            expect(
                unknownGeometry.rowHeights.map(Math.round),
                `row heights (loaded=${loadedGeometry.rowHeights}, unknown=${unknownGeometry.rowHeights})`
            ).toEqual(loadedGeometry.rowHeights.map(Math.round));
            expect(Math.round(unknownGeometry.sectionHeight)).toBe(Math.round(loadedGeometry.sectionHeight))
        } finally {
            await fleet.close()
        }
    })
});
