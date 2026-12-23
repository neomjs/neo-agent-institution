import {test, expect, loadAgentOsModule} from '../../fixtures.mjs';
import {
    authenticatedFleetOptions,
    fleetE2EFailure,
    fleetE2ESuccess,
    reloadRoster,
    wireAuthenticatedFleetBridge
} from './authenticatedFleetHarness.mjs';

const LIVE_SOURCES = {
    roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
    repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
    runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'},
    presence  : {source: 'fleet:presenceState', state: 'wired', confidence: 'observed'},
    wake      : {source: 'fleet:wakeState',     state: 'wired', confidence: 'observed'},
    throttle  : {source: 'fleet:throttleState', state: 'wired', confidence: 'observed'}
};

/**
 * @summary Starts a loopback Fleet bridge serving one sleeping seat (legacy top-level `asleep` map)
 * and one awake seat, optionally supporting `setSeatSleep` or refusing it with `unsupported-method`.
 * @param {Object} [options={}]
 * @param {Boolean} [options.supportSleepWrite=true]
 * @returns {Promise<Object>}
 */
async function startSleepFleetBridge({supportSleepWrite = true} = {}) {
    const
        {startFleetBridgeServer}  = await loadAgentOsModule('ai/services/fleet/fleetBridgeServer.mjs'),
        {createFleetWireResponse, FLEET_WIRE_RESPONSE_STATES, selectFleetWireContract} = await loadAgentOsModule('src/fleet/contract/wire.mjs'),
        requests                  = [];

    let adaSleep   = null,
        graceSleep = null;

    const options = authenticatedFleetOptions({
        dispatch: async request => {
            requests.push(request);

            if (request.method === 'fleetRoster') {
                return fleetE2ESuccess({
                    asleep: graceSleep === null ? {'@neo-opus-grace': 'operator'} : {},
                    rows  : [{
                        id            : 'ada',
                        displayName   : 'Ada',
                        githubUsername: 'neo-opus-ada',
                        family        : 'claude',
                        harnessType   : 'claude-desktop',
                        lifecycle     : {source: 'fleet:runtimeStatus', state: 'running', confidence: 'observed'},
                        presence      : {source: 'fleet:presenceState', state: 'fresh', confidence: 'observed', lastSeenAt: new Date().toISOString()},
                        wake          : {source: 'fleet:wakeState', state: 'on', confidence: 'observed'},
                        throttle      : {source: 'fleet:throttleState', state: 'none', confidence: 'observed'},
                        sleep         : adaSleep,
                        sources       : LIVE_SOURCES
                    }, {
                        id            : 'grace',
                        displayName   : 'Grace',
                        githubUsername: 'neo-opus-grace',
                        family        : 'claude',
                        harnessType   : 'claude-desktop',
                        lifecycle     : {source: 'fleet:runtimeStatus', state: 'stopped', confidence: 'observed'},
                        presence      : {source: 'fleet:presenceState', state: 'dark', confidence: 'observed', lastSeenAt: new Date().toISOString()},
                        wake          : {source: 'fleet:wakeState', state: 'on', confidence: 'observed'},
                        throttle      : {source: 'fleet:throttleState', state: 'none', confidence: 'observed'},
                        sleep         : graceSleep,
                        sources       : LIVE_SOURCES
                    }]
                })
            }

            if (request.method === 'setSeatSleep') {
                if (!supportSleepWrite) {
                    const selection = selectFleetWireContract(request.protocol);

                    return createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.unsupportedMethod, {
                        error   : "fleet: method 'setSeatSleep' is not on the control surface",
                        protocol: selection.protocol
                    })
                }

                const {action, reason = null, targetIdentity, wakeAt = null, wakeEarly = true} = request.params;

                if (action === 'sleep') {
                    const record = {
                        identity : targetIdentity,
                        state    : 'asleep',
                        since    : new Date().toISOString(),
                        wakeAt,
                        wakeEarly: wakeAt === 'operator' ? false : wakeEarly !== false,
                        reason,
                        source   : 'seat_sleep',
                        setBy    : '@e2e-operator'
                    };

                    if (targetIdentity === '@neo-opus-ada')   adaSleep   = record;
                    if (targetIdentity === '@neo-opus-grace') graceSleep = record;

                    return fleetE2ESuccess({seatSleep: record, changed: true})
                }

                const awakeRecord = {identity: targetIdentity, state: 'awake', wakeAt: null, wakeEarly: null, reason: null, setBy: '@e2e-operator'};

                if (targetIdentity === '@neo-opus-ada')   adaSleep   = null;
                if (targetIdentity === '@neo-opus-grace') graceSleep = {state: 'awake', wakeAt: null};

                return fleetE2ESuccess({seatSleep: awakeRecord, changed: true})
            }

            if (['listAgents', 'fleetStatus', 'fleetRuntimeStatus', 'fleetWakeRoutes', 'fleetTasks', 'fleetOpenWork'].includes(request.method)) {
                return fleetE2ESuccess(request.method === 'fleetOpenWork' ? {state: 'ok', coverage: 'complete', seats: {}} : [])
            }

            return fleetE2EFailure(`fleet: unexpected test method '${request.method}'`)
        }
    });

    const server = await startFleetBridgeServer(options);

    return {
        requests,
        bearerToken: options.bearerToken,
        endpoint   : `http://127.0.0.1:${server.address().port}/fleet`,
        close      : () => new Promise(resolve => server.close(resolve))
    }
}

/**
 * @summary Mounted Fleet Manager E2E verification for sleeping seats: renders calm sleeping badges from both
 * legacy `asleep` maps and structured `row.sleep`, puts a seat to sleep via Agent Detail's preset picker,
 * wakes it early, and degrades cleanly when an older Brain answers `unsupported-method`.
 */
test.describe('AgentOS Fleet Manager — sleeping seats & sleep/wake controls (#1239)', () => {
    test.setTimeout(90000);

    test('renders sleeping badges, puts a seat to sleep with muted early wakes, and wakes it early over setSeatSleep', async ({page, neuralLink}, testInfo) => {
        const fleet = await startSleepFleetBridge({supportSleepWrite: true});

        try {
            await page.setViewportSize({width: 1440, height: 960});
            await page.goto('/apps/agentos/index.html');
            await expect(page.locator('.agent-nightshift-button')).toBeVisible({timeout: 60000});

            const app = await neuralLink.connectToApp('AgentOS');

            await wireAuthenticatedFleetBridge({app, fleetUrl: fleet.endpoint, bearerToken: fleet.bearerToken});
            await reloadRoster(app);

            const
                graceCard  = page.locator('.fm-agent-card', {hasText: 'Grace'}),
                adaCard    = page.locator('.fm-agent-card', {hasText: 'Ada'}),
                writes     = () => fleet.requests.filter(req => req.method === 'setSeatSleep');

            // Legacy top-level `asleep` map renders calm sleeping badge on Grace's card while Ada has none
            await expect(graceCard.locator('.fm-card-sleep')).toBeVisible();
            await expect(graceCard.locator('.fm-card-sleep')).toContainText('Sleeping until operator');
            // Grace is stopped (`off`), so sleep does not mask offline; Ada is running + awake (`working`)
            await expect(graceCard.locator('.fm-card-state')).toHaveText('offline');
            await expect(adaCard.locator('.fm-card-sleep')).toBeHidden();
            await expect(adaCard.locator('.fm-state-dot')).toHaveClass(/fm-state-ok/);
            await expect(adaCard.locator('.fm-card-state')).toHaveText('working');
            await expect(page.locator('.fm-health-swatch.fm-state-sleeping')).toHaveCount(0);

            // Select Ada -> open Agent Detail -> put Ada to sleep for 4h with early wakes muted
            await adaCard.click();

            const sleepPanel = page.locator('.fm-seat-sleep');

            await expect(sleepPanel).toBeVisible();
            await expect(sleepPanel.getByRole('button', {name: 'Sleep until…'})).toBeVisible();

            await sleepPanel.getByRole('button', {name: 'Sleep until…'}).click();
            await sleepPanel.getByRole('button', {name: /Early high-priority wakes/}).click();
            await expect(sleepPanel.getByRole('button', {name: 'Early high-priority wakes: muted'})).toBeVisible();
            await page.screenshot({path: testInfo.outputPath('after-sleep-picker-dark.png')});
            await sleepPanel.getByRole('button', {name: 'For 4 hours'}).click();

            await expect.poll(() => writes().length).toBe(1);
            expect(writes()[0].params).toMatchObject({
                action        : 'sleep',
                targetIdentity: '@neo-opus-ada',
                wakeEarly     : false
            });

            // Roster card, HealthBar, detail dot/ledger, and sleep panel all reflect Ada's sleeping state (#1292)
            await expect(adaCard.locator('.fm-card-sleep')).toBeVisible();
            await expect(adaCard.locator('.fm-card-sleep')).toContainText('early wakes muted');
            await expect(adaCard.locator('.fm-state-dot')).toHaveClass(/fm-state-sleeping/);
            await expect(adaCard.locator('.fm-state-dot')).not.toHaveClass(/fm-state-ok|fm-live/);
            await expect(adaCard.locator('.fm-card-state')).toHaveText('sleeping');
            await expect(page.locator('.fm-health-swatch.fm-state-sleeping')).toBeVisible();
            await expect(page.locator('.fm-health-swatch.fm-state-sleeping .fm-sw-count')).toHaveText('1');
            await expect(page.locator('.fm-health-swatch.fm-state-ok .fm-sw-count')).toHaveText('0');
            await expect(page.locator('.fm-agent-detail .fm-detail-header .fm-state-dot')).toHaveClass(/fm-state-sleeping/);
            const detailSleepingPills = page.locator('.fm-detail-ledger .fm-freshness.is-sleeping');
            await expect(detailSleepingPills).toHaveCount(2);
            await expect(detailSleepingPills.nth(0)).toHaveText('sleeping');
            await expect(detailSleepingPills.nth(1)).toContainText('muted');
            await expect(sleepPanel.getByRole('button', {name: 'Wake now'})).toBeVisible();
            await page.screenshot({path: testInfo.outputPath('after-sleep-active-dark.png')});

            // Wake Ada early
            await sleepPanel.getByRole('button', {name: 'Wake now'}).click();
            await expect.poll(() => writes().length).toBe(2);
            expect(writes()[1].params).toEqual({
                action        : 'wake',
                targetIdentity: '@neo-opus-ada'
            });

            await expect(adaCard.locator('.fm-card-sleep')).toBeHidden();
            await expect(adaCard.locator('.fm-state-dot')).toHaveClass(/fm-state-ok/);
            await expect(adaCard.locator('.fm-card-state')).toHaveText('working');
            await expect(page.locator('.fm-health-swatch.fm-state-sleeping')).toHaveCount(0);
            await expect(page.locator('.fm-health-swatch.fm-state-ok .fm-sw-count')).toHaveText('1');
            await expect(sleepPanel.getByRole('button', {name: 'Sleep until…'})).toBeVisible()
        } finally {
            await fleet.close()
        }
    });

    test('degrades write controls cleanly on older Brains while preserving read-only sleeping status', async ({page, neuralLink}) => {
        const fleet = await startSleepFleetBridge({supportSleepWrite: false});

        try {
            await page.goto('/apps/agentos/index.html');
            await expect(page.locator('.agent-nightshift-button')).toBeVisible({timeout: 60000});

            const app = await neuralLink.connectToApp('AgentOS');

            await wireAuthenticatedFleetBridge({app, fleetUrl: fleet.endpoint, bearerToken: fleet.bearerToken});
            await reloadRoster(app);

            const graceCard = page.locator('.fm-agent-card', {hasText: 'Grace'});

            await expect(graceCard.locator('.fm-card-sleep')).toContainText('Sleeping until operator');
            await graceCard.click();

            const sleepPanel = page.locator('.fm-seat-sleep');

            await expect(sleepPanel.getByRole('button', {name: 'Wake now'})).toBeVisible();
            await sleepPanel.getByRole('button', {name: 'Wake now'}).click();

            await expect(sleepPanel.locator('.fm-seat-sleep-feedback')).toContainText('does not offer sleep controls yet');
            await expect(sleepPanel.getByRole('button', {name: 'Wake now'})).toBeHidden();
            await expect(sleepPanel.locator('.fm-seat-sleep-status')).toContainText('Sleeping until operator')
        } finally {
            await fleet.close()
        }
    })
});
