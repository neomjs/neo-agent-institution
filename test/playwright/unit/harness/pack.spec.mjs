import {expect, test}                                       from '@playwright/test';
import * as acorn                                           from 'acorn';
import * as yaml                                            from 'js-yaml';
import {copyFile, mkdtemp, readFile, rm}                    from 'node:fs/promises';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir}                                             from 'node:os';
import {fileURLToPath, pathToFileURL}                       from 'node:url';
import {execFileSync}                                       from 'node:child_process';
import {inventoryRuntimePayload, runtimeGenerationIdentity} from 'neo-agent-brain/runtime-generation';
import {buildCodexWakeDeclaration, stageCodexWakeArtifact}  from '../../../../harness/packCodexWake.mjs';
import {
    BRAIN_FILES,
    BRAIN_REQUIRED_SETUP_FILES,
    BRAIN_TREES,
    ENGINE_THEME_BUILD,
    TREE_EXCLUDES,
    assertBridgeScript,
    assertImportClosure,
    assertNoInstanceOverlays,
    assertSetupAssets,
    assertStagedRevisions,
    assessBrainFreshness,
    buildNodeShim,
    buildOrganismManifest,
    collectBarePackages,
    deriveCopySpecs,
    describeOwners,
    extractBarePackages,
    extractLiteralImportSpecifiers,
    extractLocalMjsImports,
    isInstanceOverlayPath,
    materializeOverlaySlots,
    pinSpec,
    parsePackArgs,
    resolveCutRevisions,
    resolvePackRoots,
    stageOrganism,
    stageOwners,
    themeBuildArgv
} from '../../../../harness/pack.mjs';
import {buildPackagedBrainEnv, resolveBrainMode, resolveLauncherRuntime} from '../../../../harness/brain.mjs';
import path                                                              from 'node:path';

/**
 * @summary Traverses the packaged main-process `.mjs` graph from one entry file. Relative literals
 * are resolved against their importing source, so nested modules cannot spell the same harness-root
 * escape at a different depth. Missing local modules and lexical root escapes fail loudly; bare
 * imports and expression-based dynamic loaders stay outside this static closure contract.
 * @param {Object} options
 * @param {String} options.entryFile Absolute entry-module path.
 * @param {String} options.harnessRoot Absolute packaged-main root.
 * @returns {Promise<String[]>} Harness-relative POSIX module paths.
 */
async function collectPackagedMainModules({entryFile, harnessRoot}) {
    const
        root    = path.resolve(harnessRoot),
        visited = new Set();

    const visit = async (modulePath, importer = null, specifier = null) => {
        const
            resolved = path.resolve(modulePath),
            relative = path.relative(root, resolved),
            outside  = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

        if (outside) {
            const source = importer ? path.relative(root, importer).split(path.sep).join('/') : '<entry>';

            throw new Error(`packaged harness source ${source} imports outside harness root: ${specifier ?? resolved}`)
        }

        if (visited.has(resolved)) {
            return
        }

        visited.add(resolved);

        let source;

        try {
            source = await readFile(resolved, 'utf8')
        } catch (error) {
            throw new Error(`packaged harness local module is missing: ${relative.split(path.sep).join('/')} (${error.code ?? error.message})`)
        }

        for (const literal of extractLiteralImportSpecifiers(source)) {
            if (literal.startsWith('.') && literal.endsWith('.mjs')) {
                await visit(path.resolve(path.dirname(resolved), literal), resolved, literal)
            }
        }
    };

    await visit(entryFile);

    return [...visited]
        .map(file => path.relative(root, file).split(path.sep).join('/'))
        .sort()
}

/**
 * @summary Fails when the electron-builder app.asar manifest omits any recursively discovered
 * packaged-main module.
 * @param {Object} options
 * @param {String} options.builderConfig Raw electron-builder YAML.
 * @param {String[]} options.modules Harness-relative module closure.
 * @returns {void}
 */
function assertPackagedMainModulesDeclared({builderConfig, modules}) {
    const declared = yaml.load(builderConfig)?.files;

    if (!Array.isArray(declared)) {
        throw new Error('electron-builder files closure is missing or invalid')
    }

    const
        manifest = new Set(declared.filter(entry => typeof entry === 'string')),
        missing  = modules.filter(module => !manifest.has(module));

    if (missing.length) {
        throw new Error(`electron-builder files closure omits packaged main module(s): ${missing.join(', ')}`)
    }
}

/**
 * @summary Writes a small source graph under an isolated fixture root.
 * @param {String} root
 * @param {Object<String, String>} modules Relative path to source map.
 * @returns {void}
 */
function writeModuleFixture(root, modules) {
    for (const [relativePath, source] of Object.entries(modules)) {
        const target = path.join(root, relativePath);

        mkdirSync(path.dirname(target), {recursive: true});
        writeFileSync(target, source, 'utf8')
    }
}

/** @summary Runs Git only inside disposable repositories, without host identity or hooks. */
function fixtureGit(root, args) {
    return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000
    }).trim()
}

/** @summary Commits fixture bytes with a local test identity rather than host configuration. */
function commitFixture(root, subject) {
    fixtureGit(root, ['add', '.']);
    fixtureGit(root, ['-c', 'user.name=Pack fixture', '-c', 'user.email=pack-fixture@example.test', 'commit', '-m', subject]);
    return fixtureGit(root, ['rev-parse', 'HEAD'])
}

/** @summary Creates one local upstream and source checkout; no network or live source is touched. */
function attachBrainHistory(brain, root) {
    const remote = path.join(root, 'upstream.git'), writer = path.join(root, 'upstream-writer');
    fixtureGit(root, ['init', '--bare', remote]);
    fixtureGit(brain, ['init', '--initial-branch=dev']);
    writeFileSync(path.join(brain, 'source.txt'), 'initial');
    const revision = commitFixture(brain, 'fixture: initial source (#857)');
    fixtureGit(brain, ['remote', 'add', 'origin', remote]);
    fixtureGit(brain, ['push', 'origin', 'HEAD:refs/heads/dev']);
    mkdirSync(writer);
    fixtureGit(writer, ['init']);
    fixtureGit(writer, ['remote', 'add', 'origin', remote]);
    fixtureGit(writer, ['fetch', 'origin', 'dev']);
    fixtureGit(writer, ['switch', '-c', 'dev', 'FETCH_HEAD']);
    return {brain, remote, revision, root, writer}
}

/** @summary Advances the disposable upstream, independently of the Brain checkout being assessed. */
function advanceUpstream(history, count = 1) {
    for (let i = 1; i <= count; i++) {
        history.serial = (history.serial || 0) + 1;
        writeFileSync(path.join(history.writer, 'source.txt'), `upstream ${history.serial}`);
        commitFixture(history.writer, `fix: upstream repair ${history.serial} (#857)`)
    }
    fixtureGit(history.writer, ['push', 'origin', 'dev']);
    return fixtureGit(history.writer, ['rev-parse', 'HEAD'])
}

/** @summary Keeps synthetic source-root stage tests offline without discovering a parent Git repository. */
function offlineSourceAssessment({revision}) {
    return {revision, state: 'unverified', reason: 'fixture-offline'}
}

test.describe('pack Brain source assessment', () => {
    let root, brain, history;
    test.beforeEach(async () => {
        root = await mkdtemp(path.join(tmpdir(), 'neo-pack-freshness-'));
        brain = path.join(root, 'brain');
        mkdirSync(brain);
        history = attachBrainHistory(brain, root)
    });
    test.afterEach(async () => { await rm(root, {force: true, recursive: true}); });

    const observe = history => assessBrainFreshness({brainRoot: history.brain, revision: history.revision, now: () => 1793635200000});

    test('a fresh fetch observes equal and ahead source cuts without confusing them', () => {
        expect(observe(history)).toEqual({
            revision: history.revision, originDev: history.revision, checkedAt: '2026-11-02T16:00:00.000Z',
            state   : 'verified', relation: 'equal', aheadBy: 0, behindBy: 0, override: false
        });
        writeFileSync(path.join(brain, 'local.txt'), 'local improvement');
        history.revision = commitFixture(brain, 'feat: local improvement (#857)');
        expect(observe(history)).toMatchObject({state: 'verified', relation: 'ahead', aheadBy: 1, behindBy: 0})
    });

    test('missing upstream commits refuse with their count and latest subject; intentional pins carry the observation', () => {
        const originDev = advanceUpstream(history, 3);
        let refusal;
        try { observe(history) } catch (error) { refusal = error }
        expect(refusal).toBeInstanceOf(Error);
        expect(refusal.message).toContain('behind origin/dev by 3: fix: upstream repair 3 (#857)');
        expect(refusal.message).toContain(`[origin/dev ${originDev.slice(0, 7)}]`);
        expect(refusal.message).toContain("from harness/ run: NEO_AGENTOS_RUNTIME_ROOT=/absolute/path/to/neo-agent-brain sh -c 'node prepareAssets.mjs && node pack.mjs --allow-stale-brain && npm exec -- electron-builder --mac --publish never'");
        expect(refusal.message).toContain('npm run dist does not forward this flag to predist');
        const assessment = assessBrainFreshness({brainRoot: brain, revision: history.revision, allowStaleBrain: true});
        expect(assessment).toMatchObject({revision: history.revision, originDev, state: 'verified', relation: 'behind', behindBy: 3, aheadBy: 0, override: true});
        expect(JSON.stringify(assessment)).not.toContain(root)
    });

    test('divergence is missing upstream work too, even when the source has its own commits', () => {
        advanceUpstream(history);
        writeFileSync(path.join(brain, 'local.txt'), 'local change');
        history.revision = commitFixture(brain, 'feat: local branch (#857)');
        expect(() => observe(history)).toThrow(/behind origin\/dev by 1/);
        expect(assessBrainFreshness({brainRoot: brain, revision: history.revision, allowStaleBrain: true}))
            .toMatchObject({relation: 'diverged', behindBy: 1, aheadBy: 1, override: true})
    });

    test('a failed fetch never promotes a cached equal ref to current', async () => {
        expect(observe(history).relation).toBe('equal');
        await rm(history.remote, {force: true, recursive: true});
        expect(observe(history)).toMatchObject({state: 'unverified', reason: 'fetch-failed', revision: history.revision, originDev: null})
    });

    test('an absent upstream branch, unrelated history and shallow history remain unverified', () => {
        fixtureGit(history.remote, ['update-ref', '-d', 'refs/heads/dev']);
        expect(observe(history)).toMatchObject({state: 'unverified', reason: 'fetch-failed'});
        fixtureGit(history.writer, ['switch', '--orphan', 'unrelated']);
        writeFileSync(path.join(history.writer, 'other.txt'), 'unrelated');
        commitFixture(history.writer, 'fixture: unrelated source (#857)');
        fixtureGit(history.writer, ['push', 'origin', 'HEAD:refs/heads/dev']);
        expect(observe(history)).toMatchObject({state: 'unverified', reason: 'unrelated-history'});

        // A depth-limited fetch supplies real shallow metadata without cloning a repository.
        const shallow = path.join(root, 'shallow');
        mkdirSync(shallow);
        fixtureGit(shallow, ['init']);
        fixtureGit(shallow, ['remote', 'add', 'origin', `file://${history.remote}`]);
        fixtureGit(shallow, ['fetch', '--depth=1', 'origin', 'dev']);
        const revision = fixtureGit(shallow, ['rev-parse', 'FETCH_HEAD']);
        expect(assessBrainFreshness({brainRoot: shallow, revision})).toMatchObject({state: 'unverified', reason: 'shallow-history'})
    });

    test('unreadable Git observations are bounded reasons, never raw host or remote errors', () => {
        for (const failure of ['rev-parse', 'merge-base', 'rev-list']) {
            advanceUpstream(history);
            const value = assessBrainFreshness({brainRoot: brain, revision: history.revision, gitFn(args, options) {
                if (args[0] === failure) throw Error(`PRIVATE_REMOTE ${root}`);
                return fixtureGit(options.cwd, args)
            }});
            expect(value.state).toBe('unverified');
            expect(JSON.stringify(value)).not.toContain('PRIVATE_REMOTE');
            expect(JSON.stringify(value)).not.toContain(root)
        }
    });

    test('a subject lookup failure cannot erase an already verified missing-commit count', () => {
        advanceUpstream(history);
        expect(() => assessBrainFreshness({brainRoot: brain, revision: history.revision, gitFn(args, options) {
            if (args[0] === 'log') throw Error('PRIVATE_REMOTE');
            return fixtureGit(options.cwd, args)
        }})).toThrow(/behind origin\/dev by 1: \(subject unavailable\)/)
    });

    test('the override is explicit CLI input, not an ignored or misspelled flag', () => {
        expect(parsePackArgs([])).toEqual({allowStaleBrain: false});
        expect(parsePackArgs(['--allow-stale-brain'])).toEqual({allowStaleBrain: true});
        expect(() => parsePackArgs(['--allow-stale-bran'])).toThrow(/unknown argument/)
    });

    test('old and additive observation receipts have the same runtime identity', () => {
        const receipt = {electronVersion: '43.8.1', owners: Object.fromEntries(['product', 'brain', 'engine'].map((name, index) =>
            [name, {revision: String(index + 1).repeat(40)}]))};
        receipt.owners.brain.revision = history.revision;
        const verified = observe(history);
        for (const freshness of [verified, {...verified, checkedAt: '2026-11-03T16:00:00.000Z'}, {revision: history.revision, state: 'unverified', reason: 'fetch-failed'}]) {
            const enriched = {...receipt, owners: {...receipt.owners, brain: {...receipt.owners.brain, freshness}}};
            expect(runtimeGenerationIdentity(enriched)).toEqual(runtimeGenerationIdentity(receipt))
        }
    })
});

test.describe('harness pack stage', () => {
    test('afterPack omits only node-gyp metadata from physical SQLite package copies', async () => {
        const root        = await mkdtemp(path.join(tmpdir(), 'pack-sqlite-')),
              staged      = path.join(root, '.stage/organism/node_modules'),
              packed      = path.join(root, 'out/Neo Harness.app/Contents/Resources/organism/node_modules'),
              sqliteRoots = ['better-sqlite3', '@scope/outer/node_modules/better-sqlite3'],
              omitted     = sqliteRoots.flatMap(pkg => [`${pkg}/build/Makefile`, `${pkg}/build/config.gypi`]),
              retained    = [
                  'better-sqlite3/prebuilds/darwin-arm64.node',
                  '@scope/outer/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
                  'better-sqlite3/build/Release/Makefile',
                  'better-sqlite3/build/config.gypi.in',
                  'other/build/Makefile',
                  '@scope/better-sqlite3/build/config.gypi',
                  'other/fixtures/node_modules/better-sqlite3/build/Makefile',
                  'other/node_modules/better-sqlite3/build/Makefile/payload.mjs'
              ];

        try {
            for (const file of [...omitted, ...retained]) {
                mkdirSync(path.dirname(path.join(staged, file)), {recursive: true});
                writeFileSync(path.join(staged, file), file)
            }
            for (const name of ['afterPack.cjs', 'packCodexWake.mjs']) {
                await copyFile(new URL(`../../../../harness/${name}`, import.meta.url), path.join(root, name))
            }

            const {default: afterPack} = await import(pathToFileURL(path.join(root, 'afterPack.cjs')).href);
            const context = {
                appOutDir: path.join(root, 'out'),
                packager : {appInfo: {productFilename: 'Neo Harness'}, config: {mac: {identity: null}}}
            };

            await afterPack(context);
            const {digest} = await inventoryRuntimePayload(packed);

            for (const file of omitted) {
                expect(existsSync(path.join(packed, file)), file).toBe(false);
                expect(await readFile(path.join(staged, file), 'utf8')).toBe(file)
            }
            for (const file of retained) {
                expect(await readFile(path.join(packed, file), 'utf8')).toBe(file)
            }

            for (const file of omitted) {
                writeFileSync(path.join(staged, file), 'generated in another checkout')
            }
            await afterPack(context);
            expect((await inventoryRuntimePayload(packed)).digest).toBe(digest);

            const native = 'better-sqlite3/prebuilds/darwin-arm64.node';
            writeFileSync(path.join(staged, native), 'changed executable bytes');
            await afterPack(context);
            expect(await readFile(path.join(packed, native), 'utf8')).toBe('changed executable bytes');
            expect((await inventoryRuntimePayload(packed)).digest).not.toBe(digest)
        } finally {
            await rm(root, {recursive: true, force: true})
        }
    });

    test('the hook declaration follows dynamic literal imports and entire installed dependencies', async () => {
        const root  = await mkdtemp(path.join(tmpdir(),'wake-closure-'));
        const write = (name,source) => {
            const file = path.join(root,name);
            mkdirSync(path.dirname(file),{recursive:true});
            writeFileSync(file,source)
        };
        try {
            write('package.json','{"name":"fixture"}');
            const hook = 'ai/daemons/wake/codexWakeHook.mjs';
            write(hook,"export default () => import('./fleetPrimarySessionWake.mjs')");
            write('ai/daemons/wake/fleetPrimarySessionWake.mjs',"import 'node:fs'; import 'outer/submodule.js'");
            write('node_modules/outer/package.json','{"dependencies":{"inside":"1"}}');
            write('node_modules/outer/node_modules/inside/package.json','{}');
            const build = () => buildCodexWakeDeclaration(root, text => extractLiteralImportSpecifiers(text,true));
            expect(build()).toEqual({version:1,wire:'neo-codex-primary-wake-v1',
                files:[hook,'ai/daemons/wake/fleetPrimarySessionWake.mjs'],packages:['node_modules/outer','node_modules/outer/node_modules/inside']});
            write(hook,"export default url => import(url)");
            expect(build).toThrow(/literal/);
            write(hook,"import '#mutable-target'");
            expect(build).toThrow(/Unsupported/);
            expect(await stageCodexWakeArtifact(root,'Developer ID')).toContain('generation-bound');
            expect(await stageCodexWakeArtifact(root,null)).toContain('legacy');
            expect(existsSync(path.join(root,'codex-wake-artifact.json'))).toBe(false);
        } finally { await rm(root,{recursive:true,force:true}) }
    });
    test('the build refuses a wake declaration the installer\'s verifier could not read, naming both Brains and the pin', async () => {
        const root  = await mkdtemp(path.join(tmpdir(),'wake-installer-'));
        const write = (name,source) => {
            const file = path.join(root,name);
            mkdirSync(path.dirname(file),{recursive:true});
            writeFileSync(file,source)
        };
        try {
            write('package.json','{"name":"fixture"}');
            write('ai/daemons/wake/codexWakeProtocol.json','{"wire":"neo-codex-primary-wake-v1"}');
            write('ai/daemons/wake/codexWakeHook.mjs',"import 'node:fs'");
            write('node_modules/neo-agent-brain/package.json','{"name":"neo-agent-brain","exports":{"./runtime-generation":"./reader.cjs"}}');
            write('node_modules/neo-agent-brain/reader.cjs','exports.describeCodexWakeArtifact = () => null');
            write('organism-build-info.json',JSON.stringify({owners:{brain:{revision:'936a3635'.padEnd(40,'0')}}}));
            await expect(stageCodexWakeArtifact(root,null,{})).rejects.toThrow(/Brain 936a363\).*cannot read it.*resolve-org-dev.*neo-agent-brain pin in package\.json/s);
            expect(existsSync(path.join(root,'codex-wake-artifact.json'))).toBe(false);
            expect(await stageCodexWakeArtifact(root,null,{describeCodexWakeArtifact() {}})).toBe('immutable hook artifact declared');
            expect(existsSync(path.join(root,'codex-wake-artifact.json'))).toBe(true);
        } finally { await rm(root,{recursive:true,force:true}) }
    });
    test('packaged main imports are closed over app.asar and parent-root contracts are forbidden', async () => {
        const
            harnessRoot                 = fileURLToPath(new URL('../../../../harness/', import.meta.url)),
            [builderConfig, mainSource] = await Promise.all([
                readFile(path.join(harnessRoot, 'electron-builder.yml'), 'utf8'),
                readFile(path.join(harnessRoot, 'main.mjs'), 'utf8')
            ]);

        const modules = await collectPackagedMainModules({
            entryFile: path.join(harnessRoot, 'main.mjs'),
            harnessRoot
        });

        expect(modules).toEqual([
            'adapterWitness.mjs',
            'appLifecycle.mjs',
            'brain.mjs',
            'codexHookLauncher.mjs',
            'codexWakeArtifact.mjs',
            'consentPrompt.mjs',
            'contentPolicy.mjs',
            'credentialPrompt.mjs',
            'credentialVerify.mjs',
            'dockerProbe.mjs',
            'externalPeers.mjs',
            'firstPersistence.mjs',
            'fixturePlane.mjs',
            'fleetCapability.mjs',
            'fleetEventStream.mjs',
            'installedBuild.mjs',
            'main.mjs',
            'mainLog.mjs',
            'operatorNotifications.mjs',
            'packageSlots.mjs',
            'planeConfig.mjs',
            'planeCredentialPipe.mjs',
            'rehearsal.mjs',
            'runtimeGeneration.mjs',
            'runtimeMaintenance.mjs',
            'seatRenameBroker.mjs',
            'seatRootBroker.mjs',
            'seatRootMove.mjs',
            'seatRootRecord.mjs',
            'setupBroker.mjs',
            'sheetPrompt.mjs',
            'wakeReceiver.mjs',
            'walkControl.mjs'
        ]);
        expect(() => assertPackagedMainModulesDeclared({builderConfig, modules})).not.toThrow();
        // Preload scripts are CJS strings (not ESM imports) so assert every preload referenced by main.mjs is packaged
        const declaredFiles = new Set(yaml.load(builderConfig).files);
        for (const preloadFile of ['preload.cjs', 'credentialPrompt.preload.cjs', 'consentPrompt.preload.cjs']) {
            expect(declaredFiles.has(preloadFile), `electron-builder.yml files must declare ${preloadFile}`).toBe(true)
        }
        // AST-verify main.mjs wires createConsentPrompt(consentPrompt.preload.cjs) into createFleetCapability({confirmProvider})
        const mainAst = acorn.parse(mainSource, {ecmaVersion: 'latest', sourceType: 'module'});
        let consentPromptBinding = null,
            consentPreloadWired  = false,
            confirmProviderValue = null;
        const inspectConsentWiring = node => {
            if (!node || typeof node !== 'object') return;
            if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' &&
                node.init?.type === 'CallExpression' && node.init.callee?.name === 'createConsentPrompt') {
                consentPromptBinding = node.id.name;
                consentPreloadWired  = mainSource.slice(node.init.start, node.init.end).includes("'consentPrompt.preload.cjs'")
            }
            if (node.type === 'CallExpression' && node.callee?.name === 'createFleetCapability') {
                const arg  = node.arguments[0],
                      prop = arg?.type === 'ObjectExpression'
                          ? arg.properties.find(p => p.type === 'Property' && p.key?.name === 'confirmProvider')
                          : null;
                confirmProviderValue = prop?.value?.type === 'Identifier' ? prop.value.name : null
            }
            for (const value of Object.values(node)) {
                if (Array.isArray(value)) value.forEach(inspectConsentWiring);
                else if (value && typeof value === 'object' && 'type' in value) inspectConsentWiring(value)
            }
        };
        inspectConsentWiring(mainAst);
        expect(consentPromptBinding, 'main.mjs must bind createConsentPrompt(...)').toBeTruthy();
        expect(consentPreloadWired, 'createConsentPrompt must bind consentPrompt.preload.cjs').toBe(true);
        expect(confirmProviderValue, 'createFleetCapability must wire confirmProvider to the createConsentPrompt binding').toBe(consentPromptBinding);
        expect(mainSource).toContain('loadFleetRuntimeContracts({productRoot, runtimeRoot: agentosRuntimeRoot})');
        // the settled wake receiver is logged with its origin, and reaches the Fleet child, its only consumer
        expect(mainSource).toContain('receiver => console.log(`HARNESS_WAKE_RECEIVER ${JSON.stringify(receiver)}`)');
        expect(mainSource).toMatch(/env\s+: \{\.\.\.packagedEnv, \.\.\.wakeReceiverCustody\?\.env\(\), NEO_FLEET_PORT: String\(fleetPort\)/);
        // a receiver the setup installs later restarts that child alone, once the running boot has settled
        expect(mainSource).toMatch(/createWakeReceiverCustody\(\{\s+booted\s+: \(\) => brainBootPromise,[^]*?restartFleet: restartOwnedFleet,/);
        expect(mainSource).toMatch(/async function restartOwnedFleet\(\) \{\s+if \(!brainState\.children\.some\(entry => entry\.label === 'fleet'\)\) return false;\s+await quiesceOwnedFleet\(\(\) => \{\}\);\s+return true\s+\}/);
        expect(mainSource).toMatch(/registerSetupChannels\(\{[^]*?onHostRead\s+: \(\) => wakeReceiverCustody\?\.refresh\(\)/)
    });

    test('only the installed product boot switches on open-work wakes for its Fleet', async () => {
        const
            mainSource = await readFile(fileURLToPath(new URL('../../../../harness/main.mjs', import.meta.url)), 'utf8'),
            bodyOf     = name => {
                const start = mainSource.indexOf(`async function ${name}(`);
                expect(start, `${name} is declared`).toBeGreaterThan(-1);
                const ends = [mainSource.indexOf('\nfunction ', start), mainSource.indexOf('\nasync function ', start)].filter(index => index > -1);
                return mainSource.slice(start, Math.min(...ends))
            },
            product    = bodyOf('bootProductBrain'),
            from       = product.indexOf('const packagedEnv = packagedMode'),
            packaged   = product.slice(from, product.indexOf(': {};', from));

        // The packaged fragment declares it, so an unpackaged run of the same boot keeps the leaf's default
        expect(from, 'bootProductBrain builds its packaged env').toBeGreaterThan(-1);
        expect(packaged).toContain('NEO_HARNESS_ELECTRON_BIN');
        expect(packaged).toMatch(/NEO_FLEET_OPEN_WORK_WAKES\s*: 'true'/);

        for (const name of ['bootSmokeBrain', 'bootUiFleetTransport']) {
            const body = bodyOf(name);
            expect(body, `${name} spawns a Fleet`).toContain('NEO_FLEET_PORT');
            expect(body, `${name} leaves open-work wakes off`).not.toContain('NEO_FLEET_OPEN_WORK_WAKES')
        }
    });

    test('every Fleet child launch and respawn in main.mjs pipes fleetBearer and never places NEO_FLEET_BEARER in child env or profile (#1423)', async () => {
        const
            mainSource  = await readFile(fileURLToPath(new URL('../../../../harness/main.mjs', import.meta.url)), 'utf8'),
            ast         = acorn.parse(mainSource, {ecmaVersion: 'latest', sourceType: 'module'}),
            fleetSpawns = [],
            bearerKeys  = [],
            visit       = node => {
                if (!node || typeof node !== 'object') return;
                if (node.type === 'Property' && (node.key?.name === 'NEO_FLEET_BEARER' || node.key?.value === 'NEO_FLEET_BEARER')) {
                    bearerKeys.push(node)
                }
                if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'startBrainChild') {
                    const arg = node.arguments[0];
                    if (arg?.type === 'ObjectExpression') {
                        const entry = arg.properties.find(p => p.type === 'Property' && p.key?.name === 'entry');
                        if (entry?.value?.type === 'Identifier' && entry.value.name === 'FLEET_SERVER_ENTRY') {
                            fleetSpawns.push(arg)
                        }
                    }
                }
                for (const value of Object.values(node)) {
                    if (Array.isArray(value)) value.forEach(visit);
                    else if (value && typeof value === 'object' && 'type' in value) visit(value)
                }
            };

        visit(ast);

        // All 4 Fleet spawn sites: bootProductBrain (launch + respawn), bootUiFleetTransport (launch + respawn),
        // bootSmokeBrain (smoke launch), and runRehearsalArm (rehearsal unclean reboot).
        expect(fleetSpawns).toHaveLength(4);

        for (const arg of fleetSpawns) {
            const bearerProp = arg.properties.find(p => p.type === 'Property' && p.key?.name === 'fleetBearer');
            expect(bearerProp?.value?.type, 'Fleet spawn must pass fleetBearer identifier').toBe('Identifier');
            expect(bearerProp?.value?.name).toBe('fleetBearerToken');
            expect(mainSource.slice(arg.start, arg.end)).not.toContain('NEO_FLEET_BEARER')
        }

        // Nowhere in main.mjs may NEO_FLEET_BEARER be written as an object property (env/profile)
        expect(bearerKeys).toHaveLength(0)
    });

    test('source-relative traversal rejects nested and normalized harness-root escapes', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-main-escape-'));

        try {
            writeModuleFixture(root, {
                'main.mjs'   : "import './tools/x.mjs';",
                'tools/x.mjs': ''
            });

            for (const specifier of ['../../ai/Agent.mjs', '../middle/../../src/Neo.mjs']) {
                writeModuleFixture(root, {'tools/x.mjs': `import '${specifier}';`});

                await expect(collectPackagedMainModules({
                    entryFile  : path.join(root, 'main.mjs'),
                    harnessRoot: root
                })).rejects.toThrow(/tools\/x\.mjs imports outside harness root/)
            }
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('source-relative traversal fails loudly when a local module is missing', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-main-missing-'));

        try {
            writeModuleFixture(root, {'main.mjs': "import './missing.mjs';"});

            await expect(collectPackagedMainModules({
                entryFile  : path.join(root, 'main.mjs'),
                harnessRoot: root
            })).rejects.toThrow(/local module is missing: missing\.mjs/)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('source-relative traversal terminates cycles through its visited set', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-main-cycle-'));

        try {
            writeModuleFixture(root, {
                'cycle/a.mjs': "export {value} from '../main.mjs';",
                'main.mjs'   : "import './cycle/a.mjs';"
            });

            await expect(collectPackagedMainModules({
                entryFile  : path.join(root, 'main.mjs'),
                harnessRoot: root
            })).resolves.toEqual(['cycle/a.mjs', 'main.mjs'])
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('one syntax authority expands every literal module shape while expressions and prose stay inert', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-main-syntax-'));

        try {
            writeModuleFixture(root, {
                'all.mjs'    : 'export const all = true;',
                'dynamic.mjs': 'export default null;',
                'main.mjs'   : [
                    "import StaticDefault from './static.mjs';",
                    "import './side-effect.mjs';",
                    "export {named} from './named.mjs';",
                    "export * from './all.mjs';",
                    "const lazy = import('./dynamic.mjs');",
                    "const prose = \"import './ordinary-string.mjs'\";",
                    "const template = `export * from './template.mjs'`;",
                    'const runtime = import(runtimeSpecifier);',
                    "// import './line-comment.mjs';",
                    "/* import('./block-comment.mjs'); */",
                    "import 'bare-package';"
                ].join('\n'),
                'named.mjs'      : 'export const named = true;',
                'side-effect.mjs': 'void 0;',
                'static.mjs'     : 'export default null;'
            });

            const modules = await collectPackagedMainModules({
                entryFile  : path.join(root, 'main.mjs'),
                harnessRoot: root
            });

            expect(modules).toEqual([
                'all.mjs',
                'dynamic.mjs',
                'main.mjs',
                'named.mjs',
                'side-effect.mjs',
                'static.mjs'
            ]);
            expect(() => assertPackagedMainModulesDeclared({
                builderConfig: yaml.dump({files: modules}),
                modules
            })).not.toThrow();
            expect(() => assertPackagedMainModulesDeclared({
                builderConfig: yaml.dump({files: ['main.mjs']}),
                modules
            })).toThrow(/omits packaged main module/)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('deriveCopySpecs keeps the two owners apart: the allowlist names the product graph, the constants name the Brain set, node_modules entries ride the install', () => {
        const {brain, product} = deriveCopySpecs();

        // the Brain's own `src/` rides with `ai/` (it imports it relatively) alongside the `deploy/`
        // setup inputs required by packaged Create; Engine modules come from the install
        expect(brain).toEqual({files: ['deploy/host/com.neomjs.agent-os-wake.plist'], trees: ['ai', 'src', 'deploy/cloud']});
        expect(BRAIN_TREES).toEqual(['ai', 'src', 'deploy/cloud']);
        expect(BRAIN_FILES).toEqual(['deploy/host/com.neomjs.agent-os-wake.plist']);

        // Allowlist-derived: the renderer's source graph ships automatically.
        expect(product.trees).toContain('src');
        expect(product.trees).toContain('apps/agentos');
        expect(product.trees).toContain('dist/development/css');
        expect(product.trees).toContain('dist/development/resources/fonts');
        expect(product.files).toContain('resources/theme-map.json');
        expect(product.files).toContain('resources/images/logo/neo_logo_primary.svg');

        // no owner stages the other's tree; node_modules-prefixed allowlist entries come from the
        // staged dependency install
        expect(product.trees).not.toContain('ai');
        expect([...product.trees, ...product.files, ...brain.trees, ...brain.files].some(entry => entry.includes('node_modules'))).toBe(false)
    });

    // The split-root assembly: three owners, each proven before the stage is touched. A tmp tree
    // stands in for the two checkouts and the Engine install; nothing here runs the real stage.
    const scaffoldRoots = async () => {
        const
            root    = await mkdtemp(path.join(tmpdir(), 'neo-pack-roots-')),
            product = path.join(root, 'product'),
            brain   = path.join(root, 'brain');

        mkdirSync(path.join(product, 'apps', 'agentos'), {recursive: true});
        mkdirSync(path.join(product, 'node_modules', 'neo.mjs', 'buildScripts', 'build'), {recursive: true});
        writeFileSync(path.join(product, 'package.json'), JSON.stringify({name: 'product', version: '1.0.0'}), 'utf8');
        writeFileSync(path.join(product, 'node_modules', 'neo.mjs', 'package.json'), JSON.stringify({name: 'neo.mjs', version: '13.1.0'}), 'utf8');
        writeFileSync(path.join(product, 'node_modules', 'neo.mjs', ENGINE_THEME_BUILD), 'export default {}', 'utf8');
        mkdirSync(path.join(brain, 'ai'), {recursive: true});
        mkdirSync(path.join(brain, 'src'), {recursive: true});
        writeFileSync(path.join(brain, 'package.json'), JSON.stringify({name: 'neo-agent-brain', version: '0.0.0', exports: {'./runtime-generation': './ai/runtimeGeneration.mjs'}}), 'utf8');
        writeFileSync(path.join(brain, 'ai/runtimeGeneration.mjs'), 'export const fixture = true;', 'utf8');

        for (const rel of BRAIN_REQUIRED_SETUP_FILES) {
            const target = path.join(brain, rel);

            mkdirSync(path.dirname(target), {recursive: true});
            writeFileSync(target, `# fixture ${rel}\n`, 'utf8')
        }

        return {brain, product, root}
    };

    test('resolvePackRoots proves the product, the Engine package and the Brain root — the Brain authority explicit and absolute, every marker present', async () => {
        const {brain, product, root} = await scaffoldRoots();

        try {
            expect(resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product})).toEqual({
                brainRoot        : brain,
                enginePackageRoot: path.join(product, 'node_modules', 'neo.mjs'),
                productRoot      : product
            });

            // the Brain authority: missing or relative fails on the one runtime-root contract
            expect(() => resolvePackRoots({env: {}, productRoot: product})).toThrow(/NEO_AGENTOS_RUNTIME_ROOT/);
            expect(() => resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: 'brain'}, productRoot: product})).toThrow(/absolute/);
            // a root without its markers is named, never guessed around
            expect(() => resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: root}, productRoot: product})).toThrow(/brain root .* carries no package\.json/);
            expect(() => resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: root})).toThrow(/product root .* carries no apps\/agentos/);

            await rm(path.join(brain, 'ai/runtimeGeneration.mjs'));
            expect(() => resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product})).toThrow(/no runtime-generation verifier export/);
            writeFileSync(path.join(brain, 'ai/runtimeGeneration.mjs'), 'export const fixture = true;', 'utf8');

            // the Engine owner is proven too: the theme builder the stage runs lives in the pinned
            // package, and a product root without an installed Engine fails before any mutation
            await rm(path.join(product, 'node_modules', 'neo.mjs', ENGINE_THEME_BUILD), {force: true});
            expect(() => resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product})).toThrow(/engine package root .* carries no buildScripts\/build\/themes\.mjs/)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('stageOrganism\'s first build command is the workspace theme build against the pinned Engine builder — the call site, not only the helper', async () => {
        const
            {brain, product, root} = await scaffoldRoots(),
            stageDir               = path.join(root, 'stage'),
            calls                  = [],
            runFn                  = (command, args, options) => {
                calls.push({args, command, options});
                throw new Error('stop after the theme build')
            };

        try {
            expect(() => stageOrganism({
                electronVersion : '43.1.0',
                engineRevisionOf: () => 'a'.repeat(40),
                freshnessOf     : offlineSourceAssessment,
                env             : {NEO_AGENTOS_RUNTIME_ROOT: brain},
                productRoot     : product,
                revisionOf      : () => 'b'.repeat(40),
                runFn,
                stageDir
            })).toThrow(/stop after the theme build/);

            expect(calls).toEqual([{
                args   : themeBuildArgv(path.join(product, 'node_modules', 'neo.mjs')),
                command: 'node',
                options: {cwd: product}
            }]);
            expect(calls[0].args).not.toContain('-f');
            expect(calls[0].args.slice(-2)).toEqual(['-t', 'all'])
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    // A cut is one commit of each org dependency: the theme build's Engine (A) and the copied Brain runtime (R).
    // The stage installs its own tree, so the only proof it shipped that cut is what npm recorded there.
    const
        ENGINE_A = 'a'.repeat(40),
        ENGINE_B = 'c'.repeat(40),
        BRAIN_R  = 'b'.repeat(40),
        lockOf   = ({engine, brain}) => JSON.stringify({packages: {
            'node_modules/neo-agent-brain': {resolved: `git+ssh://git@github.com/neomjs/neo-agent-brain.git#${brain}`},
            'node_modules/neo.mjs'        : {resolved: `git+ssh://git@github.com/neomjs/neo.git#${engine}`}
        }}),
        // every owner tree and file the stage copies, plus one product import of each org dependency
        scaffoldCut = async () => {
            const {brain, product, root} = await scaffoldRoots(), specs = deriveCopySpecs();

            specs.product.trees.forEach(tree => mkdirSync(path.join(product, tree), {recursive: true}));
            specs.product.files.forEach(file => {
                mkdirSync(path.dirname(path.join(product, file)), {recursive: true});
                writeFileSync(path.join(product, file), '', 'utf8')
            });
            specs.brain.trees.forEach(tree => mkdirSync(path.join(brain, tree), {recursive: true}));
            mkdirSync(path.join(brain, 'ai', 'mcp', 'server', 'neural-link'), {recursive: true});
            writeFileSync(path.join(brain, 'ai', 'mcp', 'server', 'neural-link', 'run-bridge.mjs'), 'export {};\n', 'utf8');
            writeFileSync(path.join(product, 'apps', 'agentos', 'cut.mjs'), "import Neo from 'neo.mjs/src/Neo.mjs';\nimport 'neo-agent-brain/src/fleet/contract/wire.mjs';\n", 'utf8');
            writeFileSync(path.join(product, 'package.json'), JSON.stringify({name: 'product', version: '1.0.0', dependencies: {
                '@fortawesome/fontawesome-free': '^7.3.0',
                'neo-agent-brain'              : 'github:neomjs/neo-agent-brain#dev',
                'neo.mjs'                      : 'github:neomjs/neo#dev'
            }}), 'utf8');
            writeFileSync(path.join(brain, 'package.json'), JSON.stringify({
                name        : 'neo-agent-brain',
                version     : '0.0.0',
                exports     : {'./runtime-generation': './ai/runtimeGeneration.mjs'},
                scripts     : {'ai:server-neural-link': 'node ./ai/mcp/server/neural-link/run-bridge.mjs'},
                dependencies: {}
            }), 'utf8');

            return {brain, product, root}
        };

    test('a cut needs known revisions: an unknown Engine or Brain revision fails before anything is built or the stage is touched', async () => {
        const {brain, product, root} = await scaffoldRoots(), stageDir = path.join(root, 'stage'), calls = [];

        mkdirSync(stageDir, {recursive: true});
        writeFileSync(path.join(stageDir, 'sentinel'), 'still here', 'utf8');

        try {
            for (const [engine, brainRevision] of [[null, BRAIN_R], [ENGINE_A, null]]) {
                expect(() => stageOrganism({
                    electronVersion : '43.1.0',
                    engineRevisionOf: () => engine,
                    freshnessOf     : offlineSourceAssessment,
                    env             : {NEO_AGENTOS_RUNTIME_ROOT: brain},
                    productRoot     : product,
                    revisionOf      : () => brainRevision,
                    runFn           : (...args) => calls.push(args),
                    stageDir
                })).toThrow(/a cut needs known revisions/)
            }

            expect(calls, 'nothing built or installed').toEqual([]);
            expect(existsSync(path.join(stageDir, 'sentinel'))).toBe(true)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('a verified stale Brain refuses before deleting the previous stage or running a build', async () => {
        const {brain, product, root} = await scaffoldCut(), stageDir = path.join(root, 'stage');
        const history                = attachBrainHistory(brain, root), calls = [];
        advanceUpstream(history, 2);
        mkdirSync(stageDir);
        writeFileSync(path.join(stageDir, 'sentinel'), 'previous complete stage');
        try {
            expect(() => stageOrganism({
                electronVersion : '43.8.1', env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product,
                engineRevisionOf: () => ENGINE_A, runFn: (...args) => calls.push(args), stageDir
            })).toThrow(/behind origin\/dev by 2: fix: upstream repair 2/);
            expect(calls).toEqual([]);
            expect(readFileSync(path.join(stageDir, 'sentinel'), 'utf8')).toBe('previous complete stage')
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    for (const arm of ['equal', 'override', 'offline']) {
        test(`${arm}: the full stage writes the selected Brain revision and its one assessment`, async () => {
            const {brain, product, root} = await scaffoldCut(), stageDir = path.join(root, 'stage');
            const history                = attachBrainHistory(brain, root);
            if (arm === 'override') advanceUpstream(history, 2);
            if (arm === 'offline') await rm(history.remote, {force: true, recursive: true});
            try {
                const info = stageOrganism({
                    electronVersion : '43.8.1', env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product,
                    engineRevisionOf: () => ENGINE_A, allowStaleBrain: arm === 'override', stageDir,
                    runFn(command, args, options) {
                        if (command === 'npm') {
                            const manifest = JSON.parse(readFileSync(path.join(options.cwd, 'package.json'), 'utf8'));
                            mkdirSync(path.join(stageDir, 'node_modules'));
                            writeFileSync(path.join(stageDir, 'node_modules', '.package-lock.json'), lockOf({brain: history.revision, engine: ENGINE_A}));
                            for (const name of Object.keys(manifest.dependencies)) {
                                mkdirSync(path.join(stageDir, 'node_modules', name), {recursive: true});
                                writeFileSync(path.join(stageDir, 'node_modules', name, 'package.json'), '{}')
                            }
                        }
                    }
                });
                expect(info.owners.brain.revision).toBe(history.revision);
                expect(info.owners.brain.committedAt).toBe(execFileSync('git', ['show', '-s', '--format=%cI', history.revision], {cwd: brain, encoding: 'utf8'}).trim());
                expect(info.owners.engine.committedAt).toBeNull();
                expect(info.owners.brain.freshness).toMatchObject(arm === 'offline'
                    ? {revision: history.revision, state: 'unverified', reason: 'fetch-failed'}
                    : {revision: history.revision, state: 'verified', behindBy: arm === 'override' ? 2 : 0, override: arm === 'override'});
                expect(JSON.parse(readFileSync(path.join(stageDir, 'organism-build-info.json'), 'utf8'))).toEqual(info);
                expect(JSON.parse(readFileSync(path.join(stageDir, 'package.json'), 'utf8')).scripts).toEqual({
                    'ai:server-neural-link': 'node ./ai/mcp/server/neural-link/run-bridge.mjs'
                });
                expect(JSON.stringify(info)).not.toContain(root)
            } finally {
                await rm(root, {force: true, recursive: true})
            }
        })
    }

    test('a Brain HEAD change after assessment refuses before mutation, before copy, and before receipt publication', async () => {
        const {brain, product, root} = await scaffoldCut(), stageDir = path.join(root, 'stage');
        try {
            for (const boundary of ['assessment', 'theme', 'rebuild', 'config']) {
                let observed = BRAIN_R;
                mkdirSync(stageDir, {recursive: true});
                writeFileSync(path.join(stageDir, 'sentinel'), 'previous stage');
                expect(() => stageOrganism({
                    electronVersion : '43.8.1', env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product,
                    engineRevisionOf: () => ENGINE_A, revisionOf: () => observed, stageDir,
                    freshnessOf({revision}) {
                        if (boundary === 'assessment') observed = ENGINE_B;
                        return {revision, state: 'unverified', reason: 'fetch-failed'}
                    },
                    runFn(command, args) {
                        if (boundary === 'theme' && command === 'node') observed = ENGINE_B;
                        if (command === 'npm') {
                            const manifest = JSON.parse(readFileSync(path.join(stageDir, 'package.json'), 'utf8'));
                            mkdirSync(path.join(stageDir, 'node_modules'));
                            writeFileSync(path.join(stageDir, 'node_modules', '.package-lock.json'), lockOf({brain: BRAIN_R, engine: ENGINE_A}));
                            for (const name of Object.keys(manifest.dependencies)) {
                                mkdirSync(path.join(stageDir, 'node_modules', name), {recursive: true});
                                writeFileSync(path.join(stageDir, 'node_modules', name, 'package.json'), '{}')
                            }
                        }
                        if (boundary === 'rebuild' && command === 'npx' || boundary === 'config' && args[0] === 'ai/scripts/setup/initServerConfigs.mjs') observed = ENGINE_B
                    }
                })).toThrow(/Brain source revision changed/);
                expect(existsSync(path.join(stageDir, 'organism-build-info.json'))).toBe(false);
                if (boundary === 'assessment') expect(existsSync(path.join(stageDir, 'sentinel'))).toBe(true)
            }
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('the cut-path control: themes built from Engine A, a stage that resolved Engine B fails, and no receipt is written; the same stage at A passes', async () => {
        const {brain, product, root} = await scaffoldCut(), stageDir = path.join(root, 'stage');

        try {
            for (const [stagedEngine, verdict] of [[ENGINE_B, /the stage installed a different cut.*neo\.mjs c{40}, expected a{40}/], [ENGINE_A, /stop after the verified install/]]) {
                let manifest = null;

                expect(() => stageOrganism({
                    electronVersion : '43.1.0',
                    engineRevisionOf: () => ENGINE_A,
                    env             : {NEO_AGENTOS_RUNTIME_ROOT: brain},
                    productRoot     : product,
                    revisionOf      : () => BRAIN_R,
                    freshnessOf     : offlineSourceAssessment,
                    runFn           : (command, args, options) => {
                        if (command === 'npm') {
                            manifest = JSON.parse(readFileSync(path.join(options.cwd, 'package.json'), 'utf8'));
                            mkdirSync(path.join(options.cwd, 'node_modules'), {recursive: true});
                            writeFileSync(path.join(options.cwd, 'node_modules', '.package-lock.json'), lockOf({brain: BRAIN_R, engine: stagedEngine}), 'utf8')
                        }
                        if (command === 'npx') {
                            throw new Error('stop after the verified install')
                        }
                    },
                    stageDir
                })).toThrow(verdict);

                // the stage was asked for exactly the cut, never for `dev`
                expect(manifest.dependencies['neo.mjs']).toBe(`github:neomjs/neo#${ENGINE_A}`);
                expect(manifest.overrides['neo.mjs']).toBe(`github:neomjs/neo#${ENGINE_A}`);
                expect(manifest.dependencies['neo-agent-brain']).toBe(`github:neomjs/neo-agent-brain#${BRAIN_R}`);
                expect(existsSync(path.join(stageDir, 'organism-build-info.json')), 'no receipt for a failed or unfinished cut').toBe(false)
            }
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('resolveCutRevisions, pinSpec and assertStagedRevisions: one commit of each, a spec pinned to it, a stage held to it', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-cut-'));

        try {
            expect(resolveCutRevisions({engineRevisionOf: () => ENGINE_A, revisionOf: () => BRAIN_R, roots: {brainRoot: 'b', productRoot: 'p'}}))
                .toEqual({brain: BRAIN_R, engine: ENGINE_A});
            expect(pinSpec('github:neomjs/neo#dev', ENGINE_A)).toBe(`github:neomjs/neo#${ENGINE_A}`);
            expect(pinSpec('github:neomjs/neo', ENGINE_A)).toBe(`github:neomjs/neo#${ENGINE_A}`);

            expect(() => assertStagedRevisions({cut: {brain: BRAIN_R, engine: ENGINE_A}, stageDir: root}), 'no install recorded')
                .toThrow(/neo\.mjs unreadable, expected a{40}; neo-agent-brain unreadable, expected b{40}/);

            mkdirSync(path.join(root, 'node_modules'), {recursive: true});
            writeFileSync(path.join(root, 'node_modules', '.package-lock.json'), lockOf({brain: ENGINE_B, engine: ENGINE_A}), 'utf8');
            expect(() => assertStagedRevisions({cut: {brain: BRAIN_R, engine: ENGINE_A}, stageDir: root}), 'a contract package from another commit')
                .toThrow(/neo-agent-brain c{40}, expected b{40}/);

            writeFileSync(path.join(root, 'node_modules', '.package-lock.json'), lockOf({brain: BRAIN_R, engine: ENGINE_A}), 'utf8');
            expect(() => assertStagedRevisions({cut: {brain: BRAIN_R, engine: ENGINE_A}, stageDir: root})).not.toThrow()
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('stageOrganism fails before mutation on a missing Brain authority: the stage dir keeps its contents, nothing is built or installed', async () => {
        const
            {product, root} = await scaffoldRoots(),
            stageDir        = path.join(root, 'stage');

        mkdirSync(stageDir, {recursive: true});
        writeFileSync(path.join(stageDir, 'sentinel'), 'still here', 'utf8');

        try {
            expect(() => stageOrganism({electronVersion: '38.0.0', env: {}, productRoot: product, stageDir, freshnessOf: offlineSourceAssessment})).toThrow(/NEO_AGENTOS_RUNTIME_ROOT/);
            expect(existsSync(path.join(stageDir, 'sentinel'))).toBe(true)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('stageOwners keeps provenance across the shared src tree: each owner is scanned from the files IT copied, and a merged scan is the red control', async () => {
        const
            {brain, product, root} = await scaffoldRoots(),
            stageDir               = path.join(root, 'stage'),
            productPackageJson     = {dependencies: {'product-only-pkg': '1.0.0'}, name: 'product', version: '1.0.0'},
            brainPackageJson       = {dependencies: {'brain-only-pkg': '2.0.0'}, name: 'neo-agent-brain', version: '0.0.0'};

        // the product's allowlist set (trees + exact files) and the Brain's two trees; both owners
        // carry a `src/` — the product's loader beside the Brain's evolution module — and each
        // imports a package only ITS owner declares
        mkdirSync(path.join(product, 'src'), {recursive: true});
        mkdirSync(path.join(product, 'dist', 'development', 'css'), {recursive: true});
        mkdirSync(path.join(product, 'dist', 'development', 'resources', 'fonts', 'source-sans-3'), {recursive: true});
        mkdirSync(path.join(product, 'resources', 'images', 'logo'), {recursive: true});
        writeFileSync(path.join(product, 'dist', 'development', 'resources', 'fonts', 'source-sans-3', 'source-sans-3-latin.woff2'), 'woff2', 'utf8');
        writeFileSync(path.join(product, 'resources', 'theme-map.json'), '{}', 'utf8');
        writeFileSync(path.join(product, 'resources', 'images', 'logo', 'neo_logo_primary.svg'), '<svg/>', 'utf8');
        writeFileSync(path.join(product, 'src', 'MicroLoader.mjs'), "import loader from 'product-only-pkg';\nexport default loader", 'utf8');
        mkdirSync(path.join(brain, 'src', 'evolution'), {recursive: true});
        writeFileSync(path.join(brain, 'ai', 'x.mjs'), 'export default {}', 'utf8');
        writeFileSync(path.join(brain, 'src', 'evolution', 'rem.mjs'), "import sqlite from 'brain-only-pkg';\nimport x from '../../ai/x.mjs';\nexport default {sqlite, x}", 'utf8');

        try {
            const
                roots             = resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product}),
                {copied, scanned} = stageOwners({roots, stageDir});

            expect(copied.brain.sort()).toEqual([
                'ai/runtimeGeneration.mjs',
                'ai/x.mjs',
                ...BRAIN_REQUIRED_SETUP_FILES,
                'src/evolution/rem.mjs'
            ].sort());
            expect(copied.product.sort()).toEqual([
                'dist/development/resources/fonts/source-sans-3/source-sans-3-latin.woff2',
                'resources/images/logo/neo_logo_primary.svg',
                'resources/theme-map.json',
                'src/MicroLoader.mjs'
            ]);
            expect(scanned).toEqual({brain: ['brain-only-pkg'], product: ['product-only-pkg']});
            expect(buildOrganismManifest({brainPackageJson, productPackageJson, scanned, supplemental: NO_SUPPLEMENTAL}).dependencies)
                .toEqual({'brain-only-pkg': '2.0.0', 'product-only-pkg': '1.0.0'});

            // the red control: a scan of the MERGED stage/src credits both imports to both owners,
            // and the manifest then reports a Brain-only import as missing for the product
            const merged = collectBarePackages({files: ['src/MicroLoader.mjs', 'src/evolution/rem.mjs'], rootDir: stageDir});

            expect(merged).toEqual(['brain-only-pkg', 'product-only-pkg']);
            expect(() => buildOrganismManifest({brainPackageJson, productPackageJson, scanned: {brain: merged, product: merged}, supplemental: NO_SUPPLEMENTAL}))
                .toThrow(/no declared version.*brain-only-pkg \(product\)/);

            // two owners may share the directory, never a file
            writeFileSync(path.join(brain, 'src', 'MicroLoader.mjs'), 'export default {}', 'utf8');
            await rm(stageDir, {force: true, recursive: true});
            expect(() => stageOwners({roots, stageDir})).toThrow(/two owners stage the same path/)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('assertImportClosure fails loud on a missing pinned package and on a staged module importing outside the stage', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-closure-'));

        try {
            mkdirSync(path.join(root, 'node_modules', 'chromadb'), {recursive: true});
            writeFileSync(path.join(root, 'node_modules', 'chromadb', 'package.json'), '{}', 'utf8');
            mkdirSync(path.join(root, 'ai', 'daemons'), {recursive: true});
            writeFileSync(path.join(root, 'ai', 'config.mjs'), 'export default {}', 'utf8');
            // a sibling-tree import that resolves (../config.mjs) beside one that does not: the
            // real stage carried exactly this shape — `ai/` importing a `src/` nobody copied
            writeFileSync(path.join(root, 'ai', 'daemons', 'daemon.mjs'), "import config from '../config.mjs';\nimport rem from '../../src/evolution/createRemDigestion.mjs';\nexport default {config, rem}", 'utf8');

            const manifest = {dependencies: {chromadb: '3.5.0'}};

            expect(() => assertImportClosure({manifest, stageDir: root})).not.toThrow();
            expect(() => assertImportClosure({manifest: {dependencies: {'better-sqlite3': '12.0.0', chromadb: '3.5.0'}}, stageDir: root}))
                .toThrow(/lacks pinned package.*better-sqlite3/);
            expect(() => assertImportClosure({manifest, stageDir: root, trees: ['ai']}))
                .toThrow(/import outside the stage: ai\/daemons\/daemon\.mjs → \.\.\/\.\.\/src\/evolution\/createRemDigestion\.mjs/);

            // once the sibling tree is staged the same module closes — and a tree named by both
            // owners (`src`) is walked once, so a finding is reported once
            mkdirSync(path.join(root, 'src', 'evolution'), {recursive: true});
            writeFileSync(path.join(root, 'src', 'evolution', 'createRemDigestion.mjs'), 'export default {}', 'utf8');
            expect(() => assertImportClosure({manifest, stageDir: root, trees: ['ai', 'src', 'src']})).not.toThrow();

            // an overlay slot the copy filter left empty (template present, config absent) is the
            // closure's next finding — the derived materialization fills it, once, template-verbatim,
            // and leaves a slot the setup script already filled alone
            writeFileSync(path.join(root, 'src', 'evolution', 'config.template.mjs'), "export default {slot: 'template'}", 'utf8');
            writeFileSync(path.join(root, 'src', 'evolution', 'RemDigestion.mjs'), "import config from './config.mjs';\nexport default config", 'utf8');
            writeFileSync(path.join(root, 'ai', 'config.template.mjs'), "export default {slot: 'template'}", 'utf8');
            expect(() => assertImportClosure({manifest, stageDir: root, trees: ['ai', 'src']}))
                .toThrow(/src\/evolution\/RemDigestion\.mjs → \.\/config\.mjs/);

            expect(materializeOverlaySlots({stageDir: root, trees: ['ai', 'src', 'src']})).toEqual(['src/evolution/config.mjs']);
            expect(readFileSync(path.join(root, 'src', 'evolution', 'config.mjs'), 'utf8')).toBe("export default {slot: 'template'}");
            expect(readFileSync(path.join(root, 'ai', 'config.mjs'), 'utf8')).toBe('export default {}');
            expect(materializeOverlaySlots({stageDir: root, trees: ['ai', 'src']})).toEqual([]);
            expect(() => assertImportClosure({manifest, stageDir: root, trees: ['ai', 'src']})).not.toThrow()
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('the Genesis probe is checkout-only without excluding runtime diagnostics wholesale', () => {
        // an importer of an excluded tree goes with it — a staged module must never import a
        // module the stage does not carry
        expect(TREE_EXCLUDES).toContain('ai/daemons/temporal-summary');
        expect(TREE_EXCLUDES).toContain('ai/scripts/maintenance/aggregate-temporal-summary.mjs');
        expect(TREE_EXCLUDES).toContain('ai/scripts/diagnostics/genesisProbe.mjs');
        expect(TREE_EXCLUDES).not.toContain('ai/scripts/diagnostics');
        expect(TREE_EXCLUDES).not.toContain('ai/scripts/diagnostics/mcpHealthcheck.mjs')
    });

    test('extractBarePackages keeps package names only — no relative, builtin, alias, or subpath noise', () => {
        const source = [
            "import 'dotenv/config';",
            "import fs from 'node:fs';",
            "import path from 'path';",
            "import Neo from '../../src/Neo.mjs';",
            "import {x} from '#internal/alias';",
            "import Database from 'better-sqlite3';",
            "import {ChromaClient} from 'chromadb';",
            "export {y} from '@scope/pkg/deep/path.mjs';",
            "const lazy = await import('fs-extra');"
        ].join('\n');

        expect(extractBarePackages(source)).toEqual(['@scope/pkg', 'better-sqlite3', 'chromadb', 'dotenv', 'fs-extra'])
    });

    test('extractLiteralImportSpecifiers follows syntax without matching strings, templates, comments, or expressions', () => {
        const source = [
            "import StaticDefault from './static-default.mjs';",
            "import './side-effect.mjs';",
            "export {named} from './re-export.mjs';",
            "export * from './re-export-all.mjs';",
            "const lazy = import('./dynamic.mjs');",
            "const prose = \"import './ordinary-string.mjs'\";",
            "const sentence = \"value from './ordinary-from.mjs'\";",
            "const template = `export * from './template.mjs'`;",
            "const runtime = import(runtimeSpecifier);",
            "// import './line-comment.mjs';",
            "/* import('./block-comment.mjs'); */"
        ].join('\n');

        expect(extractLiteralImportSpecifiers(source)).toEqual([
            './dynamic.mjs',
            './re-export-all.mjs',
            './re-export.mjs',
            './side-effect.mjs',
            './static-default.mjs'
        ])
    });

    test('extractLocalMjsImports covers every literal local module shape without parsing comments or expressions', () => {
        const source = [
            "import StaticDefault from './static-default.mjs';",
            "export {named} from './re-export.mjs';",
            "import './side-effect.mjs';",
            "const lazy = import('./dynamic.mjs');",
            "const variable = import(runtimeSpecifier);",
            "import '../outside-root.mjs';",
            "// import './line-comment.mjs';",
            "/* import './block-comment.mjs'; */",
            "import 'bare-package';"
        ].join('\n');

        expect(extractLocalMjsImports(source)).toEqual([
            'dynamic.mjs',
            're-export.mjs',
            'side-effect.mjs',
            'static-default.mjs'
        ])
    });

    test('collectBarePackages scans an explicit file set — mjs, cjs, and js through the shared syntax scanner, other files skipped', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-import-scan-'));

        try {
            writeFileSync(path.join(root, 'module.mjs'), [
                "import MjsPackage from 'mjs-package';",
                "const prose = \"import 'mjs-ghost'\";"
            ].join('\n'), 'utf8');
            writeFileSync(path.join(root, 'common.cjs'), [
                "void import('cjs-package/subpath');",
                "// import('cjs-ghost');"
            ].join('\n'), 'utf8');
            writeFileSync(path.join(root, 'plain.js'), [
                "export {value} from '@scope/js-package/deep/path.mjs';",
                "const runtime = import(runtimeSpecifier);"
            ].join('\n'), 'utf8');
            writeFileSync(path.join(root, 'notes.md'), "import ghost from 'md-ghost';", 'utf8');
            writeFileSync(path.join(root, 'unlisted.mjs'), "import ghost from 'unlisted-ghost';", 'utf8');

            // only the files named are read — a file on disk but outside the owner's set (the other
            // owner's file in a shared directory) contributes nothing
            expect(collectBarePackages({files: ['module.mjs', 'common.cjs', 'plain.js', 'notes.md'], rootDir: root})).toEqual([
                '@scope/js-package',
                'cjs-package',
                'mjs-package'
            ])
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    const NO_SUPPLEMENTAL = {brain: [], product: []};

    test('the URL-imported Fleet contract stages the product pin even without a bare import, and a missing product declaration refuses', () => {
        const
            pin                = 'github:neomjs/neo-agent-brain#' + 'a'.repeat(40),
            brainPackageJson   = {dependencies: {'neo-agent-brain': 'wrong-owner'}},
            productPackageJson = {dependencies: {'@fortawesome/fontawesome-free': '7.0.0', 'neo-agent-brain': pin}},
            scanned            = {brain: [], product: []};

        expect(extractBarePackages("import '../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';")).toEqual([]);
        expect(buildOrganismManifest({brainPackageJson, productPackageJson, scanned}).dependencies['neo-agent-brain']).toBe(pin);

        delete productPackageJson.dependencies['neo-agent-brain'];

        expect(() => buildOrganismManifest({brainPackageJson, productPackageJson, scanned}))
            .toThrow(/no declared version.*neo-agent-brain \(product\)/)
    });

    test('buildOrganismManifest pins each tree\'s imports by the owner that stages it, and fails loud on an import that owner never declared', () => {
        const
            productPackageJson = {dependencies: {'neo.mjs': 'github:neomjs/neo#abc'}, devDependencies: {webpack: '^5.0.0'}, version: '11.11.0'},
            brainPackageJson   = {dependencies: {'better-sqlite3': '^12.0.0', chromadb: '^3.5.0'}};

        const manifest = buildOrganismManifest({
            brainPackageJson,
            productPackageJson,
            scanned     : {brain: ['better-sqlite3', 'chromadb'], product: ['neo.mjs', 'webpack']},
            supplemental: NO_SUPPLEMENTAL
        });

        expect(manifest.dependencies).toEqual({'better-sqlite3': '^12.0.0', chromadb: '^3.5.0', 'neo.mjs': 'github:neomjs/neo#abc', webpack: '^5.0.0'});
        expect(manifest.private).toBe(true);
        expect(manifest.type).toBe('module');
        expect(manifest.version).toBe('11.11.0');

        // provenance is strict: a Brain import the Brain never declared is missing even where the
        // product happens to declare the same name — the checkout would have failed the same way
        expect(() => buildOrganismManifest({
            brainPackageJson,
            productPackageJson,
            scanned     : {brain: ['webpack'], product: []},
            supplemental: NO_SUPPLEMENTAL
        })).toThrow(/no declared version.*webpack \(brain\)/);

        expect(() => buildOrganismManifest({
            brainPackageJson,
            productPackageJson,
            scanned     : {brain: [], product: ['ghost-package']},
            supplemental: NO_SUPPLEMENTAL
        })).toThrow(/no declared version.*ghost-package \(product\)/)
    });

    test('buildOrganismManifest keeps owner authority at a collision: agreement passes, disagreement fails loud, the Engine is the product\'s by name', () => {
        // The live pair disagrees on chalk (product ^6.0.0, Brain ^5.6.2) and on neo.mjs. A Brain
        // import of chalk stays the Brain's pin; a name BOTH trees import must agree; neo.mjs is
        // the named exception — the Engine is the product's dependency wherever it is imported.
        const
            productPackageJson = {dependencies: {'neo.mjs': 'github:neomjs/neo#product-pin', chalk: '^6.0.0'}, devDependencies: {webpack: '^5.0.0', acorn: '^8.17.0'}, version: '13.1.0'},
            brainPackageJson   = {dependencies: {'better-sqlite3': '12.11.1', 'neo.mjs': 'github:neomjs/neo#brain-pin', chalk: '^5.6.2'}, devDependencies: {chromadb: '3.5.0', acorn: '^8.17.0'}};

        expect(buildOrganismManifest({
            brainPackageJson,
            productPackageJson,
            scanned     : {brain: ['acorn', 'better-sqlite3', 'chalk', 'chromadb', 'neo.mjs'], product: ['acorn', 'neo.mjs', 'webpack']},
            supplemental: NO_SUPPLEMENTAL
        }).dependencies).toEqual({
            acorn           : '^8.17.0',                      // both import it, both agree
            'better-sqlite3': '12.11.1',
            chalk           : '^5.6.2',                       // only the Brain imports it → the Brain's pin, not the product's ^6
            chromadb        : '3.5.0',
            'neo.mjs'       : 'github:neomjs/neo#product-pin', // the named exception
            webpack         : '^5.0.0'
        });

        // the red control: chalk imported by BOTH trees with different declarations is a hard error,
        // never a silent winner
        expect(() => buildOrganismManifest({
            brainPackageJson,
            productPackageJson,
            scanned     : {brain: ['chalk'], product: ['chalk']},
            supplemental: NO_SUPPLEMENTAL
        })).toThrow(/owners disagree on chalk: brain \^5\.6\.2 vs product \^6\.0\.0/);

        // supplemental names belong to an owner too; what an owner declares and nothing imports stays out
        expect(buildOrganismManifest({
            brainPackageJson  : {...brainPackageJson, dependencies: {...brainPackageJson.dependencies, '@chroma-core/default-embed': '1.0.0'}},
            productPackageJson: {...productPackageJson, dependencies: {...productPackageJson.dependencies, 'neo-agent-brain': 'github:neomjs/neo-agent-brain#contract'}, devDependencies: {...productPackageJson.devDependencies, '@fortawesome/fontawesome-free': '7.0.0'}},
            scanned           : {brain: [], product: []}
        }).dependencies).toEqual({'@fortawesome/fontawesome-free': '7.0.0', 'neo-agent-brain': 'github:neomjs/neo-agent-brain#contract'});

        // No Brain authority, no manifest — never a silently broken artifact (the pre-split
        // package.brain.json was optional; the Brain root's package.json is not).
        expect(() => buildOrganismManifest({
            productPackageJson,
            scanned     : {brain: ['better-sqlite3'], product: []},
            supplemental: NO_SUPPLEMENTAL
        })).toThrow(/Brain package\.json/)
    });

    test('buildOrganismManifest repeats the owners\' npm overrides: the stage installs without a lock, so a forced resolution reaches the artifact only through the staged manifest', () => {
        const
            sharpOverride      = {'@huggingface/transformers': {sharp: '^0.35.4'}},
            productPackageJson = {dependencies: {'neo.mjs': 'github:neomjs/neo#pin'}, overrides: {...sharpOverride, 'lodash-es': '^4.18.0'}},
            brainPackageJson   = {dependencies: {chromadb: '3.5.0'}, overrides: {...sharpOverride, 'gray-matter': {'js-yaml': '^3.15.2'}}},
            scanned            = {brain: ['chromadb'], product: ['neo.mjs']};

        // both owners' entries ride along; a key both declare with one value is one entry — and the
        // engine is forced onto the product's pin, so the Brain's own `neo.mjs` pin cannot nest a
        // second engine (whose older postinstall materializer would write into the stage root)
        expect(buildOrganismManifest({brainPackageJson, productPackageJson, scanned, supplemental: NO_SUPPLEMENTAL}).overrides).toEqual({
            '@huggingface/transformers': {sharp: '^0.35.4'},
            'gray-matter'              : {'js-yaml': '^3.15.2'},
            'lodash-es'                : '^4.18.0',
            'neo.mjs'                  : 'github:neomjs/neo#pin'
        });

        // the red control: one key, two values — never a silent winner
        expect(() => buildOrganismManifest({
            brainPackageJson: {...brainPackageJson, overrides: {'@huggingface/transformers': {sharp: '^0.36.0'}}},
            productPackageJson,
            scanned,
            supplemental    : NO_SUPPLEMENTAL
        })).toThrow(/owners disagree on the override @huggingface\/transformers/);

        // an owner that overrides the engine to anything but the product's pin is the same red
        expect(() => buildOrganismManifest({
            brainPackageJson: {...brainPackageJson, overrides: {'neo.mjs': 'https://github.com/neomjs/neo/archive/older.tar.gz'}},
            productPackageJson,
            scanned,
            supplemental    : NO_SUPPLEMENTAL
        })).toThrow(/Engine is the product's pin github:neomjs\/neo#pin/);

        // owners that force nothing still stage the one forced resolution: the engine
        expect(buildOrganismManifest({
            brainPackageJson  : {dependencies: brainPackageJson.dependencies},
            productPackageJson: {dependencies: productPackageJson.dependencies},
            scanned,
            supplemental      : NO_SUPPLEMENTAL
        }).overrides).toEqual({'neo.mjs': 'github:neomjs/neo#pin'})
    });

    test('buildOrganismManifest propagates scripts["ai:server-neural-link"] and assertBridgeScript guards staged presence', async () => {
        const
            bridgeScript = 'node ./ai/mcp/server/neural-link/run-bridge.mjs',
            manifest     = buildOrganismManifest({
                brainPackageJson  : {dependencies: {}, scripts: {'ai:server-neural-link': bridgeScript, ignored: 'echo no'}},
                productPackageJson: {dependencies: {'neo.mjs': 'github:neomjs/neo#pin'}, version: '0.1.0'},
                scanned           : {brain: [], product: ['neo.mjs']},
                supplemental      : NO_SUPPLEMENTAL
            });

        expect(manifest.scripts).toEqual({'ai:server-neural-link': bridgeScript});

        const stageDir = await mkdtemp(path.join(tmpdir(), 'neo-pack-bridge-script-'));

        try {
            mkdirSync(path.join(stageDir, 'ai', 'mcp', 'server', 'neural-link'), {recursive: true});
            writeFileSync(path.join(stageDir, 'ai', 'mcp', 'server', 'neural-link', 'run-bridge.mjs'), 'export {};\n', 'utf8');

            expect(() => assertBridgeScript({manifest, stageDir})).not.toThrow();
            expect(() => assertBridgeScript({manifest: {scripts: {}}, stageDir})).toThrow(/ai:server-neural-link/);
            expect(() => assertBridgeScript({
                manifest: {scripts: {'ai:server-neural-link': 'node ./../escape.mjs'}},
                stageDir
            })).toThrow(/lacks Neural Link Bridge entrypoint/);
            expect(() => assertBridgeScript({
                manifest: {scripts: {'ai:server-neural-link': 'node ./ai/mcp/server/neural-link/missing.mjs'}},
                stageDir
            })).toThrow(/lacks Neural Link Bridge entrypoint/)
        } finally {
            await rm(stageDir, {recursive: true, force: true})
        }
    });

    test('describeOwners ships role, name, version, pin and revision — no build-host coordinate survives in the staged metadata', () => {
        const
            roots = {brainRoot: '/Users/someone/checkouts/neo-agent-brain', enginePackageRoot: '/Users/someone/checkouts/product/node_modules/neo.mjs', productRoot: '/Users/someone/checkouts/product'},
            info  = describeOwners({
                brainPackageJson  : {name: 'neo-agent-brain', version: '0.0.0'},
                enginePackageJson : {name: 'neo.mjs', version: '13.1.0'},
                productPackageJson: {dependencies: {'neo.mjs': 'github:neomjs/neo#dev'}, name: 'neo-agent-institution', version: '0.1.0'},
                revisionOf        : root => root === roots.brainRoot ? 'abc123' : root === roots.productRoot ? 'def456' : null,
                engineRevisionOf  : root => root === roots.productRoot ? '7aae7c3' : null,
                roots
            });

        expect(JSON.parse(JSON.stringify(info))).toEqual({
            brain  : {name: 'neo-agent-brain', revision: 'abc123', version: '0.0.0'},
            engine : {name: 'neo.mjs', pin: 'github:neomjs/neo#dev', revision: '7aae7c3', version: '13.1.0'},
            product: {name: 'neo-agent-institution', revision: 'def456', version: '0.1.0'}
        });
        expect(JSON.stringify(info)).not.toContain('/Users/');
        expect(JSON.stringify(info)).not.toContain('checkouts')
    });

    test('describeOwners keeps an unreadable product revision null without borrowing the Brain revision', () => {
        const roots = {brainRoot: '/build/brain', productRoot: '/build/product'};
        const info  = describeOwners({
            brainPackageJson  : {},
            enginePackageJson : {},
            productPackageJson: {},
            revisionOf        : root => root === roots.brainRoot ? 'abc123' : null,
            roots
        });

        expect(JSON.parse(JSON.stringify(info))).toMatchObject({
            brain  : {revision: 'abc123'},
            product: {revision: null}
        })
    });

    test('describeOwners reports unknown revisions for a source directory without Git metadata', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-revision-'));

        try {
            expect(describeOwners({
                brainPackageJson  : {},
                enginePackageJson : {},
                productPackageJson: {},
                roots             : {brainRoot: root, productRoot: root}
            })).toMatchObject({brain: {revision: null}, engine: {revision: null}, product: {revision: null}})
        } finally {
            await rm(root, {recursive: true, force: true})
        }
    });

    test('describeOwners reads the Engine revision npm installed, so a pin naming a branch still ships its commit', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-engine-'));

        try {
            mkdirSync(path.join(root, 'node_modules'), {recursive: true});
            writeFileSync(path.join(root, 'node_modules', '.package-lock.json'), JSON.stringify({packages: {
                'node_modules/neo.mjs': {resolved: 'git+ssh://git@github.com/neomjs/neo.git#7aae7c3166b7fc35ace2550763681791bb84e7f4'}
            }}));

            expect(describeOwners({
                brainPackageJson  : {},
                enginePackageJson : {name: 'neo.mjs'},
                productPackageJson: {dependencies: {'neo.mjs': 'github:neomjs/neo#dev'}},
                revisionOf        : () => null,
                roots             : {brainRoot: root, productRoot: root}
            }).engine).toEqual({name: 'neo.mjs', pin: 'github:neomjs/neo#dev', revision: '7aae7c3166b7fc35ace2550763681791bb84e7f4', version: null})
        } finally {
            await rm(root, {recursive: true, force: true})
        }
    });

    test('the node shim fails loud without the runtime binary and execs it in node mode', () => {
        const shim = buildNodeShim();

        expect(shim.startsWith('#!/bin/sh')).toBe(true);
        expect(shim).toContain('NEO_HARNESS_ELECTRON_BIN:?');
        expect(shim).toContain('ELECTRON_RUN_AS_NODE=1 exec "$NEO_HARNESS_ELECTRON_BIN"')
    });

    test('buildPackagedBrainEnv is THE product profile: userData-rooted paths, the backups beside the plane + the exact artifact lane closure', () => {
        const
            userData   = '/Users/someone/Library/Application Support/neo-harness',
            dataRoot   = path.join(userData, 'brain'),
            backupRoot = path.join(userData, 'backups'),
            env        = buildPackagedBrainEnv({backupRoot, dataRoot});

        expect(env.NEO_FLEET_DATA_DIR).toBe(path.join(dataRoot, 'fleet'));
        expect(env.NEO_PLANE_DATA_ROOT, 'the plane itself is the data root').toBe(dataRoot);
        // a backup exists to survive the plane, so it is placed beside the plane root
        expect(env.NEO_BACKUP_PATH).toBe(backupRoot);
        expect(() => buildPackagedBrainEnv({dataRoot}), 'no default can nest the backups again').toThrow(/backupRoot/);

        // The ONE non-path, non-gate key: the declared authority role. It is named
        // here rather than pattern-exempted — the loop's guarantee is "every mutable PATH is
        // userData-rooted", and an exemption that admits a whole shape would let the next
        // unrooted path in silently.
        const NON_PATH_KEYS = ['NEO_AI_DEPLOYMENT_MODE', 'NEO_AI_ORCHESTRATOR_AUTHORITY_PROFILE', 'NEO_FLEET_SHUTDOWN_BUDGET_MS'];

        for (const [name, value] of Object.entries(env)) {
            if (!name.endsWith('_ENABLED') && !NON_PATH_KEYS.includes(name)) {
                expect(value.startsWith(userData + path.sep), `${name} must be userData-rooted`).toBe(true);
                name === 'NEO_BACKUP_PATH' || expect(value === dataRoot || value.startsWith(dataRoot + path.sep), `${name} must be beneath the plane root`).toBe(true)
            }
        }

        // The artifact declares its authority: `authorityProfile` carries no leaf default, so an
        // undeclared role is a REFUSED launch — the packaged product boot would not start at all.
        // `container-plane` names what the ON-by-omission set below already is; it is the authority
        // class, not a claim about running in a container.
        expect(env.NEO_AI_ORCHESTRATOR_AUTHORITY_PROFILE).toBe('container-plane');
        // the cloud default would turn Chroma and the embed and message daemons off
        expect(env.NEO_AI_DEPLOYMENT_MODE).toBe('local');
        expect(env.NEO_FLEET_SHUTDOWN_BUDGET_MS).toBe('8000');

        // The lane closure is an EXACT contract: each OFF names a resource the artifact does not
        // carry (webpack, git-checkout semantics, external model servers, cwd-relative writers).
        // A new gate here means the artifact's product behavior changed — update deliberately.
        expect(Object.keys(env).filter(name => name.endsWith('_ENABLED')).sort()).toEqual([
            'NEO_DEPLOYMENT_STATE_BRIDGE_ENABLED',
            'NEO_ORCHESTRATOR_CORPUS_PROJECTION_ENABLED',
            'NEO_ORCHESTRATOR_DEV_SERVER_ENABLED',
            'NEO_ORCHESTRATOR_GOLDEN_PATH_REPO_ENRICHMENT_ENABLED',
            'NEO_ORCHESTRATOR_KB_SYNC_ENABLED',
            'NEO_ORCHESTRATOR_LMS_ENABLED',
            'NEO_ORCHESTRATOR_MLX_ENABLED',
            'NEO_ORCHESTRATOR_NL_BRIDGE_ENABLED',
            'NEO_ORCHESTRATOR_OLLAMA_ENABLED',
            'NEO_ORCHESTRATOR_PRIMARY_DEV_SYNC_ENABLED'
        ]);

        // Product semantics, never test semantics: the embed/message organism lanes stay ON (no
        // gate present), and UNIT_TEST_MODE must never appear in a product profile.
        expect(env.NEO_ORCHESTRATOR_EMBED_DAEMON_ENABLED).toBeUndefined();
        expect(env.NEO_ORCHESTRATOR_MESSAGE_DAEMON_ENABLED).toBeUndefined();
        expect(env.UNIT_TEST_MODE).toBeUndefined();
        expect(env.NEO_CHROMA_DATA_DIR).toBeDefined();
        expect(env.NEO_AI_DB_PATH).toBeDefined()
    });

    test('resolveBrainMode: packaged double-click boots the Brain by default; checkout stays opt-in', () => {
        expect(resolveBrainMode({env: {}, packaged: true})).toBe(true);
        expect(resolveBrainMode({env: {NEO_HARNESS_BRAIN: '0'}, packaged: true})).toBe(false);
        expect(resolveBrainMode({env: {}, packaged: false})).toBe(false);
        expect(resolveBrainMode({env: {NEO_HARNESS_BRAIN: '1'}, packaged: false})).toBe(true)
    });

    // The launcher-ordering half: a checkout with the Brain leg off must boot without a Brain root
    // and without loading a Brain contract; the root stays required while the leg is on, and a
    // relative value is an error in every shape.
    test('checkout runtime remains explicit, with a UI-only boot when no Brain root is supplied', async () => {
        await expect(resolveLauncherRuntime({brainMode: true, env: {NEO_AGENTOS_RUNTIME_ROOT: '/abs/brain'}, packaged: false}))
            .resolves.toEqual({runtimeRoot: '/abs/brain', executable: 'node', generation: null, launchArgs: [], verificationProof: null});
        await expect(resolveLauncherRuntime({brainMode: true, env: {}, packaged: false})).rejects.toThrow(/NEO_AGENTOS_RUNTIME_ROOT/);
        await expect(resolveLauncherRuntime({brainMode: false, env: {}, packaged: false}))
            .resolves.toEqual({runtimeRoot: null, executable: 'node', generation: null, launchArgs: [], verificationProof: null});
        await expect(resolveLauncherRuntime({brainMode: false, env: {NEO_AGENTOS_RUNTIME_ROOT: '/abs/brain', NEO_HARNESS_NODE_BIN: '/explicit/node'}, packaged: false}))
            .resolves.toEqual({runtimeRoot: '/abs/brain', executable: '/explicit/node', generation: null, launchArgs: [], verificationProof: null});
        await expect(resolveLauncherRuntime({brainMode: false, env: {NEO_AGENTOS_RUNTIME_ROOT: 'brain'}, packaged: false})).rejects.toThrow(/absolute/)
    });

    // The security stop-line: a checkout's gitignored config overlay (which CAN carry hand-edited
    // operator credentials) must never reach the stage. The rule is DERIVED — any config.mjs with
    // a config.template.mjs sibling — so new server overlays are covered without enumeration.
    test('instance overlays are excluded by template-sibling derivation and the stage assertion fails loud on a sentinel', async () => {
        const root = await mkdtemp(path.join(tmpdir(), 'neo-pack-overlay-'));

        try {
            mkdirSync(path.join(root, 'ai', 'mcp', 'server', 'github-workflow'), {recursive: true});
            mkdirSync(path.join(root, 'ai', 'mcp', 'client'), {recursive: true});
            writeFileSync(path.join(root, 'ai', 'mcp', 'server', 'github-workflow', 'config.template.mjs'), 'export default {}', 'utf8');
            writeFileSync(path.join(root, 'ai', 'mcp', 'server', 'github-workflow', 'config.mjs'), "export default {token: 'SENTINEL_MUST_NOT_SHIP'}", 'utf8');
            writeFileSync(path.join(root, 'ai', 'mcp', 'client', 'config.mjs'), 'export default {}', 'utf8');

            // Overlay (template sibling) → excluded; tracked standalone config.mjs → ships.
            expect(isInstanceOverlayPath(root, path.join('ai', 'mcp', 'server', 'github-workflow', 'config.mjs'))).toBe(true);
            expect(isInstanceOverlayPath(root, path.join('ai', 'mcp', 'client', 'config.mjs'))).toBe(false);

            // The belt: a stage that somehow still contains the overlay fails the build loudly.
            expect(() => assertNoInstanceOverlays(root)).toThrow(/refusing to ship.*github-workflow/)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('AC-1: deriveCopySpecs stages Brain deploy/cloud Compose inputs and deploy/host/com.neomjs.agent-os-wake.plist alongside ai and src', () => {
        const {brain} = deriveCopySpecs();

        expect(BRAIN_TREES).toEqual(['ai', 'src', 'deploy/cloud']);
        expect(brain.trees).toEqual(['ai', 'src', 'deploy/cloud']);
        expect(brain.files).toEqual(['deploy/host/com.neomjs.agent-os-wake.plist'])
    });

    test('AC-1: missing or empty required Brain deploy setup assets fail loud BEFORE stageOrganism mutates stageDir or runs builds', async () => {
        const
            {brain, product, root} = await scaffoldRoots(),
            stageDir               = path.join(root, 'stage'),
            requiredAssets         = [
                'deploy/cloud/docker-compose.yml',
                'deploy/cloud/docker-compose.local-agent-os.yml',
                'deploy/cloud/kb-config.yaml',
                'deploy/cloud/Caddyfile',
                'deploy/cloud/ingress-local/Caddyfile',
                'deploy/host/com.neomjs.agent-os-wake.plist'
            ],
            seedSetupAssets = () => {
                for (const rel of requiredAssets) {
                    const file = path.join(brain, rel);

                    mkdirSync(path.dirname(file), {recursive: true});
                    writeFileSync(file, `# fixture ${rel}\n`, 'utf8')
                }
            };

        mkdirSync(stageDir, {recursive: true});
        writeFileSync(path.join(stageDir, 'sentinel'), 'previous-complete-stage', 'utf8');

        try {
            // Missing every deploy setup asset fails before touching stageDir or invoking any child command.
            await rm(path.join(brain, 'deploy'), {force: true, recursive: true});
            const calls = [];

            expect(() => stageOrganism({
                electronVersion : '43.1.0',
                engineRevisionOf: () => ENGINE_A,
                env             : {NEO_AGENTOS_RUNTIME_ROOT: brain},
                freshnessOf     : offlineSourceAssessment,
                productRoot     : product,
                revisionOf      : () => BRAIN_R,
                runFn           : (...args) => calls.push(args),
                stageDir
            })).toThrow(/missing required setup asset\(s\).*deploy\/cloud\/docker-compose\.yml.*deploy\/host\/com\.neomjs\.agent-os-wake\.plist/);

            expect(calls).toEqual([]);
            expect(readFileSync(path.join(stageDir, 'sentinel'), 'utf8')).toBe('previous-complete-stage');
            expect(() => assertSetupAssets({label: 'staged organism', root: stageDir})).toThrow(/staged organism.*missing required setup asset/);

            // Each individual missing or 0-byte setup asset is reported loudly by resolvePackRoots.
            for (const missingAsset of requiredAssets) {
                seedSetupAssets();
                await rm(path.join(brain, missingAsset), {force: true});
                expect(() => resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product}), `missing ${missingAsset}`)
                    .toThrow(new RegExp(`missing required setup asset\\(s\\):.*${missingAsset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

                writeFileSync(path.join(brain, missingAsset), '', 'utf8');
                expect(() => resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product}), `empty ${missingAsset}`)
                    .toThrow(new RegExp(`missing required setup asset\\(s\\):.*${missingAsset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
            }

            seedSetupAssets();
            expect(resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product})).toEqual({
                brainRoot        : brain,
                enginePackageRoot: path.join(product, 'node_modules', 'neo.mjs'),
                productRoot      : product
            })
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    });

    test('AC-1: stageOwners copies required deploy/cloud and wake plist assets while excluding deploy/cloud/.env and unrelated host plists', async () => {
        const
            {brain, product, root} = await scaffoldRoots(),
            stageDir               = path.join(root, 'stage'),
            specs                  = deriveCopySpecs();

        specs.product.trees.forEach(tree => mkdirSync(path.join(product, tree), {recursive: true}));
        specs.product.files.forEach(file => {
            mkdirSync(path.dirname(path.join(product, file)), {recursive: true});
            writeFileSync(path.join(product, file), 'fixture', 'utf8')
        });

        for (const rel of [
            'deploy/cloud/docker-compose.yml',
            'deploy/cloud/docker-compose.local-agent-os.yml',
            'deploy/cloud/kb-config.yaml',
            'deploy/cloud/Caddyfile',
            'deploy/cloud/ingress-local/Caddyfile',
            'deploy/host/com.neomjs.agent-os-wake.plist'
        ]) {
            const target = path.join(brain, rel);

            mkdirSync(path.dirname(target), {recursive: true});
            writeFileSync(target, `fixture:${rel}\n`, 'utf8')
        }

        // Local checkout secrets and out-of-scope host plists must stay out of the stage.
        writeFileSync(path.join(brain, 'deploy', 'cloud', '.env'), 'SECRET=do-not-ship\n', 'utf8');
        writeFileSync(path.join(brain, 'deploy', 'host', 'com.neomjs.agent-os-host-edge.plist'), '<plist/>', 'utf8');

        try {
            const
                roots    = resolvePackRoots({env: {NEO_AGENTOS_RUNTIME_ROOT: brain}, productRoot: product}),
                {copied} = stageOwners({roots, stageDir});

            expect(copied.brain).toContain('deploy/cloud/docker-compose.yml');
            expect(copied.brain).toContain('deploy/cloud/docker-compose.local-agent-os.yml');
            expect(copied.brain).toContain('deploy/cloud/kb-config.yaml');
            expect(copied.brain).toContain('deploy/cloud/Caddyfile');
            expect(copied.brain).toContain('deploy/cloud/ingress-local/Caddyfile');
            expect(copied.brain).toContain('deploy/host/com.neomjs.agent-os-wake.plist');
            expect(existsSync(path.join(stageDir, 'deploy/cloud/.env'))).toBe(false);
            expect(existsSync(path.join(stageDir, 'deploy/host/com.neomjs.agent-os-host-edge.plist'))).toBe(false)
        } finally {
            await rm(root, {force: true, recursive: true})
        }
    })
});
