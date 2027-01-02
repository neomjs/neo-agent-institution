import * as acorn                            from 'acorn';
import {expect, test}                        from '@playwright/test';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir}                                  from 'node:os';
import path                                      from 'node:path';
import {fileURLToPath}                           from 'node:url';
import {resolveHostEdgeLmsLaneRecordEnv}         from '../../../../harness/brain.mjs';

async function createStubBrainRoot(root, {omitLaneKey = false, omitLeaseModule = false} = {}) {
    const
        profileDir = path.join(root, 'src', 'composition', 'orchestrator'),
        daemonDir  = path.join(root, 'ai', 'daemons', 'orchestrator');

    await mkdir(profileDir, {recursive: true});
    await writeFile(path.join(profileDir, 'hostEdgeProfile.mjs'), [
        'import path from "node:path";',
        'export function resolveHostEdgeStateDir({homeDir = "/home/default", platform = "linux"} = {}) {',
        '    return platform === "darwin"',
        '        ? path.join(homeDir, "Library", "Application Support", "Neo", "AgentOS", "host-edge")',
        '        : path.join(homeDir, ".neo-ai", "agent-os", "host-edge");',
        '}',
        'export function buildHostEdgeEnv({stateDir = resolveHostEdgeStateDir()} = {}) {',
        omitLaneKey
            ? '    return { NEO_AI_DEPLOYMENT_MODE: "local" };'
            : '    return { NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: path.join(stateDir, "lms-model-lanes.json") };',
        '}'
    ].join('\n'), 'utf8');

    if (!omitLeaseModule) {
        await mkdir(daemonDir, {recursive: true});
        await writeFile(path.join(daemonDir, 'authorityLease.mjs'), [
            'import fs from "node:fs";',
            'import path from "node:path";',
            'export function inspectAuthorityLease({dir, profile, ttlMs = 60000, now = Date.now(), fs: fsImpl = fs} = {}) {',
            '    const lockPath = path.join(dir, `.authority-lease-${profile}`);',
            '    try {',
            '        const holder = JSON.parse(fsImpl.readFileSync(lockPath, "utf8"));',
            '        const age    = now - Date.parse(holder?.lastPulse ?? holder?.startedAt);',
            '        const fresh  = holder?.profile === profile && Number.isFinite(age) && age >= 0 && age < ttlMs;',
            '        return {fresh, holder, lockPath, status: fresh ? "fresh" : "stale"};',
            '    } catch {',
            '        return {fresh: false, holder: null, lockPath, status: "invalid"};',
            '    }',
            '}'
        ].join('\n'), 'utf8')
    }
}

async function writeHostEdgeLease(homeDir, platform, lastPulse) {
    const stateDir = platform === 'darwin'
        ? path.join(homeDir, 'Library', 'Application Support', 'Neo', 'AgentOS', 'host-edge')
        : path.join(homeDir, '.neo-ai', 'agent-os', 'host-edge');

    await mkdir(stateDir, {recursive: true});
    await writeFile(path.join(stateDir, '.authority-lease-host-edge'), JSON.stringify({
        lastPulse,
        owner     : 'orchestrator@test',
        ownerToken: 'host-edge-test-token',
        pid       : 4242,
        profile   : 'host-edge',
        startedAt : lastPulse
    }), 'utf8')
}

test.describe('harness host-edge model-lane record path forwarding', () => {
    test('forwards NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH ONLY when plane is local AND host-edge authority lease is fresh', async () => {
        const
            root    = await mkdtemp(path.join(tmpdir(), 'neo-host-edge-profile-')),
            homeDir = path.join(root, 'home'),
            now     = Date.parse('2027-01-02T12:00:00Z');

        try {
            await createStubBrainRoot(root);

            // 1. Mac WITHOUT host edge running (no authority lease) -> NEVER forwards record path
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'http://127.0.0.1:8010',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({});

            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : null,
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({});

            // 2. Stale host-edge lease (stopped daemon > 60s old) -> NEVER forwards record path
            await writeHostEdgeLease(homeDir, 'darwin', new Date(now - 120_000).toISOString());
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'http://127.0.0.1:8010',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({});

            // 3. Fresh host-edge lease + REMOTE plane -> NEVER forwards record path
            await writeHostEdgeLease(homeDir, 'darwin', new Date(now - 5_000).toISOString());
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'https://plane.remote.example:8010',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({});

            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'http://192.168.1.25:8010',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({});

            // 4. Fresh host-edge lease + LOCAL plane (loopback URL or own-mode null) -> forwards record path
            const expectedDarwin = path.join(homeDir, 'Library', 'Application Support', 'Neo', 'AgentOS', 'host-edge', 'lms-model-lanes.json');

            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'http://127.0.0.1:8010',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: expectedDarwin});

            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : null,
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: expectedDarwin});

            // 5. Linux host with fresh host-edge lease + localhost plane -> forwards ~/.neo-ai path
            await writeHostEdgeLease(homeDir, 'linux', new Date(now - 5_000).toISOString());
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'http://localhost:8010',
                platform   : 'linux',
                runtimeRoot: root
            })).toEqual({
                NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: path.join(homeDir, '.neo-ai', 'agent-os', 'host-edge', 'lms-model-lanes.json')
            });

            // 6. Explicit env override or empty opt-out still wins
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: '/custom/lanes.json'},
                homeDir,
                now,
                planeBase  : 'http://127.0.0.1:8010',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({});

            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: ''},
                homeDir,
                now,
                planeBase  : 'http://127.0.0.1:8010',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({})
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('fails closed to {} against an older Brain missing lane key or authorityLease module', async () => {
        const
            olderRoot = await mkdtemp(path.join(tmpdir(), 'neo-host-edge-older-')),
            noLease   = await mkdtemp(path.join(tmpdir(), 'neo-host-edge-nolease-')),
            homeDir   = path.join(olderRoot, 'home'),
            now       = Date.parse('2027-01-02T12:00:00Z');

        try {
            await createStubBrainRoot(olderRoot, {omitLaneKey: true});
            await writeHostEdgeLease(homeDir, 'darwin', new Date(now - 5_000).toISOString());
            expect(await resolveHostEdgeLmsLaneRecordEnv({env: {}, homeDir, now, planeBase: 'http://127.0.0.1:8010', platform: 'darwin', runtimeRoot: olderRoot})).toEqual({});

            await createStubBrainRoot(noLease, {omitLeaseModule: true});
            expect(await resolveHostEdgeLmsLaneRecordEnv({env: {}, homeDir, now, planeBase: 'http://127.0.0.1:8010', platform: 'darwin', runtimeRoot: noLease})).toEqual({});

            await expect(resolveHostEdgeLmsLaneRecordEnv({env: {}, runtimeRoot: 'relative/path'})).rejects.toThrow(/absolute runtimeRoot/)
        } finally {
            await rm(olderRoot, {force: true, recursive: true});
            await rm(noLease, {force: true, recursive: true})
        }
    });

    test('live Brain checkout gates hostEdgeProfile + authorityLease cleanly across local and remote planes', async () => {
        test.skip(!process.env.NEO_AGENTOS_RUNTIME_ROOT, 'set NEO_AGENTOS_RUNTIME_ROOT to verify live Brain checkout');

        const
            homeDir = await mkdtemp(path.join(tmpdir(), 'neo-host-edge-live-home-')),
            now     = Date.parse('2027-01-02T12:00:00Z');

        try {
            // Without host edge lease -> {}
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'http://127.0.0.1:8010',
                platform   : 'darwin',
                runtimeRoot: process.env.NEO_AGENTOS_RUNTIME_ROOT
            })).toEqual({});

            await writeHostEdgeLease(homeDir, 'darwin', new Date(now - 5_000).toISOString());

            // Remote plane with fresh lease -> {}
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'https://remote.example:8010',
                platform   : 'darwin',
                runtimeRoot: process.env.NEO_AGENTOS_RUNTIME_ROOT
            })).toEqual({});

            // Local plane with fresh lease -> exact host-edge record path
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir,
                now,
                planeBase  : 'http://127.0.0.1:8010',
                platform   : 'darwin',
                runtimeRoot: process.env.NEO_AGENTOS_RUNTIME_ROOT
            })).toEqual({
                NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: path.join(homeDir, 'Library', 'Application Support', 'Neo', 'AgentOS', 'host-edge', 'lms-model-lanes.json')
            })
        } finally {
            await rm(homeDir, {force: true, recursive: true})
        }
    });

    test('harness/main.mjs wires planeBase and returned hostEdgeLaneEnv into both Fleet start call sites without redefining directory or filename', async () => {
        const
            mainSource  = await readFile(fileURLToPath(new URL('../../../../harness/main.mjs', import.meta.url)), 'utf8'),
            brainSource = await readFile(fileURLToPath(new URL('../../../../harness/brain.mjs', import.meta.url)), 'utf8'),
            ast         = acorn.parse(mainSource, {ecmaVersion: 'latest', sourceType: 'module'}),
            walk        = (node, visitor) => {
                if (!node || typeof node !== 'object') return;
                visitor(node);
                for (const value of Object.values(node)) {
                    if (Array.isArray(value)) value.forEach(item => walk(item, visitor));
                    else if (value && typeof value === 'object' && 'type' in value) walk(value, visitor)
                }
            },
            findProp    = (obj, key) => obj?.type === 'ObjectExpression'
                ? obj.properties.find(p => p.type === 'Property' && (p.key?.name === key || p.key?.value === key)) ?? null
                : null,
            memberPath  = node => node?.type === 'MemberExpression' && !node.computed && node.object?.type === 'Identifier' && node.property?.type === 'Identifier'
                ? `${node.object.name}.${node.property.name}`
                : null;

        const verifyFleetCallSite = (fnName, expectedPlaneBase) => {
            const fnNode = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id?.name === fnName);
            expect(fnNode, `${fnName} declaration must exist in harness/main.mjs`).toBeTruthy();

            const
                bindings   = [],
                fleetCalls = [];

            walk(fnNode, node => {
                if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init) {
                    const resolverCalls = [];
                    walk(node.init, inner => {
                        if (inner.type === 'CallExpression' && inner.callee?.type === 'Identifier' && inner.callee.name === 'resolveHostEdgeLmsLaneRecordEnv') {
                            resolverCalls.push(inner)
                        }
                    });
                    if (resolverCalls.length > 0) {
                        bindings.push({calls: resolverCalls, name: node.id.name})
                    }
                }
                if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'startBrainChild') {
                    const arg   = node.arguments[0],
                          entry = findProp(arg, 'entry');
                    if (entry?.value?.type === 'Identifier' && entry.value.name === 'FLEET_SERVER_ENTRY') {
                        fleetCalls.push(arg)
                    }
                }
            });

            expect(bindings, `${fnName} must bind resolveHostEdgeLmsLaneRecordEnv() once`).toHaveLength(1);
            expect(bindings[0].calls, `${fnName} must invoke resolveHostEdgeLmsLaneRecordEnv() once`).toHaveLength(1);

            const
                optionsArg    = bindings[0].calls[0].arguments[0],
                planeBaseProp = findProp(optionsArg, 'planeBase'),
                envProp       = findProp(optionsArg, 'env'),
                homeDirProp   = findProp(optionsArg, 'homeDir'),
                runtimeProp   = findProp(optionsArg, 'runtimeRoot');

            expect(memberPath(planeBaseProp?.value), `${fnName} must forward planeBase: ${expectedPlaneBase}`).toBe(expectedPlaneBase);
            expect(envProp, `${fnName} must forward env`).toBeTruthy();
            expect(homeDirProp, `${fnName} must forward homeDir`).toBeTruthy();
            expect(runtimeProp, `${fnName} must forward runtimeRoot`).toBeTruthy();

            expect(fleetCalls, `${fnName} must start one FLEET_SERVER_ENTRY child`).toHaveLength(1);

            const
                childEnv     = findProp(fleetCalls[0], 'env')?.value,
                spreadsBound = childEnv?.type === 'ObjectExpression' && childEnv.properties.some(
                    p => p.type === 'SpreadElement' && p.argument?.type === 'Identifier' && p.argument.name === bindings[0].name
                );

            expect(spreadsBound, `${fnName} must spread ${bindings[0].name} into startBrainChild({entry: FLEET_SERVER_ENTRY}).env`).toBe(true)
        };

        verifyFleetCallSite('bootProductBrain', 'plan.planeBase');
        verifyFleetCallSite('bootUiFleetTransport', 'uiPaths.fleetPlaneBase');

        expect(mainSource).not.toContain('lms-model-lanes.json');
        expect(brainSource).not.toContain('lms-model-lanes.json');
        expect(brainSource).not.toContain('Application Support');
        expect(brainSource).not.toContain('.authority-lease-host-edge');
        expect(brainSource).toContain('src/composition/orchestrator/hostEdgeProfile.mjs');
        expect(brainSource).toContain('ai/daemons/orchestrator/authorityLease.mjs')
    })
});
