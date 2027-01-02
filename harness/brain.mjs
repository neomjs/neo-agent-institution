// The Arm-B Brain supervision module (the recorded topology of the hosting spike — see the
// falsifier-1 verdict on its ticket): the Electron main supervises system-Node children — the
// orchestrator daemon (which supervises the rest of the Agent OS through its own
// ProcessSupervisorService) and the fleet HTTP transport the Fleet Manager window consumes.
//
// Shell-ADR bindings implemented here:
//   §2.1.1  one lifecycle owner — the harness stops exactly the processes IT started
//   §2.1.3  injectable data-root — every mutable path arrives via env leaves, nothing hardcoded
//   §2.1.4  port discipline — smoke ports are runtime-allocated by this lifecycle owner
//   §2.1.5  teardown on quit — process-GROUP SIGINT, bounded grace, group SIGKILL; settle-or-reject
//
// PLANE-ATTACH / ATTACH / OWN (the dev-machine safety contract): a declared containerized plane
// outranks host-process observation and admits only the missing Fleet transport. Without that
// declaration, a live host orchestrator selects attach; only a truly fresh machine selects full
// ownership. This order matters because the orchestrator daemon performs single-instance TAKEOVER
// and its supervised children reap foreign singleton listeners — starting a host organism while a
// declared plane is merely down would be the most destructive fallback. Full isolation exists for
// the SMOKE profile only, where every mutable path/listener the spawned tree consumes is bound
// under one throwaway root and asserted through the config SSOT itself (resolveBrainPaths) before
// anything spawns.
//
// Teardown is process-GROUP-based: children spawn `detached` into their own group, so
// SIGINT/SIGKILL on `-pid` reaches every descendant — including grandchildren the orchestrator's
// supervisor tracks (Chroma, daemons) AND anything untracked. The orchestrator itself deliberately
// orphans its children on SIGTERM (its supervisor re-adopts them by PID file / singleton port on
// the next canonical restart — see ProcessSupervisorService.reconcileSingletonPort), which is
// exactly why parent-only teardown leaks: the group is the only boundary that owns the whole tree.

import {execFile, execFileSync, spawn}                                                                                              from 'node:child_process';
import {randomUUID}                                                                                                                 from 'node:crypto';
import {once}                                                                                                                       from 'node:events';
import fs                                                                                                                           from 'node:fs';
import net                                                                                                                          from 'node:net';
import os                                                                                                                           from 'node:os';
import path                                                                                                                         from 'node:path';
import {pathToFileURL}                                                                                                              from 'node:url';
import {carriesSecret}                                                                                                              from './mainLog.mjs';
import {PLANE_CREDENTIAL_FD}                                                                                                        from './planeCredentialPipe.mjs';
import {acquireHostRuntimeGeneration, loadRuntimeGenerationReferences, loadRuntimeGenerationVerifier, materializeRuntimeGeneration} from './runtimeGeneration.mjs';
import {isLocalPlane}                                                                                                               from './wakeReceiver.mjs';

export const ORCHESTRATOR_ENTRY          = 'ai/daemons/orchestrator/daemon.mjs';
export const FLEET_SERVER_ENTRY          = 'ai/services/fleet/devFleetServer.mjs';
export const MEMORY_CORE_SERVER_ENTRY    = 'ai/mcp/server/memory-core/mcp-server.mjs';
export const KNOWLEDGE_BASE_SERVER_ENTRY = 'ai/mcp/server/knowledge-base/mcp-server.mjs';
export const DEFAULT_LOCAL_PLANE_PORT    = 8084;
export const BRAIN_SHUTDOWN_GRACE_MS     = 10000;
export const BRAIN_SHUTDOWN_MARGIN_MS    = 2000;
export const RUNTIME_VERIFICATION_FD     = PLANE_CREDENTIAL_FD + 1;
export const RUNTIME_VERIFICATION_FD_ENV = 'NEO_FLEET_RUNTIME_VERIFICATION_FD';
export const FLEET_BEARER_FD             = RUNTIME_VERIFICATION_FD + 1;
export const FLEET_BEARER_FD_ENV         = 'NEO_FLEET_BEARER_FD';

// The daemon logs this exact line when its poll loop is live (Orchestrator.start's last act) —
// the earliest honest "the supervisor supervises" observable. The PID file is NOT it: the daemon
// writes that before config load and before start(), so it only proves the process exists.
const ORCHESTRATOR_READY_MARKER = '[Orchestrator] Started.';

const
    fleetRuntimeContracts  = new Map(),
    hostEdgeProfileModules = new Map(),
    ownModeContracts       = new Map();

/**
 * @summary Resolves the separately installed Agent OS checkout for checkout-mode supervision.
 *
 * The product repository owns the UI and Electron shell; it never becomes a fallback Brain root.
 * Packaged callers pass their assembled organism root explicitly.
 * @param {Object} [env=process.env]
 * @returns {String}
 */
export function resolveAgentOsRuntimeRoot(env = process.env) {
    const runtimeRoot = env.NEO_AGENTOS_RUNTIME_ROOT;

    if (typeof runtimeRoot !== 'string' || !path.isAbsolute(runtimeRoot)) {
        throw new TypeError(
            'Agent OS supervision requires NEO_AGENTOS_RUNTIME_ROOT to name an absolute ' +
            'neo-agent-brain checkout; Institution cwd fallback is forbidden.'
        )
    }

    return path.resolve(runtimeRoot)
}

/**
 * @summary Selects one verified packaged runtime, or an explicitly configured checkout runtime.
 * The caller selects its diagnostic or installed userData before this operation. Packaged
 * selection never returns bundle paths; a failed materialisation propagates without fallback.
 * A checkout with no Brain leg or explicit root loads no Brain contracts.
 * @param {Object} options
 * @param {Boolean} options.brainMode `resolveBrainMode`'s verdict.
 * @param {Object} [options.env=process.env]
 * @param {Boolean} options.packaged `app.isPackaged` at the call site.
 * @param {String|null} [options.packagedOrganismRoot=null]
 * @param {String} [options.bundlePath] Complete packaged execution closure.
 * @param {String} [options.executable] Packaged executable to copy and verify.
 * @param {AbortSignal} [options.signal] Optional lifecycle cancellation while awaiting generation exclusion.
 * @param {String} [options.userData] Already-selected Electron profile root.
 * @param {Function} [options.materialize=materializeRuntimeGeneration] Runtime publisher.
 * @returns {Promise<{runtimeRoot: (String|null), executable: String, generation: (Object|null), launchArgs: String[], verificationProof: (Object|null), release: (Function|undefined)}>}
 */
export async function resolveLauncherRuntime({
    brainMode, env = process.env, packaged, packagedOrganismRoot = null,
    bundlePath, executable, signal, userData, materialize = materializeRuntimeGeneration
}) {
    if (packaged) {
        if (typeof userData !== 'string' || !path.isAbsolute(userData)) {
            throw new TypeError('Packaged runtime selection requires the selected absolute userData root.')
        }
        const verifier   = await loadRuntimeGenerationVerifier({bundlePath, runtimeRoot: packagedOrganismRoot});
        const references = await loadRuntimeGenerationReferences({bundlePath, runtimeRoot: packagedOrganismRoot});
        const lease      = await acquireHostRuntimeGeneration({
            bundlePath, runtimeRoot: packagedOrganismRoot, executable,
            directory: path.join(userData, 'brain', 'runtime'),
            ...(signal ? {signal} : {}),
            verifier, references
        }, {materialize});
        const {generation}      = lease;
        const verificationProof = typeof verifier.formatRuntimeVerificationProof === 'function'
            ? verifier.formatRuntimeVerificationProof(generation)
            : null;
        return {runtimeRoot: generation.runtimeRoot, executable: generation.executable, generation,
            launchArgs: verifier.runtimeGenerationArguments(generation), verificationProof, release: lease.release}
    }

    return {
        runtimeRoot      : brainMode || env.NEO_AGENTOS_RUNTIME_ROOT !== undefined ? resolveAgentOsRuntimeRoot(env) : null,
        executable       : env.NEO_HARNESS_NODE_BIN || 'node',
        generation       : null,
        launchArgs       : [],
        verificationProof: null
    }
}

/**
 * @summary Loads the product's installed public Fleet entry and the selected runtime's private
 * launcher primitives. Each root is explicit; packaged private contracts come from the verified generation.
 * The public entry never supplies credential classification or identity/probe authority.
 * @param {Object} options
 * @param {String} options.productRoot Absolute Institution checkout or packaged organism root.
 * @param {String} options.runtimeRoot Absolute Brain checkout or packaged organism root.
 * @returns {Promise<Object>} Cached by both root authorities.
 */
export function loadFleetRuntimeContracts({productRoot, runtimeRoot} = {}) {
    for (const [name, root] of Object.entries({productRoot, runtimeRoot})) {
        if (typeof root !== 'string' || !path.isAbsolute(root)) {
            throw new TypeError(`Fleet contracts require an explicit absolute ${name}; no cwd or other-root fallback.`)
        }
    }

    const
        absoluteProductRoot = path.resolve(productRoot),
        absoluteRuntimeRoot = path.resolve(runtimeRoot),
        cacheKey            = JSON.stringify([absoluteProductRoot, absoluteRuntimeRoot]);

    let contract = fleetRuntimeContracts.get(cacheKey);

    if (!contract) {
        contract = Promise.all([
            import(pathToFileURL(path.join(absoluteRuntimeRoot, 'ai/graph/normalizeAgentIdentityNodeId.mjs')).href),
            import(pathToFileURL(path.join(absoluteRuntimeRoot, 'ai/services/fleet/fleetLaunchContract.mjs')).href),
            import(pathToFileURL(path.join(absoluteProductRoot, 'node_modules/neo-agent-brain/src/fleet/contract/index.mjs')).href)
        ]).then(([identityContract, fleetContract, wireContract]) => ({
            FLEET_CREDENTIAL_METHODS    : fleetContract.FLEET_CREDENTIAL_METHODS,
            FLEET_WIRE_METHODS          : wireContract.FLEET_WIRE_METHODS,
            FLEET_WIRE_RESPONSE_STATES  : wireContract.FLEET_WIRE_RESPONSE_STATES,
            createFleetWireOffer        : wireContract.createFleetWireOffer,
            createFleetWireRequest      : wireContract.createFleetWireRequest,
            createFleetWireResponse     : wireContract.createFleetWireResponse,
            inspectFleetWireResponse    : wireContract.inspectFleetWireResponse,
            normalizeAgentIdentityNodeId: identityContract.normalizeAgentIdentityNodeId,
            probeExistingFleetServer    : fleetContract.probeExistingFleetServer,
            resolveFleetBearer          : fleetContract.resolveFleetBearer
        }));

        fleetRuntimeContracts.set(cacheKey, contract)
    }

    return contract
}

/**
 * @summary Loads the Brain's own-mode loopback ingress and seat-token registry primitives from the
 * explicit runtime root so packaged `app.asar` main never resolves `neo-agent-brain` statically.
 * @param {Object} [options]
 * @param {String} options.runtimeRoot Absolute Brain checkout or packaged organism root.
 * @returns {Promise<Object>} Cached by resolved `runtimeRoot`.
 */
export function loadOwnModeContracts({runtimeRoot} = {}) {
    if (typeof runtimeRoot !== 'string' || !path.isAbsolute(runtimeRoot)) {
        throw new TypeError('Own-mode contracts require an explicit absolute runtimeRoot; no cwd fallback.')
    }

    const
        absoluteRuntimeRoot = path.resolve(runtimeRoot),
        contract            = ownModeContracts.get(absoluteRuntimeRoot);

    if (contract) {
        return contract
    }

    const loading = Promise.all([
        import(pathToFileURL(path.join(absoluteRuntimeRoot, 'ai/services/fleet/loopbackPlaneIngress.mjs')).href),
        import(pathToFileURL(path.join(absoluteRuntimeRoot, 'ai/services/fleet/ownModeSeatTokenProvisioner.mjs')).href)
    ]).then(([ingress, provisioner]) => ({
        assertLoopbackPlaneBase       : ingress.assertLoopbackPlaneBase,
        ensureOwnModeSeatTokenRegistry: provisioner.ensureOwnModeSeatTokenRegistry,
        normalizeLoopbackPlaneBase    : ingress.normalizeLoopbackPlaneBase,
        provisionOwnModeSeatToken     : provisioner.provisionOwnModeSeatToken,
        startLoopbackPlaneIngress     : ingress.startLoopbackPlaneIngress
    }));

    ownModeContracts.set(absoluteRuntimeRoot, loading);

    return loading
}

/**
 * @summary Resolves the host-edge LM Studio model-lane decision record env fragment for a spawned
 * Fleet child from the selected Brain runtime's `src/composition/orchestrator/hostEdgeProfile.mjs`
 * and `ai/daemons/orchestrator/authorityLease.mjs` without restating directory, lease, or record
 * filenames in Institution. Returns `{}` when an explicit `NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH`
 * is already in `env`, when `planeBase` points to a non-local plane, when no fresh `host-edge`
 * authority lease is held on this machine, or when an older Brain runtime omits the required exports.
 * @param {Object} [options={}]
 * @param {Object} [options.env=process.env] Environment consulted for an explicit override.
 * @param {Object} [options.fsModule=fs] Filesystem seam forwarded to `inspectAuthorityLease`.
 * @param {String} [options.homeDir] Optional home directory forwarded to `resolveHostEdgeStateDir`.
 * @param {Number} [options.now] Optional epoch ms clock forwarded to `inspectAuthorityLease`.
 * @param {String|null} [options.planeBase=null] Configured plane URL; non-local URLs return `{}`.
 * @param {String} [options.platform] Optional platform forwarded to `resolveHostEdgeStateDir`.
 * @param {String} options.runtimeRoot Absolute Brain checkout or packaged organism root.
 * @returns {Promise<Object<String, String>>} `{NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH}` or `{}`.
 */
export async function resolveHostEdgeLmsLaneRecordEnv({
    env = process.env,
    fsModule = fs,
    homeDir,
    now,
    planeBase = null,
    platform,
    runtimeRoot
} = {}) {
    if (typeof runtimeRoot !== 'string' || !path.isAbsolute(runtimeRoot)) {
        throw new TypeError('Host-edge profile resolution requires an explicit absolute runtimeRoot; no cwd fallback.')
    }

    if (env && Object.hasOwn(env, 'NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH')) {
        return {}
    }

    const configuredPlaneBase = typeof planeBase === 'string' ? planeBase.trim() : '';

    if (configuredPlaneBase && !isLocalPlane(configuredPlaneBase)) {
        return {}
    }

    const absoluteRuntimeRoot = path.resolve(runtimeRoot);

    let loading = hostEdgeProfileModules.get(absoluteRuntimeRoot);

    if (!loading) {
        loading = Promise.all([
            import(pathToFileURL(path.join(absoluteRuntimeRoot, 'src/composition/orchestrator/hostEdgeProfile.mjs')).href).catch(() => null),
            import(pathToFileURL(path.join(absoluteRuntimeRoot, 'ai/daemons/orchestrator/authorityLease.mjs')).href).catch(() => null)
        ]).then(([profile, lease]) => ({lease, profile}));
        hostEdgeProfileModules.set(absoluteRuntimeRoot, loading)
    }

    const {lease, profile} = await loading;

    if (typeof profile?.resolveHostEdgeStateDir !== 'function' ||
        typeof profile?.buildHostEdgeEnv !== 'function' ||
        typeof lease?.inspectAuthorityLease !== 'function') {
        return {}
    }

    const
        dirOptions = {
            ...(homeDir  !== undefined ? {homeDir}  : {}),
            ...(platform !== undefined ? {platform} : {})
        },
        stateDir   = profile.resolveHostEdgeStateDir(dirOptions),
        hostEdge   = lease.inspectAuthorityLease({
            dir    : stateDir,
            fs     : fsModule,
            profile: 'host-edge',
            ...(now !== undefined ? {now} : {})
        });

    if (hostEdge?.fresh !== true) {
        return {}
    }

    const recordPath = profile.buildHostEdgeEnv({stateDir})?.NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH;

    return typeof recordPath === 'string' && recordPath.trim()
        ? {NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: recordPath}
        : {}
}

/**
 * @summary The runtime Brain children run on, with the env that makes it answer as Node. A packaged shell sets
 * `NEO_HARNESS_NODE_BIN` to its own Electron runtime, which without `ELECTRON_RUN_AS_NODE` starts the whole app,
 * the shell's run modes inherited. The flag rides with the runtime and goes after every caller's env, so no caller
 * can start the app by leaving it out.
 * @returns {{bin: String, env: Object}}
 */
function nodeRuntime() {
    const bin = process.env.NEO_HARNESS_NODE_BIN;

    return bin ? {bin, env: {ELECTRON_RUN_AS_NODE: '1'}} : {bin: 'node', env: {}}
}

/**
 * @summary The Brain-boot default per launch context. A PACKAGED app is the product — a Finder
 * double-click supplies no environment, so the Brain boots by default with `NEO_HARNESS_BRAIN=0`
 * as the explicit opt-out. A CHECKOUT run stays opt-in (`=1`): dev machines carry a canonical
 * Brain, and the harness UI alone must never surprise-spawn a supervised organism beside it.
 * @param {Object} options
 * @param {Boolean} options.packaged `app.isPackaged` at the call site.
 * @param {Object} options.env The process env (injectable for tests).
 * @returns {Boolean}
 */
export function resolveBrainMode({packaged, env}) {
    return packaged ? env.NEO_HARNESS_BRAIN !== '0' : env.NEO_HARNESS_BRAIN === '1'
}

/**
 * @summary Resolves the product Brain launch plan from declared topology plus observed local
 * processes. A configured plane is authority even when its ingress is currently unreachable:
 * selecting full host ownership at that moment would create the competing organism this guard is
 * meant to prevent. Readiness remains the Fleet transport's authenticated responsibility.
 * @param {Object} options
 * @param {String} options.planeBase Resolved `AiConfig.fleet.planeBase` declaration.
 * @param {Boolean} options.orchestratorAlive Observed host-orchestrator liveness.
 * @param {Boolean} options.fleetServing Observed canonical Fleet transport availability.
 * @returns {{mode: 'plane-attach'|'attach'|'own', planeBase: String|null, startFleet: Boolean, startOrchestrator: Boolean}}
 */
export function resolveProductBrainPlan({planeBase, orchestratorAlive, fleetServing}) {
    const configuredPlaneBase = typeof planeBase === 'string' ? planeBase.trim() : '';
    const mode                = configuredPlaneBase
        ? 'plane-attach'
        : orchestratorAlive ? 'attach' : 'own';

    return {
        mode,
        planeBase        : configuredPlaneBase || null,
        startFleet       : fleetServing !== true,
        startOrchestrator: mode === 'own'
    }
}

/**
 * @summary The packaged boot's refusal to own an organism beside a running plane: a held Chroma port
 * means another organism already owns this machine's stores, and its supervisor would reap ours. The
 * refusal is typed, so the lifecycle names the cause and the cockpit can offer the way in (attaching
 * this shell to that plane) instead of a generic "not ready".
 * @param {Number|String} port The held Chroma port.
 * @returns {Error} `code: 'organism-beside-plane'`, with `detail` as the one-line reason.
 */
export function besidePlaneRefusal(port) {
    const
        detail = `Chroma holds localhost:${port}`,
        error  = new Error(`a plane already runs on this machine (${detail}): the packaged harness cannot own an organism beside it`);

    error.code   = 'organism-beside-plane';
    error.detail = detail;

    return error
}

/**
 * @summary Refusal when the own-mode loopback ingress port is already held: the harness never
 * silently hops to an ephemeral port because detached seats rely on the canonical base URL.
 * @param {Number|String} port The occupied local-plane ingress port.
 * @returns {Error} `code: 'local-plane-port-held'`, with `detail` naming `localhost:<port>`.
 */
export function localPlanePortHeldRefusal(port, host = '127.0.0.1') {
    const
        displayHost = host === '::1' ? '[::1]' : host,
        detail      = `${displayHost}:${port}`,
        error       = new Error(
            `local plane ingress port ${detail} is already in use — free the port or set ` +
            'NEO_LOCAL_PLANE_PORT / NEO_FLEET_LOCAL_PLANE_BASE'
        );

    error.code   = 'local-plane-port-held';
    error.detail = detail;

    return error
}

/**
 * The longest fleet-child line a plane refusal quotes; the log keeps the whole line.
 * @type {Number}
 */
export const PLANE_REFUSAL_DETAIL_MAX = 240;

/**
 * @summary A plane-attach boot the plane refused. The fleet child exits before it is ready when the plane
 * will not admit it — an identity mismatch, an unreachable plane, no viewer identity — and its last line
 * says which. The line is quoted, never parsed; one that carries a known secret is dropped, not shown.
 * @param {String|null} lastLine The fleet child's last output line.
 * @param {String[]} [secrets=[]] Values that must never reach the cockpit.
 * @returns {Error} `code: 'plane-refused'`, with `detail` as the quoted line or `null`.
 */
export function planeRefusal(lastLine, secrets = []) {
    const
        line   = typeof lastLine === 'string' ? lastLine.trim() : '',
        secret = carriesSecret(line, secrets),
        detail = line && !secret ? line.slice(0, PLANE_REFUSAL_DETAIL_MAX) : null,
        error  = new Error(`the plane refused this shell's fleet child${detail ? `: ${detail}` : ''}`);

    error.code   = 'plane-refused';
    error.detail = detail;

    return error
}

/**
 * The refusal cause each connect-card verdict of `probePlaneCredential` names. A verdict missing here
 * cannot be told apart from a refusal, so it stays `plane-refused`.
 * @type {Object}
 */
const PLANE_PROBE_CAUSES = Object.freeze({
    'not-a-plane': 'plane-not-a-plane',
    rejected     : 'plane-credential-refused',
    unreachable  : 'plane-unreachable'
});

/**
 * @summary The refusal cause a plane probe's answer names: the card's verdict when it has one, and a PAT
 * the plane now admits as another account than the stored one.
 * @param {Object|null} answer `{verdict, identity}` from `probePlaneCredential`, or `null` when it threw.
 * @param {String|null} storedIdentity The identity the stored plane record was saved with.
 * @returns {String} A boot refusal code; `plane-refused` when the answer tells the case apart from none.
 */
export function planeProbeCause(answer, storedIdentity) {
    if (PLANE_PROBE_CAUSES[answer?.verdict]) {
        return PLANE_PROBE_CAUSES[answer.verdict]
    }

    return answer?.verdict === 'accepted' && answer.identity && storedIdentity && answer.identity !== storedIdentity
        ? 'plane-identity-changed'
        : 'plane-refused'
}

/**
 * @summary The cause a plane probe's answer names while the shell runs, or `null` when the answer says
 * nothing about the Agent OS. A refused PAT, another account, and a plane that does not answer all name
 * their cause; a plane that answers as no plane, or names no identity, stays `null`.
 * @param {Object|null} answer `{verdict, identity}` from `probePlaneCredential`, or `null` when it threw.
 * @param {String|null} storedIdentity The identity the stored plane record was saved with.
 * @returns {String|null} `plane-credential-refused`, `plane-identity-changed`, `plane-unreachable`, or `null`.
 */
export function runtimePlaneCause(answer, storedIdentity) {
    const cause = planeProbeCause(answer, storedIdentity);

    return cause === 'plane-credential-refused' || cause === 'plane-identity-changed' || cause === 'plane-unreachable'
        ? cause
        : null
}

/**
 * How long a failed boot waits for the plane probe as a whole. The probe bounds each request at 8 s, so a
 * plane that never answers its first request still reads as unreachable; one that answers too slowly
 * across its hops stays `plane-refused`.
 * @type {Number}
 */
export const PLANE_PROBE_DEADLINE_MS = 10_000;

/**
 * @summary Types a refused plane-attach boot by asking the plane once, with the probe the connect card
 * uses, so the cockpit names what the card would. A typed refusal carries the plane's address as its
 * detail; the fleet child's line stays in the error's message, which only the main log prints.
 * @param {Error} refusal A `plane-refused` error from {@link planeRefusal}.
 * @param {Object} options
 * @param {Object|null} options.planeConfig The stored record that supplied this launch, or `null` when the
 *     launch took its plane or its credential from elsewhere (`launchedPlaneRecord`).
 * @param {Function} options.probe `probePlaneCredential`.
 * @param {Number} [options.deadlineMs=PLANE_PROBE_DEADLINE_MS] The probe's overall bound. A probe still
 *     running past it ends on its own per-request timeouts.
 * @returns {Promise<Error>} The same error, retyped when the probe tells the case apart.
 */
export async function typePlaneRefusal(refusal, {planeConfig, probe, deadlineMs = PLANE_PROBE_DEADLINE_MS}) {
    const {bearer, identity, planeBase} = planeConfig ?? {};

    if (!bearer || !planeBase) {
        return refusal
    }

    let timer;

    const answer = await Promise.race([
        Promise.resolve().then(() => probe({bearer, planeBase})).catch(() => null),
        new Promise(resolve => {timer = setTimeout(resolve, deadlineMs, null)})
    ]);

    clearTimeout(timer);

    const code = planeProbeCause(answer, identity);

    if (code !== 'plane-refused') {
        refusal.code   = code;
        refusal.detail = planeBase
    }

    return refusal
}

/**
 * @summary Awaits a fleet child's readiness, and names the refusal when a plane-attach child exits before
 * it. The refusal line lands on the child's output streams, which can still be in flight at `exit`, so it
 * is quoted once `close` says they drained (or after `drainMs`). Any other failure — a boot that is not
 * plane-attach, a child still alive when readiness timed out — keeps its own error.
 * @param {Object} options
 * @param {Function} options.awaitReady `() => Promise`, the readiness wait.
 * @param {import('node:child_process').ChildProcess} options.child
 * @param {Function} options.lastLine `() => String|null`, the child's last output line so far.
 * @param {String} options.mode The boot plan's mode.
 * @param {String[]} [options.secrets=[]] Forwarded to {@link planeRefusal}.
 * @param {Function} [options.typeRefusal] `refusal => Promise<Error>`, run once on a refusal, e.g.
 *     {@link typePlaneRefusal}.
 * @param {Number} [options.drainMs=1000]
 * @returns {Promise<void>}
 */
export async function fleetReadyOrPlaneRefusal({awaitReady, child, lastLine, mode, secrets = [], typeRefusal = refusal => refusal, drainMs = 1000}) {
    try {
        await awaitReady()
    } catch (error) {
        if (mode !== 'plane-attach' || (child.exitCode === null && !child.signalCode)) {
            throw error
        }

        let timer;

        await Promise.race([
            once(child, 'close').catch(() => {}),
            new Promise(resolve => {timer = setTimeout(resolve, drainMs)})
        ]);
        clearTimeout(timer);

        throw await typeRefusal(planeRefusal(lastLine(), secrets))
    }
}

/**
 * Delay after each settled plane re-probe before the next (`plane-starting`).
 * @type {Number}
 */
export const PLANE_STARTING_RETRY_MS = 5_000;

/**
 * @summary Starts the shell's transport-boot fact with a monotonic wall-clock `since` timestamp so
 * any later slow-Fleet or starting-plane banner can report whole elapsed seconds.
 * @param {Object} [options]
 * @param {Function} [options.now=Date.now]
 * @param {String|null} [options.reason=null]
 * @param {Number} [options.since=now()]
 * @returns {{phase: 'starting', reason?: String, since: Number}}
 */
export function startTransportFact({now = Date.now, reason = null, since = now()} = {}) {
    return {phase: 'starting', ...(reason ? {reason} : {}), since}
}

/**
 * @summary Marks an in-flight transport fact with its named slow/starting reason (`fleet-starting`
 * or `plane-starting`), preserving the original boot `since` timestamp and stamping `elapsedMs`.
 * @param {Object|null} fact
 * @param {String} reason
 * @param {Object} [options]
 * @param {Function} [options.now=Date.now]
 * @returns {{elapsedMs: Number, phase: 'starting', reason: String, since: Number}}
 */
export function markTransportStarting(fact, reason, {now = Date.now} = {}) {
    const
        current = now(),
        since   = Number.isFinite(fact?.since) ? fact.since : current;

    return {
        elapsedMs: Math.max(0, current - since),
        phase    : 'starting',
        reason,
        since
    }
}

/**
 * @summary Returns the wire-ready transport fact for `brain-health`, refreshing `elapsedMs` from
 * `since` whenever `phase === 'starting'` so the cockpit banner ticks without mutating settled facts.
 * @param {Object|null} fact
 * @param {Object} [options]
 * @param {Function} [options.now=Date.now]
 * @returns {Object|null}
 */
export function readTransportFact(fact, {now = Date.now} = {}) {
    if (!fact || fact.phase !== 'starting') {
        return fact ?? null
    }

    const
        current = now(),
        since   = Number.isFinite(fact.since) ? fact.since : current;

    return {
        ...fact,
        elapsedMs: Math.max(0, current - since),
        since
    }
}

function abortableWait(ms, signal) {
    return new Promise(resolve => {
        if (signal?.aborted) {
            resolve();
            return
        }

        const
            onAbort = () => {
                clearTimeout(timer);
                resolve()
            },
            timer = setTimeout(() => {
                signal?.removeEventListener('abort', onAbort);
                resolve()
            }, ms);

        signal?.addEventListener('abort', onAbort, {once: true})
    })
}

/**
 * @summary Boots the Fleet child and, when a stored plane-attach launch fails with `plane-unreachable`
 * (e.g. Docker still coming up at login), enters the `plane-starting` state, re-probes on a cadence
 * (`retryMs`, one in flight at a time), and spawns the Fleet child again when the plane answers. A
 * stored plane stays authority while it is silent, so the wait has no deadline: it ends when the plane
 * answers (accepted attaches; a refused credential, a changed identity or an answer that is not a plane
 * ends it with that typed refusal) or on `signal`. A child the plane refuses as unreachable after an
 * accepted probe keeps the wait going, since a plane coming up at login can restart its containers in
 * between. Whole-Brain health observation (`watch`) attaches only after the child is ready so a
 * pre-ready plane-attach exit does not poison `settleBrainBoot(true)` as `owned-child-termination`.
 * @param {Object} options
 * @param {Object[]|null} [options.children=null] The owner's drain list (`brainState.children`).
 * @param {String} options.mode The boot plan's mode (`'plane-attach'|'attach'|'own'`).
 * @param {Function} [options.now=Date.now] Clock seam for tests.
 * @param {Function} [options.onPlaneStarting] Called when entering `plane-starting`.
 * @param {Function} [options.onPlaneSilent] Called after each re-probe nobody answered. The wait doesn't wait for it.
 * @param {Object|null} [options.planeConfig=null] The stored plane record (`launchedPlaneRecord`).
 * @param {Function|null} [options.probe=null] `probePlaneCredential`.
 * @param {Number} [options.retryMs=PLANE_STARTING_RETRY_MS] Delay after each settled probe before the next.
 * @param {AbortSignal|null} [options.signal=null] Abort signal for teardown.
 * @param {Function} [options.sleep=abortableWait] `(ms, signal) => Promise<void>` seam for tests.
 * @param {Function} options.spawnAttempt `() => ({awaitReady, child, entry?, lastLine?, secrets?, typeRefusal?})`
 * @param {Function|null} [options.watch=null] `appLifecycle.watchBrainChild` attached once ready.
 * @returns {Promise<{child: import('node:child_process').ChildProcess, ok: Boolean}>}
 */
export async function bootFleetWithPlaneRecovery({
    children = null,
    mode,
    now = Date.now,
    onPlaneSilent = () => {},
    onPlaneStarting = () => {},
    planeConfig = null,
    probe = null,
    retryMs = PLANE_STARTING_RETRY_MS,
    signal = null,
    sleep = abortableWait,
    spawnAttempt,
    watch = null
}) {
    const
        startedAt  = now(),
        runAttempt = async () => {
            const
                attempt = await spawnAttempt(),
                {
                    awaitReady,
                    child,
                    entry = {child, label: 'fleet'},
                    lastLine = () => null,
                    secrets = [],
                    typeRefusal = refusal => typePlaneRefusal(refusal, {planeConfig, probe})
                } = attempt;

            children?.push(entry);

            try {
                await fleetReadyOrPlaneRefusal({
                    awaitReady,
                    child,
                    lastLine,
                    mode,
                    secrets,
                    typeRefusal
                });
                entry.unwatch = watch?.(child, entry.label ?? 'fleet') ?? null;
                return {child, ok: true}
            } catch (error) {
                if (children && (child.exitCode !== null || child.signalCode)) {
                    const index = children.indexOf(entry);
                    index !== -1 && children.splice(index, 1)
                }
                throw error
            }
        };

    try {
        return await runAttempt()
    } catch (firstError) {
        const {bearer, identity, planeBase} = planeConfig ?? {};

        if (mode !== 'plane-attach' || firstError?.code !== 'plane-unreachable' || !bearer || !planeBase || typeof probe !== 'function') {
            throw firstError
        }

        onPlaneStarting(markTransportStarting({since: startedAt}, 'plane-starting', {now}));

        while (!signal?.aborted) {
            await sleep(retryMs, signal);

            if (signal?.aborted) {
                break
            }

            const
                answer = await Promise.resolve().then(() => probe({bearer, planeBase})).catch(() => null),
                cause  = planeProbeCause(answer, identity);

            if (signal?.aborted) {
                break
            }

            if (cause === 'plane-unreachable') {
                onPlaneSilent()
            }

            if (answer?.verdict === 'accepted' && cause === 'plane-refused') {
                try {
                    return await runAttempt()
                } catch (error) {
                    if (error?.code !== 'plane-unreachable') {
                        throw error
                    }

                    continue
                }
            }

            if (cause !== 'plane-unreachable' && cause !== 'plane-refused') {
                firstError.code   = cause;
                firstError.detail = planeBase;
                throw firstError
            }
        }

        throw firstError
    }
}

const TYPED_BOOT_REFUSALS = new Set(['organism-beside-plane', 'plane-refused', ...Object.values(PLANE_PROBE_CAUSES), 'plane-identity-changed']);

/**
 * @summary The lifecycle cause a failed boot carries: a typed refusal names itself; anything else
 * returns `null`, which settles as the generic `boot-not-ready`.
 * @param {Error|null} error
 * @returns {{source: String, detail: (String|null)}|null}
 */
export function bootFailureCause(error) {
    return TYPED_BOOT_REFUSALS.has(error?.code) ? {detail: error.detail ?? null, source: error.code} : null
}

/**
 * The boot refusals a Retry answers: the plane's answers that say nothing against the stored PAT. The
 * credential's two need a PAT and `organism-beside-plane` needs another plane, so they keep Connect.
 * `SpineBanner` offers Retry for the same set.
 * @type {Set<String>}
 */
export const RETRYABLE_BOOT_REFUSALS = new Set(['plane-not-a-plane', 'plane-refused', 'plane-unreachable']);

/**
 * The boot refusals a boot run again answers once the plane card stored a PAT the plane admits for the
 * stored identity: the retryable ones, and the credential's own two, which needed exactly that PAT.
 * @type {Set<String>}
 */
export const RENEWED_CREDENTIAL_REFUSALS = new Set([...RETRYABLE_BOOT_REFUSALS, 'plane-credential-refused', 'plane-identity-changed']);

/**
 * @summary Runs a boot again, in this process, after one settled down with a retryable refusal: a new
 * lifecycle episode, then the boot itself, which reads the stored record again. Nothing prompts for a
 * PAT and nothing relaunches; the caller retains the new boot.
 * @param {Object} options
 * @param {Object|null} options.boot The settled boot (`{up, cause}`), or `null` while one runs.
 * @param {Set<String>} [options.causes=RETRYABLE_BOOT_REFUSALS] The refusals a boot may run again after;
 *     {@link RENEWED_CREDENTIAL_REFUSALS} once a new PAT is stored.
 * @param {Object} options.lifecycle The lifecycle owner; its `beginBrainBoot()` opens the new episode.
 * @param {Boolean} options.quitting
 * @param {Function} options.start `() => Promise<Object>`, the boot to run again.
 * @returns {{boot: (Promise<Object>|null), ok: Boolean, reason: (String|null)}} `reason` is `quitting`,
 *     `boot-running`, `boot-up` or `not-retryable` when nothing started.
 */
export function retryBrainBoot({boot, causes = RETRYABLE_BOOT_REFUSALS, lifecycle, quitting, start}) {
    let reason = null;

    if (quitting) {
        reason = 'quitting'
    } else if (!boot) {
        reason = 'boot-running'
    } else if (boot.up === true) {
        reason = 'boot-up'
    } else if (!causes.has(boot.cause?.source) || !lifecycle.beginBrainBoot()) {
        reason = 'not-retryable'
    }

    return reason ? {boot: null, ok: false, reason} : {boot: start(), ok: true, reason: null}
}

/**
 * @summary Allocates a free loopback TCP port via a zero-port listen. The classic race (another
 * process binding between close and child bind) is accepted: the child's own bind failure exits
 * it early, which the readiness contract converts into a deterministic boot rejection.
 * @returns {Promise<Number>}
 */
export function allocatePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();

        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const {port} = server.address();
            server.close(() => resolve(port))
        })
    })
}

/**
 * @summary Resolves true when a loopback TCP port currently accepts a connection. `host` matters:
 * Chroma binds `localhost` (::1 on macOS) while the fleet transport binds `127.0.0.1` — probing
 * the wrong family reads a listening server as dead.
 * @param {Object} options
 * @param {Number|String} options.port
 * @param {String} [options.host='127.0.0.1']
 * @param {Number} [options.timeoutMs=1500]
 * @returns {Promise<Boolean>}
 */
export function probePort({port, host = '127.0.0.1', timeoutMs = 1500}) {
    return new Promise(resolve => {
        const
            socket = net.connect({host, port: Number(port)}),
            finish = result => { socket.destroy(); resolve(result) };

        socket.setTimeout(timeoutMs);
        socket.once('connect', () => finish(true));
        socket.once('timeout', () => finish(false));
        socket.once('error',   () => finish(false))
    })
}

/**
 * @summary Resolves the Brain's mutable-path/port leaves THROUGH the config SSOT itself: a
 * one-shot system-Node child imports `ai/config.mjs` under the given env and prints the resolved
 * leaves. This is the executable isolation matrix — the smoke asserts what the spawned tree will
 * ACTUALLY consume (the config provider owns env resolution as the single source of truth;
 * re-deriving the mapping here would assert our guess, not the truth). A stale instance config
 * fails this probe with the
 * daemon's own `--migrate-config` guidance on stderr, before anything spawns.
 * @param {Object} options
 * @param {String} options.repoRoot
 * @param {Object} [options.env] Env fragment merged over process.env for the resolver child.
 * @param {Function} [options.execFileFn=execFile] Injection seam for tests.
 * @returns {Promise<Object>} Resolved Brain paths, ports, and `fleetPlaneBase` topology declaration.
 */
export function resolveBrainPaths({repoRoot, env = {}, execFileFn = execFile}) {
    const script = [
        // The daemon entrypoints' own bootstrap (ai/daemons/orchestrator/daemon.mjs): the Brain
        // root's .env, then the Engine from the `neo.mjs` package that root's node_modules serves —
        // the checkout's shared-engine link and the staged organism's pinned install alike; a Brain
        // root has no src/Neo.mjs of its own — then the Neo namespace before any setupClass consumer.
        "import 'dotenv/config';",
        "import Neo from 'neo.mjs/src/Neo.mjs';",
        "import * as core from 'neo.mjs/src/core/_export.mjs';",
        "import InstanceManager from 'neo.mjs/src/manager/Instance.mjs';",
        "import AiConfig from './ai/config.mjs';",
        "process.stdout.write(JSON.stringify({",
        "    backupPath         : AiConfig.data.backupPath,",
        "    chromaDataDir      : AiConfig.engines.chroma.dataDir,",
        "    chromaPort         : AiConfig.engines.chroma.port,",
        "    dbPath             : AiConfig.orchestrator.dbPath,",
        "    fleetAgentsRoot    : AiConfig.fleet.agentsRoot,",
        "    fleetDataDir       : AiConfig.fleet.dataDir,",
        "    fleetPlaneBase     : AiConfig.fleet.planeBase,",
        "    orchestratorDataDir: AiConfig.orchestrator.dataDir",
        "}));"
    ].join('\n');

    return runBrainScript({env, execFileFn, label: 'config resolver', repoRoot, script})
}

/**
 * @summary Runs a one-shot module script inside a Brain root, on the runtime its children use, and
 * parses the JSON it prints. The shell imports no Brain config, so every question about the Brain's
 * declarations is asked this way.
 * @param {Object} options
 * @param {String} options.repoRoot The Brain root: the script's cwd and module resolution.
 * @param {String} options.script
 * @param {String} options.label Names the script in its errors.
 * @param {Object} [options.env] Env fragment merged over process.env.
 * @param {Function} [options.execFileFn=execFile] Injection seam for tests.
 * @returns {Promise<Object>}
 */
export function runBrainScript({repoRoot, script, label, env = {}, execFileFn = execFile}) {
    const
        runtime  = nodeRuntime(),
        childEnv = {...process.env, ...env, ...runtime.env};

    delete childEnv.NEO_FLEET_BEARER;

    return new Promise((resolve, reject) => {
        execFileFn(runtime.bin, ['--input-type=module', '-e', script], {
            cwd: repoRoot,
            env: childEnv
        }, (error, stdout, stderr) => {
            if (error) {
                reject(new Error(`${label} failed: ${String(stderr || error.message).slice(0, 800)}`));
                return
            }

            try {
                resolve(JSON.parse(stdout))
            } catch (parseError) {
                reject(new Error(`${label} returned non-JSON: ${String(stdout).slice(0, 200)}`))
            }
        })
    })
}

/**
 * @summary Resolves the root a diagnostic run (smoke or lifecycle witness) owns: its Brain data, its
 * run state and, through `app.setPath('userData', …)` in main, its Electron profile. Never under the
 * installed app's `userData`, which holds the product's plane record. Stable per user rather than per
 * run, so `sweepStaleRunState` still finds a crashed run's children. A packaged root is the temp dir's
 * real path: the Brain's custody checks refuse a directory whose realpath differs, and macOS serves its
 * temp dir through the `/var` → `/private/var` link.
 * @param {Object} options
 * @param {Object} options.env The process env; `NEO_HARNESS_BRAIN_ROOT` wins.
 * @param {String} options.harnessDir The harness directory; a checkout roots its runs in `.brain/smoke`.
 * @param {Boolean} options.packaged Whether the shell runs packaged.
 * @param {String} options.tempDir The per-user temp directory (`app.getPath('temp')`).
 * @returns {String}
 */
export function resolveSmokeRoot({env, harnessDir, packaged, tempDir}) {
    return env.NEO_HARNESS_BRAIN_ROOT ||
        (packaged ? resolveRealPath(path.join(tempDir, 'neo-harness-smoke')) : path.join(harnessDir, '.brain', 'smoke'))
}

/**
 * @summary Builds the SMOKE isolation profile: every mutable path the spawned tree consumes bound
 * under one throwaway root, every listener either gated OFF or moved to a runtime-allocated port.
 * The gates matter as much as the paths — supervised tasks reap foreign listeners on their
 * singleton ports (ProcessSupervisorService.reconcileSingletonPort), so an unshifted, ungated
 * port-bearing task aimed at a live machine is a kill vector, not just cross-talk. The WAL needs
 * no leaf here: `UNIT_TEST_MODE` derives a per-process tmp test WAL by construction.
 * @param {Object} options
 * @param {String} options.isolationRoot Directory that will own every mutable path.
 * @param {Number|String} options.chromaPort Runtime-allocated Chroma port.
 * @param {Number|String} options.fleetPort Runtime-allocated fleet transport port.
 * @param {Number|String} options.bridgePort Runtime-allocated Neural Link Bridge port: the Fleet settles,
 * and may start, its Bridge there, never on the operator's.
 * @returns {Object} env fragment to merge over process.env
 */
/**
 * @summary Shared plane-member path placement beneath one data root so both packaged product boots
 * and isolated checkout smoke runs satisfy `planeConfig.assertPlaneMemberCoherence` even when the
 * host shell exports `NEO_PLANE_DATA_ROOT`.
 * @param {String} dataRoot Target plane data root directory.
 * @returns {Object} Plane-member path env fragment.
 * @private
 */
function buildPlaneMemberPaths(dataRoot) {
    const
        graphPath = path.join(dataRoot, 'sqlite', 'memory-core-graph.sqlite'),
        logsDir   = path.join(dataRoot, 'logs');

    return {
        NEO_PLANE_DATA_ROOT: dataRoot,

        // Tier-1 plane members. The orchestrator's children follow its dir, not the canonical
        // `orchestrator-daemon` name.
        NEO_AI_DB_PATH                                     : graphPath,
        NEO_AI_ORCHESTRATOR_DIR                            : path.join(dataRoot, 'orchestrator'),
        NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH                  : path.join(dataRoot, 'seat-tokens', 'registry.json'),
        NEO_CHROMA_DATA_DIR                                : path.join(dataRoot, 'chroma', 'unified'),
        NEO_CONCEPTS_DIR                                   : path.join(dataRoot, 'concepts'),
        NEO_DEPLOYMENT_STATE_BRIDGE_SNAPSHOT_PATH          : path.join(dataRoot, 'deployment-state', 'snapshot.json'),
        NEO_FLEET_DATA_DIR                                 : path.join(dataRoot, 'fleet'),
        NEO_FLEET_INSTANCE_ROOT                            : path.join(dataRoot, 'fleet', 'instances'),
        NEO_HEAP_OBSERVATION_DIR                           : path.join(dataRoot, 'heap-observation'),
        NEO_HEARTBEAT_ALIVE_PATH                           : path.join(dataRoot, 'wake-daemon', 'heartbeat.alive'),
        NEO_HEARTBEAT_LOCK_PATH                            : path.join(dataRoot, 'heartbeat-concurrency.lock'),
        NEO_RECOVERY_ACTUATOR_HEAL_ATTEMPTS_PATH           : path.join(dataRoot, 'orchestrator', 'heal-attempts.json'),
        NEO_RECOVERY_ACTUATOR_LMS_REPLACEMENT_FAILURES_PATH: path.join(dataRoot, 'orchestrator', 'lms-replacement-failures.json'),
        NEO_RECOVERY_ACTUATOR_RUN_STATE_DIR                : path.join(dataRoot, 'orchestrator', 'recovery-runs'),
        NEO_REM_RUN_STATE_DIR                              : path.join(dataRoot, 'rem-runs'),
        NEO_TENANT_FAMILY_ROSTER_PATH                      : path.join(dataRoot, 'tenant-family-roster.json'),

        // memory-core plane members: its graph is the SAME file as the orchestrator's
        NEO_AI_DAEMON_DIR                           : path.join(dataRoot, 'wake-daemon'),
        NEO_GOLDEN_PATH_ROUTE_ATTRIBUTION_LEDGER_DIR: path.join(dataRoot, 'orchestrator', 'route-attribution'),
        NEO_HANDOFF_FILE_PATH                       : path.join(dataRoot, 'handoff', 'sandman_handoff.md'),
        NEO_HOOK_PROJECTION_ROOT                    : path.join(dataRoot, 'hook-projections'),
        NEO_LAZY_EDGES_QUEUE_PATH                   : path.join(dataRoot, 'memory-core', 'lazy-edges.jsonl'),
        NEO_MEMORY_DB_PATH                          : graphPath,
        NEO_MEMORY_EMBED_DAEMON_DIR                 : path.join(dataRoot, 'embed-daemon'),
        NEO_MEMORY_LOG_PATH                         : logsDir,
        NEO_MEMORY_WAL_DIR                          : path.join(dataRoot, 'memory-wal'),
        NEO_MESSAGE_WAL_DAEMON_DIR                  : path.join(dataRoot, 'message-daemon'),
        NEO_RLAIF_PATH                              : path.join(dataRoot, 'datasets', 'rlaif', 'trajectories.jsonl'),

        // knowledge-base and neural-link plane members
        NEO_KB_EMBEDDING_RESUME_STATE_DIR: path.join(dataRoot, 'kb-sync'),
        NEO_KB_LOG_PATH                  : logsDir,
        NEO_NL_LOG_PATH                  : logsDir
    }
}

export function buildBrainProfile({isolationRoot, chromaPort, fleetPort, bridgePort}) {
    return {
        // Mutable paths → instance-scoped leaves. Spreading buildPlaneMemberPaths keeps all
        // plane members coherent under isolationRoot even when host process.env sets NEO_PLANE_DATA_ROOT.
        ...buildPlaneMemberPaths(isolationRoot),
        NEO_BACKUP_PATH           : path.join(isolationRoot, 'backups'),
        NEO_CHROMA_DATA_DIR_TEST  : path.join(isolationRoot, 'chroma'),
        NEO_FLEET_AGENTS_ROOT     : path.join(isolationRoot, 'fleet', 'agents'),
        NEO_MEMORY_DB_PATH_TEST   : path.join(isolationRoot, 'sqlite', 'memory-core-graph.sqlite'),
        NEO_MEMORY_WAL_DIR_TEST   : path.join(isolationRoot, 'memory-wal'),
        NEO_TELEMETRY_DB_PATH_TEST: path.join(isolationRoot, 'sqlite', 'telemetry.sqlite'),
        UNIT_TEST_MODE            : '1',

        // The orchestrator role is DECLARED, never inherited — `authorityProfile` carries
        // no leaf default, so an undeclared role is a refused launch. `container-plane` is the
        // behaviour-preserving and honest answer: the smoke drives the plane-owning maintenance
        // lanes (scheduled backup et al) inside `isolationRoot`, and every host-edge lane below is
        // gated off precisely because this harness must not touch the machine.
        NEO_AI_ORCHESTRATOR_AUTHORITY_PROFILE: 'container-plane',
        // `deploymentMode` defaults to `cloud`, which turns the localOnly lanes off (Chroma, the
        // embed and message daemons); the organism this smoke owns is local by definition.
        NEO_AI_DEPLOYMENT_MODE: 'local',

        // Listeners the smoke exercises → runtime-allocated ports
        NEO_CHROMA_PORT_TEST  : String(chromaPort),
        NEO_FLEET_PLANE_BASE  : '',
        NEO_FLEET_PLANE_BEARER: '',
        NEO_FLEET_PORT        : String(fleetPort),
        NEO_NL_PORT           : String(bridgePort),

        // Every other port-bearing or shared-state lane → OFF. The smoke proves the harness can
        // OWN the organism's lifecycle; it must not double-run swarm lanes or reap live listeners.
        NEO_DEPLOYMENT_STATE_BRIDGE_ENABLED                 : '0',
        NEO_ORCHESTRATOR_CORPUS_PROJECTION_ENABLED          : '0',
        NEO_ORCHESTRATOR_DEV_SERVER_ENABLED                 : '0',
        NEO_ORCHESTRATOR_EMBED_DAEMON_ENABLED               : '0',
        NEO_ORCHESTRATOR_GOLDEN_PATH_REPO_ENRICHMENT_ENABLED: '0',
        NEO_ORCHESTRATOR_GRAPHLOG_COMPACTION_ENABLED        : '0',
        NEO_ORCHESTRATOR_KB_SYNC_ENABLED                    : '0',
        NEO_ORCHESTRATOR_LMS_ENABLED                        : '0',
        NEO_ORCHESTRATOR_MESSAGE_DAEMON_ENABLED             : '0',
        NEO_ORCHESTRATOR_MLX_ENABLED                        : '0',
        NEO_ORCHESTRATOR_NL_BRIDGE_ENABLED                  : '0',
        NEO_ORCHESTRATOR_OLLAMA_ENABLED                     : '0',
        NEO_ORCHESTRATOR_PRIMARY_DEV_SYNC_ENABLED           : '0',
        NEO_ORCHESTRATOR_SWARM_HEARTBEAT_ENABLED            : '0'
    }
}

/**
 * @summary Resolves a path by FILESYSTEM IDENTITY: realpath of its deepest existing ancestor with
 * the not-yet-created tail re-appended. A lexical `startsWith` is an observation about strings; a
 * symlinked ancestor inside the root (e.g. `sqlite/` → an outside directory) satisfies it while
 * the data lands elsewhere. Isolation is an identity contract, so containment must resolve links.
 * @param {String} value
 * @returns {String}
 */
export function resolveRealPath(value) {
    let
        current = path.resolve(value),
        tail    = [];

    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);

        tail.unshift(path.basename(current));

        if (parent === current) {
            break
        }

        current = parent
    }

    try {
        current = fs.realpathSync(current)
    } catch (error) {
        // Keep the lexical resolution when even the existing ancestor cannot be resolved.
    }

    return path.join(current, ...tail)
}

/**
 * @summary Resolves the single operator-owned host tenant family roster file shared by the local
 * Agent OS Docker containers (`/app/tenant-family-roster/tenant-family-roster.json`) and host seats
 * launched by the installed Fleet Manager. Precedence: explicit `NEO_TENANT_FAMILY_ROSTER_PATH`,
 * else `<NEO_TENANT_FAMILY_ROSTER_HOST_DIR>/tenant-family-roster.json`, else
 * `<NEO_HOST_STATE_ROOT || ~/.neo-ai>/tenant-family-roster/tenant-family-roster.json`.
 * @param {Object} [options]
 * @param {Object} [options.env=process.env]
 * @param {String} [options.homeDir=os.homedir()]
 * @returns {String} Absolute path to the shared host roster JSON file.
 */
export function resolveHostTenantFamilyRosterPath({env = process.env, homeDir = os.homedir()} = {}) {
    const explicitFile = typeof env?.NEO_TENANT_FAMILY_ROSTER_PATH === 'string' ? env.NEO_TENANT_FAMILY_ROSTER_PATH.trim() : '';

    if (explicitFile) {
        return path.resolve(explicitFile)
    }

    const
        explicitDir = typeof env?.NEO_TENANT_FAMILY_ROSTER_HOST_DIR === 'string' ? env.NEO_TENANT_FAMILY_ROSTER_HOST_DIR.trim() : '',
        stateRoot   = path.resolve(
            typeof env?.NEO_HOST_STATE_ROOT === 'string' && env.NEO_HOST_STATE_ROOT.trim()
                ? env.NEO_HOST_STATE_ROOT.trim()
                : path.join(homeDir, '.neo-ai')
        ),
        hostDir     = explicitDir ? path.resolve(explicitDir) : path.join(stateRoot, 'tenant-family-roster');

    return path.join(hostDir, 'tenant-family-roster.json')
}

/**
 * @summary THE packaged product profile — the one resource-closure contract for an installed
 * artifact, consumed identically by the product boot AND the packaged smoke (the smoke may shift
 * only COORDINATES — ports/data root — never this lane set, or it stops proving the artifact).
 *
 * Mutable paths move to the per-user data root (the organism ships in a read-only(ish) resources
 * dir). Lane gates encode what an INSTALLED organism can honestly run — each OFF names the
 * resource the artifact does not carry:
 * - devServer: no webpack/build tooling ships; `app://` serves the bundled source graph.
 * - corpusProjection / kbSync / primaryDevSync / goldenPathRepoEnrichment: git-checkout
 *   semantics; the bundle carries the source graph but is not a repository.
 * - mlx / ollama / lms: external model servers belong to the MACHINE, not the artifact — a
 *   packaged supervisor must never adopt or reap a stranger's local AI runtimes.
 * - neuralLinkBridge: a default-on listener is its own product decision (the ADR E-map owns it).
 * - deploymentStateBridge: its snapshot path is placed with the other plane members below, so
 *   turning the lane on is a product decision, not a path defect.
 * ON by omission (the organism the artifact CAN run): Chroma, the embed + message daemons,
 * backups (target rides `NEO_BACKUP_PATH`), and local graph maintenance.
 *
 * The plane itself moves to the data root (`NEO_PLANE_DATA_ROOT`), and every member the Brain's
 * config bases declare (`PLANE_MEMBER_PATHS`) is placed beneath it. Moving the anchor is what
 * switches the Brain's own boot check on for this profile: a member left on its build-time default,
 * inside the bundle, fails boot instead of being deleted by the next app replacement.
 *
 * The backups are the one mutable path the caller places apart. A backup exists to survive the
 * plane, so the product keeps it beside the plane, never beneath it: whatever removes the plane
 * root would remove the bundles that restore it. There is no default, so a caller cannot fall
 * back to the nested path silently.
 *
 * The agents' seats are not the app's at all: their clones and harness homes stay on the Brain's
 * per-user default (`fleet.agentsRoot`, `~/.neo-ai/agents`), outside this data root and every
 * backup of it, so an app reset or uninstall never takes an agent's work. Only a caller that must
 * contain them places them, as the packaged smoke does inside its throwaway root.
 * @param {Object} options
 * @param {String} [options.agentsRoot] Where Fleet places agent seats; omit to keep the Brain default.
 * @param {String} options.backupRoot   Where the backup lane writes its bundles.
 * @param {String} options.dataRoot     Writable per-user root (Electron `userData`-derived).
 * @param {String} [options.tenantFamilyRosterPath] Optional shared host roster path (outside `dataRoot`,
 *   matching the local Compose directory bind); omit in isolated smokes to stay inside `dataRoot`.
 * @param {Number} [options.graceMs=BRAIN_SHUTDOWN_GRACE_MS] Host SIGINT grace window before SIGKILL.
 * @param {Number} [options.marginMs=BRAIN_SHUTDOWN_MARGIN_MS] Margin reserved before host SIGKILL.
 * @returns {Object} env fragment to merge over process.env
 * @throws {Error} When `backupRoot` is missing.
 */
export function buildPackagedBrainEnv({agentsRoot, backupRoot, dataRoot, tenantFamilyRosterPath, graceMs = BRAIN_SHUTDOWN_GRACE_MS, marginMs = BRAIN_SHUTDOWN_MARGIN_MS}) {
    if (!backupRoot) {
        throw new Error('buildPackagedBrainEnv: a backupRoot is required, since backups are placed apart from the plane (ADR 0019 §10.9)')
    }

    const explicitRoster = typeof tenantFamilyRosterPath === 'string' && tenantFamilyRosterPath.trim() ? tenantFamilyRosterPath.trim() : null;

    return {
        ...buildPlaneMemberPaths(dataRoot),
        ...(explicitRoster ? {NEO_TENANT_FAMILY_ROSTER_PATH: explicitRoster} : {}),
        NEO_FLEET_SHUTDOWN_BUDGET_MS: String(Math.max(1000, graceMs - marginMs)),

        // not plane members, both placed where the caller says: the backup target always, the
        // agents' seats only when the caller must contain them
        NEO_BACKUP_PATH: backupRoot,
        ...(agentsRoot ? {NEO_FLEET_AGENTS_ROOT: agentsRoot} : {}),

        // The orchestrator role is DECLARED, never inherited. `container-plane` names what
        // the artifact's ON-by-omission set already is — Chroma, the embed + message daemons,
        // backups, local graph maintenance — while every host-edge lane is gated off below, because
        // an installed organism must not adopt the MACHINE's dev server, git checkouts, or model
        // runtimes. The role is not a claim about running in a container; it is the authority class.
        NEO_AI_ORCHESTRATOR_AUTHORITY_PROFILE: 'container-plane',
        // `deploymentMode` defaults to `cloud`, which turns that ON-by-omission set off (the
        // localOnly lanes: Chroma, the embed and message daemons); an own-mode organism is local.
        NEO_AI_DEPLOYMENT_MODE: 'local',

        // The artifact's lane closure (reasons in the summary above)
        NEO_DEPLOYMENT_STATE_BRIDGE_ENABLED                 : '0',
        NEO_ORCHESTRATOR_CORPUS_PROJECTION_ENABLED          : '0',
        NEO_ORCHESTRATOR_DEV_SERVER_ENABLED                 : '0',
        NEO_ORCHESTRATOR_GOLDEN_PATH_REPO_ENRICHMENT_ENABLED: '0',
        NEO_ORCHESTRATOR_KB_SYNC_ENABLED                    : '0',
        NEO_ORCHESTRATOR_LMS_ENABLED                        : '0',
        NEO_ORCHESTRATOR_MLX_ENABLED                        : '0',
        NEO_ORCHESTRATOR_NL_BRIDGE_ENABLED                  : '0',
        NEO_ORCHESTRATOR_OLLAMA_ENABLED                     : '0',
        NEO_ORCHESTRATOR_PRIMARY_DEV_SYNC_ENABLED           : '0'
    }
}

/**
 * @summary Verifies the RESOLVED leaves against the isolation contract: every mutable path under
 * the isolation root BY FILESYSTEM IDENTITY (ancestor symlinks resolved on both sides), every
 * probed port the allocated one. Run against `resolveBrainPaths` output so the assertion covers
 * what the tree actually consumes, not what the profile intended.
 * @param {Object} options
 * @param {Object} options.resolved Output of {@link resolveBrainPaths} under the profile env.
 * @param {String} options.isolationRoot
 * @param {Number|String} options.chromaPort
 * @returns {String[]} Human-readable violations; empty = isolated.
 */
export function assertIsolatedProfile({resolved, isolationRoot, chromaPort}) {
    const
        violations = [],
        root       = resolveRealPath(isolationRoot) + path.sep,
        pathLeaves = ['backupPath', 'chromaDataDir', 'dbPath', 'fleetAgentsRoot', 'fleetDataDir', 'orchestratorDataDir'];

    for (const leafName of pathLeaves) {
        const value = resolved[leafName];

        if (typeof value !== 'string' || !resolveRealPath(value).startsWith(root)) {
            violations.push(`${leafName}=${value} escapes isolation root ${isolationRoot} (real path: ${typeof value === 'string' ? resolveRealPath(value) : value})`)
        }
    }

    if (Number(resolved.chromaPort) !== Number(chromaPort)) {
        violations.push(`chromaPort=${resolved.chromaPort} is not the allocated ${chromaPort}`)
    }

    return violations
}

/**
 * @summary Probes an occupied Fleet port through the canonical same-bearer, same-viewer reuse
 * contract. A listening socket is an observation about occupancy; only the authenticated
 * `/fleet/probe` envelope proves the listener is the expected Fleet process.
 * @param {Object} options
 * @param {String} options.productRoot Absolute product root holding the installed public Fleet entry.
 * @param {Number|String} options.port
 * @param {String} options.bearerToken Main-owned process bearer.
 * @param {String} options.agentIdentityNodeId Trusted launcher's expected viewer node id.
 * @param {String} [options.repoRoot=resolveAgentOsRuntimeRoot()] Authoritative Brain root.
 * @param {Number} [options.timeoutMs=2500]
 * @param {Function} [options.fetchFn=fetch] Injection seam for tests.
 * @returns {Promise<Object>} Canonical `{reusable, reason}` probe outcome.
 */
export async function probeFleetServing({
    productRoot,
    port,
    bearerToken,
    agentIdentityNodeId,
    repoRoot = resolveAgentOsRuntimeRoot(),
    timeoutMs = 2500,
    fetchFn = fetch
}) {
    const {normalizeAgentIdentityNodeId, probeExistingFleetServer} = await loadFleetRuntimeContracts({productRoot, runtimeRoot: repoRoot});
    const viewer                                                   = normalizeAgentIdentityNodeId(agentIdentityNodeId);

    if (typeof viewer !== 'string' || !/^@[^@:\s]+$/.test(viewer)) {
        return {
            reusable: false,
            reason  : 'cannot resolve a canonical expected Fleet viewer from NEO_AGENT_IDENTITY — refusing existing-port reuse'
        }
    }

    return probeExistingFleetServer({
        agentIdentityNodeId: viewer,
        bearerToken,
        probeUrl           : `http://127.0.0.1:${port}/fleet/probe`,
        fetchImpl          : (url, init) => fetchFn(url, {...init, signal: AbortSignal.timeout(timeoutMs)})
    })
}

/**
 * @summary Detects a live Brain on this machine WITHOUT spawning one: the orchestrator's own
 * PID-file + command-line liveness idiom (read from the RESOLVED dataDir leaf, so an env-shifted
 * setup is honored) plus fleet-transport PROTOCOL identity — `fleetServing` requires a real wire
 * envelope, while `fleetPortHeld` reports raw occupancy so a foreign listener fails the boot
 * closed instead of masquerading as an attach target. Supplies observation to the config-first
 * product launch plan; it never decides whether a declared plane exists.
 * @param {Object} options
 * @param {String} options.productRoot Absolute product root holding the installed public Fleet entry.
 * @param {String} options.orchestratorDataDir Resolved `AiConfig.orchestrator.dataDir`.
 * @param {Number|String} options.fleetPort Fleet transport port to probe.
 * @param {String} options.bearerToken Main-owned process bearer.
 * @param {String} [options.agentIdentityNodeId=process.env.NEO_AGENT_IDENTITY] Trusted launcher viewer.
 * @param {String} [options.repoRoot] Authoritative packaged organism root; checkout callers may omit it.
 * @param {Function} [options.killFn=process.kill] Injection seam for tests.
 * @param {Function} [options.commandFn] pid → command line. Injection seam for tests.
 * @param {Function} [options.probePortFn=probePort] Injection seam for tests.
 * @param {Function} [options.probeFleetFn=probeFleetServing] Injection seam for tests.
 * @returns {Promise<{orchestratorAlive: Boolean, orchestratorPid: Number|null, fleetServing: Boolean, fleetPortHeld: Boolean, fleetRefusalReason: String|null}>}
 */
export async function detectLiveBrain({
    productRoot,
    orchestratorDataDir,
    fleetPort,
    bearerToken,
    agentIdentityNodeId = process.env.NEO_AGENT_IDENTITY,
    repoRoot      = null,
    killFn       = process.kill,
    commandFn    = null,
    probePortFn  = probePort,
    probeFleetFn = probeFleetServing
}) {
    const
        pidFile           = path.join(orchestratorDataDir, 'orchestrator-daemon.pid'),
        fleetPortHeld     = await probePortFn({port: fleetPort}),
        fleetProbeOptions = {agentIdentityNodeId, bearerToken, port: fleetPort, productRoot},
        fleetProbe        = fleetPortHeld
            ? await probeFleetFn(repoRoot ? {...fleetProbeOptions, repoRoot} : fleetProbeOptions)
            : {reusable: false, reason: null},
        result        = {
            fleetPortHeld,
            fleetRefusalReason: fleetPortHeld && !fleetProbe.reusable ? fleetProbe.reason : null,
            fleetServing      : fleetProbe.reusable === true,
            orchestratorAlive : false,
            orchestratorPid   : null
        };

    try {
        const pid = parseInt(fs.readFileSync(pidFile, 'utf8'), 10);

        if (Number.isInteger(pid) && pid > 0) {
            killFn(pid, 0);

            // Mirrors the daemon's own isOrchestratorDaemonCommand guard (not imported: that module
            // pulls the full Neo bootstrap into the Electron main, which the ABI verdict forbids).
            const command = commandFn
                ? commandFn(pid)
                : (await new Promise(resolve => {
                    execFile('ps', ['-p', String(pid), '-o', 'command='], (error, stdout) => resolve(error ? '' : stdout))
                })).trim();

            if (command.includes(ORCHESTRATOR_ENTRY)) {
                result.orchestratorAlive = true;
                result.orchestratorPid   = pid
            }
        }
    } catch (error) {
        // No PID file / stale pid — no live orchestrator; fall through to the probe result.
    }

    return result
}

/**
 * A preload that drops the ownership marker from the child's `process.argv` before its entry runs. `ps`
 * still shows the marker right after the entry, which is what the sweep verifies, and no entry's CLI ever
 * meets an option it does not know: the Memory Core's refuses one.
 * @type {String}
 */
export const OWNER_MARKER_STRIP = 'data:text/javascript,process.argv=process.argv.filter((arg,at)=>at<2||!arg.startsWith("--neo-harness-owner="))';

function forwardLines(child, onLog) {
    if (!onLog) {
        return
    }

    const forward = chunk => String(chunk).split('\n').filter(Boolean).forEach(line => onLog(line));

    child.stdout.on('data', forward);
    child.stderr.on('data', forward)
}

/**
 * @summary Spawns one supervised child in its own process group. Checkout mode uses system Node;
 * packaged mode selects the verified generation's executable and supplies its Node-mode environment.
 * @param {Object}   options
 * @param {String}   options.repoRoot Repo root (cwd for the child).
 * @param {String}   options.entry Entry script, repo-relative.
 * @param {String[]} [options.args=[]] Script arguments, preserved after the private ownership marker.
 * @param {Object}   [options.env] Env fragment merged over process.env. It can add or override an
 *     inherited variable, never remove one, so a fragment builder that must keep an inherited value away
 *     from the child has to decide it by what it exports, not by deleting.
 * @param {Boolean}  [options.credentialPipe=false] Gives the child the plane credential pipe as its fd
 *     `PLANE_CREDENTIAL_FD` and names that fd in its env; main's end is `child.stdio[PLANE_CREDENTIAL_FD]`
 *     (`harness/planeCredentialPipe.mjs`). Any other child gets the variable blanked, so an inherited one
 *     never points it at an fd it does not have.
 * @param {Object|null} [options.verificationProof=null] Closed proof frame produced by the selected Brain's
 *     `formatRuntimeVerificationProof(generation)`; when present, opens dedicated private pipe fd
 *     `RUNTIME_VERIFICATION_FD` (`4`, leaving `PLANE_CREDENTIAL_FD` ignored when `!credentialPipe`) and
 *     writes the proof frame once so the Fleet child skips redundant payload re-hashing.
 * @param {String|null} [options.fleetBearer=null] Main-owned Fleet process bearer; when non-empty, opens
 *     dedicated private pipe fd `FLEET_BEARER_FD` (`5`), writes `{"bearer": ...}\n` once and closes it,
 *     and never passes `NEO_FLEET_BEARER` in the child environment.
 * @param {Function} [options.onLog] Receives trimmed child stdout/stderr lines.
 * @param {Function} [options.ownershipTokenFn=randomUUID] Per-spawn identity seam for tests.
 * @param {Function} [options.spawnFn=spawn] Injection seam for tests.
 * @returns {import('node:child_process').ChildProcess & {neoHarnessIdentity: Object}}
 */
export function startBrainChild({
    repoRoot,
    entry,
    args = [],
    credentialPipe = false,
    verificationProof = null,
    fleetBearer = null,
    env = {},
    onLog,
    ownershipTokenFn = randomUUID,
    spawnFn = spawn
}) {
    // The supervised tree resolves bare tool commands (the orchestrator's `chroma` task) via PATH.
    // npm-run contexts prepend the repo's node_modules/.bin by accident of cwd; a packaged shell
    // has no npm in the chain at all — so the lifecycle owner guarantees the resolution explicitly.
    // The packaged organism additionally carries a `shims/` dir (a `node` shim routing shebang
    // children onto the bundled Electron runtime — a stranger's machine has no Node); absent in
    // checkout mode, so the prepend is conditional.
    const
        absoluteRepoRoot = path.resolve(repoRoot),
        absoluteEntry    = path.resolve(absoluteRepoRoot, entry),
        relativeEntry    = path.relative(absoluteRepoRoot, absoluteEntry),
        shimsPath        = path.join(absoluteRepoRoot, 'shims'),
        binPaths         = [
            ...(fs.existsSync(shimsPath) ? [shimsPath] : []),
            path.join(absoluteRepoRoot, 'node_modules', '.bin')
        ],
        ownershipToken   = ownershipTokenFn(),
        runtime          = nodeRuntime(),
        runtimeProof     = verificationProof && typeof verificationProof === 'object' ? verificationProof : null,
        bearerToken      = typeof fleetBearer === 'string' && fleetBearer.length > 0 ? fleetBearer : null,
        stdio            = ['ignore', 'pipe', 'pipe'];

    // Fixed fd slots: fd 3 = plane credential pipe, fd 4 = runtime verification proof, fd 5 = Fleet bearer.
    if (credentialPipe || runtimeProof || bearerToken) stdio.push(credentialPipe ? 'pipe' : 'ignore');
    if (runtimeProof || bearerToken)                   stdio.push(runtimeProof   ? 'pipe' : 'ignore');
    if (bearerToken)                                   stdio.push('pipe');

    if (relativeEntry === '..' || relativeEntry.startsWith(`..${path.sep}`) || path.isAbsolute(relativeEntry)) {
        throw new TypeError('entry must resolve inside repoRoot')
    }

    if (typeof ownershipToken !== 'string' || ownershipToken.length === 0 || /\s/.test(ownershipToken)) {
        throw new TypeError('ownershipTokenFn must return a non-empty token without whitespace')
    }
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.startsWith('--neo-harness-owner='))) {
        throw new TypeError('args must be script strings without a second ownership marker')
    }

    const childEnv = {
        ...process.env,
        ...env,
        NEO_FLEET_PLANE_CREDENTIAL_FD    : credentialPipe ? String(PLANE_CREDENTIAL_FD) : '',
        NEO_FLEET_RUNTIME_VERIFICATION_FD: runtimeProof ? String(RUNTIME_VERIFICATION_FD) : '',
        [FLEET_BEARER_FD_ENV]            : bearerToken ? String(FLEET_BEARER_FD) : '',
        ...runtime.env,
        PATH: `${binPaths.join(path.delimiter)}${path.delimiter}${process.env.PATH ?? ''}`
    };

    delete childEnv.NEO_FLEET_BEARER;

    const child = spawnFn(runtime.bin, ['--import', OWNER_MARKER_STRIP, absoluteEntry, `--neo-harness-owner=${ownershipToken}`, ...args], {
        cwd     : absoluteRepoRoot,
        detached: true,
        env     : childEnv,
        stdio
    });

    if (runtimeProof) {
        const proofStream = child.stdio?.[RUNTIME_VERIFICATION_FD];
        if (proofStream && typeof proofStream.end === 'function') {
            proofStream.on?.('error', () => {});
            proofStream.end(`${JSON.stringify(runtimeProof)}\n`);
        }
    }

    if (bearerToken) {
        const bearerStream = child.stdio?.[FLEET_BEARER_FD];
        if (bearerStream && typeof bearerStream.end === 'function') {
            bearerStream.on?.('error', () => {});
            bearerStream.end(`${JSON.stringify({bearer: bearerToken})}\n`);
        }
    }

    // The parent persists this pair only for smoke crash recovery. The absolute entry distinguishes
    // checkouts; the argv token distinguishes this exact process instance from every later spawn.
    child.neoHarnessIdentity = Object.freeze({entry: absoluteEntry, ownershipToken});

    forwardLines(child, onLog);
    return child
}

/**
 * @summary The boot-promise contract: resolves when the child's stdout carries the given readiness
 * marker; REJECTS deterministically on spawn error, early exit, or timeout — a PID's existence is
 * never presented as readiness.
 * @param {Object} options
 * @param {import('node:child_process').ChildProcess} options.child
 * @param {String} options.marker Stdout substring that constitutes readiness.
 * @param {String} options.label For error messages.
 * @param {Number} [options.timeoutMs=30000]
 * @returns {Promise<void>}
 */
export function awaitReadyMarker({child, marker, label, timeoutMs = 30000}) {
    return new Promise((resolve, reject) => {
        let buffered = '';

        const finish = (error) => {
            clearTimeout(timer);
            child.stdout.off('data', onData);
            child.off('exit', onExit);
            child.off('error', onError);
            error ? reject(error) : resolve()
        };

        const onData = chunk => {
            buffered = (buffered + String(chunk)).slice(-4096);

            if (buffered.includes(marker)) {
                finish()
            }
        };

        const onExit  = (code, signal) => finish(new Error(`${label} exited before ready (code=${code} signal=${signal})`));
        const onError = error => finish(new Error(`${label} failed to spawn: ${error.message}`));
        const timer   = setTimeout(() => finish(new Error(`${label} not ready within ${timeoutMs}ms`)), timeoutMs);

        if (child.exitCode !== null) {
            finish(new Error(`${label} exited before ready (code=${child.exitCode})`));
            return
        }

        child.stdout.on('data', onData);
        child.once('exit', onExit);
        child.once('error', onError)
    })
}

/**
 * @summary Awaits the orchestrator's genuine readiness: its own "poll loop live" log marker.
 * @param {Object} options
 * @param {import('node:child_process').ChildProcess} options.child
 * @param {Number} [options.timeoutMs=30000]
 * @returns {Promise<void>}
 */
export function awaitOrchestratorReady({child, timeoutMs = 30000}) {
    return awaitReadyMarker({child, label: 'orchestrator', marker: ORCHESTRATOR_READY_MARKER, timeoutMs})
}

/**
 * @summary Awaits the Fleet transport's genuine readiness through a versioned `listAgents`
 * round-trip — the same negotiated surface the Fleet Manager consumes. An unversioned, malformed,
 * or skewed response never counts as ready. A slow Fleet is still starting, not failed: without a
 * deadline the wait lasts while the child lives, and only its exit, an abort or the wire contract ends it.
 * @param {Object} options
 * @param {String} options.productRoot Absolute product root holding the installed public Fleet entry.
 * @param {import('node:child_process').ChildProcess} options.child
 * @param {Number|String} options.port
 * @param {String} options.bearerToken Main-owned process bearer.
 * @param {String} [options.repoRoot=resolveAgentOsRuntimeRoot()] Authoritative Brain root for private launcher primitives.
 * @param {Number|null} [options.timeoutMs=null] A hard deadline, for callers that must stay bounded, such as the smoke.
 * @param {Number} [options.slowAfterMs=15000] When the wait reports that the Fleet is still starting.
 * @param {Function} [options.onSlow] `ms => void`, called once when `slowAfterMs` passes before readiness.
 * @param {AbortSignal} [options.signal] Ends the wait, e.g. when the app quits during boot.
 * @param {Function} [options.fetchFn=fetch] Injection seam for tests.
 * @returns {Promise<void>}
 */
export function awaitFleetReady({
    productRoot,
    child,
    port,
    bearerToken,
    repoRoot = resolveAgentOsRuntimeRoot(),
    timeoutMs = null,
    slowAfterMs = 15000,
    onSlow = null,
    signal = null,
    fetchFn = fetch
}) {
    const wireContract = loadFleetRuntimeContracts({productRoot, runtimeRoot: repoRoot});

    return new Promise((resolve, reject) => {
        let settled = false;

        const finish = error => {
            if (settled) {
                return
            }

            settled = true;
            clearTimeout(timer);
            clearTimeout(slow);
            clearInterval(poller);
            child.off('exit', onExit);
            child.off('error', onExit);
            signal?.removeEventListener('abort', onAbort);
            error ? reject(error) : resolve()
        };

        const onExit = (codeOrError, exitSignal) => finish(new Error(
            `fleet transport exited before ready (${codeOrError instanceof Error ? codeOrError.message : `code=${codeOrError} signal=${exitSignal}`})`
        ));

        const onAbort = () => finish(new Error('fleet transport readiness wait was canceled'));

        const probe = async () => {
            try {
                const {
                    createFleetWireRequest,
                    FLEET_WIRE_RESPONSE_STATES,
                    inspectFleetWireResponse
                } = await wireContract;
                const request  = createFleetWireRequest('listAgents', {});
                const response = await fetchFn(`http://127.0.0.1:${port}/fleet`, {
                    body   : JSON.stringify(request),
                    headers: {
                        Authorization : `Bearer ${bearerToken}`,
                        'content-type': 'application/json'
                    },
                    method : 'POST'
                });

                const body = await response.json();

                if (inspectFleetWireResponse(body, request.protocol).ok &&
                    body.state === FLEET_WIRE_RESPONSE_STATES.ok) {
                    finish()
                }
            } catch (error) {
                // Not listening yet — keep polling while the child lives.
            }
        };

        const timer  = Number.isFinite(timeoutMs) ? setTimeout(() => finish(new Error(`fleet transport not ready within ${timeoutMs}ms`)), timeoutMs) : null;
        const slow   = typeof onSlow === 'function' ? setTimeout(() => onSlow(slowAfterMs), slowAfterMs) : null;
        const poller = setInterval(probe, 300);

        child.once('exit', onExit);
        child.once('error', onExit);
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, {once: true});
        wireContract.catch(() => finish(new Error('fleet wire contract unavailable')));
        probe()
    })
}

/**
 * @summary Resolves the loopback ingress bind `{host, port}` for local own-mode plane supervision
 * from `NEO_FLEET_LOCAL_PLANE_BASE` or `NEO_LOCAL_PLANE_PORT`, falling back to `127.0.0.1:<fallback>`.
 * @param {Object} [options]
 * @param {Object} [options.env=process.env] Environment source.
 * @param {Number} [options.fallback=DEFAULT_LOCAL_PLANE_PORT] Default port when neither env var is set.
 * @param {Function} options.assertLoopbackBaseFn Loopback origin validator from `loopbackPlaneIngress`.
 * @returns {{host: String, port: Number}} Validated loopback bind coordinates.
 */
export function resolveLocalPlaneBind({env = process.env, fallback = DEFAULT_LOCAL_PLANE_PORT, assertLoopbackBaseFn} = {}) {
    const base = typeof env?.NEO_FLEET_LOCAL_PLANE_BASE === 'string' ? env.NEO_FLEET_LOCAL_PLANE_BASE.trim() : '';

    if (base) {
        if (typeof assertLoopbackBaseFn !== 'function') {
            throw new TypeError('resolveLocalPlaneBind requires assertLoopbackBaseFn when NEO_FLEET_LOCAL_PLANE_BASE is set')
        }

        const
            url  = new URL(assertLoopbackBaseFn(base)),
            host = url.hostname === '[::1]' ? '::1' : url.hostname;

        return {host, port: url.port ? Number(url.port) : 80}
    }

    const rawPort = typeof env?.NEO_LOCAL_PLANE_PORT === 'string' ? env.NEO_LOCAL_PLANE_PORT.trim() : '';

    if (rawPort) {
        const port = /^\d+$/.test(rawPort) ? Number(rawPort) : NaN;

        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new RangeError(`NEO_LOCAL_PLANE_PORT must be an integer in [1, 65535], got "${rawPort}"`)
        }

        return {host: '127.0.0.1', port}
    }

    return {host: '127.0.0.1', port: fallback}
}

/**
 * @summary Resolves the loopback ingress TCP port for local own-mode plane supervision.
 * @param {Object} [options]
 * @returns {Number} Validated TCP port (`1..65535`).
 */
export function resolveLocalPlanePort(options = {}) {
    return resolveLocalPlaneBind(options).port
}

/**
 * @summary Pre-checks that the configured own-mode loopback ingress address is free before spawning
 * any supervised child (orchestrator, MC, or KB), throwing `local-plane-port-held` if occupied.
 * @param {Object} options
 * @param {Object} [options.env=process.env] Environment source.
 * @param {Number} [options.fallback=DEFAULT_LOCAL_PLANE_PORT] Default ingress port.
 * @param {Function} [options.loadContracts=loadOwnModeContracts] Contract loader seam.
 * @param {Function} [options.probePortFn=probePort] Loopback port probe seam.
 * @param {String} options.runtimeRoot Absolute Brain checkout or packaged organism root.
 * @returns {Promise<{host: String, port: Number}>} Verified-free bind coordinates.
 */
export async function assertLocalPlanePortFree({
    env = process.env,
    fallback = DEFAULT_LOCAL_PLANE_PORT,
    loadContracts = loadOwnModeContracts,
    probePortFn = probePort,
    runtimeRoot
} = {}) {
    const
        {assertLoopbackPlaneBase} = await loadContracts({runtimeRoot}),
        bind                      = resolveLocalPlaneBind({assertLoopbackBaseFn: assertLoopbackPlaneBase, env, fallback});

    if (await probePortFn({host: bind.host, port: bind.port})) {
        throw localPlanePortHeldRefusal(bind.port, bind.host)
    }

    return bind
}

/**
 * @summary Builds the child environment for a locally supervised Streamable HTTP MC or KB server
 * bound to loopback with seat-token authentication. Only this app's Fleet mints those tokens, each for a seat
 * its operator defined, so Memory Core creates the identity a token names when the seat first speaks.
 * @param {Object} options
 * @param {Object} [options.baseEnv={}] Base environment fragment to extend.
 * @param {'mc'|'kb'} options.kind Server flavor; Memory Core holds the identities and disables in-process WAL drain.
 * @param {String|null} [options.planeId=null] Optional canonical plane identifier (`NEO_PLANE_ID`).
 * @param {Number} options.port Ephemeral loopback HTTP port for the child.
 * @param {String} options.registryPath Path to the seat-token registry JSON file.
 * @returns {Object} Environment object for the supervised MCP child.
 */
export function buildOwnModeMcpEnv({baseEnv = {}, kind, planeId = null, port, registryPath}) {
    return {
        ...baseEnv,
        MCP_HTTP_PORT                    : String(port),
        NEO_AUTH_MODE                    : 'seat-token',
        NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH: registryPath,
        NEO_MCP_LISTEN_HOST              : '127.0.0.1',
        NEO_TRANSPORT                    : 'streamable-http',
        ...(planeId ? {NEO_PLANE_ID: planeId} : {}),
        ...(kind === 'mc' ? {
            NEO_AUTH_AUTO_PROVISION_IDENTITY_SOURCES: 'seat-token',
            NEO_MEMORY_WAL_IN_PROCESS_DRAIN         : 'false',
            NEO_MESSAGE_WAL_IN_PROCESS_DRAIN        : 'false'
        } : {})
    }
}

/**
 * @summary Awaits an HTTP MCP child's loopback port readiness while rejecting immediately if the
 * child exits, errors, is canceled via `signal`, or exceeds `timeoutMs`.
 * @param {Object} options
 * @param {import('node:child_process').ChildProcess} options.child Supervised child process.
 * @param {String} [options.host='127.0.0.1'] Loopback host to probe.
 * @param {String} options.label Human-readable server label for diagnostics.
 * @param {Number} [options.pollMs=200] Delay between port probes.
 * @param {Function} [options.probePortFn=probePort] Injection seam for TCP probing.
 * @param {Number} options.port Loopback port the child binds.
 * @param {AbortSignal|null} [options.signal=null] Optional cancellation signal.
 * @param {Number} [options.timeoutMs=30000] Readiness timeout in milliseconds.
 * @returns {Promise<void>}
 */
export function awaitHttpMcpChildReady({
    child,
    host = '127.0.0.1',
    label,
    pollMs = 200,
    probePortFn = probePort,
    port,
    signal = null,
    timeoutMs = 30000
}) {
    return new Promise((resolve, reject) => {
        let
            pollTimer = null,
            settled   = false,
            timer     = null;

        const finish = error => {
            if (settled) {
                return
            }

            settled = true;
            clearTimeout(timer);
            clearTimeout(pollTimer);
            child.off('exit', onExit);
            child.off('error', onError);
            signal?.removeEventListener('abort', onAbort);
            error ? reject(error) : resolve()
        };

        const
            onAbort = () => finish(new Error(`${label} readiness wait was canceled`)),
            onExit  = (code, exitSignal) => finish(new Error(`${label} exited before ready (code=${code} signal=${exitSignal})`)),
            onError = error => finish(new Error(`${label} failed to spawn: ${error.message}`));

        if (signal?.aborted) {
            finish(new Error(`${label} readiness wait was canceled`));
            return
        }

        if (child.exitCode !== null || child.signalCode) {
            finish(new Error(`${label} exited before ready (code=${child.exitCode} signal=${child.signalCode})`));
            return
        }

        timer = Number.isFinite(timeoutMs)
            ? setTimeout(() => finish(new Error(`${label} did not listen on ${host}:${port} within ${timeoutMs}ms`)), timeoutMs)
            : null;

        child.once('exit', onExit);
        child.once('error', onError);
        signal?.addEventListener('abort', onAbort, {once: true});

        const poll = async () => {
            if (settled) {
                return
            }

            let listening = false;

            try {
                listening = await probePortFn({host, port})
            } catch {
                listening = false
            }

            if (settled) {
                return
            }

            if (listening && child.exitCode === null && !child.signalCode) {
                finish();
                return
            }

            pollTimer = setTimeout(poll, pollMs)
        };

        poll()
    })
}

/**
 * @summary Boots the own-mode local plane: ensures the seat-token registry exists before spawning
 * supervised HTTP Memory Core and Knowledge Base servers on ephemeral loopback ports, waits for
 * readiness, and exposes both at `/mc/*` and `/kb/*` behind the canonical loopback ingress.
 * @param {Object} options
 * @param {Function} [options.allocatePortFn=allocatePort] Ephemeral port allocator seam.
 * @param {Function} [options.awaitChildReady=awaitHttpMcpChildReady] Child readiness waiter seam.
 * @param {Object} [options.baseEnv={}] Base environment passed to spawned MCP children.
 * @param {Object} [options.env=process.env] Environment consulted for ingress port resolution.
 * @param {Boolean} [options.ephemeralIngress=false] Bind ingress on ephemeral port 0 (smoke runs).
 * @param {Number} [options.fallbackPort=DEFAULT_LOCAL_PLANE_PORT] Default ingress port.
 * @param {Function} [options.loadContracts=loadOwnModeContracts] Contract loader seam.
 * @param {Function|null} [options.onLog=null] Child output sink.
 * @param {String} [options.planeId='neo-local-canonical'] Canonical plane identifier.
 * @param {Function} [options.probePortFn=probePort] Loopback port probe seam.
 * @param {Function} options.registerChild Registers each spawned child in drain order.
 * @param {String} options.registryPath Path to the seat-token registry JSON file.
 * @param {String} options.runtimeRoot Absolute Brain checkout or packaged organism root.
 * @param {AbortSignal|null} [options.signal=null] Cancellation signal for readiness waits.
 * @param {Function} [options.startChild=startBrainChild] Child spawner seam.
 * @param {Number} [options.timeoutMs=30000] Readiness timeout per MCP child.
 * @returns {Promise<{kbPort: Number, localIngress: Object, localPlaneBase: String, localPlanePort: Number, mcPort: Number, planeEnv: Object, registryPath: String}>}
 */
export async function bootOwnModeLocalPlane({
    allocatePortFn = allocatePort,
    awaitChildReady = awaitHttpMcpChildReady,
    baseEnv = {},
    env = process.env,
    ephemeralIngress = false,
    fallbackPort = DEFAULT_LOCAL_PLANE_PORT,
    loadContracts = loadOwnModeContracts,
    onLog = null,
    planeId = 'neo-local-canonical',
    probePortFn = probePort,
    registerChild,
    registryPath,
    runtimeRoot,
    signal = null,
    startChild = startBrainChild,
    timeoutMs = 30000
}) {
    const
        {assertLoopbackPlaneBase, ensureOwnModeSeatTokenRegistry, startLoopbackPlaneIngress} = await loadContracts({runtimeRoot}),
        bind = ephemeralIngress
            ? {host: '127.0.0.1', port: 0}
            : resolveLocalPlaneBind({assertLoopbackBaseFn: assertLoopbackPlaneBase, env, fallback: fallbackPort});

    if (bind.port !== 0 && await probePortFn({host: bind.host, port: bind.port})) {
        throw localPlanePortHeldRefusal(bind.port, bind.host)
    }

    await ensureOwnModeSeatTokenRegistry({planeId, registryPath});

    const
        [mcPort, kbPort] = await Promise.all([allocatePortFn(), allocatePortFn()]),
        mc               = startChild({
            entry   : MEMORY_CORE_SERVER_ENTRY,
            env     : buildOwnModeMcpEnv({baseEnv, kind: 'mc', planeId, port: mcPort, registryPath}),
            onLog,
            repoRoot: runtimeRoot
        });

    registerChild({child: mc, ...(mc.neoHarnessIdentity ?? {}), label: 'mc'});

    const kb = startChild({
        entry   : KNOWLEDGE_BASE_SERVER_ENTRY,
        env     : buildOwnModeMcpEnv({baseEnv, kind: 'kb', planeId, port: kbPort, registryPath}),
        onLog,
        repoRoot: runtimeRoot
    });

    registerChild({child: kb, ...(kb.neoHarnessIdentity ?? {}), label: 'kb'});

    await Promise.all([
        awaitChildReady({child: mc, label: 'memory-core', port: mcPort, probePortFn, signal, timeoutMs}),
        awaitChildReady({child: kb, label: 'knowledge-base', port: kbPort, probePortFn, signal, timeoutMs})
    ]);

    let localIngress;

    try {
        localIngress = await startLoopbackPlaneIngress({host: bind.host, kbPort, mcPort, port: bind.port})
    } catch (error) {
        if (error?.code === 'EADDRINUSE' && bind.port !== 0) {
            throw localPlanePortHeldRefusal(bind.port, bind.host)
        }

        throw error
    }

    return {
        kbPort,
        localIngress,
        localPlaneBase: localIngress.baseUrl,
        localPlanePort: localIngress.port,
        mcPort,
        planeEnv      : {
            NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH: registryPath,
            NEO_FLEET_LOCAL_PLANE_BASE       : localIngress.baseUrl
        },
        registryPath
    }
}

const ATTACH_MCP_ENDPOINTS = [
    {path: '/mc/mcp', serverName: 'neo-memory-core'},
    {path: '/kb/mcp', serverName: 'neo-knowledge-base'}
];

/** @summary Parses a JSON or Streamable-HTTP SSE `data:` envelope without throwing on non-JSON text. */
function parseAttachMcpEnvelope(text) {
    if (typeof text !== 'string' || !text.trim()) {
        return null
    }

    try {
        return JSON.parse(text)
    } catch {}

    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;

        try {
            return JSON.parse(line.slice(5).trim())
        } catch {}
    }

    return null
}

/**
 * @summary Drains owned children and local loopback ingress in strict own-mode shutdown order
 * (`fleet` → `localIngress` → `kb`/`mc`/`orchestrator`), attempting every remaining stop even if
 * an earlier stop or `localIngress.close()` rejects.
 * @param {Object} options
 * @param {Array<Object>} options.children Snapshot of registered children to stop.
 * @param {{close: Function}|null} [options.localIngress=null] Active own-mode local ingress handle.
 * @param {Function|null} [options.onLocalIngressCleared=null] Invoked in `finally` when ingress closes.
 * @param {Function} [options.stopTree=stopBrainTree] Tree-stop seam for unit tests.
 * @returns {Promise<{error: Error|null, report: Object}>} Merged stop report and first teardown error, if any.
 */
export async function drainSupervisedBrainChildren({
    children,
    localIngress = null,
    onLocalIngressCleared = null,
    stopTree = stopBrainTree
}) {
    if (!localIngress) {
        try {
            return {error: null, report: await stopTree(children)}
        } catch (error) {
            return {error, report: {}}
        }
    }

    const
        fleetChildren = children.filter(entry => entry.label === 'fleet'),
        restChildren  = children.filter(entry => entry.label !== 'fleet');

    let
        fleetReport   = {},
        restReport    = {},
        teardownError = null;

    if (fleetChildren.length) {
        try {
            fleetReport = await stopTree(fleetChildren)
        } catch (error) {
            teardownError ??= error
        }
    }

    try {
        await localIngress.close()
    } catch (error) {
        teardownError ??= error
    } finally {
        onLocalIngressCleared?.()
    }

    if (restChildren.length) {
        try {
            restReport = await stopTree(restChildren)
        } catch (error) {
            teardownError ??= error
        }
    }

    return {error: teardownError, report: {...fleetReport, ...restReport}}
}

/**
 * @summary Runs one Brain boot attempt and drains any partially spawned children or listeners on
 * failure while preserving the original failure cause and message.
 * @param {Object} options
 * @param {Function} options.boot Async boot function (`bootProductBrain` or `bootSmokeBrain`).
 * @param {Function} options.drain Async teardown function (`teardownBrain`) called when `boot` rejects.
 * @param {Function|null} [options.onBootFailed=null] Diagnostic sink receiving `(error, cause)`.
 * @param {Function|null} [options.onDrainFailed=null] Diagnostic sink receiving `(drainError)`.
 * @returns {Promise<Object>} Boot result, or `{cause, error, up: false}` after draining owned resources.
 */
export async function settleBrainBootAttempt({
    boot,
    drain,
    onBootFailed = null,
    onDrainFailed = null
}) {
    try {
        return await boot()
    } catch (error) {
        const cause = bootFailureCause(error);

        onBootFailed?.(error, cause);

        try {
            await drain()
        } catch (drainError) {
            onDrainFailed?.(drainError)
        }

        return {cause, error: error.message, up: false}
    }
}

/**
 * @summary Validates and probes an explicit `NEO_FLEET_LOCAL_PLANE_BASE` for `attach`-mode launches,
 * returning `null` when unset or failing closed unless both `/mc/mcp` (`neo-memory-core`) and `/kb/mcp`
 * (`neo-knowledge-base`) produce authentic MCP protocol evidence (JSON-RPC 2.0 `initialize` server
 * identity or path-routed RFC 6750 MCP bearer challenge with `404` on non-MCP paths).
 * @param {Object} options
 * @param {String|null} [options.bearerToken=null] Optional bearer token for authenticated `initialize` proof.
 * @param {Object} [options.env=process.env] Environment containing optional `NEO_FLEET_LOCAL_PLANE_BASE`.
 * @param {Function} [options.fetchFn=fetch] HTTP probe seam.
 * @param {Function} [options.loadContracts=loadOwnModeContracts] Contract loader seam.
 * @param {String} options.runtimeRoot Absolute Brain checkout or packaged organism root.
 * @param {Number} [options.timeoutMs=5000] Per-endpoint probe timeout in milliseconds.
 * @returns {Promise<{localPlaneBase: String, planeEnv: Object}|null>}
 */
export async function resolveAttachLocalPlaneBase({
    bearerToken = null,
    env = process.env,
    fetchFn = fetch,
    loadContracts = loadOwnModeContracts,
    runtimeRoot,
    timeoutMs = 5000
} = {}) {
    const raw = typeof env?.NEO_FLEET_LOCAL_PLANE_BASE === 'string' ? env.NEO_FLEET_LOCAL_PLANE_BASE.trim() : '';

    if (!raw) {
        return null
    }

    const
        {assertLoopbackPlaneBase} = await loadContracts({runtimeRoot}),
        base                      = assertLoopbackPlaneBase(raw),
        token                     = typeof bearerToken === 'string' && bearerToken.trim() ? bearerToken.trim() : null,
        initBody                  = JSON.stringify({
            id     : 1,
            jsonrpc: '2.0',
            method : 'initialize',
            params : {
                capabilities   : {},
                clientInfo     : {name: 'neo-harness-attach-probe', version: '1.0.0'},
                protocolVersion: '2025-03-26'
            }
        });

    let sawAuthChallenge = false;

    for (const {path: endpoint, serverName} of ATTACH_MCP_ENDPOINTS) {
        let response;

        try {
            response = await fetchFn(`${base}${endpoint}`, {
                body    : initBody,
                headers : {
                    accept        : 'application/json, text/event-stream',
                    ...(token ? {authorization: `Bearer ${token}`} : {}),
                    'content-type': 'application/json'
                },
                method  : 'POST',
                redirect: 'error',
                signal  : AbortSignal.timeout(timeoutMs)
            })
        } catch (error) {
            throw new Error(`attach-mode local plane endpoint ${endpoint} on ${base} could not be reached: ${error?.message ?? error}`)
        }

        if (response?.redirected) {
            await response?.body?.cancel?.().catch(() => {});
            throw new Error(`attach-mode local plane endpoint ${endpoint} on ${base} redirected off the validated loopback origin`)
        }

        const
            status      = response?.status,
            wwwAuth     = response?.headers?.get?.('www-authenticate') || '',
            contentType = (response?.headers?.get?.('content-type') || '').toLowerCase(),
            bodyText    = typeof response?.text === 'function' ? await response.text().catch(() => '') : '';

        let proved = false;

        if (status === 200 && (contentType.includes('json') || contentType.includes('text/event-stream'))) {
            const envelope = parseAttachMcpEnvelope(bodyText);

            proved = envelope?.jsonrpc === '2.0'
                && envelope.id === 1
                && typeof envelope.result?.protocolVersion === 'string'
                && envelope.result.protocolVersion.length > 0
                && envelope.result?.serverInfo?.name === serverName;

            const sessionId = response?.headers?.get?.('mcp-session-id');

            if (proved && sessionId) {
                await fetchFn(`${base}${endpoint}`, {
                    headers : {
                        ...(token ? {authorization: `Bearer ${token}`} : {}),
                        'mcp-session-id': sessionId
                    },
                    method  : 'DELETE',
                    redirect: 'error',
                    signal  : AbortSignal.timeout(timeoutMs)
                }).then(res => res?.body?.cancel?.().catch(() => {})).catch(() => {})
            }
        } else if (status === 401 && !token && /\bbearer\b/i.test(wwwAuth) && /\berror="invalid_token"/i.test(wwwAuth) && contentType.includes('json')) {
            const payload = parseAttachMcpEnvelope(bodyText);

            proved = payload?.error === 'invalid_token'
                && typeof payload.error_description === 'string'
                && payload.error_description.length > 0;
            if (proved) {
                sawAuthChallenge = true
            }
        }

        if (!proved) {
            throw new Error(`attach-mode local plane endpoint ${endpoint} on ${base} did not prove ${serverName} Streamable HTTP MCP (status=${status ?? 'unknown'})`)
        }
    }

    if (sawAuthChallenge) {
        let nonMcpResponse;

        try {
            nonMcpResponse = await fetchFn(`${base}/__neo-attach-probe-non-mcp__`, {
                body    : initBody,
                headers : {
                    accept        : 'application/json, text/event-stream',
                    'content-type': 'application/json'
                },
                method  : 'POST',
                redirect: 'error',
                signal  : AbortSignal.timeout(timeoutMs)
            })
        } catch (error) {
            throw new Error(`attach-mode local plane ingress probe on ${base} failed: ${error?.message ?? error}`)
        }

        if (nonMcpResponse?.redirected) {
            await nonMcpResponse?.body?.cancel?.().catch(() => {});
            throw new Error(`attach-mode local plane ingress probe on ${base} redirected off the validated loopback origin`)
        }

        const nonMcpStatus = nonMcpResponse?.status;

        await nonMcpResponse?.body?.cancel?.().catch(() => {});

        if (nonMcpStatus !== 404) {
            throw new Error(`attach-mode local plane ingress on ${base} did not prove path-routed MCP endpoints (non-MCP probe status=${nonMcpStatus ?? 'unknown'})`)
        }
    }

    return {
        localPlaneBase: base,
        planeEnv      : {NEO_FLEET_LOCAL_PLANE_BASE: base}
    }
}

/**
 * @summary Polls a loopback port until it accepts a connection or the deadline passes. The smoke
 * uses it to let the supervised organism SETTLE (the isolated Chroma actually serving on the
 * allocated port — live evidence the data moved with the port) before quitting: group-SIGTERM
 * into a mid-startup child is the one path that legitimately needs force-escalation, and a
 * graceful-teardown gate must not measure that race.
 * @param {Object} options
 * @param {Number|String} options.port
 * @param {String} [options.host='127.0.0.1'] See {@link probePort} — bind-family matters.
 * @param {Number} [options.timeoutMs=30000]
 * @param {Number} [options.pollMs=300]
 * @param {Function} [options.probePortFn=probePort] Injection seam for tests.
 * @returns {Promise<Boolean>} true when the port started listening within the deadline.
 */
export async function awaitPortListening({port, host = '127.0.0.1', timeoutMs = 30000, pollMs = 300, probePortFn = probePort}) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        if (await probePortFn({host, port})) {
            return true
        }

        await new Promise(resolve => setTimeout(resolve, pollMs))
    }

    return false
}

/**
 * @summary The counterpart of {@link awaitPortListening}: polls until nothing accepts on the port.
 * @param {Object} options
 * @param {Number|String} options.port
 * @param {Number} [options.timeoutMs=3000]
 * @param {Number} [options.pollMs=100]
 * @param {Function} [options.probePortFn=probePort] Injection seam for tests.
 * @returns {Promise<Boolean>} true when the port was released within the deadline.
 */
export async function awaitPortReleased({port, timeoutMs = 3000, pollMs = 100, probePortFn = probePort}) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        if (!await probePortFn({port})) {
            return true
        }

        await new Promise(resolve => setTimeout(resolve, pollMs))
    }

    return false
}

function groupAlive(pgid, killFn) {
    try {
        killFn(-pgid, 0);
        return true
    } catch (error) {
        return false
    }
}

/**
 * @summary Settle-or-reject FULL-TREE teardown of one detached child: SIGINT to the process
 * GROUP (every descendant gets it — the orchestrator's own children included), a bounded grace
 * poll for group-empty, SIGKILL escalation to the group, and a final group-empty verdict. The
 * promise always settles with what actually happened so a caller can gate an exit code on
 * `forced === false && groupEmpty === true`.
 *
 * SIGINT, not SIGTERM, is the graceful rung — measured, not assumed: the chromadb npm wrapper
 * ignores group-SIGTERM indefinitely (40s+) but exits cleanly on SIGINT within milliseconds
 * (terminal Ctrl-C semantics), and every supervised entry (orchestrator daemon, fleet server)
 * registers SIGINT and SIGTERM identically.
 * @param {import('node:child_process').ChildProcess|{pid: Number}} child
 * @param {Object} [options]
 * @param {Number} [options.graceMs=BRAIN_SHUTDOWN_GRACE_MS]
 * @param {Number} [options.marginMs=BRAIN_SHUTDOWN_MARGIN_MS]
 * @param {Number} [options.shutdownBudgetMs]
 * @param {Number} [options.pollMs=200]
 * @param {Function} [options.killFn=process.kill] Injection seam for tests.
 * @returns {Promise<{exited: Boolean, forced: Boolean, groupEmpty: Boolean}>}
 */
export async function stopBrainChild(child, {graceMs = BRAIN_SHUTDOWN_GRACE_MS, marginMs = BRAIN_SHUTDOWN_MARGIN_MS, shutdownBudgetMs, pollMs = 200, killFn = process.kill} = {}) {
    const pgid = child.pid;

    if (!groupAlive(pgid, killFn)) {
        return {exited: true, forced: false, groupEmpty: true}
    }

    try {
        killFn(-pgid, 'SIGINT')
    } catch (error) {
        // Group vanished between the probe and the signal.
    }

    const
        effectiveGraceMs = Math.max(graceMs, Number.isFinite(shutdownBudgetMs) && shutdownBudgetMs > 0 ? shutdownBudgetMs + marginMs : 0),
        deadline         = Date.now() + effectiveGraceMs;

    while (Date.now() < deadline) {
        if (!groupAlive(pgid, killFn)) {
            return {exited: true, forced: false, groupEmpty: true}
        }

        await new Promise(resolve => setTimeout(resolve, pollMs))
    }

    try {
        killFn(-pgid, 'SIGKILL')
    } catch (error) {}

    // SIGKILL is not interceptable; give the kernel a bounded beat to reap the group.
    const killDeadline = Date.now() + 2000;

    while (Date.now() < killDeadline && groupAlive(pgid, killFn)) {
        await new Promise(resolve => setTimeout(resolve, pollMs))
    }

    return {exited: true, forced: true, groupEmpty: !groupAlive(pgid, killFn)}
}

/**
 * @summary Registers one owned child for teardown, routing Brain-health observation by the
 * entry's `observeBrain` flag. Teardown ownership is UNCONDITIONAL — every registered entry
 * joins the drain list (§2.1.1 one lifecycle owner) — while tray/whole-Brain-health observation
 * attaches only for organism children (`observeBrain !== false`). A UI-mode fleet transport is
 * drain-owned but never a Brain claim: its faults surface through the diagnostic sink and the
 * cockpit's own fail-closed reads, never through whole-Brain health — the tray reports the
 * organism, not the UI's transport convenience.
 * @param {Object} options
 * @param {Object[]} options.children The owner's drain list.
 * @param {Object} options.entry `{child, label, observeBrain=true, ...}` — the child record.
 * @param {Function} options.watch Attaches Brain-health observation (error/exit → degraded).
 * @param {Function} [options.onUnobservedExit] Diagnostic-only sink for unobserved children's
 *     error/exit — visibility without health mutation.
 * @returns {Object} The registered entry.
 */
export function registerOwnedChild({children, entry, watch, onUnobservedExit = null}) {
    children.push(entry);

    if (entry.observeBrain === false) {
        if (onUnobservedExit) {
            entry.child.once('error', error => onUnobservedExit(`${entry.label ?? 'child'}: error ${String(error?.message ?? error ?? 'unknown')}`));
            entry.child.once('exit', (code, signal) => onUnobservedExit(`${entry.label ?? 'child'}: ${signal ? `exit signal ${signal}` : `exit code ${code}`}`))
        }
    } else {
        entry.unwatch = watch(entry.child, entry.label) ?? null
    }

    return entry
}

/**
 * @summary The UI-only transport composition: probe-then-route across the three fail-honest
 * outcomes, with every collaborator injectable so the OWNER COMPOSITION itself is witnessable —
 * not just its parts. The routing invariants this function owns:
 * - **reuse** (port held + canonical same-bearer/viewer proof): adopt; `spawn`/`registerChild`
 *   are NEVER invoked.
 * - **foreign-listener** (port held, proof refused): `up: false` with the named refusal routed to
 *   `onOutcome` AND carried on the outcome's `reason` (the cockpit banner renders the named
 *   case); NEVER adopt, NEVER spawn — and never throw: a UI window must not brick on a
 *   squatted port.
 * - **spawn** (port free): the child registers `observeBrain: false` BY THE COMPOSITION — the
 *   ownership≠observation invariant is wired here, not left to the caller — then real wire
 *   readiness gates `up: true`.
 * @param {Object} options
 * @param {String} options.productRoot Absolute product root holding the installed public Fleet entry.
 * @param {String} options.bearerToken The shell-held process bearer the spawned/probed transport must match.
 * @param {Number} options.fleetPort Loopback fleet port.
 * @param {String|null} [options.agentIdentityNodeId] Viewer claim for the reuse probe.
 * @param {String} [options.repoRoot=resolveAgentOsRuntimeRoot()]
 * @param {Function} [options.probePortFn=probePort] Raw occupancy probe (cheap, first).
 * @param {Function} [options.probeServingFn=probeFleetServing] Canonical-identity reuse probe.
 * @param {Function} options.spawn `({fleetPort}) => child` — starts the owned transport.
 * @param {Function} options.registerChild Owner registration (`registerOwnedChild` wiring).
 * @param {Function} options.awaitReady Real wire-readiness gate.
 * @param {Function} [options.onOutcome] Diagnostic sink, one line per outcome.
 * @returns {Promise<{fleetPort: Number, mode: 'reuse'|'spawn'|'foreign-listener', reason?: String, up: Boolean}>}
 */
export async function resolveUiFleetTransport({
    productRoot,
    bearerToken,
    fleetPort,
    agentIdentityNodeId = null,
    repoRoot = resolveAgentOsRuntimeRoot(),
    probePortFn = probePort,
    probeServingFn = probeFleetServing,
    spawn,
    registerChild,
    awaitReady,
    onOutcome = () => {}
}) {
    if (await probePortFn({port: fleetPort})) {
        const probe = await probeServingFn({agentIdentityNodeId, bearerToken, port: fleetPort, productRoot, repoRoot});

        if (probe.reusable === true) {
            onOutcome(`reuse fleetPort=${fleetPort}`);
            return {fleetPort, mode: 'reuse', up: true}
        }

        const reason = probe.reason || 'listener did not prove canonical Fleet identity';

        onOutcome(`foreign-listener fleetPort=${fleetPort} reason=${reason}`);
        // The refusal travels IN the outcome, not only the log: the cockpit's banner renders the
        // named case ("another fleet server holds the port"), so the shell log must not be the
        // only place the reason exists.
        return {fleetPort, mode: 'foreign-listener', reason, up: false}
    }

    const child = spawn({fleetPort});

    registerChild({child, label: 'fleet', observeBrain: false});
    await awaitReady({bearerToken, child, port: fleetPort, productRoot, repoRoot});
    onOutcome(`spawn fleetPort=${fleetPort}`);
    return {fleetPort, mode: 'spawn', up: true}
}

/**
 * @summary Tears down every supervised child (fleet first — it consumes the orchestrator's
 * organism, so reverse-dependency order) and reports per-child.
 * @param {Object[]} children `{label, child}` entries.
 * @param {Object} [options] Passed through to {@link stopBrainChild}.
 * @returns {Promise<Object>} label → stop report
 */
export async function stopBrainTree(children, options = {}) {
    const report = {};

    for (const {label, child} of [...children].reverse()) {
        report[label] = await stopBrainChild(child, options)
    }

    return report
}

/**
 * @summary Persists the process groups of a SMOKE run with checkout + process-instance identity
 * so a crashed harness's next run can sweep only its own leftovers (the crash path bypasses
 * will-quit). A PGID or program name is not ownership evidence: the OS reuses ids and every clone
 * runs the same scripts. Product own-mode leftovers are deliberately NOT recorded: a still-live
 * default-paths Brain is attached to next boot.
 * @param {Object} options
 * @param {String} options.isolationRoot
 * @param {Object[]} options.children `{pgid, entry, ownershipToken}` per supervised group leader.
 * @param {Number} [options.bridgePort] The run's Bridge port, where its Fleet may have started a Bridge
 * outside every recorded group.
 */
export function writeRunState({isolationRoot, children, bridgePort}) {
    fs.mkdirSync(isolationRoot, {recursive: true});
    fs.writeFileSync(path.join(isolationRoot, 'run-state.json'), JSON.stringify({bridgePort, children}), 'utf8')
}

/**
 * @summary Stops the Neural Link Bridge a smoke's Fleet started on the run's own port. The Fleet starts
 * it detached, a process group of its own, so no group teardown reaches it. Only a listener running
 * `run-bridge.mjs` is stopped; anything else on the port is reported and left alone.
 * @param {Object} options
 * @param {Number} options.port The run's allocated Bridge port.
 * @param {Function} [options.listenersFn] port → listening pids. Injection seam for tests.
 * @param {Function} [options.commandFn] pid → command line, '' when gone. Injection seam for tests.
 * @param {Function} [options.killFn=process.kill] Injection seam for tests.
 * @returns {{foreign: Number[], port: Number, stopped: Number[]}}
 */
export function stopRunBridge({port, listenersFn = listeningPids, commandFn = readProcessCommand, killFn = process.kill}) {
    const report = {foreign: [], port, stopped: []};

    for (const pid of listenersFn(port)) {
        if (!/(?:^|\/)run-bridge\.mjs(?:\s|$)/.test(commandFn(pid))) {
            report.foreign.push(pid);
            continue
        }

        try {
            killFn(pid, 'SIGKILL');
            report.stopped.push(pid)
        } catch (error) {}
    }

    return report
}

function listeningPids(port) {
    try {
        return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).toString().split('\n').map(Number).filter(pid => pid > 1)
    } catch (error) {
        // lsof exits 1 when nothing listens
        return []
    }
}

function readProcessCommand(pid) {
    try {
        return execFileSyncCommand(pid)
    } catch (error) {
        return ''
    }
}

/**
 * @summary Clears the persisted run-state after a CLEAN teardown. Without this, the record
 * outlives the run and a later sweep would signal whatever now owns the recycled ids.
 * @param {Object} options
 * @param {String} options.isolationRoot
 */
export function clearRunState({isolationRoot}) {
    try {
        fs.unlinkSync(path.join(isolationRoot, 'run-state.json'))
    } catch (error) {
        // Nothing persisted — already clean.
    }
}

/**
 * @summary Sweeps a prior CRASHED smoke run's process groups only after re-proving both checkout
 * and process-instance identity: the current command must carry the recorded absolute entry and
 * per-spawn argv token. Missing/legacy identity and recycled groups fail closed without signaling.
 * The state file is cleared either way. No-op when no state exists.
 * @param {Object} options
 * @param {String} options.isolationRoot
 * @param {Function} [options.killFn=process.kill] Injection seam for tests.
 * @param {Function} [options.commandFn] pid → current command line ('' when gone). Injection seam for tests.
 * @param {Function} [options.listenersFn] port → listening pids, for the recorded Bridge port. Injection seam for tests.
 * @returns {Number[]} pgids that were alive, identity-verified, and killed, the run's Bridge included.
 */
export function sweepStaleRunState({isolationRoot, killFn = process.kill, commandFn = null, listenersFn = listeningPids}) {
    const
        runStateFile = path.join(isolationRoot, 'run-state.json'),
        readCommand  = commandFn ?? readProcessCommand,
        swept        = [];

    let bridgePort = null,
        children   = [];

    try {
        const parsed = JSON.parse(fs.readFileSync(runStateFile, 'utf8'));

        bridgePort = Number.isInteger(parsed?.bridgePort) ? parsed.bridgePort : null;
        children   = Array.isArray(parsed?.children) ? parsed.children : []
    } catch (error) {
        clearRunState({isolationRoot});
        return swept
    }

    for (const record of children) {
        if (!record || typeof record !== 'object') {
            continue
        }

        const {pgid, entry, ownershipToken} = record;

        if (
            !Number.isInteger(pgid)
            || pgid <= 1
            || typeof entry !== 'string'
            || !path.isAbsolute(entry)
            || typeof ownershipToken !== 'string'
            || ownershipToken.length === 0
            || /\s/.test(ownershipToken)
            || !groupAlive(pgid, killFn)
        ) {
            continue
        }

        const command = readCommand(pgid);

        // BOTH adjacent argv observations are required. Absolute entry separates sibling
        // checkouts; the unique token separates later spawns. Boundary matching prevents a path
        // or token that merely contains the recorded value from authorizing destruction.
        if (!commandCarriesHarnessIdentity({command, entry, ownershipToken})) {
            continue
        }

        try {
            killFn(-pgid, 'SIGKILL');
            swept.push(pgid)
        } catch (error) {}
    }

    // A detached Bridge leads its own group, so its pid is its pgid
    bridgePort && swept.push(...stopRunBridge({commandFn: readCommand, killFn, listenersFn, port: bridgePort}).stopped);

    clearRunState({isolationRoot});
    return swept
}

function execFileSyncCommand(pid) {
    return execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command=']).toString().trim()
}

function commandCarriesHarnessIdentity({command, entry, ownershipToken}) {
    const
        escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        entryArg     = escapeRegExp(entry),
        ownerArg     = escapeRegExp(`--neo-harness-owner=${ownershipToken}`);

    return new RegExp(`(?:^|\\s)${entryArg}\\s+${ownerArg}(?:\\s|$)`).test(command)
}
