import {expect, test}                                        from '@playwright/test';
import {execFile}                                            from 'node:child_process';
import {createHash}                                          from 'node:crypto';
import fs                                                    from 'node:fs/promises';
import {tmpdir}                                              from 'node:os';
import path                                                  from 'node:path';
import {pathToFileURL}                                       from 'node:url';
import {promisify}                                           from 'node:util';
import {createRequire}                                       from 'node:module';
import plist                                                 from 'plist';
import * as runtimeVerifier                                  from 'neo-agent-brain/runtime-generation';
import * as runtimeReferences                                from 'neo-agent-brain/runtime-generation-lease';
import {
    buildCodexHelperGuardCommand,
    buildCodexHookLauncherSource,
    buildCodexWakeHookCommand,
    materializeCodexHookLauncher,
    resolveCodexHookLauncherPath
} from '../../../../harness/codexHookLauncher.mjs';
import {retireCodexWakeArtifacts}                            from '../../../../harness/codexWakeArtifact.mjs';
import {custodyDigest, inspectManagedCustody}                from '../../../../harness/install.mjs';
import {stageCodexWakeArtifact}                              from '../../../../harness/packCodexWake.mjs';
import {publishPackageSlots}                                 from '../../../../harness/packageSlots.mjs';
import {materializeRuntimeGeneration}                        from '../../../../harness/runtimeGeneration.mjs';

const execFileAsync = promisify(execFile);
const verifierFile  = createRequire(import.meta.url).resolve('neo-agent-brain/runtime-generation');

const TEMPLATE_FRESH_HELPERS = [
    '"""Fixture template fresh-helpers policy."""',
    'import json',
    'import sys',
    '',
    'MODELS = set()  # Filled from Fleet\'s allowed helper models before hashing.',
    '',
    'event = json.load(sys.stdin)',
    'args = event.get("tool_input", {})',
    'permitted = args.get("model") in MODELS and args.get("fork_turns") == "none"',
    'if not permitted:',
    '    print(json.dumps({"hookSpecificOutput": {',
    '        "hookEventName": "PreToolUse", "permissionDecision": "deny",',
    '        "permissionDecisionReason": "denied-by-fixture", "home": sys.argv[1]}}))',
    ''
].join('\n');

const DIRECT_FRESH_HELPERS = [
    '"""Fixture direct-MODELS fresh-helpers policy."""',
    'import json',
    'import sys',
    '',
    'MODELS = {"gpt-8-luna", "gpt-8-terra"}',
    '',
    'event = json.load(sys.stdin)',
    'args = event.get("tool_input", {})',
    'permitted = args.get("model") in MODELS and args.get("fork_turns") == "none"',
    'if not permitted:',
    '    print(json.dumps({"hookSpecificOutput": {',
    '        "hookEventName": "PreToolUse", "permissionDecision": "deny",',
    '        "permissionDecisionReason": "denied-by-direct-fixture", "home": sys.argv[1]}}))',
    ''
].join('\n');

/** @summary Unlocks sealed fixture trees without traversing symlinks during cleanup. */
async function cleanup(file) {
    const stat = await fs.lstat(file).catch(() => null);
    if (!stat) return;
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
        await fs.chmod(file, 0o700);
        for (const name of await fs.readdir(file)) await cleanup(path.join(file, name));
    }
    await fs.rm(file, {recursive: true, force: true})
}

/** @summary Creates one complete fixture package bundle capable of real wake & helper-guard execve. */
async function createPackagedBundle(root, {
    name,
    productRev,
    brainRev,
    engineRev       = '3'.repeat(40),
    electronVersion = '43.5.0',
    signingIdentity = null,
    wakeLabel       = 'gen-1',
    helperModels    = ['gpt-6-luna', 'gpt-6.1-terra'],
    freshHelpers    = TEMPLATE_FRESH_HELPERS
}) {
    const bundlePath  = path.join(root, name, 'Neo Harness.app');
    const contents    = path.join(bundlePath, 'Contents');
    const runtimeRoot = path.join(contents, 'Resources', 'organism');
    const executable  = path.join(contents, 'MacOS', 'Neo Harness');
    const receipt     = {
        electronVersion,
        owners: {
            product: {revision: productRev},
            brain  : {revision: brainRev},
            engine : {revision: engineRev}
        }
    };

    await fs.mkdir(path.join(runtimeRoot, 'ai/daemons/wake'), {recursive: true});
    await fs.mkdir(path.join(runtimeRoot, 'ai/scripts/lifecycle/hooks/codex'), {recursive: true});
    await fs.mkdir(path.join(runtimeRoot, 'ai/services/fleet'), {recursive: true});
    await fs.mkdir(path.join(runtimeRoot, 'ai/mcp/client'), {recursive: true});
    await fs.mkdir(path.join(contents, 'Frameworks'), {recursive: true});
    await fs.mkdir(path.dirname(executable), {recursive: true});

    const brainPackage = path.join(runtimeRoot, 'node_modules/neo-agent-brain');
    await fs.mkdir(path.join(brainPackage, 'ai/services/fleet'), {recursive: true});
    await fs.copyFile(verifierFile, path.join(runtimeRoot, 'ai/services/fleet/runtimeGeneration.mjs'));
    await fs.copyFile(verifierFile, path.join(brainPackage, 'ai/services/fleet/runtimeGeneration.mjs'));
    for (const base of [runtimeRoot, brainPackage]) {
        if (typeof runtimeVerifier.describeCodexWakeArtifact === 'function') {
            await fs.copyFile(path.join(path.dirname(verifierFile), 'codexWakeArtifact.mjs'),
                path.join(base, 'ai/services/fleet/codexWakeArtifact.mjs'));
        }
        await fs.copyFile(path.join(path.dirname(verifierFile), 'mcpLaunchAdmission.mjs'),
            path.join(base, 'ai/services/fleet/mcpLaunchAdmission.mjs'));
        await fs.mkdir(path.join(base, 'src/fleet/contract'), {recursive: true});
        await fs.copyFile(path.resolve(path.dirname(verifierFile), '../../../src/fleet/contract/launchAdmission.mjs'),
            path.join(base, 'src/fleet/contract/launchAdmission.mjs'));
    }

    await fs.writeFile(path.join(brainPackage, 'package.json'), JSON.stringify({
        name: 'neo-agent-brain', type: 'module', exports: {
            './runtime-generation'      : './ai/services/fleet/runtimeGeneration.mjs',
            './runtime-generation-lease': './references.mjs'
        }
    }));
    await fs.writeFile(path.join(brainPackage, 'references.mjs'), 'export * from ' + JSON.stringify(
        pathToFileURL(createRequire(import.meta.url).resolve('neo-agent-brain/runtime-generation-lease')).href) + ';\n');
    await fs.writeFile(path.join(runtimeRoot, 'package.json'), JSON.stringify({
        dependencies: {'neo-agent-brain': 'github:neomjs/neo-agent-brain#' + brainRev}
    }));
    await fs.writeFile(path.join(runtimeRoot, 'organism-build-info.json'), JSON.stringify(receipt));
    await fs.writeFile(path.join(runtimeRoot, 'ai/mcp/client/fleetMcpLauncher.mjs'), 'export const launcher = true;\n');

    await fs.writeFile(path.join(contents, 'Info.plist'), plist.build({
        CFBundleExecutable   : 'Neo Harness',
        ElectronAsarIntegrity: {
            'Resources/app.asar': {algorithm: 'SHA256', hash: createHash('sha256').update(name).digest('hex')}
        }
    }));
    await fs.writeFile(path.join(contents, 'PkgInfo'), 'APPL????');
    await fs.writeFile(path.join(contents, 'Resources/app.asar'), `asar-${name}`);

    // Real Node-delegating executable so the launcher's os.execve runs codexWakeHook.mjs end-to-end on macOS and Linux.
    await fs.writeFile(executable, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`, {mode: 0o755});

    await fs.writeFile(path.join(runtimeRoot, 'ai/daemons/wake/codexWakeProtocol.json'), '{"wire":"neo-codex-primary-wake-v1"}');
    await fs.writeFile(path.join(runtimeRoot, 'ai/daemons/wake/fleetPrimarySessionWake.mjs'), 'export const consumer = true;\n');
    await fs.writeFile(path.join(runtimeRoot, 'ai/daemons/wake/codexWakeHook.mjs'), [
        'import "./fleetPrimarySessionWake.mjs";',
        'import {fileURLToPath} from "node:url";',
        'let input = "";',
        'for await (const chunk of process.stdin) input += chunk;',
        'process.stdout.write(JSON.stringify({',
        `  generationLabel: ${JSON.stringify(wakeLabel)},`,
        '  modulePath     : fileURLToPath(import.meta.url),',
        '  argv           : process.argv.slice(2),',
        '  electronAsNode : process.env.ELECTRON_RUN_AS_NODE ?? null,',
        '  codexHome      : process.env.CODEX_HOME ?? null,',
        '  nodeOptions    : process.env.NODE_OPTIONS ?? null,',
        '  pythonStartup  : process.env.PYTHONSTARTUP ?? null,',
        '  stdinPayload   : JSON.parse(input)',
        '}));'
    ].join('\n'));
    await fs.writeFile(path.join(runtimeRoot, 'ai/scripts/lifecycle/hooks/codex/fresh-helpers.py'), freshHelpers);
    await fs.writeFile(path.join(runtimeRoot, 'ai/services/fleet/codexHelperPolicy.mjs'),
        `const helperModels = ${JSON.stringify(helperModels)};\nexport {helperModels};\n`);

    await stageCodexWakeArtifact(runtimeRoot, signingIdentity, runtimeVerifier);

    const probe = () => ({
        platform      : process.platform,
        arch          : process.arch,
        electronVersion,
        nodeVersion   : process.versions.node,
        moduleAbi     : process.versions.modules,
        launchProtocol: runtimeVerifier.LAUNCH_ADMISSION_PROTOCOL
    });

    return {bundlePath, runtimeRoot, executable, receipt, probe}
}

/** @summary Writes a minimal owner-only launch-admission journal pinning one running seat. */
async function writeJournal(userData, seats) {
    const dir = path.join(userData, 'brain/fleet/launch-admission');
    await fs.mkdir(dir, {recursive: true, mode: 0o700});
    const issuer = '11111111-1111-4111-8111-111111111111';
    const fence  = {version: 1, issuer, epoch: 1};
    const state  = {version: 1, issuer, epoch: 1, phase: 'active', handoff: null, origin: null, snapshot: {version: 7, generations: [], seats}};
    await fs.writeFile(path.join(dir, 'fence.json'), JSON.stringify(fence), {mode: 0o600});
    await fs.writeFile(path.join(dir, 'issuer.json'), JSON.stringify(state), {mode: 0o600});
}

/** @summary Writes an owner-only `.neo-fleet-seat-lease.json` inside a seat instance home. */
async function writeSeatLease(instanceHome, record) {
    await fs.mkdir(instanceHome, {recursive: true, mode: 0o700});
    await fs.writeFile(path.join(instanceHome, '.neo-fleet-seat-lease.json'), JSON.stringify(record), {mode: 0o600});
}

/** @summary Executes the host launcher with explicit stdin and environment, returning exit code and streams. */
async function runLauncher(launcherPath, args, {stdin = '', env = {}} = {}) {
    return new Promise(resolve => {
        const child = execFile(launcherPath, args, {
            env      : {HOME: process.env.HOME || '/tmp', ...env},
            timeout  : 10000,
            maxBuffer: 1024 * 1024
        }, (error, stdout, stderr) => {
            resolve({
                code  : error ? (typeof error.code === 'number' ? error.code : 1) : 0,
                stdout: String(stdout),
                stderr: String(stderr)
            })
        });
        child.stdin.end(stdin)
    })
}

test.describe('harness/codexHookLauncher — version-free host launcher (ADR 0034 §2.5)', () => {
    let root, userData, runtimeDir;

    test.beforeEach(async () => {
        root       = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'codex-hook-launcher-')));
        userData   = path.join(root, 'userData');
        runtimeDir = path.join(userData, 'brain', 'runtime');
        await fs.mkdir(userData, {mode: 0o700});
    });

    test.afterEach(async () => {
        await cleanup(root)
    });

    test('materializes owner-only (0700 dir / 0500 non-symlink file) outside the app bundle with atomic replacement', async () => {
        const bundleDir = path.join(root, 'Neo Harness.app');
        await fs.mkdir(bundleDir, {recursive: true});

        const first = await materializeCodexHookLauncher({userData, sourceRoot: bundleDir});
        expect(first.path).toBe(resolveCodexHookLauncherPath({userData}));
        expect(first.path).toBe(path.join(userData, 'brain', 'hooks', 'codex-hook-launcher'));
        expect(first.updated).toBe(true);

        const dirStat  = await fs.lstat(first.directory);
        const fileStat = await fs.lstat(first.path);
        expect(dirStat.isDirectory() && !dirStat.isSymbolicLink()).toBe(true);
        expect(dirStat.mode & 0o777).toBe(0o700);
        expect(fileStat.isFile() && !fileStat.isSymbolicLink()).toBe(true);
        expect(fileStat.mode & 0o777).toBe(0o500);

        // Identical bytes are an idempotent no-op preserving the inode.
        const second = await materializeCodexHookLauncher({userData, sourceRoot: bundleDir});
        expect(second.updated).toBe(false);
        expect((await fs.lstat(second.path)).ino).toBe(fileStat.ino);

        // Updated launcher bytes replace atomically at the exact same path with 0500 permissions.
        const upgradedSource = buildCodexHookLauncherSource() + '# launcher-upgrade-marker\n';
        const upgraded       = await materializeCodexHookLauncher({userData, sourceRoot: bundleDir, source: upgradedSource});
        expect(upgraded.path).toBe(first.path);
        expect(upgraded.updated).toBe(true);
        expect(upgraded.sha256).not.toBe(first.sha256);
        expect((await fs.lstat(upgraded.path)).mode & 0o777).toBe(0o500);
        expect(await fs.readdir(first.directory)).toEqual(['codex-hook-launcher']);

        // Managed custody detects brain/hooks while ordinary custodyDigest stays unaffected.
        expect(custodyDigest(userData)).toBeNull();
        expect(inspectManagedCustody(userData)).toMatchObject({
            state    : 'present',
            locations: expect.arrayContaining([{path: path.join('brain', 'hooks'), kind: 'directory'}])
        });

        // Refuses destinations inside the replaceable bundle, group-accessible dirs, or symlink targets.
        await expect(materializeCodexHookLauncher({
            hooksDir  : path.join(bundleDir, 'Contents', 'hooks'),
            sourceRoot: bundleDir
        })).rejects.toMatchObject({code: 'codex-hook-launcher-binding-invalid'});

        const wideDir = path.join(root, 'wide-hooks');
        await fs.mkdir(wideDir, {mode: 0o755});
        await fs.chmod(wideDir, 0o755);
        await expect(materializeCodexHookLauncher({hooksDir: wideDir}))
            .rejects.toMatchObject({code: 'codex-hook-launcher-custody-unproven'});

        const linkDir = path.join(root, 'link-hooks');
        await fs.mkdir(linkDir, {mode: 0o700});
        await fs.symlink(first.path, path.join(linkDir, 'codex-hook-launcher'));
        await expect(materializeCodexHookLauncher({hooksDir: linkDir}))
            .rejects.toMatchObject({code: 'codex-hook-launcher-custody-unproven'});
    });

    test('two distinct packaged generations (unsigned vs signed, different Brain/Electron/models) keep identical launcher path and hooks.json commands', async () => {
        const gen1Bundle = await createPackagedBundle(root, {
            name           : 'unsigned-v1',
            productRev     : '1'.repeat(40),
            brainRev       : '2'.repeat(40),
            electronVersion: '43.5.0',
            signingIdentity: null,
            wakeLabel      : 'unsigned-v1',
            helperModels   : ['gpt-6-luna', 'gpt-6.1-terra']
        });
        const gen2Bundle = await createPackagedBundle(root, {
            name           : 'signed-v2',
            productRev     : 'a'.repeat(40),
            brainRev       : 'b'.repeat(40),
            electronVersion: '44.0.0',
            signingIdentity: 'Developer ID Application: Neo Fixture',
            wakeLabel      : 'signed-v2',
            helperModels   : ['gpt-7-luna', 'gpt-7-terra']
        });

        // Unsigned emits a legacy wake-artifact declaration; signed emits none — both materialize the same host launcher.
        await expect(fs.stat(path.join(gen1Bundle.runtimeRoot, 'codex-wake-artifact.json'))).resolves.toBeTruthy();
        await expect(fs.stat(path.join(gen2Bundle.runtimeRoot, 'codex-wake-artifact.json'))).rejects.toMatchObject({code: 'ENOENT'});

        const gen1 = await materializeRuntimeGeneration({
            ...gen1Bundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });
        const launcherPath = resolveCodexHookLauncherPath({directory: runtimeDir});
        const afterGen1    = await fs.lstat(launcherPath);

        const wakeCmd1   = buildCodexWakeHookCommand({
            launcherPath,
            manifestPath: path.join(userData, 'wake/manifest.json'),
            stateDir    : path.join(userData, 'wake/state'),
            agentId     : 'neo-gpt-euclid'
        });
        const helperCmd1 = buildCodexHelperGuardCommand({
            launcherPath,
            codexHome: path.join(userData, 'brain/fleet/agents/neo-gpt-euclid/codex-home')
        });

        const gen2 = await materializeRuntimeGeneration({
            ...gen2Bundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });
        const afterGen2 = await fs.lstat(launcherPath);

        expect(gen2.id).not.toBe(gen1.id);
        expect(afterGen2.ino).toBe(afterGen1.ino);

        const wakeCmd2   = buildCodexWakeHookCommand({
            launcherPath,
            manifestPath: path.join(userData, 'wake/manifest.json'),
            stateDir    : path.join(userData, 'wake/state'),
            agentId     : 'neo-gpt-euclid'
        });
        const helperCmd2 = buildCodexHelperGuardCommand({
            launcherPath,
            codexHome: path.join(userData, 'brain/fleet/agents/neo-gpt-euclid/codex-home')
        });

        expect(wakeCmd2).toBe(wakeCmd1);
        expect(helperCmd2).toBe(helperCmd1);
        expect(wakeCmd1).not.toContain(gen1.id);
        expect(wakeCmd1).not.toContain(gen2.id);
        expect(wakeCmd1).not.toContain('wake-artifacts-v1');
        expect(wakeCmd1).not.toContain('.app');
        expect(helperCmd1).not.toContain('gpt-6-luna');
        expect(helperCmd1).not.toContain('gpt-7-luna');
        expect(helperCmd1).not.toContain('fresh-helpers.py');

        // Codex's hooks.json trusted_hash fingerprint over the declaration stays byte-identical.
        const hashDecl = (wakeCmd, helperCmd) => createHash('sha256').update(JSON.stringify({
            UserPromptSubmit: [{hooks: [{type: 'command', command: wakeCmd, statusMessage: 'Neo Codex wake admission', timeout: 10}]}],
            PreToolUse      : [{matcher: '^Agent$', hooks: [{type: 'command', command: helperCmd, statusMessage: 'Require fresh Terra or Luna helpers', timeout: 5}]}]
        })).digest('hex');
        expect(hashDecl(wakeCmd2, helperCmd2)).toBe(hashDecl(wakeCmd1, helperCmd1));
    });

    test('running seat wake stays on its pinned generation after a newer generation is installed, while helper-guard runs active sealed policy', async () => {
        const gen1Bundle = await createPackagedBundle(root, {
            name           : 'gen1',
            productRev     : '1'.repeat(40),
            brainRev       : '2'.repeat(40),
            electronVersion: '43.5.0',
            signingIdentity: null,
            wakeLabel      : 'pinned-gen-1',
            helperModels   : ['gpt-6-luna', 'gpt-6.1-terra']
        });
        const gen2Bundle = await createPackagedBundle(root, {
            name           : 'gen2',
            productRev     : '4'.repeat(40),
            brainRev       : '5'.repeat(40),
            electronVersion: '43.8.0',
            signingIdentity: 'Developer ID Application: Neo Fixture',
            wakeLabel      : 'installed-gen-2',
            helperModels   : ['gpt-7-luna', 'gpt-7-terra']
        });
        const gen3Bundle = await createPackagedBundle(root, {
            name           : 'gen3-direct',
            productRev     : '7'.repeat(40),
            brainRev       : '8'.repeat(40),
            electronVersion: '43.9.0',
            signingIdentity: 'Developer ID Application: Neo Fixture',
            wakeLabel      : 'installed-gen-3',
            freshHelpers   : DIRECT_FRESH_HELPERS
        });

        const gen1 = await materializeRuntimeGeneration({
            ...gen1Bundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });
        const gen2 = await materializeRuntimeGeneration({
            ...gen2Bundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });
        const gen3 = await materializeRuntimeGeneration({
            ...gen3Bundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });

        const launcherPath = resolveCodexHookLauncherPath({directory: runtimeDir});
        const instanceHome = path.join(userData, 'brain/fleet/agents/neo-gpt-euclid');
        const codexHome    = path.join(instanceHome, 'codex-home');
        const manifestPath = path.join(userData, 'wake/manifest.json');
        const stateDir     = path.join(userData, 'wake/state');
        await fs.mkdir(codexHome, {recursive: true, mode: 0o700});

        const gen1Pin = runtimeVerifier.runtimeGenerationPin(gen1);
        await writeSeatLease(instanceHome, {
            version     : 1,
            agentId     : 'neo-gpt-euclid',
            harnessType : 'codex-desktop',
            pid         : 4242,
            pidStartedAt: 'Sat Dec 5 15:00:00 2026',
            startedAt   : '2026-12-05T15:00:00.000Z',
            cwd         : root
        });
        await writeJournal(userData, [{
            state              : 'running',
            ownershipUnresolved: false,
            cleanupUnresolved  : false,
            start              : {
                agentId      : 'neo-gpt-euclid',
                harnessType  : 'codex-desktop',
                pid          : 4242,
                pidStartedAt : 'Sat Dec 5 15:00:00 2026',
                instanceHome,
                leaseRequired: true,
                runtime      : gen1Pin
            }
        }]);

        // Publish `.package-slots.json` with gen2 as the newly installed generation.
        const publishInstalled = bundle => {
            const guard = runtimeReferences.holdRuntimeGenerationReferences({directory: runtimeDir});
            try {
                const rollbackSlot  = {path: path.join(root, 'rollback'), exists: false, receipt: null};
                const restoringSlot = {path: path.join(root, 'restoring'), exists: false, receipt: null};
                const installedSlot = {path: bundle.bundlePath, exists: true, receipt: bundle.receipt};
                publishPackageSlots({
                    directory     : runtimeDir,
                    slots         : [installedSlot, rollbackSlot, restoringSlot],
                    packageGuard  : {assertCurrent() {}},
                    referenceGuard: guard,
                    references    : runtimeReferences,
                    verifier      : runtimeVerifier
                })
            } finally {
                guard.release()
            }
        };

        // Helper-guard before `.package-slots.json` falls back to the seat's pinned gen1 policy.
        const helperBeforeSlots = await runLauncher(launcherPath, ['helper-guard', '--home', codexHome], {
            stdin: JSON.stringify({tool_name: 'Agent', tool_input: {model: 'gpt-6-luna', fork_turns: 'none'}})
        });
        expect(helperBeforeSlots.code).toBe(0);
        expect(helperBeforeSlots.stdout).toBe('');

        const deniedGen1 = await runLauncher(launcherPath, ['helper-guard', '--home', codexHome], {
            stdin: JSON.stringify({tool_name: 'Agent', tool_input: {model: 'gpt-7-luna', fork_turns: 'none'}})
        });
        expect(deniedGen1.code).toBe(0);
        expect(JSON.parse(deniedGen1.stdout).hookSpecificOutput.permissionDecision).toBe('deny');

        // Install gen2 as active slot: running seat's wake STILL stays pinned to gen1!
        publishInstalled(gen2Bundle);

        const wakeRes = await runLauncher(launcherPath, [
            'wake', '--manifest', manifestPath, '--state-dir', stateDir, '--agent-id', 'neo-gpt-euclid'
        ], {
            stdin: JSON.stringify({prompt: 'hello', hook_event_name: 'UserPromptSubmit'}),
            env  : {
                CODEX_HOME   : codexHome,
                NODE_OPTIONS : '--require=/tmp/hostile.js',
                PYTHONSTARTUP: '/tmp/hostile.py'
            }
        });
        expect(wakeRes.code).toBe(0);
        const wakeOut = JSON.parse(wakeRes.stdout);
        expect(wakeOut.generationLabel).toBe('pinned-gen-1');
        expect(wakeOut.modulePath).toBe(path.join(gen1.runtimeRoot, 'ai/daemons/wake/codexWakeHook.mjs'));
        expect(wakeOut.electronAsNode).toBe('1');
        expect(wakeOut.codexHome).toBe(codexHome);
        expect(wakeOut.nodeOptions).toBeNull();
        expect(wakeOut.pythonStartup).toBeNull();
        expect(wakeOut.argv).toEqual(['--manifest', manifestPath, '--state-dir', stateDir, '--agent-id', 'neo-gpt-euclid']);
        expect(wakeOut.stdinPayload).toEqual({prompt: 'hello', hook_event_name: 'UserPromptSubmit'});

        // Meanwhile helper-guard uses active gen2's updated helperModels without touching hooks.json!
        const allowedGen2 = await runLauncher(launcherPath, ['helper-guard', '--home', codexHome], {
            stdin: JSON.stringify({tool_name: 'Agent', tool_input: {model: 'gpt-7-luna', fork_turns: 'none'}})
        });
        expect(allowedGen2.code).toBe(0);
        expect(allowedGen2.stdout).toBe('');

        const deniedOldModelInGen2 = await runLauncher(launcherPath, ['helper-guard', '--home', codexHome], {
            stdin: JSON.stringify({tool_name: 'Agent', tool_input: {model: 'gpt-6-luna', fork_turns: 'none'}})
        });
        expect(deniedOldModelInGen2.code).toBe(0);
        expect(JSON.parse(deniedOldModelInGen2.stdout).hookSpecificOutput.permissionDecision).toBe('deny');

        // Direct self-contained fresh-helpers.py (no template slot) executes directly via /usr/bin/python3 -I -S <path>.
        publishInstalled(gen3Bundle);
        const allowedGen3 = await runLauncher(launcherPath, ['helper-guard', '--home', codexHome], {
            stdin: JSON.stringify({tool_name: 'Agent', tool_input: {model: 'gpt-8-terra', fork_turns: 'none'}})
        });
        expect(allowedGen3.code).toBe(0);
        expect(allowedGen3.stdout).toBe('');

        const deniedGen3 = await runLauncher(launcherPath, ['helper-guard', '--home', codexHome], {
            stdin: JSON.stringify({tool_name: 'Agent', tool_input: {model: 'gpt-7-luna', fork_turns: 'none'}})
        });
        expect(deniedGen3.code).toBe(0);
        expect(JSON.parse(deniedGen3.stdout).hookSpecificOutput.permissionDecisionReason).toBe('denied-by-direct-fixture');

        // Also confirm gen2 & gen3 are sealed and distinct.
        expect(new Set([gen1.id, gen2.id, gen3.id]).size).toBe(3);
    });

    test('symlinked, writable, tampered, or conflicting runtime targets refuse fail-closed (exit 2, empty stdout)', async () => {
        const gen1Bundle = await createPackagedBundle(root, {
            name           : 'gen1',
            productRev     : '1'.repeat(40),
            brainRev       : '2'.repeat(40),
            electronVersion: '43.5.0',
            signingIdentity: null
        });
        const gen1         = await materializeRuntimeGeneration({
            ...gen1Bundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });
        const launcherPath = resolveCodexHookLauncherPath({directory: runtimeDir});
        const instanceHome = path.join(userData, 'brain/fleet/agents/neo-gpt-euclid');
        const codexHome    = path.join(instanceHome, 'codex-home');
        const manifestPath = path.join(userData, 'wake/manifest.json');
        const stateDir     = path.join(userData, 'wake/state');
        await fs.mkdir(codexHome, {recursive: true, mode: 0o700});

        const gen1Pin = runtimeVerifier.runtimeGenerationPin(gen1);
        await writeSeatLease(instanceHome, {
            version          : 1,
            agentId          : 'neo-gpt-euclid',
            harnessType      : 'codex-desktop',
            pid              : 9001,
            pidStartedAt     : 'Sat Dec 5 15:10:00 2026',
            startedAt        : '2026-12-05T15:10:00.000Z',
            cwd              : root,
            runtimeGeneration: gen1Pin
        });

        const wakeArgs   = ['wake', '--manifest', manifestPath, '--state-dir', stateDir, '--agent-id', 'neo-gpt-euclid'];
        const helperArgs = ['helper-guard', '--home', codexHome];

        // Baseline: lease-pinned wake & helper-guard both succeed.
        expect((await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}})).code).toBe(0);
        expect((await runLauncher(launcherPath, helperArgs, {
            stdin: JSON.stringify({tool_name: 'Agent', tool_input: {model: 'gpt-6-luna', fork_turns: 'none'}})
        })).code).toBe(0);

        // 1. Invoking via a symlinked launcher path refuses fail-closed.
        const symlinkLauncher = path.join(root, 'symlink-launcher');
        await fs.symlink(launcherPath, symlinkLauncher);
        const viaSymlink = await runLauncher(symlinkLauncher, helperArgs, {stdin: '{}'});
        expect(viaSymlink.code).toBe(2);
        expect(viaSymlink.stdout).toBe('');
        expect(viaSymlink.stderr).toContain('launcher-custody-unproven');

        // 2. Writable launcher (0700) refuses fail-closed.
        await fs.chmod(launcherPath, 0o700);
        const writableLauncher = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(writableLauncher.code).toBe(2);
        expect(writableLauncher.stdout).toBe('');
        expect(writableLauncher.stderr).toContain('launcher-custody-unproven');
        await fs.chmod(launcherPath, 0o500);

        // 3. Writable target file inside sealed generation refuses fail-closed.
        const wakeHookPath = path.join(gen1.runtimeRoot, 'ai/daemons/wake/codexWakeHook.mjs');
        await fs.chmod(wakeHookPath, 0o644);
        const writableHook = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(writableHook.code).toBe(2);
        expect(writableHook.stdout).toBe('');
        expect(writableHook.stderr).toContain('runtime-file-custody');

        // 4. Tampered bytes even after re-sealing to 0444 refuses fail-closed.
        const originalHook = await fs.readFile(wakeHookPath);
        await fs.writeFile(wakeHookPath, '// tampered\n');
        await fs.chmod(wakeHookPath, 0o444);
        const tamperedHook = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(tamperedHook.code).toBe(2);
        expect(tamperedHook.stdout).toBe('');
        expect(tamperedHook.stderr).toContain('runtime-file-tampered');
        await fs.chmod(wakeHookPath, 0o644);
        await fs.writeFile(wakeHookPath, originalHook);
        await fs.chmod(wakeHookPath, 0o444);

        // 4b. Tampered transitive imported wake module refuses BEFORE dispatch even when codexWakeHook.mjs is intact and re-sealed.
        const transitiveModulePath = path.join(gen1.runtimeRoot, 'ai/daemons/wake/fleetPrimarySessionWake.mjs');
        const originalTransitive   = await fs.readFile(transitiveModulePath);
        const markerFile           = path.join(root, 'tampered-transitive-ran.marker');
        await fs.chmod(transitiveModulePath, 0o644);
        await fs.writeFile(transitiveModulePath,
            `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(markerFile)}, "ran"); export const consumer = true;\n`);
        await fs.chmod(transitiveModulePath, 0o444);
        const tamperedTransitive = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(tamperedTransitive.code).toBe(2);
        expect(tamperedTransitive.stdout).toBe('');
        expect(tamperedTransitive.stderr).toContain('runtime-integrity-failed');
        await expect(fs.stat(markerFile)).rejects.toMatchObject({code: 'ENOENT'});
        await fs.chmod(transitiveModulePath, 0o644);
        await fs.writeFile(transitiveModulePath, originalTransitive);
        await fs.chmod(transitiveModulePath, 0o444);
        expect((await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}})).code).toBe(0);

        // 4c. Extra unsealed file injected into the sealed wake directory refuses BEFORE dispatch.
        const wakeDir   = path.join(gen1.runtimeRoot, 'ai/daemons/wake');
        const extraFile = path.join(wakeDir, 'injected.mjs');
        await fs.chmod(wakeDir, 0o755);
        await fs.writeFile(extraFile, 'export const injected = true;\n', {mode: 0o444});
        await fs.chmod(wakeDir, 0o555);
        const injectedResult = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(injectedResult.code).toBe(2);
        expect(injectedResult.stdout).toBe('');
        expect(injectedResult.stderr).toContain('runtime-integrity-failed');
        await fs.chmod(wakeDir, 0o755);
        await fs.unlink(extraFile);
        await fs.chmod(wakeDir, 0o555);
        expect((await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}})).code).toBe(0);

        // 5. Tampered fresh-helpers.py refuses helper-guard with exit 2 and empty stdout.
        const helperScriptPath = path.join(gen1.runtimeRoot, 'ai/scripts/lifecycle/hooks/codex/fresh-helpers.py');
        const originalHelper   = await fs.readFile(helperScriptPath);
        await fs.chmod(helperScriptPath, 0o644);
        await fs.writeFile(helperScriptPath, 'print("pwned")\n');
        await fs.chmod(helperScriptPath, 0o444);
        const tamperedHelper = await runLauncher(launcherPath, helperArgs, {stdin: '{}'});
        expect(tamperedHelper.code).toBe(2);
        expect(tamperedHelper.stdout).toBe('');
        expect(tamperedHelper.stderr).toContain('runtime-file-tampered');
        await fs.chmod(helperScriptPath, 0o644);
        await fs.writeFile(helperScriptPath, originalHelper);
        await fs.chmod(helperScriptPath, 0o444);

        // 6. Symlinked generation directory under brain/runtime refuses fail-closed.
        const aliasId  = 'f'.repeat(64);
        const aliasDir = path.join(runtimeDir, aliasId);
        await fs.symlink(gen1.directory, aliasDir);
        await writeSeatLease(instanceHome, {
            version            : 1,
            agentId            : 'neo-gpt-euclid',
            harnessType        : 'codex-desktop',
            pid                : 9001,
            pidStartedAt       : 'Sat Dec 5 15:10:00 2026',
            startedAt          : '2026-12-05T15:10:00.000Z',
            cwd                : root,
            runtimeGenerationId: aliasId
        });
        const symlinkGen = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(symlinkGen.code).toBe(2);
        expect(symlinkGen.stdout).toBe('');
        expect(symlinkGen.stderr).toContain('runtime-generation-custody');
        await fs.unlink(aliasDir);

        // 7. Symlinked seat lease refuses fail-closed.
        const leaseFile   = path.join(instanceHome, '.neo-fleet-seat-lease.json');
        const foreignFile = path.join(root, 'foreign-lease.json');
        await fs.writeFile(foreignFile, JSON.stringify({version: 1, agentId: 'neo-gpt-euclid', runtimeGenerationId: gen1.id}), {mode: 0o600});
        await fs.unlink(leaseFile);
        await fs.symlink(foreignFile, leaseFile);
        const symlinkLease = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(symlinkLease.code).toBe(2);
        expect(symlinkLease.stdout).toBe('');
        expect(symlinkLease.stderr).toContain('seat-lease-custody');
        await fs.unlink(leaseFile);

        // 8. Lease pin contradicting launch-admission journal pin refuses fail-closed.
        await writeSeatLease(instanceHome, {
            version            : 1,
            agentId            : 'neo-gpt-euclid',
            harnessType        : 'codex-desktop',
            pid                : 9001,
            pidStartedAt       : 'Sat Dec 5 15:10:00 2026',
            startedAt          : '2026-12-05T15:10:00.000Z',
            cwd                : root,
            runtimeGenerationId: 'a'.repeat(64)
        });
        await writeJournal(userData, [{
            state              : 'running',
            ownershipUnresolved: false,
            cleanupUnresolved  : false,
            start              : {
                agentId      : 'neo-gpt-euclid',
                harnessType  : 'codex-desktop',
                pid          : 9001,
                pidStartedAt : 'Sat Dec 5 15:10:00 2026',
                instanceHome,
                leaseRequired: true,
                runtime      : gen1Pin
            }
        }]);
        const conflictingPin = await runLauncher(launcherPath, wakeArgs, {stdin: '{}', env: {CODEX_HOME: codexHome}});
        expect(conflictingPin.code).toBe(2);
        expect(conflictingPin.stdout).toBe('');
        expect(conflictingPin.stderr).toContain('seat-pin-conflict');

        // 9. Malformed `.package-slots.json` fails closed on helper-guard rather than bypassing to seat lease.
        await writeSeatLease(instanceHome, {
            version          : 1,
            agentId          : 'neo-gpt-euclid',
            harnessType      : 'codex-desktop',
            pid              : 9001,
            pidStartedAt     : 'Sat Dec 5 15:10:00 2026',
            startedAt        : '2026-12-05T15:10:00.000Z',
            cwd              : root,
            runtimeGeneration: gen1Pin
        });
        await fs.writeFile(path.join(runtimeDir, '.package-slots.json'), '{broken-json', {mode: 0o600});
        const corruptSlots = await runLauncher(launcherPath, helperArgs, {stdin: '{}'});
        expect(corruptSlots.code).toBe(2);
        expect(corruptSlots.stdout).toBe('');
        expect(corruptSlots.stderr).toContain('package-slots-custody');
    });

    test('legacy wake-artifacts-v1 stays safely retained while referenced and retires cleanly without touching host launcher', async () => {
        const legacyBundle = await createPackagedBundle(root, {
            name           : 'legacy-unsigned',
            productRev     : '1'.repeat(40),
            brainRev       : '2'.repeat(40),
            electronVersion: '43.5.0',
            signingIdentity: null
        });
        const signedBundle = await createPackagedBundle(root, {
            name           : 'next-signed',
            productRev     : '9'.repeat(40),
            brainRev       : '8'.repeat(40),
            electronVersion: '44.0.0',
            signingIdentity: 'Developer ID Application: Neo Fixture'
        });

        const legacyGen    = await materializeRuntimeGeneration({
            ...legacyBundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });
        const signedGen    = await materializeRuntimeGeneration({
            ...signedBundle, directory: runtimeDir, verifier: runtimeVerifier, references: runtimeReferences
        });
        const store        = path.join(runtimeDir, 'wake-artifacts-v1');
        const launcherPath = resolveCodexHookLauncherPath({directory: runtimeDir});
        const [digest]     = await fs.readdir(store);
        expect(digest).toMatch(/^[a-f0-9]{64}$/);

        const retireOpts = {
            directory       : runtimeDir,
            verifier        : runtimeVerifier,
            assertCurrent() {},
            removeTree      : cleanup,
            bounded         : (step, id, promise) => promise,
            joined          : (step, id, promise) => promise,
            rethrowHalt() {},
            stopIfHalted() {},
            protectedIds    : [signedGen.id],
            snapshot        : {seats: [], generations: []},
            inspectProcesses: async () => ({state: 'observed', processes: []})
        };

        // While legacyGen remains on disk, its wake-artifacts-v1 digest stays retained.
        expect(await retireCodexWakeArtifacts(retireOpts)).toEqual([]);
        expect(await fs.readdir(store)).toEqual([digest]);

        // Once legacyGen is removed and no process holds the digest, retirement cleans it while preserving codex-hook-launcher.
        await cleanup(legacyGen.directory);
        expect(await retireCodexWakeArtifacts(retireOpts)).toEqual([{id: digest, state: 'removed'}]);
        expect(await fs.readdir(store)).toEqual([]);
        expect((await fs.lstat(launcherPath)).mode & 0o777).toBe(0o500);
    });
});
