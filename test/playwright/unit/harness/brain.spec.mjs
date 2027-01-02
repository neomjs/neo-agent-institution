import {expect, test}                                                from '@playwright/test';
import {execFileSync}                                                from 'node:child_process';
import crypto                                                        from 'node:crypto';
import {EventEmitter, once}                                          from 'node:events';
import {mkdtemp, rm, symlink}                                        from 'node:fs/promises';
import {readFileSync, writeFileSync, mkdirSync, existsSync}          from 'node:fs';
import http                                                          from 'node:http';
import {createRequire}                                               from 'node:module';
import net                                                           from 'node:net';
import {homedir, tmpdir}                                             from 'node:os';
import path                                                          from 'node:path';
import {fileURLToPath, pathToFileURL}                                from 'node:url';
import {createFleetWireResponse, FLEET_WIRE_RESPONSE_STATES}         from 'neo-agent-brain/fleet-contract';
import {launchedPlaneRecord, planeEnvFragment, probePlaneCredential} from '../../../../harness/planeConfig.mjs';
import {PLANE_CREDENTIAL_FD}                                         from '../../../../harness/planeCredentialPipe.mjs';
import {resolvePlaneMemberEnv}                                       from '../../../../harness/fixturePlane.mjs';
import {
    allocatePort,
    assertIsolatedProfile,
    assertLocalPlanePortFree,
    awaitFleetReady,
    awaitHttpMcpChildReady,
    awaitOrchestratorReady,
    awaitReadyMarker,
    BRAIN_SHUTDOWN_GRACE_MS,
    BRAIN_SHUTDOWN_MARGIN_MS,
    bootOwnModeLocalPlane,
    buildBrainProfile,
    buildOwnModeMcpEnv,
    buildPackagedBrainEnv,
    clearRunState,
    DEFAULT_LOCAL_PLANE_PORT,
    detectLiveBrain,
    drainSupervisedBrainChildren,
    FLEET_BEARER_FD,
    FLEET_BEARER_FD_ENV,
    FLEET_SERVER_ENTRY,
    KNOWLEDGE_BASE_SERVER_ENTRY,
    MEMORY_CORE_SERVER_ENTRY,
    ORCHESTRATOR_ENTRY,
    OWNER_MARKER_STRIP,
    loadFleetRuntimeContracts,
    loadOwnModeContracts,
    localPlanePortHeldRefusal,
    probeFleetServing,
    probePort,
    registerOwnedChild,
    resolveAgentOsRuntimeRoot,
    resolveAttachLocalPlaneBase,
    resolveBrainPaths,
    resolveHostTenantFamilyRosterPath,
    resolveLocalPlaneBind,
    resolveLocalPlanePort,
    resolveProductBrainPlan,
    besidePlaneRefusal,
    bootFailureCause,
    bootFleetWithPlaneRecovery,
    fleetReadyOrPlaneRefusal,
    markTransportStarting,
    PLANE_REFUSAL_DETAIL_MAX,
    PLANE_STARTING_RETRY_MS,
    planeProbeCause,
    planeRefusal,
    readTransportFact,
    resolveRealPath,
    resolveSmokeRoot,
    resolveUiFleetTransport,
    RETRYABLE_BOOT_REFUSALS,
    retryBrainBoot,
    runBrainScript,
    runtimePlaneCause,
    settleBrainBootAttempt,
    RUNTIME_VERIFICATION_FD,
    RUNTIME_VERIFICATION_FD_ENV,
    startBrainChild,
    startTransportFact,
    stopBrainChild,
    stopBrainTree,
    stopRunBridge,
    sweepStaleRunState,
    typePlaneRefusal,
    writeRunState
} from '../../../../harness/brain.mjs';

const productRoot = fileURLToPath(new URL('../../../../', import.meta.url));

/**
 * A stub supervised child: EventEmitter shape matching the ChildProcess surface the lifecycle
 * contract consumes (stdout stream, exit/error events, pid, exitCode).
 */
function createFakeChild({pid = 4242} = {}) {
    const child = new EventEmitter();

    child.pid      = pid;
    child.exitCode = null;
    child.stdout   = new EventEmitter();
    child.stderr   = new EventEmitter();

    child.emitLine = line => child.stdout.emit('data', Buffer.from(line + '\n'));
    child.exit     = (code = 0, signal = null) => {
        child.exitCode = code;
        child.emit('exit', code, signal)
    };

    return child
}

/**
 * A stub process-group registry backing an injected killFn: signal 0 probes liveness (throws
 * ESRCH when the group is gone), SIGINT/SIGKILL transition it per the scenario. Signals must
 * arrive group-addressed (negative pid) — that IS the descendant-ownership contract.
 */
function createFakeGroup({pid, diesOn}) {
    const state = {alive: true, signals: []};

    state.killFn = (target, signal) => {
        if (target !== -pid && signal !== 0) {
            throw new Error(`expected group-addressed signal, got target=${target}`)
        }

        if (!state.alive) {
            const error = new Error('ESRCH');
            error.code  = 'ESRCH';
            throw error
        }

        if (signal !== 0) {
            state.signals.push(signal);

            if (diesOn.includes(signal)) {
                state.alive = false
            }
        }

        return true
    };

    return state
}

/**
 * @summary Creates disjoint installed-public and private-runtime module fixtures, or both at the
 * same explicitly supplied packaged root. The stale runtime wire path fails if accidentally loaded.
 * Every module answers with the name of the root it was LOADED from, read off its own location:
 * the source text is a constant, and no value is ever built into code.
 * @param {String} root
 * @param {Object} options
 * @param {Boolean} [options.product=false]
 * @param {Boolean} [options.runtime=false]
 */
function writeFleetRootFixture(root, {product = false, runtime = false}) {
    const modules = {
        ...(product && {
            'node_modules/neo-agent-brain/src/fleet/contract/index.mjs': [
                "const tag = new URL('../../../../../', import.meta.url).pathname.split('/').at(-2);",
                'export const FLEET_WIRE_METHODS = [tag];',
                'export const FLEET_WIRE_RESPONSE_STATES = {ok: tag};',
                ...['createFleetWireOffer', 'createFleetWireRequest', 'createFleetWireResponse', 'inspectFleetWireResponse']
                    .map(name => `export const ${name} = () => tag;`)
            ].join('\n')
        }),
        ...(runtime && {
            'ai/graph/normalizeAgentIdentityNodeId.mjs': 'export const normalizeAgentIdentityNodeId = value => value;',
            'ai/services/fleet/fleetLaunchContract.mjs': [
                "const tag = new URL('../../../', import.meta.url).pathname.split('/').at(-2);",
                'export const FLEET_CREDENTIAL_METHODS = [tag];',
                'export const probeExistingFleetServer = () => tag;',
                'export const resolveFleetBearer = () => tag;'
            ].join('\n'),
            'src/fleet/contract/wire.mjs': "throw new Error('runtime vocabulary must not be imported');"
        })
    };

    for (const [relativePath, source] of Object.entries(modules)) {
        const target = path.join(root, relativePath);

        mkdirSync(path.dirname(target), {recursive: true});
        writeFileSync(target, source, 'utf8')
    }
}

test.describe('harness brain lifecycle', () => {
    const
        agentIdentityNodeId = '@neo-gpt-emmy',
        bearerToken         = 'A'.repeat(43);

    let workDir;

    test.beforeEach(async () => {
        workDir = await mkdtemp(path.join(tmpdir(), 'neo-harness-brain-'))
    });

    test.afterEach(async () => {
        await rm(workDir, {force: true, recursive: true})
    });

    test('checkout runtime authority is explicit, absolute, and never inferred from Institution cwd', () => {
        expect(() => resolveAgentOsRuntimeRoot({})).toThrow(/NEO_AGENTOS_RUNTIME_ROOT/);
        expect(() => resolveAgentOsRuntimeRoot({NEO_AGENTOS_RUNTIME_ROOT: '../neo-agent-brain'}))
            .toThrow(/absolute/);
        expect(resolveAgentOsRuntimeRoot({NEO_AGENTOS_RUNTIME_ROOT: workDir})).toBe(path.resolve(workDir))
    });

    test('resolveBrainPaths bootstraps the Engine from the neo.mjs package the Brain root serves, never from a Brain-root ./src', async () => {
        // The Brain root has no src/Neo.mjs since the split: its daemons import the Engine from
        // the `neo.mjs` package in their own node_modules, after `dotenv/config`. The resolver is
        // the same process shape, so it mirrors that bootstrap line for line.
        const
            calls      = [],
            execFileFn = (file, args, options, callback) => {
                calls.push({args, options});
                callback(null, JSON.stringify({fleetPlaneBase: 'http://127.0.0.1:3102'}), '')
            },
            resolved   = await resolveBrainPaths({env: {NEO_FLEET_PLANE_BASE: 'http://127.0.0.1:3102'}, execFileFn, repoRoot: workDir}),
            [{args, options}] = calls;

        expect(resolved).toEqual({fleetPlaneBase: 'http://127.0.0.1:3102'});
        expect(args.slice(0, 2)).toEqual(['--input-type=module', '-e']);
        expect(args[2].split('\n').slice(0, 5)).toEqual([
            "import 'dotenv/config';",
            "import Neo from 'neo.mjs/src/Neo.mjs';",
            "import * as core from 'neo.mjs/src/core/_export.mjs';",
            "import InstanceManager from 'neo.mjs/src/manager/Instance.mjs';",
            "import AiConfig from './ai/config.mjs';"
        ]);
        expect(args[2]).not.toMatch(/from '\.\/src\//);
        expect(options.cwd).toBe(workDir);
        expect(options.env.NEO_FLEET_PLANE_BASE).toBe('http://127.0.0.1:3102');
    });

    test('resolveBrainPaths rejects with the child\'s stderr on failure and names non-JSON output', async () => {
        const failing = (file, args, options, callback) => callback(new Error('exit 1'), '', 'ERR_MODULE_NOT_FOUND: src/Neo.mjs'),
              garbled = (file, args, options, callback) => callback(null, 'not json', '');

        await expect(resolveBrainPaths({execFileFn: failing, repoRoot: workDir})).rejects.toThrow(/config resolver failed: ERR_MODULE_NOT_FOUND/);
        await expect(resolveBrainPaths({execFileFn: garbled, repoRoot: workDir})).rejects.toThrow(/non-JSON: not json/);
    });

    test('resolveBrainPaths resolves every supervised leaf against a real Brain root (NEO_AGENTOS_RUNTIME_ROOT)', async () => {
        test.skip(!process.env.NEO_AGENTOS_RUNTIME_ROOT, 'live arm: set NEO_AGENTOS_RUNTIME_ROOT to an installed Brain checkout');

        const resolved = await resolveBrainPaths({repoRoot: resolveAgentOsRuntimeRoot(process.env)});

        expect(Object.keys(resolved).sort()).toEqual([
            'backupPath', 'chromaDataDir', 'chromaPort', 'dbPath', 'fleetAgentsRoot', 'fleetDataDir', 'fleetPlaneBase', 'orchestratorDataDir'
        ]);
        expect(path.isAbsolute(resolved.dbPath)).toBe(true);
        expect(Number.isInteger(Number(resolved.chromaPort))).toBe(true);
    });

    test('Fleet contracts keep the public product and private runtime roots independent, cache both, and support the explicit packaged same-root case', async () => {
        const
            productA = path.join(workDir, 'product-a'),
            productB = path.join(workDir, 'product-b'),
            runtimeA = path.join(workDir, 'runtime-a'),
            runtimeB = path.join(workDir, 'runtime-b'),
            packaged = path.join(workDir, 'packaged');

        for (const root of [productA, productB]) writeFleetRootFixture(root, {product: true});
        for (const root of [runtimeA, runtimeB]) writeFleetRootFixture(root, {runtime: true});
        writeFleetRootFixture(packaged, {product: true, runtime: true});

        const first = loadFleetRuntimeContracts({productRoot: productA, runtimeRoot: runtimeA});

        expect(loadFleetRuntimeContracts({productRoot: productA, runtimeRoot: runtimeA})).toBe(first);

        const contracts = await first;

        expect(contracts.FLEET_WIRE_METHODS).toEqual(['product-a']);
        expect(contracts.FLEET_CREDENTIAL_METHODS).toEqual(['runtime-a']);
        expect(contracts.resolveFleetBearer()).toBe('runtime-a');
        expect(contracts.normalizeAgentIdentityNodeId('@viewer')).toBe('@viewer');

        const otherProduct = await loadFleetRuntimeContracts({productRoot: productB, runtimeRoot: runtimeA});
        const otherRuntime = await loadFleetRuntimeContracts({productRoot: productA, runtimeRoot: runtimeB});

        expect(otherProduct.FLEET_WIRE_METHODS).toEqual(['product-b']);
        expect(otherProduct.FLEET_CREDENTIAL_METHODS).toEqual(['runtime-a']);
        expect(otherRuntime.FLEET_WIRE_METHODS).toEqual(['product-a']);
        expect(otherRuntime.FLEET_CREDENTIAL_METHODS).toEqual(['runtime-b']);

        const assembled = await loadFleetRuntimeContracts({productRoot: packaged, runtimeRoot: packaged});

        expect(assembled.FLEET_WIRE_METHODS).toEqual(['packaged']);
        expect(assembled.FLEET_CREDENTIAL_METHODS).toEqual(['packaged'])
    });

    test('Fleet contract roots reject omission, relative values, swapping and a missing installed public entry without using the runtime vocabulary', async () => {
        const
            productRoot = path.join(workDir, 'product'),
            runtimeRoot = path.join(workDir, 'runtime');

        writeFleetRootFixture(productRoot, {product: true});
        writeFleetRootFixture(runtimeRoot, {runtime: true});

        expect(() => loadFleetRuntimeContracts({runtimeRoot})).toThrow(/absolute productRoot/);
        expect(() => loadFleetRuntimeContracts({productRoot})).toThrow(/absolute runtimeRoot/);
        expect(() => loadFleetRuntimeContracts({productRoot: 'relative', runtimeRoot})).toThrow(/absolute productRoot/);
        expect(() => loadFleetRuntimeContracts({productRoot, runtimeRoot: 'relative'})).toThrow(/absolute runtimeRoot/);

        await expect(loadFleetRuntimeContracts({productRoot: runtimeRoot, runtimeRoot: productRoot}))
            .rejects.toMatchObject({code: 'ERR_MODULE_NOT_FOUND'});
        await expect(loadFleetRuntimeContracts({productRoot: path.join(workDir, 'missing'), runtimeRoot}))
            .rejects.toMatchObject({code: 'ERR_MODULE_NOT_FOUND'})
    });

    test('buildBrainProfile binds every mutable path under the isolation root and gates every side lane off', () => {
        const profile = buildBrainProfile({bridgePort: 18502, chromaPort: 18500, fleetPort: 18501, isolationRoot: workDir});

        for (const leafName of [
            'NEO_AI_DB_PATH',
            'NEO_AI_ORCHESTRATOR_DIR',
            'NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH',
            'NEO_BACKUP_PATH',
            'NEO_CHROMA_DATA_DIR_TEST',
            'NEO_CONCEPTS_DIR',
            'NEO_FLEET_AGENTS_ROOT',
            'NEO_FLEET_DATA_DIR',
            'NEO_KB_EMBEDDING_RESUME_STATE_DIR',
            'NEO_KB_LOG_PATH',
            'NEO_MEMORY_DB_PATH_TEST',
            'NEO_MEMORY_LOG_PATH',
            'NEO_MEMORY_WAL_DIR_TEST',
            'NEO_REM_RUN_STATE_DIR',
            'NEO_TELEMETRY_DB_PATH_TEST',
            'NEO_TENANT_FAMILY_ROSTER_PATH'
        ]) {
            expect(profile[leafName].startsWith(workDir + path.sep), leafName).toBe(true)
        }

        expect(profile.UNIT_TEST_MODE).toBe('1');
        expect(profile.NEO_CHROMA_PORT_TEST).toBe('18500');
        expect(profile.NEO_FLEET_PLANE_BASE).toBe('');
        expect(profile.NEO_FLEET_PLANE_BEARER).toBe('');
        expect(profile.NEO_FLEET_PORT).toBe('18501');
        // the Fleet settles, and may start, its Bridge on the run's port, never on the operator's 8081
        expect(profile.NEO_NL_PORT).toBe('18502');

        // Every gate leaf is OFF — an ungated port-bearing task can reap live listeners
        // (ProcessSupervisorService.reconcileSingletonPort), so this list is a safety contract.
        const gates = Object.entries(profile).filter(([name]) => name.endsWith('_ENABLED'));

        expect(gates.map(([name]) => name).sort()).toEqual([
            'NEO_DEPLOYMENT_STATE_BRIDGE_ENABLED',
            'NEO_ORCHESTRATOR_CORPUS_PROJECTION_ENABLED',
            'NEO_ORCHESTRATOR_DEV_SERVER_ENABLED',
            'NEO_ORCHESTRATOR_EMBED_DAEMON_ENABLED',
            'NEO_ORCHESTRATOR_GOLDEN_PATH_REPO_ENRICHMENT_ENABLED',
            'NEO_ORCHESTRATOR_GRAPHLOG_COMPACTION_ENABLED',
            'NEO_ORCHESTRATOR_KB_SYNC_ENABLED',
            'NEO_ORCHESTRATOR_LMS_ENABLED',
            'NEO_ORCHESTRATOR_MESSAGE_DAEMON_ENABLED',
            'NEO_ORCHESTRATOR_MLX_ENABLED',
            'NEO_ORCHESTRATOR_NL_BRIDGE_ENABLED',
            'NEO_ORCHESTRATOR_OLLAMA_ENABLED',
            'NEO_ORCHESTRATOR_PRIMARY_DEV_SYNC_ENABLED',
            'NEO_ORCHESTRATOR_SWARM_HEARTBEAT_ENABLED'
        ]);
        gates.forEach(([, value]) => expect(value).toBe('0'))
    });

    test('a diagnostic run roots itself in the per-user temp dir when packaged, stable across runs', async () => {
        const
            harnessDir = '/checkout/harness',
            tempDir    = path.join(tmpdir(), 'user-temp'),
            linked     = await mkdtemp(path.join(tmpdir(), 'smoke-root-'));

        // packaged: the temp dir, never derived from userData; the same path every run, so the sweep finds a crashed run
        expect(resolveSmokeRoot({env: {}, harnessDir, packaged: true, tempDir})).toBe(resolveRealPath(path.join(tempDir, 'neo-harness-smoke')));
        expect(resolveSmokeRoot({env: {}, harnessDir, packaged: true, tempDir})).toBe(resolveSmokeRoot({env: {}, harnessDir, packaged: true, tempDir}));

        // ...by its real path: the Brain's custody refuses a root whose realpath differs, and macOS serves its temp
        // dir through the `/var` → `/private/var` link
        try {
            mkdirSync(path.join(linked, 'real'));
            await symlink(path.join(linked, 'real'), path.join(linked, 'link'));

            expect(resolveSmokeRoot({env: {}, harnessDir, packaged: true, tempDir: path.join(linked, 'link')}))
                .toBe(path.join(resolveRealPath(linked), 'real', 'neo-harness-smoke'))
        } finally {
            await rm(linked, {force: true, recursive: true})
        }
        // checkout: the gitignored `.brain/smoke` beside the harness
        expect(resolveSmokeRoot({env: {}, harnessDir, packaged: false, tempDir})).toBe(path.join(harnessDir, '.brain', 'smoke'));
        // an explicit root wins in both modes
        expect(resolveSmokeRoot({env: {NEO_HARNESS_BRAIN_ROOT: '/pinned'}, harnessDir, packaged: true, tempDir})).toBe('/pinned');
        expect(resolveSmokeRoot({env: {NEO_HARNESS_BRAIN_ROOT: '/pinned'}, harnessDir, packaged: false, tempDir})).toBe('/pinned')
    });

    test('a refusal beside a running plane is typed, and only it names a cause', () => {
        const refusal = besidePlaneRefusal(8000);

        expect(refusal.message).toContain('a plane already runs on this machine (Chroma holds localhost:8000)');
        expect(bootFailureCause(refusal)).toEqual({detail: 'Chroma holds localhost:8000', source: 'organism-beside-plane'});
        expect(bootFailureCause(new Error('fleet port 8083 cannot be reused')), 'any other failure stays generic').toBeNull();
        expect(bootFailureCause(null)).toBeNull()
    });

    test('a plane refusal quotes the fleet child\'s last line, bounded, and never one that carries a secret', () => {
        const
            line    = '[fleet] plane mode refused (http://127.0.0.1:3102): plane identity mismatch — fix fleet.planeBase / fleet.planeBearer, or empty the base for in-process mode.',
            refusal = planeRefusal(line, ['fleet-bearer-secret']);

        expect(refusal.code).toBe('plane-refused');
        expect(refusal.detail).toBe(line);
        expect(refusal.message).toContain('plane identity mismatch');
        expect(bootFailureCause(refusal)).toEqual({detail: line, source: 'plane-refused'});
        expect(planeRefusal('x'.repeat(500)).detail).toHaveLength(PLANE_REFUSAL_DETAIL_MAX);
        expect(planeRefusal('Authorization: Bearer fleet-bearer-secret', ['fleet-bearer-secret']).detail, 'a line carrying a secret is dropped, not shown').toBeNull();
        expect(planeRefusal(null).detail).toBeNull()
    });

    test('only a plane-attach fleet child that exited before ready is a plane refusal, quoted once its output has closed', async () => {
        const failure = new Error('fleet transport exited before ready (code=1 signal=null)');

        await expect(fleetReadyOrPlaneRefusal({awaitReady: async () => {}, child: createFakeChild(), lastLine: () => null, mode: 'plane-attach'})).resolves.toBeUndefined();

        const ownMode = createFakeChild();

        ownMode.exitCode = 1;
        await expect(fleetReadyOrPlaneRefusal({awaitReady: async () => { throw failure }, child: ownMode, lastLine: () => 'x', mode: 'own'}), 'another mode keeps its own error').rejects.toBe(failure);

        const timeout = new Error('fleet transport did not become ready within 15000ms');

        await expect(fleetReadyOrPlaneRefusal({awaitReady: async () => { throw timeout }, child: createFakeChild(), lastLine: () => 'x', mode: 'plane-attach'}), 'a child still alive keeps its own error').rejects.toBe(timeout);

        // The refusal line lands on the output streams after `exit`: it is quoted only once `close` says they drained.
        const refused = createFakeChild();
        let   last    = null;

        refused.stdout.on('data', chunk => { last = String(chunk).trim() });

        const pending = fleetReadyOrPlaneRefusal({
            awaitReady: async () => { refused.exit(1); throw failure },
            child     : refused,
            drainMs   : 5000,
            lastLine  : () => last,
            mode      : 'plane-attach'
        });

        await new Promise(resolve => setTimeout(resolve, 20));
        refused.emitLine('[fleet] plane mode refused (http://127.0.0.1:3102): plane identity mismatch');
        refused.emit('close', 1, null);

        await expect(pending).rejects.toMatchObject({code: 'plane-refused', detail: '[fleet] plane mode refused (http://127.0.0.1:3102): plane identity mismatch'});

        const silent = createFakeChild();

        await expect(fleetReadyOrPlaneRefusal({
            awaitReady: async () => { silent.exit(1); throw failure },
            child     : silent,
            drainMs   : 20,
            lastLine  : () => null,
            mode      : 'plane-attach'
        }), 'an output that never closes is waited for a bounded time').rejects.toMatchObject({code: 'plane-refused', detail: null})
    });

    test('a refused plane-attach boot takes the cause the connect card\'s probe names', () => {
        expect(planeProbeCause({verdict: 'unreachable', identity: null}, '@ada')).toBe('plane-unreachable');
        expect(planeProbeCause({verdict: 'rejected', identity: null}, '@ada')).toBe('plane-credential-refused');
        expect(planeProbeCause({verdict: 'not-a-plane', identity: null}, '@ada')).toBe('plane-not-a-plane');
        expect(planeProbeCause({verdict: 'accepted', identity: '@grace'}, '@ada'), 'the PAT now names another account').toBe('plane-identity-changed');
        expect(planeProbeCause({verdict: 'accepted', identity: '@ada'}, '@ada'), 'the plane admits the stored account').toBe('plane-refused');
        expect(planeProbeCause({verdict: 'no-identity', identity: null}, '@ada')).toBe('plane-refused');
        expect(planeProbeCause(null, '@ada'), 'a probe that threw tells nothing apart').toBe('plane-refused')
    });

    test('while the shell runs, a refused token, another account, and an unreachable Agent OS name a cause', () => {
        expect(runtimePlaneCause({verdict: 'rejected', identity: null}, '@ada')).toBe('plane-credential-refused');
        expect(runtimePlaneCause({verdict: 'accepted', identity: '@grace'}, '@ada')).toBe('plane-identity-changed');
        expect(runtimePlaneCause({verdict: 'accepted', identity: '@ada'}, '@ada'), 'the PAT still holds').toBe(null);
        expect(runtimePlaneCause({verdict: 'unreachable', identity: null}, '@ada'), 'a plane restarting mid-session').toBe('plane-unreachable');
        expect(runtimePlaneCause({verdict: 'not-a-plane', identity: null}, '@ada')).toBe(null);
        expect(runtimePlaneCause({verdict: 'no-identity', identity: null}, '@ada')).toBe(null);
        expect(runtimePlaneCause(null, '@ada'), 'a probe that threw').toBe(null)
    });

    test('typePlaneRefusal asks the plane once with the stored record and names it by address, never by credential', async () => {
        const
            bearer      = 'SENTINEL-BEARER-4c1d',
            planeConfig = {bearer, identity: '@ada', planeBase: 'http://127.0.0.1:9'},
            line        = '[fleet] plane mode refused (http://127.0.0.1:9): plane unreachable (TypeError) — fix fleet.planeBase / fleet.planeBearer, or empty the base for in-process mode.',
            calls       = [],
            typed       = await typePlaneRefusal(planeRefusal(line, [bearer]), {
                planeConfig,
                probe: async options => {calls.push(options); return {identity: null, verdict: 'unreachable'}}
            });

        expect(calls).toEqual([{bearer, planeBase: 'http://127.0.0.1:9'}]);
        expect(typed).toMatchObject({code: 'plane-unreachable', detail: 'http://127.0.0.1:9'});
        expect(typed.message, 'the main log still gets the child\'s own line').toContain('plane unreachable (TypeError)');
        expect(bootFailureCause(typed)).toEqual({detail: 'http://127.0.0.1:9', source: 'plane-unreachable'});
        expect(JSON.stringify({cause: bootFailureCause(typed), message: typed.message})).not.toContain(bearer);

        const thrown = await typePlaneRefusal(planeRefusal(line), {planeConfig, probe: () => { throw new Error('probe broke') }});

        expect(thrown, 'a probe that throws keeps the refusal as it was').toMatchObject({code: 'plane-refused', detail: line});

        let probed = false;

        await typePlaneRefusal(planeRefusal(line), {planeConfig: null, probe: async () => { probed = true }});
        expect(probed, 'no stored record, nothing to ask').toBe(false)
    });

    test('only a launch the stored record supplied is typed; an inherited plane or PAT keeps the refusal generic', async () => {
        const
            record  = {bearer: 'stored-bearer', identity: '@ada', planeBase: 'http://127.0.0.1:9'},
            calls   = [],
            probe   = async options => {calls.push(options); return {identity: null, verdict: 'unreachable'}},
            typeFor = async (env, planeConfig = record) => (await typePlaneRefusal(planeRefusal('x'), {
                planeConfig: launchedPlaneRecord(planeConfig, planeEnvFragment({env, planeConfig})),
                probe
            })).code;

        expect(await typeFor({}), 'the record alone').toBe('plane-unreachable');
        expect(await typeFor({NEO_FLEET_PLANE_BASE: 'http://127.0.0.1:10'}), 'an inherited plane base').toBe('plane-refused');
        expect(await typeFor({NEO_FLEET_PLANE_BEARER: 'env-bearer'}), 'an inherited PAT').toBe('plane-refused');
        expect(await typeFor({}, null), 'no stored record').toBe('plane-refused');
        expect(calls, 'only the record\'s own launch reached the plane').toEqual([{bearer: 'stored-bearer', planeBase: 'http://127.0.0.1:9'}])
    });

    test('a request the real probe times out reads as unreachable, the way the connect card reads it', async () => {
        const
            timedOut = () => Promise.reject(Object.assign(new Error('The operation was aborted due to timeout'), {name: 'TimeoutError'})),
            typed    = await typePlaneRefusal(planeRefusal('x'), {
                planeConfig: {bearer: 'b', identity: '@ada', planeBase: 'http://127.0.0.1:9'},
                probe      : options => probePlaneCredential({...options, fetchFn: timedOut})
            });

        expect(typed.code).toBe('plane-unreachable')
    });

    test('the probe as a whole is bounded: a slow multi-hop answer past the deadline keeps the refusal generic', async () => {
        const
            planeConfig   = {bearer: 'b', identity: '@ada', planeBase: 'http://127.0.0.1:9'},
            slowChallenge = () => new Promise(resolve => setTimeout(() => resolve(new Response('', {headers: {'www-authenticate': 'Bearer'}, status: 401})), 300)),
            probe         = options => probePlaneCredential({...options, fetchFn: slowChallenge, timeoutMs: 5000}),
            started       = Date.now();

        expect((await typePlaneRefusal(planeRefusal('x'), {deadlineMs: 100, planeConfig, probe})).code, 'two 300 ms hops miss a 100 ms deadline').toBe('plane-refused');
        expect(Date.now() - started, 'the deadline ended the wait, not the 600 ms probe').toBeLessThan(500);
        expect((await typePlaneRefusal(planeRefusal('x'), {deadlineMs: 2000, planeConfig, probe})).code, 'the same hops inside the deadline').toBe('plane-credential-refused')
    });

    test('a plane-attach refusal is typed once, after its line is quoted, and a ready fleet never is', async () => {
        const
            failure = new Error('fleet transport exited before ready (code=1 signal=null)'),
            refused = createFakeChild(),
            typed   = [];

        refused.exitCode = 1;

        await expect(fleetReadyOrPlaneRefusal({
            awaitReady : async () => { throw failure },
            child      : refused,
            drainMs    : 20,
            lastLine   : () => '[fleet] plane mode refused (http://127.0.0.1:9): plane unreachable (TypeError)',
            mode       : 'plane-attach',
            typeRefusal: async refusal => {typed.push(refusal.detail); refusal.code = 'plane-unreachable'; return refusal}
        })).rejects.toMatchObject({code: 'plane-unreachable'});
        expect(typed).toEqual(['[fleet] plane mode refused (http://127.0.0.1:9): plane unreachable (TypeError)']);

        await fleetReadyOrPlaneRefusal({awaitReady: async () => {}, child: createFakeChild(), lastLine: () => null, mode: 'plane-attach', typeRefusal: async refusal => {typed.push(refusal); return refusal}});
        expect(typed).toHaveLength(1)
    });

    test('pinned neo-agent-brain classifies a refused HTTP 401 plane as credential refused and preserves that cause for main.log', async () => {
        const
            brainRoot  = process.env.NEO_AGENTOS_RUNTIME_ROOT
                ? resolveAgentOsRuntimeRoot(process.env)
                : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../node_modules/neo-agent-brain'),
            {createPlaneMailboxClient} = await import(pathToFileURL(path.join(brainRoot, 'ai/services/fleet/planeMailboxClient.mjs')).href),
            server     = http.createServer((req, res) => {
                res.writeHead(401, {'content-type': 'application/json'});
                res.end(JSON.stringify({error: 'revoked'}))
            });

        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

        const
            {port}    = server.address(),
            planeBase = `http://127.0.0.1:${port}`,
            client    = createPlaneMailboxClient({baseUrl: planeBase, credential: 'revoked-pat'});

        try {
            const admission = await client.init({expectedIdentity: '@ada'});

            expect(admission).toEqual({ok: false, cause: 'credential-refused', reason: 'credential refused'});

            const line  = `[fleet] plane mode refused (${planeBase}): ${admission.reason} — the plane refused the stored PAT; Connect a current one.`,
                  typed = await typePlaneRefusal(planeRefusal(line, ['revoked-pat']), {
                      planeConfig: {bearer: 'revoked-pat', identity: '@ada', planeBase},
                      probe      : async () => ({identity: null, verdict: 'rejected'})
                  });

            expect(typed).toMatchObject({code: 'plane-credential-refused', detail: planeBase});
            expect(typed.message).toContain('credential refused');
            expect(typed.message).not.toContain('plane unreachable');
            expect(typed.message).not.toContain('fix fleet.planeBase')
        } finally {
            await client.close();
            await new Promise(resolve => server.close(resolve))
        }
    });

    test('resolveProductBrainPlan: a declared plane outranks host liveness and can start only Fleet', () => {
        // Port 1 is intentionally unreachable. The classifier never probes it: declaration selects
        // topology, while the spawned Fleet transport owns authenticated readiness and refusal.
        expect(resolveProductBrainPlan({
            fleetServing     : false,
            orchestratorAlive: false,
            planeBase        : '  http://127.0.0.1:1  '
        })).toEqual({
            mode             : 'plane-attach',
            planeBase        : 'http://127.0.0.1:1',
            startFleet       : true,
            startOrchestrator: false
        });

        expect(resolveProductBrainPlan({
            fleetServing     : true,
            orchestratorAlive: true,
            planeBase        : 'http://127.0.0.1:3102'
        })).toEqual({
            mode             : 'plane-attach',
            planeBase        : 'http://127.0.0.1:3102',
            startFleet       : false,
            startOrchestrator: false
        })
    });

    test('resolveProductBrainPlan: without a plane, host liveness selects attach else own', () => {
        expect(resolveProductBrainPlan({
            fleetServing     : false,
            orchestratorAlive: true,
            planeBase        : ''
        })).toEqual({mode: 'attach', planeBase: null, startFleet: true, startOrchestrator: false});

        expect(resolveProductBrainPlan({
            fleetServing     : false,
            orchestratorAlive: false,
            planeBase        : '   '
        })).toEqual({mode: 'own', planeBase: null, startFleet: true, startOrchestrator: true})
    });

    test('assertIsolatedProfile passes an isolated resolution and names every escape', () => {
        const isolated = {
            backupPath         : path.join(workDir, 'backups'),
            chromaDataDir      : path.join(workDir, 'chroma'),
            chromaPort         : 18500,
            dbPath             : path.join(workDir, 'sqlite', 'memory-core-graph.sqlite'),
            fleetAgentsRoot    : path.join(workDir, 'fleet', 'agents'),
            fleetDataDir       : path.join(workDir, 'fleet'),
            orchestratorDataDir: path.join(workDir, 'orchestrator')
        };

        expect(assertIsolatedProfile({chromaPort: 18500, isolationRoot: workDir, resolved: isolated})).toEqual([]);

        const leaky = assertIsolatedProfile({
            chromaPort   : 18500,
            isolationRoot: workDir,
            resolved     : {...isolated, chromaPort: 8000, dbPath: '.neo-ai-data/sqlite/memory-core-graph.sqlite'}
        });

        expect(leaky.some(violation => violation.includes('dbPath'))).toBe(true);
        expect(leaky.some(violation => violation.includes('chromaPort'))).toBe(true);
        expect(leaky).toHaveLength(2)
    });

    test('the installed profile leaves the agents\' seats on the Brain\'s per-user default, outside its data root and backups', async () => {
        const
            env      = buildPackagedBrainEnv({backupRoot: path.join(workDir, 'backups'), dataRoot: path.join(workDir, 'brain')}),
            // an operator's own NEO_FLEET_AGENTS_ROOT would win; unset here, so the Brain's leaf default answers
            resolved = await resolveBrainPaths({env: {...env, NEO_FLEET_AGENTS_ROOT: undefined, UNIT_TEST_MODE: ''}, repoRoot: resolveAgentOsRuntimeRoot(process.env)});

        expect(Object.hasOwn(env, 'NEO_FLEET_AGENTS_ROOT')).toBe(false);
        expect(resolved.fleetAgentsRoot).toBe(path.join(homedir(), '.neo-ai', 'agents'))
    });

    test('Fleet durable storage is isolated separately from the seat working-tree root', async () => {
        const profiles = [
            // the packaged smoke contains its seats the way main.mjs builds it
            {...buildPackagedBrainEnv({agentsRoot: path.join(workDir, 'fleet', 'agents'), backupRoot: path.join(workDir, 'backups'), dataRoot: workDir}), UNIT_TEST_MODE: ''},
            buildBrainProfile({bridgePort: 18502, chromaPort: 18500, fleetPort: 18501, isolationRoot: workDir})
        ];

        for (const env of profiles) {
            const resolved = await resolveBrainPaths({repoRoot: resolveAgentOsRuntimeRoot(process.env), env});
            expect(resolved.fleetDataDir).toBe(path.join(workDir, 'fleet'));
            expect(resolved.fleetAgentsRoot).toBe(path.join(workDir, 'fleet', 'agents'));
            expect(assertIsolatedProfile({resolved, isolationRoot: workDir, chromaPort: resolved.chromaPort})).toEqual([]);

            for (const fleetDataDir of [undefined, path.join(workDir, '..', 'outside-fleet')]) {
                expect(assertIsolatedProfile({
                    resolved: {...resolved, fleetDataDir}, isolationRoot: workDir, chromaPort: resolved.chromaPort
                })).toEqual([expect.stringContaining('fleetDataDir=')]);
            }
        }
    });

    /**
     * @summary Runs the Brain's own boot check, `collectPlaneMembers` + `assertPlaneMemberCoherence`,
     * in the Brain root: Tier-1 on its own, and each MCP server's members together with the Tier-1
     * members it inherits, the way `BaseServer#collectMemberEntries` composes them. No `.env` is
     * loaded, so only the env handed in can place a member.
     * @param {Object} env Merged over process.env by `runBrainScript`; an `undefined` value unsets a key.
     * @returns {Promise<Object>} `{dataRoot, results: [{name, ok, count?, error?}]}`
     */
    const runPlaneMemberCheck = env => {
        const script = [
            "import Neo from 'neo.mjs/src/Neo.mjs';",
            "import * as core from 'neo.mjs/src/core/_export.mjs';",
            "import InstanceManager from 'neo.mjs/src/manager/Instance.mjs';",
            "import AiConfig from './ai/config.template.mjs';",
            "import Tier1Base, {PLANE_MEMBER_PATHS as TIER1_PATHS} from './ai/configBase.mjs';",
            "import {assertPlaneMemberCoherence, collectPlaneMembers} from './ai/planeConfig.mjs';",
            "const results = [];",
            "const members = (memberPaths, resolvedConfig, descriptorData) => collectPlaneMembers({memberPaths, resolvedConfig, descriptorData});",
            "const check = (name, list) => {",
            "    try { assertPlaneMemberCoherence({dataRoot: AiConfig.plane.dataRoot, members: list}); results.push({name, ok: true, count: list.length}) }",
            "    catch (error) { results.push({name, ok: false, error: error.message}) }",
            "};",
            "check('tier-1', members(TIER1_PATHS, AiConfig, Tier1Base.config.data));",
            "for (const server of ['memory-core', 'knowledge-base', 'neural-link']) {",
            "    const config = (await import(`./ai/mcp/server/${server}/config.template.mjs`)).default,",
            "          base   = await import(`./ai/mcp/server/${server}/configBase.mjs`);",
            "    check(server, [...members(base.PLANE_MEMBER_PATHS, config, base.default.config.data), ...members(TIER1_PATHS, config, Tier1Base.config.data)]);",
            "}",
            "process.stdout.write(JSON.stringify({dataRoot: AiConfig.plane.dataRoot, deploymentMode: AiConfig.orchestrator.deploymentMode, results}));"
        ].join('\n');

        return runBrainScript({env, label: 'plane member check', repoRoot: resolveAgentOsRuntimeRoot(process.env), script})
    };

    test('the packaged profile relocates the plane and places every member the Brain declares, so the Brain\'s own boot check passes for all four config bases (#347)', async () => {
        const
            env     = {...buildPackagedBrainEnv({backupRoot: path.join(workDir, 'backups'), dataRoot: workDir}), UNIT_TEST_MODE: ''},
            checked = await runPlaneMemberCheck(env);

        expect(checked.dataRoot, 'the plane itself moved to the data root').toBe(workDir);
        expect(checked.deploymentMode, 'the localOnly lanes (Chroma, the embed and message daemons) run').toBe('local');
        expect(checked.results.map(({name, ok, error}) => ({name, ok, error}))).toEqual(
            ['tier-1', 'memory-core', 'knowledge-base', 'neural-link'].map(name => ({name, ok: true, error: undefined}))
        );
        expect(env.NEO_MEMORY_DB_PATH, 'the memory-core graph is the orchestrator\'s file, never a second one').toBe(env.NEO_AI_DB_PATH);

        // the control: one member left on its build-time default fails boot, and names itself
        env.NEO_MEMORY_DB_PATH = undefined;

        const {results} = await runPlaneMemberCheck(env);

        expect(results.find(result => result.name === 'memory-core')).toMatchObject({ok: false, error: expect.stringContaining('storagePaths.graphProd')});
        expect(results.find(result => result.name === 'tier-1').ok, 'the other bases stay placed').toBe(true)
    });

    test('resolveHostTenantFamilyRosterPath shares the local Compose bound folder and passes Brain plane-member coherence', async () => {
        const fakeHome = path.join(workDir, 'home');

        expect(resolveHostTenantFamilyRosterPath({env: {}, homeDir: fakeHome}))
            .toBe(path.join(fakeHome, '.neo-ai', 'tenant-family-roster', 'tenant-family-roster.json'));
        expect(resolveHostTenantFamilyRosterPath({env: {NEO_HOST_STATE_ROOT: '/srv/state'}, homeDir: fakeHome}))
            .toBe(path.join('/srv/state', 'tenant-family-roster', 'tenant-family-roster.json'));
        expect(resolveHostTenantFamilyRosterPath({env: {NEO_HOST_STATE_ROOT: '/srv/state', NEO_TENANT_FAMILY_ROSTER_HOST_DIR: '/srv/roster-dir'}, homeDir: fakeHome}))
            .toBe(path.join('/srv/roster-dir', 'tenant-family-roster.json'));
        expect(resolveHostTenantFamilyRosterPath({
            env    : {NEO_TENANT_FAMILY_ROSTER_HOST_DIR: '/srv/roster-dir', NEO_TENANT_FAMILY_ROSTER_PATH: '/srv/custom/roster.json'},
            homeDir: fakeHome
        })).toBe(path.join('/srv/custom', 'roster.json'));

        const
            sharedPath  = resolveHostTenantFamilyRosterPath({env: {}, homeDir: fakeHome}),
            isolatedEnv = buildPackagedBrainEnv({backupRoot: path.join(workDir, 'backups'), dataRoot: workDir}),
            sharedEnv   = buildPackagedBrainEnv({backupRoot: path.join(workDir, 'backups'), dataRoot: workDir, tenantFamilyRosterPath: sharedPath});

        expect(isolatedEnv.NEO_TENANT_FAMILY_ROSTER_PATH).toBe(path.join(workDir, 'tenant-family-roster.json'));
        expect(sharedEnv.NEO_TENANT_FAMILY_ROSTER_PATH).toBe(sharedPath);

        const checked = await runPlaneMemberCheck({...sharedEnv, UNIT_TEST_MODE: ''});
        expect(checked.dataRoot).toBe(workDir);
        expect(checked.results.map(({name, ok, error}) => ({name, ok, error}))).toEqual(
            ['tier-1', 'memory-core', 'knowledge-base', 'neural-link'].map(name => ({name, ok: true, error: undefined}))
        )
    });

    test('the fixture plane places imported server members outside the sealed runtime', async () => {
        const
            env = {
                ...await resolvePlaneMemberEnv({planeRoot: workDir, repoRoot: resolveAgentOsRuntimeRoot(process.env)}),
                UNIT_TEST_MODE: ''
            },
            checked = await runPlaneMemberCheck(env);

        expect(checked.dataRoot).toBe(workDir);
        expect(checked.results.filter(result => !result.ok)).toEqual([]);
        expect(env.NEO_KB_LOG_PATH).toBe(path.join(workDir, 'logs'));
        expect(env.NEO_NL_LOG_PATH).toBe(path.join(workDir, 'logs'));

        const control = await runPlaneMemberCheck({...env, NEO_KB_LOG_PATH: undefined});

        expect(control.results.find(result => result.name === 'knowledge-base'))
            .toMatchObject({ok: false, error: expect.stringContaining('logPath')})
    });

    test('the product\'s backups resolve beside its plane, never beneath it, in the Brain\'s own resolution', async () => {
        const
            dataRoot   = path.join(workDir, 'brain'),
            backupRoot = path.join(workDir, 'backups'),
            resolved   = await resolveBrainPaths({env: {...buildPackagedBrainEnv({backupRoot, dataRoot}), UNIT_TEST_MODE: ''}, repoRoot: resolveAgentOsRuntimeRoot(process.env)});

        expect(resolved.backupPath).toBe(backupRoot);
        expect(path.relative(dataRoot, resolved.backupPath).startsWith('..'), 'whatever removes the plane root must not remove the bundles that restore it (ADR 0019 §10.9)').toBe(true)
    });

    // Isolation is a filesystem-IDENTITY contract: a symlinked ancestor inside the root satisfies
    // a lexical prefix check while the data lands outside. The containment must resolve links.
    test('assertIsolatedProfile flags a symlinked ancestor escaping the root by identity', async () => {
        const outside = await mkdtemp(path.join(tmpdir(), 'neo-harness-outside-'));

        try {
            const isolated = {
                backupPath         : path.join(workDir, 'backups'),
                chromaDataDir      : path.join(workDir, 'chroma'),
                chromaPort         : 18500,
                dbPath             : path.join(workDir, 'sqlite', 'memory-core-graph.sqlite'),
                fleetAgentsRoot    : path.join(workDir, 'fleet', 'agents'),
                fleetDataDir       : path.join(workDir, 'fleet'),
                orchestratorDataDir: path.join(workDir, 'orchestrator')
            };

            // The lexical form is identical before and after; only the identity changes.
            expect(assertIsolatedProfile({chromaPort: 18500, isolationRoot: workDir, resolved: isolated})).toEqual([]);

            await symlink(outside, path.join(workDir, 'sqlite'));

            const violations = assertIsolatedProfile({chromaPort: 18500, isolationRoot: workDir, resolved: isolated});

            expect(violations.some(violation => violation.includes('dbPath'))).toBe(true);
            await symlink(outside, path.join(workDir, 'fleet'));
            expect(assertIsolatedProfile({chromaPort: 18500, isolationRoot: workDir, resolved: isolated})
                .some(violation => violation.includes('fleetDataDir'))).toBe(true);
            // realpath both sides: os.tmpdir() itself sits behind a symlink on macOS (/var → /private/var).
            expect(resolveRealPath(isolated.dbPath).startsWith(resolveRealPath(outside))).toBe(true)
        } finally {
            await rm(outside, {force: true, recursive: true})
        }
    });

    test('probeFleetServing reuses only the canonical same-bearer, same-viewer probe', async () => {
        const fetchFn = async (url, init) => {
            expect(url).toContain('/fleet/probe');
            expect(url).not.toContain(bearerToken);
            expect(init.headers.Authorization).toBe(`Bearer ${bearerToken}`);
            return {ok: true, status: 200, json: async () => ({result: {agentIdentityNodeId, pid: 7}})}
        };

        const admitted = await probeFleetServing({productRoot, agentIdentityNodeId, bearerToken, fetchFn, port: 1});

        expect(admitted).toEqual({reusable: true, reason: 'same token, same viewer', viewer: agentIdentityNodeId, pid: 7});

        const wrongBearer = await probeFleetServing({
            productRoot,
            agentIdentityNodeId,
            bearerToken,
            fetchFn: async () => ({ok: false, status: 401}),
            port   : 1
        });

        expect(wrongBearer.reusable).toBe(false);
        expect(wrongBearer.reason).toContain('rejected our bearer');

        const wrongViewer = await probeFleetServing({
            productRoot,
            agentIdentityNodeId,
            bearerToken,
            fetchFn: async () => ({ok: true, status: 200, json: async () => ({result: {agentIdentityNodeId: '@other', pid: 8}})}),
            port   : 1
        });

        expect(wrongViewer.reusable).toBe(false);
        expect(wrongViewer.reason).toContain('wrong-viewer')
    });

    test('awaitReadyMarker resolves on the marker and never on PID existence alone', async () => {
        const
            child = createFakeChild(),
            ready = awaitReadyMarker({child, label: 'orchestrator', marker: '[Orchestrator] Started.', timeoutMs: 2000});

        let settled = false;

        ready.then(() => { settled = true });

        // PID-file-era false readiness: lines flow, process exists — not ready yet.
        child.emitLine('[2026-07-10T20:00:00.000Z] [PID:4242] [INFO] [Orchestrator] Found existing instance');
        await new Promise(resolve => setTimeout(resolve, 30));
        expect(settled).toBe(false);

        child.emitLine('[2026-07-10T20:00:01.000Z] [PID:4242] [INFO] [Orchestrator] Started. summaryInterval=1000ms');
        await expect(ready).resolves.toBeUndefined()
    });

    test('awaitOrchestratorReady rejects deterministically on early exit', async () => {
        const
            child = createFakeChild(),
            ready = awaitOrchestratorReady({child, timeoutMs: 2000});

        child.exit(1);
        await expect(ready).rejects.toThrow(/exited before ready \(code=1/)
    });

    test('awaitReadyMarker rejects on spawn error and on an already-exited child', async () => {
        const errored = createFakeChild();
        const ready   = awaitReadyMarker({child: errored, label: 'orchestrator', marker: 'never', timeoutMs: 2000});

        errored.emit('error', new Error('ENOENT'));
        await expect(ready).rejects.toThrow(/failed to spawn: ENOENT/);

        const dead = createFakeChild();

        dead.exitCode = 127;
        await expect(awaitReadyMarker({child: dead, label: 'fleet', marker: 'never', timeoutMs: 2000}))
            .rejects.toThrow(/exited before ready \(code=127/)
    });

    test('awaitReadyMarker rejects on timeout', async () => {
        const child = createFakeChild();

        await expect(awaitReadyMarker({child, label: 'orchestrator', marker: 'never-emitted', timeoutMs: 120}))
            .rejects.toThrow(/not ready within 120ms/)
    });

    test('awaitFleetReady polls through failures and refuses a legacy ok:true envelope', async () => {
        const child = createFakeChild();

        let calls = 0;

        const fetchFn = async (url, init) => {
            calls++;
            expect(url).toContain('/fleet');
            expect(url).not.toContain(bearerToken);
            expect(init.headers.Authorization).toBe(`Bearer ${bearerToken}`);
            expect(JSON.parse(init.body)).toMatchObject({
                method  : 'listAgents',
                protocol: {versions: [1]}
            });

            if (calls < 3) {
                throw new Error('ECONNREFUSED')
            }

            if (calls === 3) {
                return {json: async () => ({ok: true, result: []})}
            }

            return {
                json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: []})
            }
        };

        await expect(awaitFleetReady({productRoot, bearerToken, child, fetchFn, port: 18501, timeoutMs: 5000})).resolves.toBeUndefined();
        expect(calls).toBeGreaterThanOrEqual(4)
    });

    test('awaitFleetReady rejects when the transport child dies first', async () => {
        const
            child = createFakeChild(),
            ready = awaitFleetReady({productRoot, bearerToken, child, fetchFn: async () => { throw new Error('ECONNREFUSED') }, port: 18501, timeoutMs: 5000});

        child.exit(1);
        await expect(ready).rejects.toThrow(/fleet transport exited before ready/)
    });

    test('a Fleet past its readiness window is still starting: the wait reports it once and attaches when the Fleet answers', async () => {
        const child = createFakeChild(), slow = [];
        let   calls = 0;

        const fetchFn = async () => {
            if (++calls < 4) throw new Error('ECONNREFUSED');
            return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: []})}
        };

        await expect(awaitFleetReady({productRoot, bearerToken, child, fetchFn, port: 18501, slowAfterMs: 50, onSlow: ms => slow.push(ms)}))
            .resolves.toBeUndefined();
        expect(slow).toEqual([50]);
        expect(calls).toBe(4)
    });

    test('a caller\'s hard deadline still ends the wait, and an abort ends it with its own error', async () => {
        const refused = async () => { throw new Error('ECONNREFUSED') };

        await expect(awaitFleetReady({productRoot, bearerToken, child: createFakeChild(), fetchFn: refused, port: 18501, timeoutMs: 100}))
            .rejects.toThrow(/fleet transport not ready within 100ms/);

        const abort = new AbortController();
        const ready = awaitFleetReady({productRoot, bearerToken, child: createFakeChild(), fetchFn: refused, port: 18501, signal: abort.signal});
        abort.abort();
        await expect(ready).rejects.toThrow(/fleet transport readiness wait was canceled/);
        await expect(awaitFleetReady({productRoot, bearerToken, child: createFakeChild(), fetchFn: refused, port: 18501, signal: abort.signal}))
            .rejects.toThrow(/canceled/)
    });

    test('awaitFleetReady fails closed when the authoritative wire contract cannot load', async () => {
        const
            child    = createFakeChild(),
            repoRoot = await mkdtemp(path.join(tmpdir(), 'neo-fleet-wire-missing-'));

        await rm(repoRoot, {recursive: true});

        await expect(awaitFleetReady({
            productRoot,
            bearerToken,
            child,
            fetchFn  : async () => { throw new Error('fetch must not run') },
            port     : 18501,
            repoRoot,
            timeoutMs: 5000
        })).rejects.toThrow(/fleet wire contract unavailable/)
    });

    // SIGINT is the graceful rung by measurement: the chromadb npm wrapper ignores group-SIGTERM
    // indefinitely but exits on SIGINT in milliseconds; every supervised entry handles both.
    test('stopBrainChild settles the graceful group path: SIGINT only, group empty, never forced', async () => {
        const
            child = createFakeChild({pid: 5001}),
            group = createFakeGroup({diesOn: ['SIGINT'], pid: 5001}),
            stop  = await stopBrainChild(child, {graceMs: 500, killFn: group.killFn, pollMs: 20});

        expect(stop).toEqual({exited: true, forced: false, groupEmpty: true});
        expect(group.signals).toEqual(['SIGINT'])
    });

    test('stopBrainChild escalates a SIGINT-ignoring group to SIGKILL and reports forced', async () => {
        const
            child = createFakeChild({pid: 5002}),
            group = createFakeGroup({diesOn: ['SIGKILL'], pid: 5002}),
            stop  = await stopBrainChild(child, {graceMs: 100, killFn: group.killFn, pollMs: 20});

        expect(stop).toEqual({exited: true, forced: true, groupEmpty: true});
        expect(group.signals).toEqual(['SIGINT', 'SIGKILL'])
    });

    test('stopBrainChild is idempotent: a second stop of a dead group settles immediately', async () => {
        const
            child = createFakeChild({pid: 5003}),
            group = createFakeGroup({diesOn: ['SIGINT'], pid: 5003});

        await stopBrainChild(child, {graceMs: 500, killFn: group.killFn, pollMs: 20});

        const again = await stopBrainChild(child, {graceMs: 500, killFn: group.killFn, pollMs: 20});

        expect(again).toEqual({exited: true, forced: false, groupEmpty: true});
        expect(group.signals).toEqual(['SIGINT'])
    });

    test('buildPackagedBrainEnv serializes NEO_FLEET_SHUTDOWN_BUDGET_MS from host grace minus margin (#756)', () => {
        const
            backupRoot = path.join(workDir, 'backups'),
            dataRoot   = path.join(workDir, 'brain'),
            defaultEnv = buildPackagedBrainEnv({backupRoot, dataRoot}),
            customEnv  = buildPackagedBrainEnv({backupRoot, dataRoot, graceMs: 15000, marginMs: 3000});

        expect(BRAIN_SHUTDOWN_GRACE_MS).toBe(10000);
        expect(BRAIN_SHUTDOWN_MARGIN_MS).toBe(2000);
        expect(defaultEnv.NEO_FLEET_SHUTDOWN_BUDGET_MS).toBe('8000');
        expect(BRAIN_SHUTDOWN_GRACE_MS).toBeGreaterThanOrEqual(Number(defaultEnv.NEO_FLEET_SHUTDOWN_BUDGET_MS) + BRAIN_SHUTDOWN_MARGIN_MS);
        expect(customEnv.NEO_FLEET_SHUTDOWN_BUDGET_MS).toBe('12000')
    });

    test('stopBrainChild keeps its SIGINT grace window at or above shutdownBudgetMs + marginMs (#756)', async () => {
        const
            child = createFakeChild({pid: 5004}),
            state = {alive: true, signals: []};

        const killFn = (target, signal) => {
            if (target !== -5004 && signal !== 0) {
                throw new Error(`expected group-addressed signal, got target=${target}`)
            }

            if (!state.alive) {
                const error = new Error('ESRCH');
                error.code  = 'ESRCH';
                throw error
            }

            if (signal !== 0) {
                state.signals.push(signal);

                if (signal === 'SIGINT') {
                    setTimeout(() => { state.alive = false }, 60)
                }

                if (signal === 'SIGKILL') {
                    state.alive = false
                }
            }

            return true
        };

        const stop = await stopBrainChild(child, {
            graceMs         : 40,
            killFn,
            marginMs        : 40,
            pollMs          : 15,
            shutdownBudgetMs: 80
        });

        expect(stop).toEqual({exited: true, forced: false, groupEmpty: true});
        expect(state.signals).toEqual(['SIGINT'])
    });

    test('stopBrainTree stops the consumer (fleet) before the organism (orchestrator)', async () => {
        const
            order        = [],
            orchestrator = createFakeChild({pid: 6001}),
            fleet        = createFakeChild({pid: 6002}),
            groups       = {
                6001: createFakeGroup({diesOn: ['SIGINT'], pid: 6001}),
                6002: createFakeGroup({diesOn: ['SIGINT'], pid: 6002})
            },
            killFn = (target, signal) => {
                const pid = Math.abs(target);

                signal === 'SIGINT' && order.push(pid);
                return groups[pid].killFn(target, signal)
            },
            report = await stopBrainTree([
                {child: orchestrator, label: 'orchestrator'},
                {child: fleet,        label: 'fleet'}
            ], {graceMs: 500, killFn, pollMs: 20});

        expect(order).toEqual([6002, 6001]);
        expect(report.fleet.groupEmpty).toBe(true);
        expect(report.orchestrator.groupEmpty).toBe(true)
    });

    test('startBrainChild exposes an absolute checkout entry and per-spawn argv identity', () => {
        let invocation;

        const child = startBrainChild({
            entry           : ORCHESTRATOR_ENTRY,
            ownershipTokenFn: () => 'spawn-token-a',
            repoRoot        : workDir,
            spawnFn         : (command, args, options) => {
                invocation = {args, command, options};
                return createFakeChild()
            }
        });
        const absoluteEntry = path.join(workDir, ORCHESTRATOR_ENTRY);

        expect(invocation.args).toEqual(['--import', OWNER_MARKER_STRIP, absoluteEntry, '--neo-harness-owner=spawn-token-a']);
        expect(invocation.options.cwd).toBe(workDir);
        expect(invocation.options.detached).toBe(true);
        expect(child.neoHarnessIdentity).toEqual({entry: absoluteEntry, ownershipToken: 'spawn-token-a'})
    });

    test('startBrainChild opens the credential pipe on request only, and no other child inherits a pointer to it (#843)', () => {
        const
            previous = process.env.NEO_FLEET_PLANE_CREDENTIAL_FD,
            spawned  = [],
            spawnFn  = (command, args, options) => {
                spawned.push({fd: options.env.NEO_FLEET_PLANE_CREDENTIAL_FD, stdio: options.stdio});
                return createFakeChild()
            };

        try {
            process.env.NEO_FLEET_PLANE_CREDENTIAL_FD = '3';

            startBrainChild({credentialPipe: true, entry: ORCHESTRATOR_ENTRY, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            startBrainChild({entry: ORCHESTRATOR_ENTRY, env: {NEO_FLEET_PLANE_CREDENTIAL_FD: '3'}, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});

            expect(spawned).toEqual([
                {fd: '3', stdio: ['ignore', 'pipe', 'pipe', 'pipe']},
                {fd: '', stdio: ['ignore', 'pipe', 'pipe']}
            ])
        } finally {
            previous === undefined ? delete process.env.NEO_FLEET_PLANE_CREDENTIAL_FD : process.env.NEO_FLEET_PLANE_CREDENTIAL_FD = previous
        }
    });

    test('startBrainChild always binds verificationProof on fd 4 (leaving fd 3 ignored without a plane record) and blanks inherited pointers', async () => {
        const
            previous = process.env.NEO_FLEET_RUNTIME_VERIFICATION_FD,
            verified = {
                id           : 'a'.repeat(64),
                directory    : '/runtime/' + 'a'.repeat(64),
                runtimeRoot  : '/runtime/' + 'a'.repeat(64) + '/host.runtime/organism',
                executable   : '/runtime/' + 'a'.repeat(64) + '/host.runtime/node',
                payloadDigest: 'b'.repeat(64),
                compatibility: {nodeVersion: '24.19.0', moduleAbi: '148', launchProtocol: 'neo-fleet-mcp-launch/v1'}
            },
            proof    = {version: 1, ...verified},
            spawned  = [],
            spawnFn  = (command, args, options) => {
                const written = new Map();
                const fake = createFakeChild();
                fake.stdio = options.stdio.map((entry, index) => index >= 3 && entry === 'pipe' ? {
                    on() {},
                    end(data) { written.set(index, data) }
                } : null);
                spawned.push({
                    credFd : options.env.NEO_FLEET_PLANE_CREDENTIAL_FD,
                    proofFd: options.env[RUNTIME_VERIFICATION_FD_ENV],
                    stdio  : options.stdio,
                    written
                });
                return fake
            };

        expect(proof).toEqual({version: 1, ...verified});
        expect(RUNTIME_VERIFICATION_FD).toBe(PLANE_CREDENTIAL_FD + 1);

        try {
            process.env[RUNTIME_VERIFICATION_FD_ENV] = '4';

            // Without a stored plane record (own mode / first run): fd 3 is ignored, proof stays on fd 4.
            startBrainChild({entry: FLEET_SERVER_ENTRY, verificationProof: proof, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            startBrainChild({credentialPipe: true, entry: FLEET_SERVER_ENTRY, verificationProof: proof, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            startBrainChild({entry: ORCHESTRATOR_ENTRY, env: {[RUNTIME_VERIFICATION_FD_ENV]: '4'}, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});

            expect(spawned.map(({credFd, proofFd, stdio}) => ({credFd, proofFd, stdio}))).toEqual([
                {credFd: '',  proofFd: '4', stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe']},
                {credFd: '3', proofFd: '4', stdio: ['ignore', 'pipe', 'pipe', 'pipe',   'pipe']},
                {credFd: '',  proofFd: '',  stdio: ['ignore', 'pipe', 'pipe']}
            ]);
            expect(spawned[0].written.has(PLANE_CREDENTIAL_FD)).toBe(false);
            expect(JSON.parse(spawned[0].written.get(RUNTIME_VERIFICATION_FD))).toEqual(proof);
            expect(JSON.parse(spawned[1].written.get(RUNTIME_VERIFICATION_FD))).toEqual(proof);
            expect(spawned[2].written.size).toBe(0);

            // Real child without a plane record sees no fd 3 handle and reads the exact Brain-formatted proof on fd 4.
            writeFileSync(path.join(workDir, 'proof-reader.mjs'), [
                'import fs from "node:fs";',
                `const fd = Number(process.env.${RUNTIME_VERIFICATION_FD_ENV});`,
                'const chunks = [];',
                'const stream = fs.createReadStream(null, {fd, autoClose: true});',
                'for await (const chunk of stream) chunks.push(chunk);',
                'process.stdout.write(Buffer.concat(chunks).toString("utf8"));'
            ].join('\n'));
            const realChild = startBrainChild({entry: 'proof-reader.mjs', verificationProof: proof, ownershipTokenFn: () => 'proof-token', repoRoot: workDir});
            try {
                expect(realChild.stdio[PLANE_CREDENTIAL_FD]).toBeNull();
                const [output] = await once(realChild.stdout, 'data');
                expect(JSON.parse(String(output))).toEqual(proof);
            } finally {
                await stopBrainChild(realChild, {graceMs: 1000})
            }
        } finally {
            previous === undefined ? delete process.env[RUNTIME_VERIFICATION_FD_ENV] : process.env[RUNTIME_VERIFICATION_FD_ENV] = previous
        }
    });

    test('startBrainChild pipes fleetBearer on fd 5 across all credential/proof combinations, strips NEO_FLEET_BEARER from env, and keeps it off ps eww (#1423)', async () => {
        const
            previousFd     = process.env[FLEET_BEARER_FD_ENV],
            previousBearer = process.env.NEO_FLEET_BEARER,
            bearer         = crypto.randomBytes(32).toString('hex'),
            leakedAmbient  = `ambient-${crypto.randomBytes(16).toString('hex')}`,
            leakedCaller   = `caller-${crypto.randomBytes(16).toString('hex')}`,
            proof          = {version: 1, id: 'c'.repeat(64)},
            spawned        = [],
            spawnFn        = (command, args, options) => {
                const
                    errorHandlers = new Map(),
                    written       = new Map(),
                    fake          = createFakeChild();

                fake.stdio = options.stdio.map((entry, index) => index >= 3 && entry === 'pipe' ? {
                    on(event, fn) { event === 'error' && errorHandlers.set(index, fn) },
                    end(data) {
                        written.set(index, data);
                        // Simulate EPIPE on fd 5 to verify stream errors are absorbed silently
                        if (index === FLEET_BEARER_FD && options.env.SIMULATE_BEARER_EPIPE === '1') {
                            errorHandlers.get(index)?.(Object.assign(new Error('write EPIPE'), {code: 'EPIPE'}))
                        }
                    }
                } : null);
                spawned.push({
                    bearerFd    : options.env[FLEET_BEARER_FD_ENV],
                    credFd      : options.env.NEO_FLEET_PLANE_CREDENTIAL_FD,
                    hasBearerEnv: Object.hasOwn(options.env, 'NEO_FLEET_BEARER'),
                    proofFd     : options.env[RUNTIME_VERIFICATION_FD_ENV],
                    stdio       : options.stdio,
                    written
                });
                return fake
            };

        expect(FLEET_BEARER_FD).toBe(RUNTIME_VERIFICATION_FD + 1);
        expect(FLEET_BEARER_FD).toBe(5);
        expect(FLEET_BEARER_FD_ENV).toBe('NEO_FLEET_BEARER_FD');

        try {
            process.env[FLEET_BEARER_FD_ENV] = '5';
            process.env.NEO_FLEET_BEARER     = leakedAmbient;

            // All 4 combinations of credentialPipe x verificationProof with fleetBearer set
            startBrainChild({entry: FLEET_SERVER_ENTRY, fleetBearer: bearer, env: {NEO_FLEET_BEARER: leakedCaller}, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            startBrainChild({credentialPipe: true, entry: FLEET_SERVER_ENTRY, fleetBearer: bearer, env: {NEO_FLEET_BEARER: leakedCaller}, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            startBrainChild({entry: FLEET_SERVER_ENTRY, verificationProof: proof, fleetBearer: bearer, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            startBrainChild({credentialPipe: true, entry: FLEET_SERVER_ENTRY, verificationProof: proof, fleetBearer: bearer, env: {SIMULATE_BEARER_EPIPE: '1'}, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            // Non-Fleet child: no fd 5, blanked fd pointer, stripped NEO_FLEET_BEARER
            startBrainChild({entry: ORCHESTRATOR_ENTRY, env: {NEO_FLEET_BEARER: leakedCaller, [FLEET_BEARER_FD_ENV]: '5'}, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});

            // One-shot runBrainScript helper also strips ambient and caller NEO_FLEET_BEARER
            let scriptEnv;
            await runBrainScript({
                env       : {NEO_FLEET_BEARER: leakedCaller},
                execFileFn: (command, args, options, callback) => {
                    scriptEnv = options.env;
                    callback(null, '{}', '')
                },
                label   : 'bearer-strip-probe',
                repoRoot: workDir,
                script  : ''
            });
            expect(Object.hasOwn(scriptEnv, 'NEO_FLEET_BEARER')).toBe(false);

            expect(spawned.map(({bearerFd, credFd, hasBearerEnv, proofFd, stdio}) => ({bearerFd, credFd, hasBearerEnv, proofFd, stdio}))).toEqual([
                {bearerFd: '5', credFd: '',  hasBearerEnv: false, proofFd: '',  stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'ignore', 'pipe']},
                {bearerFd: '5', credFd: '3', hasBearerEnv: false, proofFd: '',  stdio: ['ignore', 'pipe', 'pipe', 'pipe',   'ignore', 'pipe']},
                {bearerFd: '5', credFd: '',  hasBearerEnv: false, proofFd: '4', stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe',   'pipe']},
                {bearerFd: '5', credFd: '3', hasBearerEnv: false, proofFd: '4', stdio: ['ignore', 'pipe', 'pipe', 'pipe',   'pipe',   'pipe']},
                {bearerFd: '',  credFd: '',  hasBearerEnv: false, proofFd: '',  stdio: ['ignore', 'pipe', 'pipe']}
            ]);

            for (const entry of spawned.slice(0, 4)) {
                expect(entry.written.get(FLEET_BEARER_FD)).toBe(`${JSON.stringify({bearer})}\n`)
            }
            expect(spawned[0].written.has(PLANE_CREDENTIAL_FD)).toBe(false);
            expect(spawned[0].written.has(RUNTIME_VERIFICATION_FD)).toBe(false);
            expect(spawned[2].written.get(RUNTIME_VERIFICATION_FD)).toBe(`${JSON.stringify(proof)}\n`);
            expect(spawned[3].written.get(RUNTIME_VERIFICATION_FD)).toBe(`${JSON.stringify(proof)}\n`);
            expect(spawned[4].written.size).toBe(0);

            // Real child: verify fd 5 delivers the JSON frame + EOF, fd 3/4 stay closed when omitted,
            // and live process environment inspection (`ps eww` on macOS, `/proc/<pid>/environ` + `ps` on Linux)
            // never exposes NEO_FLEET_BEARER or the bearer bytes.
            const canary = `canary-${crypto.randomBytes(8).toString('hex')}`;
            writeFileSync(path.join(workDir, 'bearer-reader.mjs'), [
                'import fs from "node:fs";',
                'const readFd = fd => new Promise((resolve, reject) => {',
                '    const chunks = [];',
                '    const stream = fs.createReadStream(null, {fd, autoClose: true});',
                '    stream.on("data", chunk => chunks.push(chunk));',
                '    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));',
                '    stream.on("error", reject);',
                '});',
                `const bearerRaw = await readFd(Number(process.env.${FLEET_BEARER_FD_ENV}));`,
                `const proofRaw  = process.env.${RUNTIME_VERIFICATION_FD_ENV} ? await readFd(Number(process.env.${RUNTIME_VERIFICATION_FD_ENV})) : null;`,
                'process.stdout.write(JSON.stringify({',
                '    bearerFrame : JSON.parse(bearerRaw),',
                '    hasBearerEnv: Object.hasOwn(process.env, "NEO_FLEET_BEARER"),',
                '    proofFrame  : proofRaw ? JSON.parse(proofRaw) : null',
                '}) + "\\n");',
                'setTimeout(() => {}, 10000);'
            ].join('\n'));

            const inspectProcessEnv = pid => process.platform === 'linux'
                ? readFileSync(`/proc/${pid}/environ`, 'utf8') + '\n' + execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], {encoding: 'utf8'})
                : execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], {encoding: 'utf8'});

            // Case 1: fleetBearer only (no credentialPipe, no verificationProof)
            const bareChild = startBrainChild({
                entry           : 'bearer-reader.mjs',
                env             : {NEO_FLEET_BEARER: leakedCaller, NEO_HARNESS_PS_CANARY: canary},
                fleetBearer     : bearer,
                ownershipTokenFn: () => 'bearer-bare-token',
                repoRoot        : workDir
            });
            try {
                expect(bareChild.stdio[PLANE_CREDENTIAL_FD]).toBeNull();
                expect(bareChild.stdio[RUNTIME_VERIFICATION_FD]).toBeNull();
                const [output] = await once(bareChild.stdout, 'data');
                expect(JSON.parse(String(output))).toEqual({
                    bearerFrame : {bearer},
                    hasBearerEnv: false,
                    proofFrame  : null
                });

                const observed = inspectProcessEnv(bareChild.pid);
                expect(observed, 'positive control: process env inspection sees child env vars').toMatch(new RegExp(`(?:^|[\\s\\0])NEO_HARNESS_PS_CANARY=${canary}(?:$|[\\s\\0])`));
                expect(observed).toMatch(new RegExp(`(?:^|[\\s\\0])${FLEET_BEARER_FD_ENV}=${FLEET_BEARER_FD}(?:$|[\\s\\0])`));
                expect(observed).not.toMatch(/(?:^|[\s\0])NEO_FLEET_BEARER=/);
                expect(observed).not.toContain(bearer);
                expect(observed).not.toContain(leakedAmbient);
                expect(observed).not.toContain(leakedCaller);
            } finally {
                await stopBrainChild(bareChild, {graceMs: 1000})
            }

            // Case 2: credentialPipe + verificationProof + fleetBearer simultaneously (fd 3, fd 4, fd 5)
            const fullChild = startBrainChild({
                credentialPipe   : true,
                entry            : 'bearer-reader.mjs',
                env              : {NEO_HARNESS_PS_CANARY: canary},
                fleetBearer      : bearer,
                ownershipTokenFn : () => 'bearer-full-token',
                repoRoot         : workDir,
                verificationProof: proof
            });
            try {
                expect(fullChild.stdio[PLANE_CREDENTIAL_FD]).not.toBeNull();
                const [output] = await once(fullChild.stdout, 'data');
                expect(JSON.parse(String(output))).toEqual({
                    bearerFrame : {bearer},
                    hasBearerEnv: false,
                    proofFrame  : proof
                });

                const observed = inspectProcessEnv(fullChild.pid);
                expect(observed).toMatch(new RegExp(`(?:^|[\\s\\0])NEO_HARNESS_PS_CANARY=${canary}(?:$|[\\s\\0])`));
                expect(observed).not.toMatch(/(?:^|[\s\0])NEO_FLEET_BEARER=/);
                expect(observed).not.toContain(bearer);
            } finally {
                await stopBrainChild(fullChild, {graceMs: 1000})
            }
        } finally {
            previousFd === undefined ? delete process.env[FLEET_BEARER_FD_ENV] : process.env[FLEET_BEARER_FD_ENV] = previousFd;
            previousBearer === undefined ? delete process.env.NEO_FLEET_BEARER : process.env.NEO_FLEET_BEARER = previousBearer
        }
    });

    // The Memory Core's commander refuses an unknown option, so the entry must never see the marker,
    // while the sweep still reads it right after the entry.
    test('a real child never sees its owner marker, and ps still shows it after the entry', async () => {
        writeFileSync(path.join(workDir, 'entry.mjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2))); setTimeout(() => {}, 5000)');

        const
            child   = startBrainChild({entry: 'entry.mjs', args: ['--neo-runtime-generation=/generation with spaces'], ownershipTokenFn: () => 'marker-token', repoRoot: workDir}),
            [argv]  = await once(child.stdout, 'data'),
            command = execFileSync('ps', ['-o', 'command=', '-p', String(child.pid)], {encoding: 'utf8'});

        try {
            expect(JSON.parse(String(argv))).toEqual(['--neo-runtime-generation=/generation with spaces']);
            expect(command).toContain(`${path.join(workDir, 'entry.mjs')} --neo-harness-owner=marker-token`)
        } finally {
            await stopBrainChild(child, {graceMs: 1000})
        }
    });

    test('a pinned runtime always answers as Node: no caller can start the app by leaving ELECTRON_RUN_AS_NODE out', async () => {
        // A packaged shell pins NEO_HARNESS_NODE_BIN to its own Electron runtime, which without the flag starts the app
        const
            previous = process.env.NEO_HARNESS_NODE_BIN,
            pinned   = '/Applications/Candidate.app/Contents/MacOS/Candidate',
            spawnFn  = (command, args, options) => {
                spawned = {command, env: options.env};
                return createFakeChild()
            };
        let spawned, executed;

        try {
            process.env.NEO_HARNESS_NODE_BIN = pinned;

            startBrainChild({entry: ORCHESTRATOR_ENTRY, env: {ELECTRON_RUN_AS_NODE: ''}, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});
            await runBrainScript({
                execFileFn: (command, args, options, callback) => {
                    executed = {command, env: options.env};
                    callback(null, '{}', '')
                },
                label   : 'probe',
                repoRoot: workDir,
                script  : ''
            });

            expect(spawned).toMatchObject({command: pinned, env: {ELECTRON_RUN_AS_NODE: '1'}});
            expect(executed).toMatchObject({command: pinned, env: {ELECTRON_RUN_AS_NODE: '1'}});

            delete process.env.NEO_HARNESS_NODE_BIN;
            startBrainChild({entry: ORCHESTRATOR_ENTRY, ownershipTokenFn: () => 't', repoRoot: workDir, spawnFn});

            expect(spawned.command, 'a checkout runs plain node').toBe('node');
            expect(spawned.env.ELECTRON_RUN_AS_NODE, 'and gains no flag').toBe(process.env.ELECTRON_RUN_AS_NODE)
        } finally {
            previous === undefined ? delete process.env.NEO_HARNESS_NODE_BIN : process.env.NEO_HARNESS_NODE_BIN = previous
        }
    });

    test('startBrainChild rejects entries outside its checkout root', () => {
        expect(() => startBrainChild({
            entry           : path.join('..', 'sibling', ORCHESTRATOR_ENTRY),
            ownershipTokenFn: () => 'spawn-token-a',
            repoRoot        : workDir,
            spawnFn         : () => createFakeChild()
        })).toThrow(/entry must resolve inside repoRoot/)
    });

    // A bare PGID OR program name is not ownership: ids are recycled and every checkout runs the
    // same scripts. Cleanup requires this checkout's absolute entry AND this spawn's argv token.
    test('run-state sweep requires exact checkout + spawn identity, skips recycled pids, clears state', () => {
        const
            group        = createFakeGroup({diesOn: ['SIGKILL'], pid: 7001}),
            ownedEntry   = path.join(workDir, ORCHESTRATOR_ENTRY),
            siblingEntry = path.join(workDir + '-sibling', ORCHESTRATOR_ENTRY);

        writeRunState({
            children     : [
                {entry: ownedEntry, ownershipToken: 'owned-token', pgid: 7001},
                {entry: ownedEntry, ownershipToken: 'owned-token', pgid: 7002},
                {entry: ownedEntry, ownershipToken: 'owned-token', pgid: 7003},
                {entry: ownedEntry, pgid: 7004},
                {entry: ownedEntry, ownershipToken: 'owned-token', pgid: 7005},
                {entry: ownedEntry, ownershipToken: 'owned-token', pgid: 999999}
            ],
            isolationRoot: workDir
        });

        const killFn = (target, signal) => {
            if ([7002, 7003, 7004, 7005, 999999].includes(Math.abs(target))) {
                if (Math.abs(target) !== 999999 && signal === 0) {
                    return true // alive — but identity will fail closed below
                }

                const error = new Error('ESRCH');
                error.code  = 'ESRCH';
                throw error
            }

            return group.killFn(target, signal)
        };

        const commandFn = pgid => ({
            7001: `node ${ownedEntry} --neo-harness-owner=owned-token`,
            7002: `node ${ownedEntry} --neo-harness-owner=later-spawn`,
            7003: `node ${siblingEntry} --neo-harness-owner=owned-token`,
            7004: `node ${ownedEntry}`,
            7005: `node /prefix${ownedEntry} --neo-harness-owner=owned-token`
        })[pgid] ?? '';

        // 7001 matches both identities. 7002 has a later token. 7003 is a sibling checkout.
        // 7004 is a legacy record without a token; 7005 only contains the entry as a suffix.
        // 999999 is dead. Only 7001 is signal-authorized.
        expect(sweepStaleRunState({commandFn, isolationRoot: workDir, killFn})).toEqual([7001]);
        expect(group.signals).toEqual(['SIGKILL']);
        expect(existsSync(path.join(workDir, 'run-state.json'))).toBe(false);

        // No state file → no-op.
        expect(sweepStaleRunState({commandFn, isolationRoot: workDir, killFn})).toEqual([])
    });

    test('run-state sweep clears malformed JSON without signaling', () => {
        const runStateFile = path.join(workDir, 'run-state.json');

        writeFileSync(runStateFile, '{not-json', 'utf8');
        expect(sweepStaleRunState({
            isolationRoot: workDir,
            killFn       : () => { throw new Error('must not signal') }
        })).toEqual([]);
        expect(existsSync(runStateFile)).toBe(false);

        writeFileSync(runStateFile, JSON.stringify({children: [null, 'legacy', {}]}), 'utf8');
        expect(sweepStaleRunState({isolationRoot: workDir})).toEqual([]);
        expect(existsSync(runStateFile)).toBe(false)
    });

    test('the run\'s Bridge stop acts only on a run-bridge.mjs listening on the run\'s own port', () => {
        const killed = [];

        expect(stopRunBridge({
            commandFn  : pid => ({7301: '/rt/Neo Harness /rt/organism/ai/mcp/server/neural-link/run-bridge.mjs', 7302: '/usr/sbin/httpd -D FOREGROUND'})[pid] ?? '',
            killFn     : (pid, signal) => killed.push([pid, signal]),
            listenersFn: port => port === 51001 ? [7301, 7302] : [],
            port       : 51001
        })).toEqual({foreign: [7302], port: 51001, stopped: [7301]});
        expect(killed).toEqual([[7301, 'SIGKILL']]);

        // a script that merely ends in the name is not the Bridge
        expect(stopRunBridge({
            commandFn  : () => 'node /x/not-run-bridge.mjs',
            killFn     : () => { throw new Error('must not signal') },
            listenersFn: () => [7303],
            port       : 51001
        }).foreign).toEqual([7303])
    });

    test('a crashed run\'s recorded Bridge port is swept with its groups', () => {
        const killed = [];

        writeRunState({bridgePort: 51002, children: [], isolationRoot: workDir});

        expect(sweepStaleRunState({
            commandFn    : pid => pid === 7401 ? 'node /c/ai/mcp/server/neural-link/run-bridge.mjs' : '',
            isolationRoot: workDir,
            killFn       : (pid, signal) => killed.push([pid, signal]),
            listenersFn  : port => port === 51002 ? [7401] : []
        })).toEqual([7401]);
        expect(killed).toEqual([[7401, 'SIGKILL']]);
        expect(existsSync(path.join(workDir, 'run-state.json'))).toBe(false)
    });

    test('clearRunState removes the record after a clean stop and tolerates absence', () => {
        writeRunState({
            children: [{
                entry         : path.join(workDir, ORCHESTRATOR_ENTRY),
                ownershipToken: 'clean-token',
                pgid          : 7100
            }],
            isolationRoot: workDir
        });
        expect(existsSync(path.join(workDir, 'run-state.json'))).toBe(true);

        clearRunState({isolationRoot: workDir});
        expect(existsSync(path.join(workDir, 'run-state.json'))).toBe(false);

        clearRunState({isolationRoot: workDir}) // idempotent
    });

    test('detectLiveBrain: protocol identity drives attach; a foreign listener reads held-not-serving', async () => {
        const dataDir = path.join(workDir, 'orchestrator');

        mkdirSync(dataDir, {recursive: true});
        writeFileSync(path.join(dataDir, 'orchestrator-daemon.pid'), '8123', 'utf8');

        const live = await detectLiveBrain({
            productRoot,
            agentIdentityNodeId,
            bearerToken,
            commandFn          : () => `node ${ORCHESTRATOR_ENTRY}`,
            fleetPort          : 18501,
            killFn             : () => true,
            orchestratorDataDir: dataDir,
            probeFleetFn       : async options => {
                expect(options).toEqual({agentIdentityNodeId, bearerToken, port: 18501, productRoot});
                return {reusable: true, reason: 'same token, same viewer'}
            },
            probePortFn        : async () => true
        });

        expect(live).toEqual({
            fleetPortHeld     : true,
            fleetRefusalReason: null,
            fleetServing      : true,
            orchestratorAlive : true,
            orchestratorPid   : 8123
        });

        // A foreign HTTP server on the fleet port: occupied, but NOT the fleet protocol —
        // attach must not treat it as a reachable Brain surface.
        const squatted = await detectLiveBrain({
            productRoot,
            agentIdentityNodeId,
            bearerToken,
            commandFn          : () => `node ${ORCHESTRATOR_ENTRY}`,
            fleetPort          : 18501,
            killFn             : () => true,
            orchestratorDataDir: dataDir,
            probeFleetFn       : async () => ({reusable: false, reason: 'a process on the Fleet port rejected our bearer — refusing silent reuse'}),
            probePortFn        : async () => true
        });

        expect(squatted.fleetServing).toBe(false);
        expect(squatted.fleetPortHeld).toBe(true);
        expect(squatted.fleetRefusalReason).toContain('rejected our bearer');

        const unresolvedViewer = await detectLiveBrain({
            productRoot,
            agentIdentityNodeId: null,
            bearerToken,
            commandFn          : () => `node ${ORCHESTRATOR_ENTRY}`,
            fleetPort          : 18501,
            killFn             : () => true,
            orchestratorDataDir: dataDir,
            probeFleetFn       : probeFleetServing,
            probePortFn        : async () => true
        });

        expect(unresolvedViewer.fleetServing).toBe(false);
        expect(unresolvedViewer.fleetRefusalReason).toContain('canonical expected Fleet viewer');

        // A recycled pid running something else must NOT read as a live Brain.
        const foreign = await detectLiveBrain({
            productRoot,
            agentIdentityNodeId,
            bearerToken,
            commandFn          : () => '/usr/bin/some-other-tool',
            fleetPort          : 18501,
            killFn             : () => true,
            orchestratorDataDir: dataDir,
            probeFleetFn       : async () => { throw new Error('a free port must not be probed as an incumbent') },
            probePortFn        : async () => false
        });

        expect(foreign.orchestratorAlive).toBe(false);
        expect(foreign.fleetServing).toBe(false);
        expect(foreign.fleetPortHeld).toBe(false);

        // No PID file at all.
        const missing = await detectLiveBrain({
            productRoot,
            agentIdentityNodeId,
            bearerToken,
            fleetPort          : 18501,
            orchestratorDataDir: path.join(workDir, 'nowhere'),
            probeFleetFn       : async () => { throw new Error('a free port must not be probed as an incumbent') },
            probePortFn        : async () => false
        });

        expect(missing.orchestratorAlive).toBe(false)
    });

    test('allocatePort returns a free loopback port and probePort tracks its occupancy', async () => {
        const port = await allocatePort();

        expect(await probePort({port, timeoutMs: 500})).toBe(false);

        const server = net.createServer();

        await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
        expect(await probePort({port, timeoutMs: 500})).toBe(true);
        await new Promise(resolve => server.close(resolve));
        expect(await probePort({port, timeoutMs: 500})).toBe(false)
    });

    test('run-state file content carries the ownership token per group', () => {
        const entry = path.join(workDir, ORCHESTRATOR_ENTRY);

        writeRunState({
            children     : [{entry, ownershipToken: 'token-111', pgid: 111}],
            isolationRoot: workDir
        });

        expect(JSON.parse(readFileSync(path.join(workDir, 'run-state.json'), 'utf8')))
            .toEqual({children: [{entry, ownershipToken: 'token-111', pgid: 111}]})
    })
});

test.describe('registerOwnedChild — teardown ownership is unconditional; Brain observation routes by flag', () => {
    test('owner coverage is deterministic: observed AND unobserved children BOTH join the drain list', () => {
        const
            children = [],
            watched  = [],
            organism = new EventEmitter(),
            uiFleet  = new EventEmitter(),
            watch    = (child, label) => watched.push(label);

        registerOwnedChild({children, entry: {child: organism, label: 'orchestrator'}, watch});
        registerOwnedChild({children, entry: {child: uiFleet, label: 'fleet', observeBrain: false}, watch, onUnobservedExit: () => {}});

        // The cycle-1 falsifier's inverse, pinned: the drain list carries EVERY registered child
        // regardless of observation routing — ownership never narrows with the watcher.
        expect(children.map(entry => entry.label)).toEqual(['orchestrator', 'fleet']);
        expect(watched).toEqual(['orchestrator'])
    });

    test('an unobserved child\'s death reaches the diagnostic sink — and ONLY the sink', () => {
        const
            children = [],
            logged   = [],
            watched  = [],
            uiFleet  = new EventEmitter();

        registerOwnedChild({
            children,
            entry           : {child: uiFleet, label: 'fleet', observeBrain: false},
            onUnobservedExit: summary => logged.push(summary),
            watch           : (child, label) => watched.push(label)
        });

        uiFleet.emit('exit', null, 'SIGKILL');

        // Fault visibility WITHOUT health mutation: the sink names the child and the signal,
        // while the Brain-health watcher was never attached (a UI transport is not a Brain).
        expect(logged).toEqual(['fleet: exit signal SIGKILL']);
        expect(watched).toEqual([])
    });

    test('an observed child routes to the Brain watcher and never to the sink', () => {
        const
            children = [],
            logged   = [],
            watched  = [],
            organism = new EventEmitter();

        registerOwnedChild({
            children,
            entry           : {child: organism, label: 'orchestrator'},
            onUnobservedExit: summary => logged.push(summary),
            watch           : (child, label) => watched.push(label)
        });

        expect(watched).toEqual(['orchestrator']);
        expect(logged).toEqual([])
    })
});

test.describe('resolveUiFleetTransport — the reuse|spawn|foreign OWNER COMPOSITION is witnessed, not just its parts', () => {
    test('reuse: a canonical same-bearer listener is adopted — spawn and registration are NEVER invoked', async () => {
        const
            calls   = {registered: [], spawned: 0},
            outcome = [];

        const result = await resolveUiFleetTransport({
            productRoot,
            awaitReady    : async () => { throw new Error('awaitReady must not run on reuse') },
            bearerToken   : 'shell-held-bearer',
            fleetPort     : 18083,
            onOutcome     : line => outcome.push(line),
            probePortFn   : async () => true,
            probeServingFn: async () => ({reusable: true}),
            registerChild : entry => calls.registered.push(entry),
            spawn         : () => { calls.spawned++; throw new Error('spawn must not run on reuse') }
        });

        expect(result).toEqual({fleetPort: 18083, mode: 'reuse', up: true});
        expect(calls.spawned).toBe(0);
        expect(calls.registered).toEqual([]);
        expect(outcome).toEqual(['reuse fleetPort=18083'])
    });

    test('foreign listener: refusal is named, up stays false, the window path never throws — and nothing spawns', async () => {
        const
            calls   = {registered: [], spawned: 0},
            outcome = [];

        const result = await resolveUiFleetTransport({
            productRoot,
            awaitReady    : async () => { throw new Error('awaitReady must not run on foreign') },
            bearerToken   : 'shell-held-bearer',
            fleetPort     : 18083,
            onOutcome     : line => outcome.push(line),
            probePortFn   : async () => true,
            probeServingFn: async () => ({reusable: false, reason: 'bearer subject mismatch'}),
            registerChild : entry => calls.registered.push(entry),
            spawn         : () => { calls.spawned++; throw new Error('spawn must not run on foreign') }
        });

        // the refusal travels IN the outcome: the cockpit banner renders the named case, so the
        // shell log must not be the only place the reason exists
        expect(result).toEqual({fleetPort: 18083, mode: 'foreign-listener', reason: 'bearer subject mismatch', up: false});
        expect(calls.spawned).toBe(0);
        expect(calls.registered).toEqual([]);
        expect(outcome).toEqual(['foreign-listener fleetPort=18083 reason=bearer subject mismatch'])
    });

    test('spawn: the composition itself registers observeBrain:false and gates up:true on real readiness', async () => {
        const
            child    = new EventEmitter(),
            sequence = [],
            calls    = {registered: []};

        const result = await resolveUiFleetTransport({
            productRoot,
            awaitReady    : async ({bearerToken, port, productRoot: requestProductRoot, repoRoot}) => {
                expect(requestProductRoot).toBe(productRoot);
                expect(repoRoot).toBe('/fixture/runtime');
                sequence.push(`ready:${bearerToken}:${port}`)
            },
            bearerToken   : 'shell-held-bearer',
            fleetPort     : 18083,
            onOutcome     : line => sequence.push(line),
            probePortFn   : async () => false,
            probeServingFn: async () => { throw new Error('serving probe must not run on a free port') },
            registerChild : entry => { calls.registered.push(entry); sequence.push('registered') },
            repoRoot      : '/fixture/runtime',
            spawn         : ({fleetPort}) => { sequence.push(`spawn:${fleetPort}`); return child }
        });

        expect(result).toEqual({fleetPort: 18083, mode: 'spawn', up: true});
        // The cycle-1 invariant is wired IN the composition: ownership without Brain observation.
        expect(calls.registered).toEqual([{child, label: 'fleet', observeBrain: false}]);
        // Registration precedes readiness (an early quit must find the owner non-empty), and
        // readiness precedes the up:true outcome line.
        expect(sequence).toEqual(['spawn:18083', 'registered', 'ready:shell-held-bearer:18083', 'spawn fleetPort=18083'])
    })
});

test.describe('transport starting fact & plane-starting recovery (#735, #739)', () => {
    test('startTransportFact, markTransportStarting, and readTransportFact carry since and compute elapsedMs', () => {
        let   clock = 10_000;
        const now   = () => clock;

        const initial = startTransportFact({now});
        expect(initial).toEqual({phase: 'starting', since: 10_000});

        clock = 25_000;
        const slowFleet = markTransportStarting(initial, 'fleet-starting', {now});
        expect(slowFleet).toEqual({
            elapsedMs: 15_000,
            phase    : 'starting',
            reason   : 'fleet-starting',
            since    : 10_000
        });

        clock = 33_400;
        expect(readTransportFact(slowFleet, {now})).toEqual({
            elapsedMs: 23_400,
            phase    : 'starting',
            reason   : 'fleet-starting',
            since    : 10_000
        });

        const settled = {fleetPort: 8083, mode: 'spawn', phase: 'settled', reason: null, up: true};
        expect(readTransportFact(settled, {now})).toBe(settled);
        expect(readTransportFact(null, {now})).toBeNull()
    });

    test('AC-1 (#735): stored plane unreachable at boot enters plane-starting, re-probes in flight one at a time, and boots Fleet when accepted', async () => {
        expect(PLANE_STARTING_RETRY_MS).toBe(5_000);

        let clock = 1_000;
        const
            now         = () => clock,
            children    = [],
            watched     = [],
            startingLog = [],
            sleeps      = [],
            probes      = [],
            planeConfig = {bearer: 'pat-secret', identity: '@ada', planeBase: 'http://127.0.0.1:8080'};

        let attemptCount = 0,
            inFlight     = 0,
            maxInFlight  = 0;

        const probeAnswers = [
            {verdict: 'unreachable'}, // initial typePlaneRefusal probe -> plane-unreachable
            {verdict: 'unreachable'}, // retry 1 at +5s -> still unreachable
            {verdict: 'accepted', identity: '@ada'} // retry 2 at +10s -> plane is up!
        ];

        const result = await bootFleetWithPlaneRecovery({
            children,
            mode           : 'plane-attach',
            now,
            onPlaneStarting: fact => startingLog.push(fact),
            planeConfig,
            probe          : async ({bearer, planeBase}) => {
                inFlight++;
                maxInFlight = Math.max(maxInFlight, inFlight);
                probes.push({at: clock, bearer, planeBase});
                await new Promise(resolve => setTimeout(resolve, 0));
                inFlight--;
                return probeAnswers.shift() ?? {verdict: 'unreachable'}
            },
            sleep          : async ms => {
                sleeps.push(ms);
                clock += ms
            },
            spawnAttempt   : async () => {
                attemptCount++;
                const child = createFakeChild({pid: 5000 + attemptCount});

                if (attemptCount === 1) {
                    return {
                        awaitReady: async () => {
                            child.exitCode = 1;
                            queueMicrotask(() => child.emit('close', 1, null));
                            throw new Error('fleet transport exited before readiness (code=1)')
                        },
                        child,
                        entry   : {child, label: 'fleet'},
                        lastLine: () => '[fleet] ECONNREFUSED 127.0.0.1:8080',
                        secrets : ['pat-secret']
                    }
                }

                return {
                    awaitReady: async () => {},
                    child,
                    entry     : {child, label: 'fleet'},
                    lastLine  : () => null,
                    secrets   : ['pat-secret']
                }
            },
            watch          : (child, label) => watched.push({label, pid: child.pid})
        });

        expect(result.ok).toBe(true);
        expect(attemptCount).toBe(2);
        expect(maxInFlight).toBe(1);
        expect(startingLog).toEqual([{
            elapsedMs: 0,
            phase    : 'starting',
            reason   : 'plane-starting',
            since    : 1_000
        }]);
        expect(sleeps).toEqual([5_000, 5_000]);
        expect(children).toHaveLength(1);
        expect(children[0].child.pid).toBe(5002);
        // Watch attached only to the ready child — the first exited child did not poison Brain health
        expect(watched).toEqual([{label: 'fleet', pid: 5002}])
    });

    test('#847: a stored plane silent past three minutes is still waited for, and attaches when it answers', async () => {
        let attemptCount = 0,
            clock        = 0;

        const
            planeConfig  = {bearer: 'pat-secret', identity: '@ada', planeBase: 'http://127.0.0.1:8080'},
            // the boot's own typing probe, then 40 silent re-probes (200 s), then the plane
            probeAnswers = [...Array(41).fill({verdict: 'unreachable'}), {verdict: 'accepted', identity: '@ada'}];

        const result = await bootFleetWithPlaneRecovery({
            mode        : 'plane-attach',
            now         : () => clock,
            planeConfig,
            probe       : async () => probeAnswers.shift() ?? {verdict: 'unreachable'},
            sleep       : async ms => {clock += ms},
            spawnAttempt: async () => {
                attemptCount++;
                const child = createFakeChild({pid: 6000 + attemptCount});

                return attemptCount === 1
                    ? {
                        awaitReady: async () => {
                            child.exitCode = 1;
                            queueMicrotask(() => child.emit('close', 1, null));
                            throw new Error('fleet transport exited before readiness (code=1)')
                        },
                        child,
                        lastLine: () => '[fleet] plane unreachable'
                    }
                    : {awaitReady: async () => {}, child}
            }
        });

        expect(result.ok).toBe(true);
        expect(attemptCount).toBe(2);
        expect(clock, 'the wait outlived the 180 s it used to end at').toBe(205_000)
    });

    test('#1296: each unanswered re-probe says so, and the wait goes on without waiting for whoever listens', async () => {
        let attemptCount = 0,
            clock        = 0;

        const
            silentAt     = [],
            // the boot's own typing probe, two silent re-probes, one the plane refuses while it comes up, then the plane
            probeAnswers = [{verdict: 'unreachable'}, {verdict: 'unreachable'}, {verdict: 'unreachable'}, null, {verdict: 'accepted', identity: '@ada'}];

        const result = await bootFleetWithPlaneRecovery({
            mode         : 'plane-attach',
            now          : () => clock,
            onPlaneSilent: () => {
                silentAt.push(clock);
                return new Promise(() => {})
            },
            planeConfig  : {bearer: 'pat-secret', identity: '@ada', planeBase: 'http://127.0.0.1:8080'},
            probe        : async () => probeAnswers.shift(),
            sleep        : async ms => {clock += ms},
            spawnAttempt : async () => {
                attemptCount++;
                const child = createFakeChild({pid: 6100 + attemptCount});

                return attemptCount === 1
                    ? {
                        awaitReady: async () => {
                            child.exitCode = 1;
                            queueMicrotask(() => child.emit('close', 1, null));
                            throw new Error('fleet transport exited before readiness (code=1)')
                        },
                        child,
                        lastLine: () => '[fleet] plane unreachable'
                    }
                    : {awaitReady: async () => {}, child}
            }
        });

        expect(result.ok).toBe(true);
        expect(silentAt).toEqual([5_000, 10_000]);
        expect(clock).toBe(20_000)
    });

    test('#847: quit ends a silent wait with the boot\'s plane-unreachable refusal', async () => {
        let sleeps = 0;

        const
            children = [],
            quit     = new AbortController();

        await expect(bootFleetWithPlaneRecovery({
            children,
            mode        : 'plane-attach',
            planeConfig : {bearer: 'pat-secret', identity: '@ada', planeBase: 'http://127.0.0.1:8080'},
            probe       : async () => ({verdict: 'unreachable'}),
            signal      : quit.signal,
            sleep       : async () => {++sleeps === 60 && quit.abort()},
            spawnAttempt: async () => {
                const child = createFakeChild({pid: 6050});

                return {
                    awaitReady: async () => {
                        child.exitCode = 1;
                        queueMicrotask(() => child.emit('close', 1, null));
                        throw new Error('fleet transport exited before readiness (code=1)')
                    },
                    child,
                    lastLine: () => '[fleet] plane unreachable'
                }
            }
        })).rejects.toMatchObject({code: 'plane-unreachable', detail: 'http://127.0.0.1:8080'});

        expect(sleeps).toBe(60);
        expect(children).toEqual([])
    });

    test('#847: a Fleet child the plane refuses as unreachable after an accepted probe keeps the wait going', async () => {
        const failing = (child, line) => ({
            awaitReady: async () => {
                child.exitCode = 1;
                queueMicrotask(() => child.emit('close', 1, null));
                throw new Error('fleet transport exited before readiness (code=1)')
            },
            child,
            lastLine: () => line
        });

        // the plane answers, then restarts its containers before the child's own init (a login does this)
        let attemptCount = 0;

        const restarting = [
            {verdict: 'unreachable'},              // the boot's typing probe
            {verdict: 'accepted', identity: '@ada'}, // re-probe 1: the plane is up
            {verdict: 'unreachable'},              // attempt 2's typing probe: it went away again
            {verdict: 'accepted', identity: '@ada'}  // re-probe 2: back for good
        ];

        const result = await bootFleetWithPlaneRecovery({
            mode        : 'plane-attach',
            planeConfig : {bearer: 'pat-secret', identity: '@ada', planeBase: 'http://127.0.0.1:8080'},
            probe       : async () => restarting.shift() ?? {verdict: 'unreachable'},
            sleep       : async () => {},
            spawnAttempt: async () => {
                attemptCount++;
                const child = createFakeChild({pid: 6200 + attemptCount});

                return attemptCount < 3 ? failing(child, '[fleet] plane unreachable') : {awaitReady: async () => {}, child}
            }
        });

        expect(result.ok).toBe(true);
        expect(attemptCount).toBe(3);

        // any other refusal of that child still ends the wait with it
        attemptCount = 0;

        const refused = [{verdict: 'unreachable'}, {verdict: 'accepted', identity: '@ada'}, {verdict: 'rejected'}];

        await expect(bootFleetWithPlaneRecovery({
            mode        : 'plane-attach',
            planeConfig : {bearer: 'pat-secret', identity: '@ada', planeBase: 'http://127.0.0.1:8080'},
            probe       : async () => refused.shift() ?? {verdict: 'unreachable'},
            sleep       : async () => {},
            spawnAttempt: async () => failing(createFakeChild({pid: 6300 + ++attemptCount}), '[fleet] plane refused the PAT')
        })).rejects.toMatchObject({code: 'plane-credential-refused'});

        expect(attemptCount).toBe(2)
    });

    test('AC-2 (#735): a re-probe that answers rejected, identity-changed, or not-a-plane ends the wait at once with that typed refusal', async () => {
        const cases = [
            {answer: {verdict: 'rejected'}, expectedCode: 'plane-credential-refused'},
            {answer: {verdict: 'accepted', identity: '@other'}, expectedCode: 'plane-identity-changed'},
            {answer: {verdict: 'not-a-plane'}, expectedCode: 'plane-not-a-plane'}
        ];

        for (const {answer, expectedCode} of cases) {
            let clock  = 0,
                sleeps = 0;

            const
                planeConfig  = {bearer: 'pat-secret', identity: '@ada', planeBase: 'http://127.0.0.1:8080'},
                probeAnswers = [{verdict: 'unreachable'}, answer];

            await expect(bootFleetWithPlaneRecovery({
                mode : 'plane-attach',
                now  : () => clock,
                planeConfig,
                probe: async () => probeAnswers.shift() ?? {verdict: 'unreachable'},
                sleep: async ms => {
                    sleeps++;
                    clock += ms
                },
                spawnAttempt: async () => {
                    const child = createFakeChild({pid: 6100});
                    return {
                        awaitReady: async () => {
                            child.exitCode = 1;
                            queueMicrotask(() => child.emit('close', 1, null));
                            throw new Error('fleet transport exited before readiness (code=1)')
                        },
                        child,
                        lastLine  : () => '[fleet] refused'
                    }
                }
            })).rejects.toMatchObject({
                code  : expectedCode,
                detail: 'http://127.0.0.1:8080'
            });

            expect(sleeps, expectedCode).toBe(1);
            expect(clock, expectedCode).toBe(PLANE_STARTING_RETRY_MS)
        }
    });

    test('AC-4 (#735): no stored plane record, non-plane-attach mode, or a non-unreachable initial refusal never enters plane-starting', async () => {
        let startingCalled = 0,
            sleeps         = 0;

        // 1. No stored plane record (planeConfig: null -> initial refusal stays plane-refused)
        await expect(bootFleetWithPlaneRecovery({
            mode           : 'plane-attach',
            onPlaneStarting: () => startingCalled++,
            planeConfig    : null,
            probe          : async () => null,
            sleep          : async () => { sleeps++ },
            spawnAttempt   : async () => {
                const child = createFakeChild({pid: 7001});
                return {
                    awaitReady: async () => {
                        child.exitCode = 1;
                        queueMicrotask(() => child.emit('close', 1, null));
                        throw new Error('exited')
                    },
                    child,
                    lastLine  : () => '[fleet] env-supplied plane refused'
                }
            }
        })).rejects.toMatchObject({code: 'plane-refused'});

        // 2. Initial refusal is plane-credential-refused (not plane-unreachable)
        await expect(bootFleetWithPlaneRecovery({
            mode           : 'plane-attach',
            onPlaneStarting: () => startingCalled++,
            planeConfig    : {bearer: 'pat', identity: '@ada', planeBase: 'http://127.0.0.1:8080'},
            probe          : async () => ({verdict: 'rejected'}),
            sleep          : async () => { sleeps++ },
            spawnAttempt   : async () => {
                const child = createFakeChild({pid: 7002});
                return {
                    awaitReady: async () => {
                        child.exitCode = 1;
                        queueMicrotask(() => child.emit('close', 1, null));
                        throw new Error('exited')
                    },
                    child,
                    lastLine  : () => '[fleet] 401'
                }
            }
        })).rejects.toMatchObject({code: 'plane-credential-refused'});

        expect(startingCalled).toBe(0);
        expect(sleeps).toBe(0)
    })
});

test.describe('retryBrainBoot — a refused boot runs again in process (#849)', () => {
    /**
     * @summary A retry over a settled boot, with a lifecycle and a boot seam that record what ran.
     * @param {Object|null} boot The settled boot.
     * @param {Object} [options]
     * @param {Boolean} [options.faulted=false] The lifecycle saw an owned-child fault.
     * @param {Boolean} [options.quitting=false]
     * @returns {{episodes: Number, retry: Object, starts: Number}}
     */
    function retryOver(boot, {faulted = false, quitting = false} = {}) {
        const
            ran   = {episodes: 0, starts: 0},
            retry = retryBrainBoot({
                boot,
                lifecycle: {beginBrainBoot: () => { ran.episodes++; return !faulted }},
                quitting,
                start    : () => { ran.starts++; return Promise.resolve({up: true}) }
            });

        return {...ran, retry}
    }

    const refusedAs = source => ({cause: {detail: 'http://127.0.0.1:9', source}, error: 'refused', up: false});

    test('each refusal that says nothing against the stored PAT opens a new episode and boots once more', () => {
        expect([...RETRYABLE_BOOT_REFUSALS].sort()).toEqual(['plane-not-a-plane', 'plane-refused', 'plane-unreachable']);

        for (const source of RETRYABLE_BOOT_REFUSALS) {
            const {episodes, retry, starts} = retryOver(refusedAs(source));

            expect(retry.ok, source).toBe(true);
            expect(retry.reason, source).toBeNull();
            expect(retry.boot, source).toBeInstanceOf(Promise);
            expect({episodes, starts}, source).toEqual({episodes: 1, starts: 1});
            expect(bootFailureCause(Object.assign(new Error('x'), {code: source})), `${source} is a cause a boot settles with`).not.toBeNull()
        }
    });

    test('a refusal a retry cannot fix, a boot that is up or still running, and a quitting shell start nothing', () => {
        const cases = [
            [refusedAs('plane-credential-refused'), {},               'not-retryable'],
            [refusedAs('plane-identity-changed'),   {},               'not-retryable'],
            [refusedAs('organism-beside-plane'),    {},               'not-retryable'],
            [{cause: null, error: 'x', up: false},  {},               'not-retryable'],
            [refusedAs('plane-refused'),            {faulted: true},  'not-retryable'],
            [{fleetPort: 8083, up: true},           {},               'boot-up'],
            [null,                                  {},               'boot-running'],
            [refusedAs('plane-refused'),            {quitting: true}, 'quitting']
        ];

        for (const [boot, options, reason] of cases) {
            const {retry, starts} = retryOver(boot, options);

            expect(retry, reason).toEqual({boot: null, ok: false, reason});
            expect(starts, reason).toBe(0)
        }
    })
});

test.describe('own-mode local plane supervision & attach controls', () => {
    const resolveBrainRoot = () => process.env.NEO_AGENTOS_RUNTIME_ROOT || path.join(productRoot, 'node_modules/neo-agent-brain');

    let workDir;

    test.beforeEach(async () => {
        workDir = await mkdtemp(path.join(tmpdir(), 'neo-local-plane-'))
    });

    test.afterEach(async () => {
        await rm(workDir, {force: true, recursive: true})
    });

    test('loadOwnModeContracts requires an explicit absolute runtimeRoot and caches by resolved path', async () => {
        const runtimeRoot = resolveBrainRoot();

        expect(() => loadOwnModeContracts()).toThrow(/absolute runtimeRoot/);
        expect(() => loadOwnModeContracts({runtimeRoot: 'relative/brain'})).toThrow(/absolute runtimeRoot/);

        const first = loadOwnModeContracts({runtimeRoot});

        expect(loadOwnModeContracts({runtimeRoot: path.join(runtimeRoot, '.')})).toBe(first);

        const contracts = await first;

        expect(typeof contracts.assertLoopbackPlaneBase).toBe('function');
        expect(typeof contracts.ensureOwnModeSeatTokenRegistry).toBe('function');
        expect(typeof contracts.normalizeLoopbackPlaneBase).toBe('function');
        expect(typeof contracts.startLoopbackPlaneIngress).toBe('function')
    });

    test('resolveLocalPlanePort and buildOwnModeMcpEnv honor precedence, bounds, and WAL drain isolation', async () => {
        const {assertLoopbackPlaneBase} = await loadOwnModeContracts({runtimeRoot: resolveBrainRoot()});

        expect(DEFAULT_LOCAL_PLANE_PORT).toBe(8084);
        expect(resolveLocalPlaneBind({assertLoopbackBaseFn: assertLoopbackPlaneBase, env: {}})).toEqual({host: '127.0.0.1', port: 8084});
        expect(resolveLocalPlaneBind({assertLoopbackBaseFn: assertLoopbackPlaneBase, env: {NEO_FLEET_LOCAL_PLANE_BASE: 'http://[::1]:19085'}})).toEqual({host: '::1', port: 19085});
        expect(resolveLocalPlanePort({assertLoopbackBaseFn: assertLoopbackPlaneBase, env: {}})).toBe(8084);
        expect(resolveLocalPlanePort({assertLoopbackBaseFn: assertLoopbackPlaneBase, env: {NEO_LOCAL_PLANE_PORT: '18084'}})).toBe(18084);
        expect(resolveLocalPlanePort({assertLoopbackBaseFn: assertLoopbackPlaneBase, env: {NEO_FLEET_LOCAL_PLANE_BASE: 'http://localhost:19084', NEO_LOCAL_PLANE_PORT: '18084'}})).toBe(19084);
        expect(resolveLocalPlanePort({assertLoopbackBaseFn: assertLoopbackPlaneBase, env: {NEO_FLEET_LOCAL_PLANE_BASE: 'http://localhost'}})).toBe(80);

        for (const badPort of ['0', '65536', '-1', '8084.5', '8084abc', '0x10']) {
            expect(() => resolveLocalPlanePort({assertLoopbackBaseFn: assertLoopbackPlaneBase, env: {NEO_LOCAL_PLANE_PORT: badPort}}), badPort)
                .toThrow(RangeError)
        }

        const
            registryPath = path.join(workDir, 'seat-tokens', 'registry.json'),
            mcEnv        = buildOwnModeMcpEnv({baseEnv: {BASE_FLAG: '1'}, kind: 'mc', planeId: 'neo-local-canonical', port: 41001, registryPath}),
            kbEnv        = buildOwnModeMcpEnv({baseEnv: {BASE_FLAG: '1'}, kind: 'kb', planeId: 'neo-local-canonical', port: 41002, registryPath});

        // Only the server that holds identities may create the one a minted token names
        expect(mcEnv).toEqual({
            BASE_FLAG                               : '1',
            MCP_HTTP_PORT                           : '41001',
            NEO_AUTH_AUTO_PROVISION_IDENTITY_SOURCES: 'seat-token',
            NEO_AUTH_MODE                           : 'seat-token',
            NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH       : registryPath,
            NEO_MCP_LISTEN_HOST                     : '127.0.0.1',
            NEO_MEMORY_WAL_IN_PROCESS_DRAIN         : 'false',
            NEO_MESSAGE_WAL_IN_PROCESS_DRAIN        : 'false',
            NEO_PLANE_ID                            : 'neo-local-canonical',
            NEO_TRANSPORT                           : 'streamable-http'
        });
        expect(kbEnv).toEqual({
            BASE_FLAG                        : '1',
            MCP_HTTP_PORT                    : '41002',
            NEO_AUTH_MODE                    : 'seat-token',
            NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH: registryPath,
            NEO_MCP_LISTEN_HOST              : '127.0.0.1',
            NEO_PLANE_ID                     : 'neo-local-canonical',
            NEO_TRANSPORT                    : 'streamable-http'
        })
    });

    test('bootOwnModeLocalPlane ensures registry before spawning, registers [mc, kb], and exposes planeEnv', async () => {
        const
            events       = [],
            registered   = [],
            spawned      = [],
            registryPath = path.join(workDir, 'seat-tokens', 'registry.json'),
            ingressPort  = await allocatePort(),
            ports        = [42001, 42002];

        const result = await bootOwnModeLocalPlane({
            allocatePortFn : async () => ports.shift(),
            awaitChildReady: async ({child, label, port}) => {
                events.push(`ready:${label}:${port}:${child.entry}`)
            },
            baseEnv        : {NEO_MEMORY_DB_PATH: '/tmp/graph.sqlite'},
            env            : {NEO_LOCAL_PLANE_PORT: String(ingressPort)},
            loadContracts  : async () => ({
                assertLoopbackPlaneBase: value => value,
                ensureOwnModeSeatTokenRegistry: async ({planeId, registryPath: target}) => {
                    events.push(`registry:${planeId}:${target}`);
                    return {created: true}
                },
                startLoopbackPlaneIngress: async ({host, kbPort, mcPort, port}) => {
                    events.push(`ingress:${host}:${port}:${mcPort}:${kbPort}`);
                    return {baseUrl: `http://${host}:${port}`, close: async () => {}, port}
                }
            }),
            planeId        : 'neo-local-canonical',
            probePortFn    : async () => false,
            registerChild  : entry => {
                events.push(`register:${entry.label}`);
                registered.push(entry)
            },
            registryPath,
            runtimeRoot    : '/abs/brain',
            startChild     : ({entry, env, repoRoot}) => {
                events.push(`spawn:${entry}`);
                spawned.push({entry, env, repoRoot});
                const child = createFakeChild({pid: 9000 + spawned.length});
                child.entry = entry;
                child.neoHarnessIdentity = {entry: path.join(repoRoot, entry), ownershipToken: `tok-${spawned.length}`};
                return child
            }
        });

        expect(events.slice(0, 5)).toEqual([
            `registry:neo-local-canonical:${registryPath}`,
            `spawn:${MEMORY_CORE_SERVER_ENTRY}`,
            'register:mc',
            `spawn:${KNOWLEDGE_BASE_SERVER_ENTRY}`,
            'register:kb'
        ]);
        expect(events.slice(5)).toEqual([
            `ready:memory-core:42001:${MEMORY_CORE_SERVER_ENTRY}`,
            `ready:knowledge-base:42002:${KNOWLEDGE_BASE_SERVER_ENTRY}`,
            `ingress:127.0.0.1:${ingressPort}:42001:42002`
        ]);
        expect(registered.map(entry => entry.label)).toEqual(['mc', 'kb']);
        expect(registered[0].ownershipToken).toBe('tok-1');
        expect(registered[1].ownershipToken).toBe('tok-2');
        expect(spawned[0].env).toMatchObject({
            MCP_HTTP_PORT                    : '42001',
            NEO_AUTH_MODE                    : 'seat-token',
            NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH: registryPath,
            NEO_MCP_LISTEN_HOST              : '127.0.0.1',
            NEO_MEMORY_DB_PATH               : '/tmp/graph.sqlite',
            NEO_MEMORY_WAL_IN_PROCESS_DRAIN  : 'false',
            NEO_MESSAGE_WAL_IN_PROCESS_DRAIN : 'false',
            NEO_TRANSPORT                    : 'streamable-http'
        });
        expect(spawned[1].env).toMatchObject({
            MCP_HTTP_PORT                    : '42002',
            NEO_AUTH_MODE                    : 'seat-token',
            NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH: registryPath,
            NEO_MCP_LISTEN_HOST              : '127.0.0.1',
            NEO_TRANSPORT                    : 'streamable-http'
        });
        expect(spawned[1].env.NEO_MEMORY_WAL_IN_PROCESS_DRAIN).toBeUndefined();
        expect(result).toMatchObject({
            kbPort        : 42002,
            localPlaneBase: `http://127.0.0.1:${ingressPort}`,
            localPlanePort: ingressPort,
            mcPort        : 42001,
            planeEnv      : {
                NEO_AUTH_SEAT_TOKEN_REGISTRY_PATH: registryPath,
                NEO_FLEET_LOCAL_PLANE_BASE       : `http://127.0.0.1:${ingressPort}`
            },
            registryPath
        })
    });

    test('second-spawn and post-ingress failures register every spawned child and drain owned resources while preserving the original cause', async () => {
        const
            runtimeRoot  = resolveBrainRoot(),
            registryPath = path.join(workDir, 'seat-tokens', 'registry.json');

        // 1. Second-spawn failure: mc is registered BEFORE kb spawn throws, and settleBrainBootAttempt drains [orchestrator, mc].
        const
            children1 = [],
            drained1  = [],
            orch1     = createFakeChild({pid: 9201}),
            mc1       = createFakeChild({pid: 9202}),
            groups1   = {
                9201: createFakeGroup({diesOn: ['SIGINT'], pid: 9201}),
                9202: createFakeGroup({diesOn: ['SIGINT'], pid: 9202})
            };

        const settled1 = await settleBrainBootAttempt({
            boot: async () => {
                children1.push({child: orch1, label: 'orchestrator'});
                await bootOwnModeLocalPlane({
                    allocatePortFn: async () => await allocatePort(),
                    ephemeralIngress: true,
                    registerChild : entry => children1.push(entry),
                    registryPath,
                    runtimeRoot,
                    startChild    : ({entry}) => {
                        if (entry === MEMORY_CORE_SERVER_ENTRY) return mc1;
                        throw new Error('kb spawn ENOENT')
                    }
                });
                return {up: true}
            },
            drain: async () => {
                const copy = children1.splice(0);
                await stopBrainTree(copy, {
                    graceMs: 300,
                    killFn : (target, signal) => {
                        const pid = Math.abs(target);
                        signal === 'SIGINT' && drained1.push(pid);
                        return groups1[pid].killFn(target, signal)
                    },
                    pollMs : 15
                })
            }
        });

        expect(settled1).toEqual({cause: null, error: 'kb spawn ENOENT', up: false});
        expect(drained1).toEqual([9202, 9201]);
        expect(children1).toEqual([]);

        // 2. Post-ingress failure (e.g. fleet boot refusal after localIngress bound): drains localIngress + children and preserves typed cause even if drain throws.
        const
            children2  = [],
            drainSteps = [],
            orch2      = createFakeChild({pid: 9301}),
            mc2        = createFakeChild({pid: 9302}),
            kb2        = createFakeChild({pid: 9303}),
            groups2    = {
                9301: createFakeGroup({diesOn: ['SIGINT'], pid: 9301}),
                9302: createFakeGroup({diesOn: ['SIGINT'], pid: 9302}),
                9303: createFakeGroup({diesOn: ['SIGINT'], pid: 9303})
            };

        let localIngress2 = null,
            drainErrSeen  = null;

        const typedRefusal = besidePlaneRefusal(8000);

        const settled2 = await settleBrainBootAttempt({
            boot: async () => {
                children2.push({child: orch2, label: 'orchestrator'});
                const localPlane = await bootOwnModeLocalPlane({
                    allocatePortFn  : async () => await allocatePort(),
                    awaitChildReady : async () => {},
                    ephemeralIngress: true,
                    registerChild   : entry => children2.push(entry),
                    registryPath,
                    runtimeRoot,
                    startChild      : ({entry}) => entry === MEMORY_CORE_SERVER_ENTRY ? mc2 : kb2
                });

                localIngress2 = localPlane.localIngress;
                expect(await probePort({host: '127.0.0.1', port: localPlane.localPlanePort})).toBe(true);
                throw typedRefusal
            },
            drain: async () => {
                const
                    ingress = localIngress2,
                    copy    = children2.splice(0);

                localIngress2 = null;
                if (ingress) {
                    await ingress.close();
                    drainSteps.push(`ingress-closed:${ingress.port}`)
                }
                await stopBrainTree(copy, {
                    graceMs: 300,
                    killFn : (target, signal) => {
                        const pid = Math.abs(target);
                        signal === 'SIGINT' && drainSteps.push(`sigint:${pid}`);
                        return groups2[pid].killFn(target, signal)
                    },
                    pollMs : 15
                });
                throw new Error('secondary drain warning')
            },
            onDrainFailed: error => { drainErrSeen = error.message }
        });

        expect(settled2.up).toBe(false);
        expect(settled2.cause).toEqual(bootFailureCause(typedRefusal));
        expect(settled2.error).toBe(typedRefusal.message);
        expect(drainErrSeen).toBe('secondary drain warning');
        expect(drainSteps[0]).toMatch(/^ingress-closed:\d+$/);
        expect(drainSteps.slice(1)).toEqual(['sigint:9303', 'sigint:9302', 'sigint:9301']);
        const closedPort = Number(drainSteps[0].split(':')[1]);
        expect(await probePort({host: '127.0.0.1', port: closedPort})).toBe(false)
    });

    test('detached-seat cockpit reopen proof: already-launched MCP client recovers both neo-memory-core and neo-knowledge-base sessions across backend port rotation', async () => {
        const
            runtimeRoot  = resolveBrainRoot(),
            brainRequire = createRequire(path.join(runtimeRoot, 'package.json')),
            {McpServer}  = brainRequire('@modelcontextprotocol/sdk/server/mcp.js'),
            {StreamableHTTPServerTransport} = brainRequire('@modelcontextprotocol/sdk/server/streamableHttp.js'),
            provisioner  = await import(pathToFileURL(path.join(runtimeRoot, 'ai/services/fleet/ownModeSeatTokenProvisioner.mjs')).href),
            seatTokenMod = await import(pathToFileURL(path.join(runtimeRoot, 'ai/mcp/server/shared/helpers/seatToken.mjs')).href),
            planeId      = 'neo-local-canonical',
            registryPath = path.join(workDir, 'seat-tokens', 'registry.json'),
            stablePort   = await allocatePort(),
            servers      = [];

        let boot1 = null,
            boot2 = null;

        /** @summary Starts a real Streamable HTTP MCP server protected by seat-token auth on `port`. */
        async function startRealSeatMcpServer({kind, port}) {
            const serverName = kind === 'mc' ? 'neo-memory-core' : 'neo-knowledge-base';
            const transports = new Map();

            const httpServer = http.createServer(async (req, res) => {
                if (req.url !== '/mcp') {
                    res.writeHead(404).end();
                    return
                }

                const auth = req.headers.authorization || '';
                const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
                let outcome;

                try {
                    const registry = seatTokenMod.readSeatTokenRegistry(registryPath);
                    outcome = seatTokenMod.verifySeatToken({planeId, registry, token})
                } catch {
                    outcome = {ok: false, reason: 'registry-unreadable'}
                }

                if (!outcome.ok) {
                    res.writeHead(401, {
                        'content-type'    : 'application/json',
                        'www-authenticate': 'Bearer error="invalid_token", error_description="Missing or invalid seat token"'
                    }).end(JSON.stringify({error: 'invalid_token', error_description: 'Missing or invalid seat token'}));
                    return
                }

                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
                const sessionId = req.headers['mcp-session-id'];

                if (sessionId) {
                    const existing = transports.get(sessionId);
                    if (!existing) {
                        res.writeHead(404, {'content-type': 'application/json'}).end(JSON.stringify({error: 'Session not found'}));
                        return
                    }
                    await existing.handleRequest(req, res, body);
                    return
                }

                const transport = new StreamableHTTPServerTransport({
                    sessionIdGenerator  : () => crypto.randomUUID(),
                    onsessioninitialized: id => transports.set(id, transport),
                    onsessionclosed     : id => transports.delete(id)
                });
                const mcpServer = new McpServer({name: serverName, version: '1.0.0'});

                mcpServer.registerTool('healthcheck', {description: 'Reopen witness tool'}, async () => ({
                    content: [{type: 'text', text: JSON.stringify({kind, port, serverName, subject: outcome.row.agentIdentityNodeId})}]
                }));
                await mcpServer.connect(transport);
                await transport.handleRequest(req, res, body)
            });

            await new Promise((resolve, reject) => {
                httpServer.once('error', reject);
                httpServer.listen(port, '127.0.0.1', resolve)
            });

            return {
                close: () => new Promise(resolve => {
                    httpServer.close(() => resolve());
                    httpServer.closeAllConnections?.()
                }),
                port : httpServer.address().port
            }
        }

        /** @summary Models an already-launched seat MCP client holding one fixed URL and one Bearer seat token. */
        function createDetachedSeatMcpClient({token, url}) {
            let sessionId = null;
            let nextId    = 1;

            const post = async (payload, useSession = true) => {
                const response = await fetch(url, {
                    body   : JSON.stringify(payload),
                    headers: {
                        accept        : 'application/json, text/event-stream',
                        authorization : `Bearer ${token}`,
                        'content-type': 'application/json',
                        ...(useSession && sessionId ? {'mcp-session-id': sessionId} : {})
                    },
                    method : 'POST'
                });
                const text = await response.text();
                let parsed = null;
                try { parsed = JSON.parse(text) } catch {
                    for (const line of text.split(/\r?\n/)) {
                        if (line.startsWith('data:')) { parsed = JSON.parse(line.slice(5).trim()); break }
                    }
                }
                return {headers: response.headers, parsed, status: response.status}
            };

            return {
                get sessionId() { return sessionId },
                async initialize() {
                    const res = await post({
                        id     : nextId++,
                        jsonrpc: '2.0',
                        method : 'initialize',
                        params : {capabilities: {}, clientInfo: {name: 'detached-seat', version: '1.0.0'}, protocolVersion: '2025-03-26'}
                    }, false);
                    expect(res.status).toBe(200);
                    sessionId = res.headers.get('mcp-session-id');
                    expect(sessionId).toBeTruthy();
                    const notif = await post({jsonrpc: '2.0', method: 'notifications/initialized'}, true);
                    expect(notif.status).toBe(202);
                    return res.parsed.result
                },
                async listToolsRaw() {
                    return await post({id: nextId++, jsonrpc: '2.0', method: 'tools/list', params: {}}, true)
                },
                async callHealthcheck() {
                    let res = await post({id: nextId++, jsonrpc: '2.0', method: 'tools/call', params: {arguments: {}, name: 'healthcheck'}}, true);
                    if (res.status === 404 && res.parsed?.error === 'Session not found') {
                        await this.initialize();
                        res = await post({id: nextId++, jsonrpc: '2.0', method: 'tools/call', params: {arguments: {}, name: 'healthcheck'}}, true)
                    }
                    expect(res.status).toBe(200);
                    return JSON.parse(res.parsed.result.content[0].text)
                }
            }
        }

        const makeStubSpawner = () => ({entry, env}) => {
            const
                kind  = entry === MEMORY_CORE_SERVER_ENTRY ? 'mc' : 'kb',
                port  = Number(env.MCP_HTTP_PORT),
                child = createFakeChild({pid: 9100 + servers.length});

            child.neoHarnessIdentity = {entry, ownershipToken: `stub-${kind}-${port}`};
            servers.push(startRealSeatMcpServer({kind, port}));
            return child
        };

        try {
            boot1 = await bootOwnModeLocalPlane({
                env          : {NEO_LOCAL_PLANE_PORT: String(stablePort)},
                planeId,
                registerChild: () => {},
                registryPath,
                runtimeRoot,
                startChild   : makeStubSpawner(),
                timeoutMs    : 5000
            });

            const liveServers1 = await Promise.all(servers.splice(0));

            expect(boot1.localPlanePort).toBe(stablePort);
            expect(boot1.localPlaneBase).toBe(`http://127.0.0.1:${stablePort}`);

            const minted = await provisioner.provisionOwnModeSeatToken({
                agentIdentityNodeId: 'AGENT_IDENTITY:@neo-gemini-julia',
                planeId,
                registryPath,
                seatId             : 'seat-julia'
            });

            // Also verify attach-mode protocol probe passes against this live protected ingress (unauthenticated RFC 6750 + authenticated initialize).
            await expect(resolveAttachLocalPlaneBase({
                env        : {NEO_FLEET_LOCAL_PLANE_BASE: boot1.localPlaneBase},
                runtimeRoot
            })).resolves.toEqual({
                localPlaneBase: boot1.localPlaneBase,
                planeEnv      : {NEO_FLEET_LOCAL_PLANE_BASE: boot1.localPlaneBase}
            });
            await expect(resolveAttachLocalPlaneBase({
                bearerToken: minted.token,
                env        : {NEO_FLEET_LOCAL_PLANE_BASE: boot1.localPlaneBase},
                runtimeRoot
            })).resolves.toEqual({
                localPlaneBase: boot1.localPlaneBase,
                planeEnv      : {NEO_FLEET_LOCAL_PLANE_BASE: boot1.localPlaneBase}
            });

            // Launch persistent detached seat clients holding the fixed materialized URLs and seat token.
            const
                mcClient = createDetachedSeatMcpClient({token: minted.token, url: `${boot1.localPlaneBase}/mc/mcp`}),
                kbClient = createDetachedSeatMcpClient({token: minted.token, url: `${boot1.localPlaneBase}/kb/mcp`});

            expect((await mcClient.initialize()).serverInfo.name).toBe('neo-memory-core');
            expect((await kbClient.initialize()).serverInfo.name).toBe('neo-knowledge-base');
            const mcBoot1Session = mcClient.sessionId;
            const kbBoot1Session = kbClient.sessionId;

            expect(await mcClient.callHealthcheck()).toEqual({
                kind: 'mc', port: boot1.mcPort, serverName: 'neo-memory-core', subject: 'AGENT_IDENTITY:@neo-gemini-julia'
            });
            expect(await kbClient.callHealthcheck()).toEqual({
                kind: 'kb', port: boot1.kbPort, serverName: 'neo-knowledge-base', subject: 'AGENT_IDENTITY:@neo-gemini-julia'
            });

            // Close cockpit ingress & Boot-1 backend servers.
            await boot1.localIngress.close();
            boot1 = null;
            await Promise.all(liveServers1.map(server => server.close()));

            // Reopen on the same stable port and registry with fresh ephemeral backend ports.
            boot2 = await bootOwnModeLocalPlane({
                env          : {NEO_LOCAL_PLANE_PORT: String(stablePort)},
                planeId,
                registerChild: () => {},
                registryPath,
                runtimeRoot,
                startChild   : makeStubSpawner(),
                timeoutMs    : 5000
            });

            const liveServers2 = await Promise.all(servers.splice(0));

            try {
                expect(boot2.localPlanePort).toBe(stablePort);
                expect(boot2.localPlaneBase).toBe(`http://127.0.0.1:${stablePort}`);

                // Stale Boot-1 Mcp-Session-Id is cleanly rejected with 404 Session not found.
                expect((await mcClient.listToolsRaw()).status).toBe(404);
                expect((await kbClient.listToolsRaw()).status).toBe(404);

                // The same already-launched clients re-initialize and call both services on the rotated backends.
                expect(await mcClient.callHealthcheck()).toEqual({
                    kind: 'mc', port: boot2.mcPort, serverName: 'neo-memory-core', subject: 'AGENT_IDENTITY:@neo-gemini-julia'
                });
                expect(await kbClient.callHealthcheck()).toEqual({
                    kind: 'kb', port: boot2.kbPort, serverName: 'neo-knowledge-base', subject: 'AGENT_IDENTITY:@neo-gemini-julia'
                });
                expect(mcClient.sessionId).not.toBe(mcBoot1Session);
                expect(kbClient.sessionId).not.toBe(kbBoot1Session);

                const [mcTools, kbTools] = await Promise.all([mcClient.listToolsRaw(), kbClient.listToolsRaw()]);
                expect(mcTools.status).toBe(200);
                expect(kbTools.status).toBe(200);
                expect(mcTools.parsed.result.tools.map(t => t.name)).toContain('healthcheck');
                expect(kbTools.parsed.result.tools.map(t => t.name)).toContain('healthcheck')
            } finally {
                await boot2?.localIngress?.close();
                boot2 = null;
                await Promise.all(liveServers2.map(server => server.close()))
            }
        } finally {
            await boot1?.localIngress?.close();
            await boot2?.localIngress?.close();
            const pending = await Promise.all(servers);
            await Promise.all(pending.map(server => server.close()))
        }
    });

    test('port-conflict refusal fails closed with local-plane-port-held, never hops ephemeral, and spawns zero children', async () => {
        const
            runtimeRoot = resolveBrainRoot(),
            holder      = net.createServer(),
            heldPort    = await allocatePort();

        await new Promise((resolve, reject) => {
            holder.once('error', reject);
            holder.listen(heldPort, '127.0.0.1', resolve)
        });

        let spawned = 0,
            allocated = 0;

        try {
            const refusal = localPlanePortHeldRefusal(heldPort);

            expect(refusal.code).toBe('local-plane-port-held');
            expect(refusal.detail).toBe(`127.0.0.1:${heldPort}`);
            expect(bootFailureCause(refusal)).toBeNull();

            await expect(assertLocalPlanePortFree({
                env        : {NEO_LOCAL_PLANE_PORT: String(heldPort)},
                runtimeRoot
            })).rejects.toMatchObject({
                code  : 'local-plane-port-held',
                detail: `127.0.0.1:${heldPort}`
            });

            await expect(bootOwnModeLocalPlane({
                allocatePortFn: async () => { allocated++; return await allocatePort() },
                env           : {NEO_LOCAL_PLANE_PORT: String(heldPort)},
                registerChild : () => {},
                registryPath  : path.join(workDir, 'seat-tokens', 'registry.json'),
                runtimeRoot,
                startChild    : () => { spawned++; return createFakeChild() }
            })).rejects.toMatchObject({
                code  : 'local-plane-port-held',
                detail: `127.0.0.1:${heldPort}`
            });

            expect(spawned).toBe(0);
            expect(allocated).toBe(0);
            expect(existsSync(path.join(workDir, 'seat-tokens', 'registry.json'))).toBe(false)
        } finally {
            await new Promise(resolve => holder.close(resolve))
        }
    });

    test('awaitHttpMcpChildReady rejects crash-fast on exit, error, abort, or timeout and resolves when listening', async () => {
        const
            earlyExit = createFakeChild(),
            startedAt = Date.now(),
            pending   = awaitHttpMcpChildReady({
                child    : earlyExit,
                label    : 'memory-core',
                pollMs   : 50,
                port     : 43001,
                probePortFn: async () => false,
                timeoutMs: 10000
            });

        setTimeout(() => earlyExit.exit(1, null), 10);
        await expect(pending).rejects.toThrow(/memory-core exited before ready \(code=1/);
        expect(Date.now() - startedAt).toBeLessThan(1000);

        const dead = createFakeChild();
        dead.exitCode = 2;
        await expect(awaitHttpMcpChildReady({child: dead, label: 'knowledge-base', port: 43002, probePortFn: async () => false}))
            .rejects.toThrow(/knowledge-base exited before ready \(code=2/);

        const errored = createFakeChild();
        const errWait = awaitHttpMcpChildReady({child: errored, label: 'memory-core', pollMs: 50, port: 43003, probePortFn: async () => false});
        errored.emit('error', new Error('ENOENT'));
        await expect(errWait).rejects.toThrow(/failed to spawn: ENOENT/);

        const abort = new AbortController();
        const abortWait = awaitHttpMcpChildReady({child: createFakeChild(), label: 'memory-core', pollMs: 50, port: 43004, probePortFn: async () => false, signal: abort.signal});
        abort.abort();
        await expect(abortWait).rejects.toThrow(/canceled/);

        await expect(awaitHttpMcpChildReady({child: createFakeChild(), label: 'knowledge-base', pollMs: 20, port: 43005, probePortFn: async () => false, timeoutMs: 80}))
            .rejects.toThrow(/did not listen on 127\.0\.0\.1:43005 within 80ms/);

        let probes = 0;
        await expect(awaitHttpMcpChildReady({
            child      : createFakeChild(),
            label      : 'memory-core',
            pollMs     : 15,
            port       : 43006,
            probePortFn: async () => ++probes >= 3,
            timeoutMs  : 2000
        })).resolves.toBeUndefined()
    });

    test('stopBrainTree tears down [orchestrator, mc, kb, fleet] strictly in reverse order', async () => {
        const
            order        = [],
            orchestrator = createFakeChild({pid: 7101}),
            mc           = createFakeChild({pid: 7102}),
            kb           = createFakeChild({pid: 7103}),
            fleet        = createFakeChild({pid: 7104}),
            groups       = {
                7101: createFakeGroup({diesOn: ['SIGINT'], pid: 7101}),
                7102: createFakeGroup({diesOn: ['SIGINT'], pid: 7102}),
                7103: createFakeGroup({diesOn: ['SIGINT'], pid: 7103}),
                7104: createFakeGroup({diesOn: ['SIGINT'], pid: 7104})
            },
            killFn       = (target, signal) => {
                const pid = Math.abs(target);
                signal === 'SIGINT' && order.push(pid);
                return groups[pid].killFn(target, signal)
            },
            report       = await stopBrainTree([
                {child: orchestrator, label: 'orchestrator'},
                {child: mc,           label: 'mc'},
                {child: kb,           label: 'kb'},
                {child: fleet,        label: 'fleet'}
            ], {graceMs: 500, killFn, pollMs: 20});

        expect(order).toEqual([7104, 7103, 7102, 7101]);
        expect(Object.keys(report)).toEqual(['fleet', 'kb', 'mc', 'orchestrator'])
    });

    test('resolveAttachLocalPlaneBase keeps undeclared attach distinct, rejects malformed bases, and probes both endpoints', async () => {
        const runtimeRoot = resolveBrainRoot();

        let fetched = 0;

        await expect(resolveAttachLocalPlaneBase({
            env    : {},
            fetchFn: async () => { fetched++; throw new Error('must not fetch') },
            runtimeRoot
        })).resolves.toBeNull();
        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: '   '},
            fetchFn: async () => { fetched++; throw new Error('must not fetch') },
            runtimeRoot
        })).resolves.toBeNull();
        expect(fetched).toBe(0);

        for (const badBase of [
            'http://user:ATTACH_SECRET_VALUE@127.0.0.1:8084',
            'https://example.com:8084',
            'http://127.0.0.1:8084/prefix'
        ]) {
            let caught = null;

            try {
                await resolveAttachLocalPlaneBase({
                    env    : {NEO_FLEET_LOCAL_PLANE_BASE: badBase},
                    fetchFn: async () => { throw new Error('must not fetch') },
                    runtimeRoot
                })
            } catch (error) {
                caught = error
            }

            expect(caught).toBeInstanceOf(Error);
            expect(caught.message).toContain('fleet.localPlaneBase');
            expect(caught.message).not.toContain('ATTACH_SECRET_VALUE')
        }

        const mkRes = ({body = '', headers = {}, status}) => ({
            headers: new Headers(headers),
            status,
            text   : async () => typeof body === 'string' ? body : JSON.stringify(body)
        });
        const mcpChallenge = () => mkRes({
            body   : {error: 'invalid_token', error_description: 'Missing Authorization header'},
            headers: {'content-type': 'application/json', 'www-authenticate': 'Bearer error="invalid_token", error_description="Missing Authorization header"'},
            status : 401
        });
        const mcpInit = (serverName, {sessionId = null, sse = false} = {}) => {
            const payload = JSON.stringify({id: 1, jsonrpc: '2.0', result: {protocolVersion: '2025-03-26', serverInfo: {name: serverName, version: '1.0.0'}}});
            return mkRes({
                body   : sse ? `event: message\ndata: ${payload}\n\n` : payload,
                headers: {
                    'content-type': sse ? 'text/event-stream' : 'application/json',
                    ...(sessionId ? {'mcp-session-id': sessionId} : {})
                },
                status : 200
            })
        };

        // Unproved /kb/mcp (404) fails closed naming /kb/mcp
        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084/'},
            fetchFn: async url => url.endsWith('/mc/mcp') ? mcpChallenge() : mkRes({status: 404}),
            runtimeRoot
        })).rejects.toThrow(/\/kb\/mcp/);

        // Generic HTTP 200 JSON, generic 400/405/406 JSON, bare 401 Bearer, and swapped serverInfo all fail closed
        for (const fakeResponse of [
            mkRes({body: {ok: true}, headers: {'content-type': 'application/json'}, status: 200}),
            mkRes({body: {error: 'bad request'}, headers: {'content-type': 'application/json'}, status: 400}),
            mkRes({body: {error: 'method not allowed'}, headers: {'content-type': 'application/json'}, status: 405}),
            mkRes({headers: {'www-authenticate': 'Bearer'}, status: 401}),
            mcpInit('neo-knowledge-base') // wrong serverInfo for /mc/mcp
        ]) {
            await expect(resolveAttachLocalPlaneBase({
                env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'},
                fetchFn: async () => fakeResponse,
                runtimeRoot
            })).rejects.toThrow(/\/mc\/mcp/)
        }

        // Catch-all 401 server (answers 401 to non-MCP path too) fails closed
        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'},
            fetchFn: async () => mcpChallenge(),
            runtimeRoot
        })).rejects.toThrow(/path-routed MCP endpoints/);

        // Authenticated probe refuses 401 instead of accepting an auth challenge
        await expect(resolveAttachLocalPlaneBase({
            bearerToken: 'secret-token',
            env        : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'},
            fetchFn    : async () => mcpChallenge(),
            runtimeRoot
        })).rejects.toThrow(/\/mc\/mcp/);

        // Connection failure fails closed naming the endpoint
        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'},
            fetchFn: async () => { throw new Error('ECONNREFUSED') },
            runtimeRoot
        })).rejects.toThrow(/\/mc\/mcp.*ECONNREFUSED/);

        // Valid JSON + SSE MCP initialize responses with expected serverInfo pass and DELETE probe sessions
        const closedSessions = [];
        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084/'},
            fetchFn: async (url, init) => {
                expect(init.redirect).toBe('error');
                if (init.method === 'DELETE') {
                    closedSessions.push(`${url}#${init.headers['mcp-session-id']}`);
                    return mkRes({status: 204})
                }
                expect(JSON.parse(init.body)).toMatchObject({id: 1, jsonrpc: '2.0', method: 'initialize'});
                return url.endsWith('/mc/mcp')
                    ? mcpInit('neo-memory-core', {sessionId: 'sess-mc'})
                    : mcpInit('neo-knowledge-base', {sessionId: 'sess-kb', sse: true})
            },
            runtimeRoot
        })).resolves.toEqual({
            localPlaneBase: 'http://127.0.0.1:8084',
            planeEnv      : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'}
        });
        expect(closedSessions).toEqual([
            'http://127.0.0.1:8084/mc/mcp#sess-mc',
            'http://127.0.0.1:8084/kb/mcp#sess-kb'
        ]);

        // Unauthenticated path-routed RFC 6750 MCP bearer challenges (with 404 on non-MCP path) pass
        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084/'},
            fetchFn: async (url, init) => {
                expect(init.redirect).toBe('error');
                return url.endsWith('/mc/mcp') || url.endsWith('/kb/mcp') ? mcpChallenge() : mkRes({status: 404})
            },
            runtimeRoot
        })).resolves.toEqual({
            localPlaneBase: 'http://127.0.0.1:8084',
            planeEnv      : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'}
        });

        // A redirected response from a custom fetch seam also fails closed on both MCP and non-MCP probes
        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'},
            fetchFn: async () => ({...mcpInit('neo-memory-core'), redirected: true}),
            runtimeRoot
        })).rejects.toThrow(/redirected off the validated loopback origin/);

        await expect(resolveAttachLocalPlaneBase({
            env    : {NEO_FLEET_LOCAL_PLANE_BASE: 'http://127.0.0.1:8084'},
            fetchFn: async url => url.endsWith('/mc/mcp') || url.endsWith('/kb/mcp')
                ? mcpChallenge()
                : {...mkRes({status: 404}), redirected: true},
            runtimeRoot
        })).rejects.toThrow(/redirected off the validated loopback origin/)
    });

    test('resolveAttachLocalPlaneBase refuses HTTP redirects over real fetch on readiness, cleanup, and non-MCP probes', async () => {
        const
            runtimeRoot = resolveBrainRoot(),
            targetHits  = [];

        let mode = 'redirect-mc';

        const targetServer = http.createServer((req, res) => {
            targetHits.push(`${req.method} ${req.url}`);
            if (req.url === '/mc/mcp') {
                res.writeHead(200, {'content-type': 'application/json'});
                res.end(JSON.stringify({id: 1, jsonrpc: '2.0', result: {protocolVersion: '2025-03-26', serverInfo: {name: 'neo-memory-core', version: '1.0.0'}}}));
                return
            }
            res.writeHead(404);
            res.end()
        });

        await new Promise((resolve, reject) => {
            targetServer.once('error', reject);
            targetServer.listen(0, '127.0.0.1', resolve)
        });

        const targetPort = targetServer.address().port;

        const originServer = http.createServer((req, res) => {
            if (mode === 'redirect-mc' && req.url === '/mc/mcp') {
                res.writeHead(307, {location: `http://127.0.0.1:${targetPort}/mc/mcp`});
                res.end();
                return
            }
            if (mode === 'redirect-delete') {
                if (req.method === 'DELETE') {
                    res.writeHead(307, {location: `http://127.0.0.1:${targetPort}/mc/mcp`});
                    res.end();
                    return
                }
                const serverName = req.url === '/mc/mcp' ? 'neo-memory-core' : 'neo-knowledge-base';
                res.writeHead(200, {'content-type': 'application/json', 'mcp-session-id': 'sess-redirect'});
                res.end(JSON.stringify({id: 1, jsonrpc: '2.0', result: {protocolVersion: '2025-03-26', serverInfo: {name: serverName, version: '1.0.0'}}}));
                return
            }
            if (mode === 'redirect-non-mcp') {
                if (req.url === '/mc/mcp' || req.url === '/kb/mcp') {
                    res.writeHead(401, {
                        'content-type'    : 'application/json',
                        'www-authenticate': 'Bearer error="invalid_token", error_description="Missing Authorization header"'
                    });
                    res.end(JSON.stringify({error: 'invalid_token', error_description: 'Missing Authorization header'}));
                    return
                }
                res.writeHead(307, {location: `http://127.0.0.1:${targetPort}/missing`});
                res.end();
                return
            }
            res.writeHead(404);
            res.end()
        });

        await new Promise((resolve, reject) => {
            originServer.once('error', reject);
            originServer.listen(0, '127.0.0.1', resolve)
        });

        const originBase = `http://127.0.0.1:${originServer.address().port}`;

        try {
            // 1. POST readiness probe refuses redirect without contacting target origin
            mode = 'redirect-mc';
            await expect(resolveAttachLocalPlaneBase({
                env: {NEO_FLEET_LOCAL_PLANE_BASE: originBase},
                runtimeRoot
            })).rejects.toThrow(/\/mc\/mcp/);
            expect(targetHits).toEqual([]);

            // 2. DELETE session cleanup refuses redirect so bearer/session headers never leave validated origin
            mode = 'redirect-delete';
            await expect(resolveAttachLocalPlaneBase({
                bearerToken: 'seat-bearer-secret',
                env        : {NEO_FLEET_LOCAL_PLANE_BASE: originBase},
                runtimeRoot
            })).resolves.toEqual({
                localPlaneBase: originBase,
                planeEnv      : {NEO_FLEET_LOCAL_PLANE_BASE: originBase}
            });
            expect(targetHits).toEqual([]);

            // 3. Non-MCP sibling probe refuses redirect instead of accepting redirected 404
            mode = 'redirect-non-mcp';
            await expect(resolveAttachLocalPlaneBase({
                env: {NEO_FLEET_LOCAL_PLANE_BASE: originBase},
                runtimeRoot
            })).rejects.toThrow(/ingress probe/);
            expect(targetHits).toEqual([])
        } finally {
            await new Promise(resolve => originServer.close(resolve));
            await new Promise(resolve => targetServer.close(resolve))
        }
    });

    test('drainSupervisedBrainChildren drains remaining children when localIngress.close rejects and preserves boot cause', async () => {
        const
            events      = [],
            drainErrors = [],
            bootErrors  = [],
            state       = {
                children    : [
                    {child: createFakeChild({pid: 8101}), label: 'orchestrator'},
                    {child: createFakeChild({pid: 8102}), label: 'mc'},
                    {child: createFakeChild({pid: 8103}), label: 'kb'},
                    {child: createFakeChild({pid: 8104}), label: 'fleet'}
                ],
                localIngress: {
                    close: async () => {
                        events.push('ingress:close');
                        throw new Error('local ingress close failed')
                    }
                }
            },
            stopTree    = async list => {
                const labels = list.map(entry => entry.label);
                events.push(`stop:${labels.join(',')}`);
                return Object.fromEntries(labels.map(label => [label, {stopped: true}]))
            },
            refusal     = planeRefusal('fleet refused credential'),
            settled     = await settleBrainBootAttempt({
                boot         : async () => { throw refusal },
                drain        : async () => {
                    const snapshot = state.children;
                    state.children = [];
                    const {error, report} = await drainSupervisedBrainChildren({
                        children             : snapshot,
                        localIngress         : state.localIngress,
                        onLocalIngressCleared: () => { state.localIngress = null; events.push('ingress:cleared') },
                        stopTree
                    });
                    expect(Object.keys(report)).toEqual(['fleet', 'orchestrator', 'mc', 'kb']);
                    if (error) {
                        throw error
                    }
                },
                onBootFailed : (err, cause) => bootErrors.push({cause, message: err.message}),
                onDrainFailed: err => drainErrors.push(err.message)
            });

        expect(events).toEqual([
            'stop:fleet',
            'ingress:close',
            'ingress:cleared',
            'stop:orchestrator,mc,kb'
        ]);
        expect(state.children).toEqual([]);
        expect(state.localIngress).toBeNull();
        expect(drainErrors).toEqual(['local ingress close failed']);
        expect(bootErrors).toEqual([{cause: {detail: 'fleet refused credential', source: 'plane-refused'}, message: refusal.message}]);
        expect(settled).toEqual({
            cause: {detail: 'fleet refused credential', source: 'plane-refused'},
            error: refusal.message,
            up   : false
        })
    })
});

