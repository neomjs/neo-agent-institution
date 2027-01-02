import {expect, test}  from '@playwright/test';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir}        from 'node:os';
import path            from 'node:path';
import {resolveHostEdgeLmsLaneRecordEnv} from '../../../../harness/brain.mjs';

test.describe('harness host-edge model-lane record path forwarding (AC-7)', () => {
    test('resolves NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH from Brain hostEdgeProfile without duplicating directory or filename', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-host-edge-profile-'));

        try {
            const profileDir = path.join(root, 'src', 'composition', 'orchestrator');

            await mkdir(profileDir, {recursive: true});
            await writeFile(path.join(profileDir, 'hostEdgeProfile.mjs'), [
                'import path from "node:path";',
                'export function resolveHostEdgeStateDir({homeDir = "/home/default", platform = "linux"} = {}) {',
                '    return platform === "darwin"',
                '        ? path.join(homeDir, "Library", "Application Support", "Neo", "AgentOS", "host-edge")',
                '        : path.join(homeDir, ".neo-ai", "agent-os", "host-edge");',
                '}',
                'export function buildHostEdgeEnv({stateDir = resolveHostEdgeStateDir()} = {}) {',
                '    return { NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: path.join(stateDir, "lms-model-lanes.json") };',
                '}'
            ].join('\n'), 'utf8');

            const darwinEnv = await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir    : '/Users/operator',
                platform   : 'darwin',
                runtimeRoot: root
            });

            expect(darwinEnv).toEqual({
                NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: '/Users/operator/Library/Application Support/Neo/AgentOS/host-edge/lms-model-lanes.json'
            });

            const linuxEnv = await resolveHostEdgeLmsLaneRecordEnv({
                env        : {},
                homeDir    : '/home/operator',
                platform   : 'linux',
                runtimeRoot: root
            });

            expect(linuxEnv).toEqual({
                NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: '/home/operator/.neo-ai/agent-os/host-edge/lms-model-lanes.json'
            });

            // Explicit override or explicit empty opt-out in env wins without overriding
            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: '/custom/lanes.json'},
                homeDir    : '/Users/operator',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({});

            expect(await resolveHostEdgeLmsLaneRecordEnv({
                env        : {NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: ''},
                homeDir    : '/Users/operator',
                platform   : 'darwin',
                runtimeRoot: root
            })).toEqual({})
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('degrades cleanly to {} when loaded against an older Brain profile that omits NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-host-edge-older-'));

        try {
            const profileDir = path.join(root, 'src', 'composition', 'orchestrator');

            await mkdir(profileDir, {recursive: true});
            await writeFile(path.join(profileDir, 'hostEdgeProfile.mjs'), [
                'export function resolveHostEdgeStateDir() { return "/tmp/host-edge"; }',
                'export function buildHostEdgeEnv() { return { NEO_AI_DEPLOYMENT_MODE: "local" }; }'
            ].join('\n'), 'utf8');

            expect(await resolveHostEdgeLmsLaneRecordEnv({env: {}, runtimeRoot: root})).toEqual({});
            await expect(resolveHostEdgeLmsLaneRecordEnv({env: {}, runtimeRoot: 'relative/path'})).rejects.toThrow(/absolute runtimeRoot/)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('live Brain checkout exports NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH through hostEdgeProfile', async () => {
        test.skip(!process.env.NEO_AGENTOS_RUNTIME_ROOT, 'set NEO_AGENTOS_RUNTIME_ROOT to verify live Brain hostEdgeProfile');

        const result = await resolveHostEdgeLmsLaneRecordEnv({
            env        : {},
            homeDir    : '/Users/operator',
            platform   : 'darwin',
            runtimeRoot: process.env.NEO_AGENTOS_RUNTIME_ROOT
        });

        expect(result.NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH).toBe(
            '/Users/operator/Library/Application Support/Neo/AgentOS/host-edge/lms-model-lanes.json'
        )
    });

    test('harness/main.mjs wires resolveHostEdgeLmsLaneRecordEnv into Fleet server spawns without redefining directory or filename', async () => {
        const
            mainSource  = await readFile(path.resolve('harness/main.mjs'), 'utf8'),
            brainSource = await readFile(path.resolve('harness/brain.mjs'), 'utf8');

        expect(mainSource).toContain('resolveHostEdgeLmsLaneRecordEnv');
        expect(mainSource).not.toContain('lms-model-lanes.json');
        expect(brainSource).not.toContain('lms-model-lanes.json');
        expect(brainSource).not.toContain('Application Support');
        expect(brainSource).toContain('src/composition/orchestrator/hostEdgeProfile.mjs')
    })
});
