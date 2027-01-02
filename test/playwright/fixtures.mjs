export {
    expect,
    loadAgentOsModule,
    loadNeuralLinkModules,
    test
} from '../../node_modules/neo.mjs/test/playwright/fixtures.mjs';

import {readdirSync}                                                         from 'node:fs';
import path                                                                  from 'node:path';
import {sanitizeSvg}                                                         from '../../node_modules/neo-agent-brain/ai/services/fleet/acp/svgSanitizer.mjs';
import {
    createSampleAcpGalleryCatalog,
    createSampleAcpIconResponse,
    sampleAcpInspectDetails
} from './fixture/acpGallerySample.mjs';
import {sampleActivity, sampleDefinitions, sampleExternalPeers, sampleRoster} from './fixture/fleetSample.mjs';

/**
 * @summary What an arm that closes a window on purpose names with `workerErrors.expect`: the components
 * leaving with that window still address it (addon teardown, a grid's size pass), and the engine reports each
 * send as an App Worker error — its typed dead-port sentence, or the main thread finding no worker under the
 * window's uuid. Only windows are uuid-named: a missing `data` or `vdom` worker still fails the arm, as does
 * every other error. Delete with its callers once the engine's unhandled-rejection boundary disposes of a
 * departed window's sends itself.
 * @type {RegExp}
 */
export const departedWindowSends = /^App Worker: Error: (?:worker\.Base#promiseMessage: no live port for destination "[0-9a-f-]{36}" \([^)]*\) — a window closed\?|Target worker '[0-9a-f-]{36}' does not exist\.)/;

/**
 * The landing's path as `Neo.worker.App.loadModule` imports it: relative to the App worker's own module
 * under `node_modules/neo.mjs/src/worker/`, four levels above the checkout.
 * @type {String}
 */
const FLEET_LANDING = '../../../../test/playwright/fixture/FleetLanding.mjs';

let fleetLandingTick = 0;

/**
 * @summary Loads the landing into the App worker under a fresh URL: its instance survives, the load finds it.
 * @param {Object} page The Playwright page.
 * @returns {Promise<void>}
 */
async function loadLanding(page) {
    const loaded = await page.evaluate(path => Neo.worker.App.loadModule({path}), `${FLEET_LANDING}?t=${++fleetLandingTick}`);

    if (!loaded?.success) {
        throw new Error(`the fleet landing did not load: ${JSON.stringify(loaded)}`)
    }
}

/**
 * @summary The mounted Viewport provider's `setupRun` leaves (`{dataRoot, decisions, manualActions, planeId, preset, runId}`),
 * read inside the App worker through the landing.
 * @param {Object} page The Playwright page.
 * @returns {Promise<Object|null>}
 */
export async function readSetupRun(page) {
    await loadLanding(page);

    return page.evaluate(() => Neo.worker.App.getConfigs({id: 'fm-fleet-landing', keys: 'setupRun'}))
}

/**
 * @summary Sets the landing's configs inside the App worker, then `Neo.worker.App.setConfigs` carries the payload.
 * @param {Object} page The Playwright page.
 * @param {Object} configs `{roster: {rows}}`, `{activity: {events}}`, `{tasks: {snapshot}}`, `{mailbox: {events}}`,
 *     `{definitions: {rows}}` and/or `{brainHealth: {response}}`.
 * @returns {Promise<void>}
 */
async function landFleet(page, configs) {
    await loadLanding(page);

    const landed = await page.evaluate(data => Neo.worker.App.setConfigs(data), {id: 'fm-fleet-landing', ...configs});

    if (!landed?.success) {
        throw new Error(`landFleet: the landing refused: ${landed?.error?.message ?? JSON.stringify(landed)}`)
    }
}

/**
 * @summary Serves a mailbox the mounted cockpit reads through its bridge: every `fleetActivity` read answers
 * the events' page at its offset, and an observer read its scope's population in `observers`, with the message
 * reads to open them. The spec reads the reads with `readMailboxReads` on `fm-fleet-landing`, or with
 * {@link readFleetMailboxReads} from the page.
 * @param {Object} page The Playwright page.
 * @param {Object[]} events The stream's snapshot shape, newest first.
 * @param {Object|null} [observers=null] Observer scope → population, newest first.
 * @returns {Promise<void>}
 */
export async function serveFleetMailbox(page, events, observers = null) {
    await landFleet(page, {mailbox: {events, observers}})
}

/**
 * @summary The params of every read the served mailbox answered, read inside the App worker through the landing.
 * @param {Object} page The Playwright page.
 * @returns {Promise<{activity: Array<Object|null>, messages: Object[]}>}
 */
export async function readFleetMailboxReads(page) {
    const [activity, messages] = await page.evaluate(() => Neo.worker.App.getConfigs({id: 'fm-fleet-landing', keys: ['mailboxReads', 'messageReads']}));

    return {activity, messages}
}

/**
 * @summary Lands one answer of the shell's Brain-health wire in the mounted cockpit, through the liveness
 * owner's `applyBrainHealth`: a typed boot refusal reads `{state: 'degraded', cause: {source, detail}}`.
 * @param {Object} page The Playwright page.
 * @param {Object} response The lifecycle owner's `{state, cause}` payload.
 * @returns {Promise<void>}
 */
export async function landBrainHealth(page, response) {
    await landFleet(page, {brainHealth: {response}})
}

/**
 * @summary Lands activity events in the mounted cockpit as a wired feed's answer.
 * @param {Object} page The Playwright page.
 * @param {Object[]} events The stream's snapshot shape.
 * @returns {Promise<void>}
 */
export async function landFleetActivity(page, events) {
    await landFleet(page, {activity: {events}})
}

/**
 * @summary Lands a roster in the mounted cockpit as the fleet's answer, through the liveness owner's
 * own admission: the first landing replaces, a later one reconciles, the surface reads `live`.
 * @param {Object} page The Playwright page.
 * @param {Object[]} rows The roster store's record shape.
 * @returns {Promise<void>}
 */
export async function landFleetRoster(page, rows, harnessGenerations) {
    await landFleet(page, {roster: {harnessGenerations, rows}})
}

/**
 * @summary Degrades the live roster surface in the mounted cockpit through the same-profile
 * `LivenessController#degradeWiredSurface('grid', ...)` failure path so stale retention can be tested.
 * @param {Object} page The Playwright page.
 * @param {String} [message='roster refresh failed']
 * @returns {Promise<void>}
 */
export async function degradeFleetRoster(page, message = 'roster refresh failed') {
    await landFleet(page, {rosterError: {message}})
}

/**
 * @summary Lands agent definitions as the registry's answer: they replace the Viewport provider's
 * `agentDefinitions` Store, the Accounts view's source.
 * @param {Object} page The Playwright page.
 * @param {Object[]} [rows=sampleDefinitions] Public definitions (`test/playwright/fixture/fleetSample.mjs`).
 * @returns {Promise<void>}
 */
export async function landAgentDefinitions(page, rows=sampleDefinitions) {
    await landFleet(page, {definitions: {rows}})
}

/**
 * @summary Land a test-owned tasks envelope, or `null` for the unobserved cold state, through
 * the cockpit owner's App-worker admission path.
 * @param {Object} page The Playwright page.
 * @param {Object|null} snapshot One `fleetTasks` envelope or the unobserved state.
 * @returns {Promise<void>}
 */
export async function landFleetTasks(page, snapshot) {
    await landFleet(page, {tasks: {snapshot}})
}

/**
 * @summary Lands one `fleetOpenWork` envelope in the mounted cockpit as the owner's answer: the roster
 * cards' open-work chips and the fleet head's merge queue follow it.
 * @param {Object} page The Playwright page.
 * @param {Object} snapshot The envelope.
 * @returns {Promise<void>}
 */
export async function landFleetOpenWork(page, snapshot) {
    await landFleet(page, {openWork: {snapshot}})
}

/**
 * @summary Lands one `fleetRecentTurns` envelope in the mounted cockpit as the owner's answer for the shown
 * seat: the Agent Detail's Thought stream follows it when the envelope's `target` is the seat it shows.
 * @param {Object} page The Playwright page.
 * @param {Object} snapshot The envelope.
 * @returns {Promise<void>}
 */
export async function landFleetRecentTurns(page, snapshot) {
    await landFleet(page, {recentTurns: {snapshot}})
}

/**
 * @summary Lands one `/fleet/probe` plane-admission answer in the mounted cockpit through `applyPlaneAdmission`.
 * @param {Object} page The Playwright page.
 * @param {Object|null} snapshot The `/fleet/probe` envelope or normalized plane-admission state.
 * @returns {Promise<void>}
 */
export async function landPlaneAdmission(page, snapshot) {
    await landFleet(page, {planeAdmission: {snapshot}})
}

/**
 * @summary Lands external peers through the cockpit's own read (`FleetLanding#landExternalPeers`), by default the
 * tests' one sample peer; resolves once a peer card renders.
 * @param {Object} page The Playwright page.
 * @param {Object} [sample=sampleExternalPeers] `{peers, exchanges}`.
 * @returns {Promise<void>}
 */
export async function landFleetExternalPeers(page, sample = sampleExternalPeers) {
    await landFleet(page, {externalPeers: sample});
    await page.locator('.fm-peer-section .fm-peer-card').first().waitFor({state: 'visible', timeout: 30000})
}

/**
 * @summary Lands the 46-agent ACP gallery fixture through the cockpit's App-worker bridge seam
 * (`listAcpRegistryAgents`, `inspectAcpRegistryAgent`, `getAcpRegistryIcon`) with zero foreign
 * network calls. Supports offline/cached mode, delayed catalog resolution, and per-agent SVG icon
 * overrides sanitized through Brain's real `svgSanitizer.mjs`.
 * @param {Object}   page The Playwright page.
 * @param {Object}   [options={}]
 * @param {Object[]} [options.agents]              Optional custom agent array
 * @param {Boolean}  [options.delayCatalog=false]  Hold `listAcpRegistryAgents` until `releaseDelayedAcpGallery`
 * @param {String}   [options.fetchedAt]           Optional cached ISO date
 * @param {Object}   [options.iconOverrides]       Optional map of agentId -> raw SVG string (or null)
 * @param {String|null} [options.lastError]        Explicit lastError override
 * @param {Boolean}  [options.offline=false]       Serve the catalog as offline/cached
 * @param {String}   [options.source]              Explicit catalog source override
 * @param {Boolean}  [options.stale]               Explicit stale flag override
 * @returns {Promise<void>}
 */
export async function landAcpGallery(page, {
    agents,
    delayCatalog  = false,
    fetchedAt,
    iconOverrides = {},
    lastError,
    offline       = false,
    source,
    stale
} = {}) {
    const
        catalog = createSampleAcpGalleryCatalog({
            ...(agents    !== undefined ? {agents}    : {}),
            ...(fetchedAt !== undefined ? {fetchedAt} : {}),
            ...(lastError !== undefined ? {lastError} : {}),
            ...(source    !== undefined ? {source}    : {}),
            ...(stale     !== undefined ? {stale}     : {}),
            offline
        }),
        icons   = Object.fromEntries(
            catalog.agents.map(agent => [agent.id, createSampleAcpIconResponse(agent.id, iconOverrides, {sanitizeSvg})])
        );

    await landFleet(page, {
        acpGallery: {
            catalog,
            delayCatalog,
            icons,
            inspectDetails: sampleAcpInspectDetails
        }
    })
}

/**
 * @summary Releases a delayed `listAcpRegistryAgents` call armed via `landAcpGallery(..., {delayCatalog: true})`.
 * @param {Object} page The Playwright page.
 * @returns {Promise<void>}
 */
export async function releaseDelayedAcpGallery(page) {
    await landFleet(page, {releaseAcpGallery: true})
}

/**
 * @summary Reads recorded `listAcpRegistryAgents` and `inspectAcpRegistryAgent` calls from the landed bridge.
 * @param {Object} page The Playwright page.
 * @returns {Promise<{catalog: Array<Object|null>, inspect: Array<Object|null>}>}
 */
export async function readAcpGalleryBridgeCalls(page) {
    const [catalog, inspect] = await page.evaluate(() => Neo.worker.App.getConfigs({
        id  : 'fm-fleet-landing',
        keys: ['acpCatalogCalls', 'acpInspectCalls']
    }));

    return {catalog, inspect}
}

/**
 * @summary Installs the stateful Brain window-placement wire fixture via `installFleetBridge`
 * and loads the cockpit roster against it.
 * @param {Object} page   The Playwright page.
 * @param {Object} config Fixture state (`rows`, `displays`, `seatTargets`, `adoptPlan`, `applyPlan`, `unsupported`).
 * @returns {Promise<void>}
 */
export async function landSeatWindowBridge(page, config) {
    await landFleet(page, {seatWindow: config})
}

/**
 * @summary Updates live host display or refusal state on the active `seatWindow` fixture without
 * resetting persisted targets.
 * @param {Object} page  The Playwright page.
 * @param {Object} patch `{displays?, adoptPlan?, applyPlan?, supported?, degraded?, reason?}`
 * @returns {Promise<void>}
 */
export async function updateSeatWindowHost(page, patch) {
    await landFleet(page, {seatWindowHost: patch})
}

/**
 * @summary Reads recorded window-target Fleet wire calls and persisted targets/placements from `FleetLanding`.
 * @param {Object} page The Playwright page.
 * @returns {Promise<{calls: Object[], snapshot: Object|null}>}
 */
export async function readSeatWindowBridgeState(page) {
    const [calls, snapshot] = await page.evaluate(() => Neo.worker.App.getConfigs({
        id  : 'fm-fleet-landing',
        keys: ['seatWindowCalls', 'seatWindowSnapshot']
    }));

    return {calls, snapshot}
}

/**
 * @summary Wires test-owned ACP transcript history and live seat-stream subscriptions onto the
 * mounted cockpit's `AgentOS.fleet.registryBridge`.
 * @param {Object} page The Playwright page.
 * @param {Object} data `{sessionsBySeat, entriesBySession}`.
 * @returns {Promise<void>}
 */
export async function serveSeatConversation(page, data) {
    await landFleet(page, {seatConversation: data})
}

/**
 * @summary Pushes one live seat-stream event frame into the mounted cockpit's `openSeatStream` handler.
 * @param {Object} page  The Playwright page.
 * @param {Object} frame `{seatId, event, data?, id?, force?}`.
 * @returns {Promise<void>}
 */
export async function pushSeatStreamEvent(page, frame) {
    await landFleet(page, {seatStreamFrame: frame})
}

/**
 * @summary Reads recorded transcript, stream, and lifecycle call counters from the mounted
 * `serveSeatConversation` fixture.
 * @param {Object} page The Playwright page.
 * @returns {Promise<{openStreamCalls: Object[], readTranscriptCalls: Object[], startCalls: String[], stopCalls: String[]}>}
 */
export async function readSeatConversationStats(page) {
    const [stats] = await page.evaluate(() => Neo.worker.App.getConfigs({
        id  : 'fm-fleet-landing',
        keys: ['seatConversationStats']
    }));

    return stats
}

/**
 * @summary Lands the tests' sample fleet (`test/playwright/fixture/fleetSample.mjs`): eleven roster
 * cards and six activity events, as live answers. A spec that reads cards or events calls this after
 * the cockpit is visible; it resolves once the first card renders. GitHub avatar requests are
 * served locally for the whole context, including activity images. Missing fixtures abort.
 * @param {Object} page The Playwright page.
 * @param {Object} [options]
 * @param {Boolean} [options.roster=true] Land the roster.
 * @param {Boolean} [options.activity=true] Land the activity events.
 * @param {Boolean|Object} [options.gallery=false] Land the 46-agent ACP gallery fixture (`true` or `landAcpGallery` options).
 * @returns {Promise<void>}
 */
export async function landFleetSample(page, {roster = true, activity = true, gallery = false} = {}) {
    const
        directory = path.join(import.meta.dirname, 'fixture/avatars'),
        avatars   = new Map(readdirSync(directory)
            .filter(file => /\.(png|jpg)$/.test(file))
            .map(file => [`/${path.parse(file).name}.png`, path.join(directory, file)]));

    await page.context().route(/^https:\/\/github\.com\/[^/?]+\.png(?:\?|$)/, route => {
        const file = avatars.get(new URL(route.request().url()).pathname);

        // Playwright infers the MIME type from the local extension, even for JPEGs behind .png URLs.
        return file ? route.fulfill({path: file}) : route.abort()
    });

    await landFleet(page, {
        ...(roster   && {roster  : {rows  : sampleRoster}}),
        ...(activity && {activity: {events: sampleActivity}})
    });

    if (gallery) {
        await landAcpGallery(page, typeof gallery === 'object' ? gallery : {})
    }

    roster && await page.locator('.fm-fleet-cards .fm-agent-card').first().waitFor({state: 'visible', timeout: 30000})
}
