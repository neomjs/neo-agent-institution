import {createHash, randomUUID} from 'node:crypto';
import fs                       from 'node:fs/promises';
import os                       from 'node:os';
import path                     from 'node:path';
import {pathToFileURL}          from 'node:url';
import {
    VALID_VERIFICATION_STATUSES,
    VERIFY_MESSAGES,
    publicVerification,
    verifySetupCredential
} from './credentialVerify.mjs';

/**
 * @module harness/setupBroker
 * @summary The main-process handlers behind the preload's `setup*` calls — the setup card's Create
 * door (the shell spec's inline, dismissible first run). Every reply is the recipe's own JSON: main
 * evaluates the recipe live for the bound target through the Brain's recipe module, records a
 * consent through its host-effect module, opens Docker Desktop or its download page on explicit
 * request, and runs nothing the operator did not consent to. A credential enters main's own window
 * and leaves as the path of an owner-only file; no value crosses the IPC in either direction. Like
 * `createPlaneBroker`, every handler refuses an untrusted sender, and a boot without a Brain root
 * answers each channel with the named reason instead of a missing handler.
 */

/**
 * Canonical Docker Desktop download page opened when setup finds Docker is not installed.
 * @type {String}
 */
export const dockerDesktopDownloadUrl = 'https://www.docker.com/products/docker-desktop/';

/**
 * Where the cockpit opens once the setup has connected this app and that took a restart: its Add Agent pane.
 * @type {String}
 */
export const ADD_AGENT_ROUTE = '/fleet/add-agent';

/**
 * The preload key → IPC channel of every setup call.
 * @type {Object}
 */
export const SETUP_CHANNELS = Object.freeze({
    answer    : 'shell-setup-answer',
    connect   : 'shell-setup-connect',
    credential: 'shell-setup-credential',
    effect    : 'shell-setup-effect',
    evaluate  : 'shell-setup-evaluate',
    openDocker: 'shell-setup-open-docker',
    presets   : 'shell-setup-presets',
    probe     : 'shell-setup-probe'
});

/**
 * @summary Registers the setup channels. A step that ran and a fresh evaluation can leave the host with something
 * new, so `onHostRead` is told after those two. The card has its reply by then and never waits for what follows.
 * @param {Object}   options
 * @param {Function} options.getBroker       `async () => broker`, a {@link createSetupBroker} result.
 * @param {Function} options.handle          `(channel, handler) => {}`, the main process's IPC registration.
 * @param {Function} options.isTrustedSender `event => Boolean`.
 * @param {Function} options.onHostRead      Called without arguments. It handles its own failures.
 */
export function registerSetupChannels({getBroker, handle, isTrustedSender, onHostRead}) {
    for (const [name, channel] of Object.entries(SETUP_CHANNELS)) {
        handle(channel, async (event, request) => {
            if (!isTrustedSender(event)) {
                throw new Error(`${channel}: untrusted sender`)
            }

            const reply = await (await getBroker())[name](event, request);

            if (name === 'effect' || name === 'evaluate') {
                onHostRead()
            }

            return reply
        })
    }
}

/**
 * The Brain modules the broker reaches through the runtime root, relative to it.
 * @type {Object}
 */
export const SETUP_MODULE_PATHS = Object.freeze({
    cli          : 'ai/scripts/setup/firstRun.mjs',
    hostEffects  : 'ai/services/fleet/hostEffects.mjs',
    orchestration: 'ai/services/fleet/setupOrchestration.mjs',
    presets      : 'ai/services/fleet/placementPresets.mjs',
    probe        : 'ai/services/fleet/probePlacement.mjs',
    recipe       : 'ai/services/fleet/firstRunRecipe.mjs',
    record       : 'ai/services/fleet/setupRunRecord.mjs',
    verify       : 'ai/services/fleet/verifyEffect.mjs'
});

/**
 * The Brain's `ai/configBase.mjs`, relative to the runtime root: the file a preset's env set is
 * checked against before any write (the orchestration derives no path itself).
 * @type {String}
 */
export const CONFIG_SOURCE_PATH = 'ai/configBase.mjs';

/**
 * Setup question step ids answered with an owner-only credential file in main custody.
 * @type {Readonly<String[]>}
 */
const CREDENTIAL_STEP_IDS = Object.freeze(['plane-credential', 'provider-key']);

/**
 * Minimum interval in milliseconds before an unchanged `unverified` or `invalid` credential is
 * re-checked during `evaluate()`. `verified` verdicts hold until the file or provider changes.
 * @type {Number}
 */
export const VERIFY_RETRY_COOLDOWN_MS = 60_000;

const setupModules = new Map();

/**
 * @summary The home folder the setup works in and the host state roots the CLI uses, from the same
 * environment names: the state root (`~/.neo-ai`) and the setup-record root under it. A diagnostic run
 * gets a home of its own under its smoke root, and no exported name leads out of it: its answers, its
 * token and its launch agent would otherwise land in the installation of the person who runs it.
 * @param {Object} options
 * @param {Object} options.env
 * @param {String} [options.homeDir=os.homedir()]
 * @param {String|null} [options.smokeRoot=null] The root a diagnostic run owns, or `null` in a product boot.
 * @returns {{homeDir: String, setupRoot: String, stateRoot: String}}
 */
export function resolveSetupRoots({env, homeDir = os.homedir(), smokeRoot = null}) {
    const
        home      = smokeRoot ? path.join(smokeRoot, 'home') : homeDir,
        exported  = smokeRoot ? {} : env,
        stateRoot = path.resolve(exported.NEO_HOST_STATE_ROOT || path.join(home, '.neo-ai'));

    return {
        homeDir  : home,
        setupRoot: path.resolve(exported.NEO_HOST_SETUP_RECORD_ROOT || path.join(stateRoot, 'setup')),
        stateRoot
    }
}

/**
 * @summary Imports the recipe, the host-effect module, the record, the presets, the probe and the
 * CLI's observers from the runtime root — the same modules the CLI runs — cached per root.
 * @param {Object} options
 * @param {String} options.runtimeRoot Absolute path of the Brain checkout or the packaged organism root
 * @returns {Promise<Object>} `{cli, hostEffects, orchestration, presets, probe, recipe, record, verify}`
 */
export function loadSetupModules({runtimeRoot}) {
    if (typeof runtimeRoot !== 'string' || !path.isAbsolute(runtimeRoot)) {
        throw new TypeError('The setup broker needs an explicit absolute runtimeRoot; no cwd fallback.')
    }

    const root = path.resolve(runtimeRoot);

    let modules = setupModules.get(root);

    if (!modules) {
        modules = Promise.all(Object.entries(SETUP_MODULE_PATHS).map(async ([name, relative]) => [name, await import(pathToFileURL(path.join(root, relative)).href)]))
            .then(entries => Object.fromEntries(entries));

        setupModules.set(root, modules)
    }

    return modules
}

/**
 * @summary The newest readable setup record under the setup root, so a vessel resumes the run the
 * operator left — the CLI's `--run-id` without asking for it.
 * @param {Object} options
 * @param {String} options.setupRoot
 * @param {Object} options.record The record module
 * @param {Object} options.fsModule
 * @returns {Promise<{record: Object, recordPath: String}|null>}
 */
async function newestRecord({setupRoot, record, fsModule}) {
    const names = await fsModule.readdir(setupRoot).catch(() => []);

    let newest = null;

    for (const name of names) {
        if (!name.endsWith('.json')) continue;

        const
            recordPath = path.join(setupRoot, name),
            stat       = await fsModule.stat(recordPath).catch(() => null);

        if (!stat?.isFile() || (newest && stat.mtimeMs <= newest.mtimeMs)) continue;

        const read = await record.readSetupRecord(recordPath, {fsModule}).catch(() => null);

        read?.record && (newest = {mtimeMs: stat.mtimeMs, record: read.record, recordPath})
    }

    return newest ? {record: newest.record, recordPath: newest.recordPath} : null
}

/**
 * @summary Tests whether `value` is a non-empty canonical absolute path without NUL bytes.
 * @param {*} value
 * @returns {Boolean}
 * @private
 */
function isCanonicalAbsolutePath(value) {
    return typeof value === 'string' && value.length > 0 && !value.includes('\0') &&
        path.isAbsolute(value) && path.resolve(value) === value
}

/**
 * @summary Tests whether `target` stays inside `root` without matching sibling path prefixes.
 * @param {String} root
 * @param {String} target
 * @returns {Boolean}
 * @private
 */
function isInsideDir(root, target) {
    const relative = path.relative(root, target);

    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

/**
 * @summary Verifies a runtime generation descriptor or persisted pin carries the 5 canonical pin fields
 * (`id`, `directory`, `runtimeRoot`, `executable`, `payloadDigest`) contained under `<directory>/host.runtime`.
 * @param {*} generation
 * @returns {Boolean}
 * @private
 */
function isValidGenerationPinShape(generation) {
    if (!generation || typeof generation !== 'object' || Array.isArray(generation)) {
        return false
    }

    const {directory, executable, id, payloadDigest, runtimeRoot} = generation;

    if (![id, payloadDigest].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) {
        return false
    }

    if (![directory, executable, runtimeRoot].every(isCanonicalAbsolutePath)) {
        return false
    }

    const payload = path.join(directory, 'host.runtime');

    return path.basename(directory) === id &&
        runtimeRoot !== payload &&
        executable !== payload &&
        isInsideDir(payload, runtimeRoot) &&
        isInsideDir(payload, executable)
}

/**
 * @summary Projects a packaged `resolveLauncherRuntime` result into the `runtime` contract accepted
 * by Brain `firstRun.mjs#hostLayout` and `wakeReceiverSetup.mjs`. Always includes
 * `ELECTRON_RUN_AS_NODE: '1'` so the LaunchAgent runs the bundled Electron executable in Node mode.
 * Missing fields stay `null` so {@link validatePackagedSetupRuntime} refuses incomplete inputs loudly.
 * @param {Object|null|undefined} launcherRuntime Result of `resolveLauncherRuntime` in packaged mode.
 * @returns {{runtimeRoot: (String|null), executable: (String|null), generation: (Object|null), env: {ELECTRON_RUN_AS_NODE: String}}}
 */
export function buildPackagedSetupRuntime(launcherRuntime) {
    return {
        runtimeRoot: launcherRuntime?.runtimeRoot ?? null,
        executable : launcherRuntime?.executable ?? null,
        generation : launcherRuntime?.generation ?? null,
        env        : {ELECTRON_RUN_AS_NODE: '1'}
    }
}

/**
 * @summary Validates a packaged `runtime: {runtimeRoot, executable, generation, env}` descriptor
 * before forwarding it to Brain `cli.hostLayout(...)` or permitting `start-wake-receiver`.
 * Omitted (`null`/`undefined`) runtime stays `{provided: false}` for checkout/fixture callers;
 * a provided but incomplete descriptor returns named missing/invalid inputs so no broken plist or
 * setup receipt is written.
 * @param {Object|null|undefined} runtime Candidate packaged runtime object.
 * @returns {{provided: Boolean, ok: Boolean, missing: String[], reason: (String|null), runtime: (Object|null)}}
 */
export function validatePackagedSetupRuntime(runtime) {
    if (runtime === null || runtime === undefined) {
        return {provided: false, ok: false, missing: [], reason: null, runtime: null}
    }

    if (typeof runtime !== 'object' || Array.isArray(runtime)) {
        return {
            provided: true,
            ok      : false,
            missing : ['runtime'],
            reason  : 'packaged-runtime-incomplete: packaged runtime must be an object with runtimeRoot, executable, generation, and env',
            runtime : null
        }
    }

    const missing = [];

    if (!isCanonicalAbsolutePath(runtime.runtimeRoot)) {
        missing.push('runtimeRoot')
    }

    if (!isCanonicalAbsolutePath(runtime.executable)) {
        missing.push('executable')
    }

    if (!isValidGenerationPinShape(runtime.generation)) {
        missing.push('generation')
    } else {
        if (isCanonicalAbsolutePath(runtime.runtimeRoot) && runtime.generation.runtimeRoot !== runtime.runtimeRoot) {
            missing.push('runtimeRoot (disagrees with generation.runtimeRoot)')
        }

        if (isCanonicalAbsolutePath(runtime.executable) && runtime.generation.executable !== runtime.executable) {
            missing.push('executable (disagrees with generation.executable)')
        }
    }

    if (!runtime.env || typeof runtime.env !== 'object' || Array.isArray(runtime.env)) {
        missing.push('env', 'env.ELECTRON_RUN_AS_NODE')
    } else {
        if (Object.values(runtime.env).some(value => typeof value !== 'string')) {
            missing.push('env (values must be strings)')
        }

        if (runtime.env.ELECTRON_RUN_AS_NODE !== '1') {
            missing.push('env.ELECTRON_RUN_AS_NODE')
        }
    }

    if (missing.length > 0) {
        return {
            provided: true,
            ok      : false,
            missing,
            reason  : `packaged-runtime-incomplete: missing or invalid packaged runtime input(s) for wake-receiver creation: ${missing.join(', ')}`,
            runtime : null
        }
    }

    return {
        provided: true,
        ok      : true,
        missing : [],
        reason  : null,
        runtime : {
            runtimeRoot: runtime.runtimeRoot,
            executable : runtime.executable,
            generation : runtime.generation,
            env        : {...runtime.env}
        }
    }
}

/**
 * @summary What a run's steps were shown with: the run, the recipe's version, the target, and every answer as it was
 * given. Two evaluations with one fingerprint list the same steps over the same input, so a consent to the one holds
 * for the other. It hashes choices and file paths, never a credential.
 * @param {Object} evaluation
 * @param {Object} record
 * @returns {String}
 */
function runFingerprint(evaluation, record) {
    const answers = record.consents.map(({answer, consentedAt, stepId}) => [stepId, answer, consentedAt]);

    return createHash('sha256').update(JSON.stringify([record.runId, evaluation.recipeVersion, evaluation.target, answers])).digest('hex')
}

/**
 * @summary The main-process setup broker.
 * @param {Object} options
 * @param {Function} options.isTrustedSender `(event) => Boolean`, the §2.3.4 check.
 * @param {Function|null} options.loadModules `() => Promise<modules>`, or `null` for a boot without a Brain root.
 * @param {Boolean} options.packaged Only a packaged boot runs the recipe on this host.
 * @param {Function} options.promptCredential `({event, method}) => Promise<String|null>` in main custody.
 * @param {String} options.setupRoot The setup records' directory.
 * @param {String} options.stateRoot The host state root the recipe's layout derives from.
 * @param {String|null} [options.homeDir=null] Optional home directory override passed to `cli.hostLayout`.
 * @param {String|null} [options.configSourcePath=null] The Brain's `ai/configBase.mjs` under the runtime root; `null` without a Brain root.
 * @param {Function|null} [options.connectPlane=null] `({bearer, planeBase, route}) => Promise<Object>`, the plane broker's `connect`.
 * @param {String|null} [options.refusalReason=null] Explicit runtime-verification refusal reason when the packaged generation is rejected.
 * @param {Object|null} [options.runtime=null] Packaged `{runtimeRoot, executable, generation, env}` forwarded to `cli.hostLayout` only when packaged and provided.
 * @param {Object} [options.fsModule=fs]
 * @param {Function} [options.now=Date.now]
 * @param {Function|null} [options.onPersistence=null] Optional `({record, evaluation, refusalReason, source})` observer called on `evaluate` and `verify` settlement/refusal.
 * @param {Function|null} [options.openDocker=null] Optional `({action, url}) => Promise<{ok, reason?}>` host handler for opening Docker Desktop or its download page.
 * @param {Function} [options.verifyCredential=verifySetupCredential] Main-process credential verifier (`({stepId, value, provider}) => Promise<{status, login, message}>`).
 * @returns {Object} One handler per {@link SETUP_CHANNELS} key: `(event, request) => Promise<Object>`.
 */
export function createSetupBroker({isTrustedSender, loadModules, packaged, promptCredential, setupRoot, stateRoot, homeDir = null, configSourcePath = null, connectPlane = null, refusalReason = null, runtime = null, fsModule = fs, now = Date.now, onPersistence = null, openDocker = null, verifyCredential = verifySetupCredential}) {
    const
        refuse         = (reason, extra = {}) => ({ok: false, reason, ...extra}),
        checkedRuntime = packaged
            ? validatePackagedSetupRuntime(runtime)
            : {provided: false, ok: false, missing: [], reason: null, runtime: null},
        layoutFor      = cli => cli.hostLayout({
            stateRoot,
            ...(homeDir ? {homeDir} : {}),
            ...(checkedRuntime.ok ? {runtime: checkedRuntime.runtime} : {})
        });

    // the broker holds the run's BINDING only — the path of its record. The record itself is read
    // from disk by every operation: a write the host rejected may or may not have landed (an
    // effect's handler ran, its acknowledgement did not), and only the record on disk says which.
    let boundRecordPath = null;

    // In-memory verdict cache (`stepId -> {path, mtimeMs, provider, verification, checkedAt}`).
    const verificationCache = new Map();

    // the run owner's record operations are SERIALIZED: one chain, every read-modify-write of the
    // record (resolve, consent, retire, evaluate) runs after the previous one settled, so two answers
    // landing together never capture the same record and lose a consent. A rejected operation
    // surfaces to its caller and leaves the chain usable for the next one.
    let chain = Promise.resolve();

    /**
     * @summary Runs one record operation after every earlier one, rejections included.
     * @param {Function} operation `() => Promise<*>`
     * @returns {Promise<*>}
     */
    function serialize(operation) {
        const next = chain.then(operation, operation);

        chain = next.catch(() => {});

        return next
    }

    /**
     * @summary Refuses an untrusted sender, a browser boot, and a boot without a Brain root — in
     * that order, each by name.
     * @param {Electron.IpcMainInvokeEvent} event
     * @param {String} channel
     * @returns {Promise<Object>} The modules, or a refusal envelope
     */
    async function admit(event, channel) {
        if (!isTrustedSender(event)) {
            throw new Error(`${channel}: untrusted sender`)
        }

        if (!packaged) {
            return refuse('not-packaged: the recipe runs on the host only from the installed Fleet Manager')
        }

        if (refusalReason) {
            return refuse(refusalReason)
        }

        if (!loadModules) {
            return refuse('no-brain-root: this shell boots without a Brain root, so it cannot run the recipe')
        }

        try {
            return {modules: await loadModules()}
        } catch (error) {
            return refuse(`the recipe modules did not load: ${error.message}`)
        }
    }

    /**
     * @summary The run as one operation starts from it: the bound record read from disk, or — on
     * the first operation of a boot — the newest record under the setup root resumed, or a new one
     * created. A bound record that is gone or unreadable refuses the operation: nothing runs over
     * a record that was not read, and no new run takes its place unless the operator asks for
     * one. A record bound to another target or recipe version retires its proof the way the CLI
     * does.
     * @param {Object} modules
     * @param {Object|null} requested A target the renderer named (`{planeId, dataRoot, endpoint}`). The card
     *     names none: the run then keeps its record's binding, and a new run binds the plane the profile's
     *     layout declares (the Brain's `runTarget` decides, as it does for the CLI)
     * @returns {Promise<{host: Object, record: Object, recordPath: String, target: Object}>}
     */
    async function resolveRun(modules, requested) {
        const
            {cli, hostEffects, record: recordModule, recipe} = modules,
            host                                             = hostEffects.createHost({fsModule, now}),
            targetOf                                         = record => recordModule.runTarget({record, named: requested ?? {}, profile: layoutFor(cli).target});

        let record, recordPath = boundRecordPath;

        if (recordPath) {
            const read = await recordModule.readSetupRecord(recordPath, {fsModule});

            if (!read.record) {
                throw new Error(`the run's record could not be read (${read.problem ?? 'absent'}): nothing runs over an unread record`)
            }

            record = read.record
        } else {
            const resumed = await newestRecord({setupRoot, record: recordModule, fsModule});

            if (resumed) {
                ({record, recordPath} = resumed)
            } else {
                const runId = randomUUID();

                record     = recordModule.createSetupRecord({runId, target: targetOf(null), recipeVersion: recipe.RECIPE_VERSION, now});
                recordPath = recordModule.setupRecordPath(setupRoot, runId);
                await hostEffects.persistSetupRecord(recordPath, record, host)
            }

            // bound once the record is on disk: a rejected first write binds nothing
            boundRecordPath = recordPath
        }

        const
            target  = targetOf(record),
            binding = recordModule.describeBinding(record, {target, recipeVersion: recipe.RECIPE_VERSION});

        if (binding !== 'bound') {
            record = recordModule.retireCurrentProof(record, {
                target,
                recipeVersion: recipe.RECIPE_VERSION,
                reason       : binding === 'version-mismatch' ? recordModule.RETIRE_REASONS.versionChanged : recordModule.RETIRE_REASONS.targetChanged,
                now
            });
            await hostEffects.persistSetupRecord(recordPath, record, host)
        }

        return {host, record, recordPath, target}
    }

    /**
     * @summary A NEW run for the target — the shell's form of a CLI run that names no run id. The
     * record the broker held is not read and not written, so a record that cannot be read does not
     * stand in the way, and the new record is bound once it is on disk: a rejected write leaves the
     * binding where it was.
     * @param {Object} modules
     * @param {Object|null} requested The target the renderer named
     * @returns {Promise<String|null>} The id of the run this one retires, `null` when there was none
     */
    async function startFreshRun(modules, requested) {
        const
            {hostEffects, record: recordModule, recipe} = modules,
            host                                        = hostEffects.createHost({fsModule, now}),
            heldPath                                    = boundRecordPath ?? (await newestRecord({setupRoot, record: recordModule, fsModule}))?.recordPath ?? null,
            runId                                       = randomUUID(),
            recordPath                                  = recordModule.setupRecordPath(setupRoot, runId);

        await hostEffects.persistSetupRecord(
            recordPath,
            recordModule.createSetupRecord({runId, target: requested ?? {}, recipeVersion: recipe.RECIPE_VERSION, now}),
            host
        );

        boundRecordPath = recordPath;

        return heldPath ? path.basename(heldPath, '.json') : null
    }

    /**
     * @summary Resolves the consented preset's model provider from the record and preset table.
     * @param {Object} record
     * @param {Object} presets
     * @returns {String|null}
     */
    function providerFor(record, presets) {
        const
            presetId = record?.consents?.find(consent => consent.stepId === 'preset')?.answer,
            preset   = presets?.presets?.find(row => row.id === presetId);

        return preset?.env?.NEO_MODEL_PROVIDER ?? null
    }

    /**
     * @summary Invokes the configured main-process verifier and normalizes its verdict to one of
     * `verified`, `invalid`, or `unverified` with non-secret fields only.
     * @param {Object} options
     * @param {String|null} options.provider
     * @param {String}      options.stepId
     * @param {String}      options.value
     * @returns {Promise<{login: String|null, message: String|null, status: String}>}
     */
    async function runVerification({provider, stepId, value}) {
        let result;

        try {
            result = await verifyCredential({provider, stepId, value})
        } catch {
            result = {login: null, message: null, status: 'unverified'}
        }

        const status = VALID_VERIFICATION_STATUSES.has(result?.status) ? result.status : 'unverified';

        return {
            login  : status === 'verified' && typeof result?.login === 'string' && result.login ? result.login : null,
            message: typeof result?.message === 'string' && result.message.trim() ? result.message.trim() : null,
            status
        }
    }

    /**
     * @summary Attaches non-secret credential verification state (`{status, login}`) onto consented
     * credential steps using an in-memory cache (`stepId -> {path, mtimeMs, provider, verification,
     * checkedAt}`). A `verified` verdict holds while the secret file's path, `mtimeMs`, and provider
     * stay unchanged; `unverified` and `invalid` verdicts hold for {@link VERIFY_RETRY_COOLDOWN_MS}
     * before re-checking once. No sidecar file is ever written on disk.
     * @param {Object} options
     * @param {Object}      options.evaluation
     * @param {Object|null} [options.freshVerification=null] Map of `stepId -> verification` just verified in this call.
     * @param {Object}      options.presets
     * @param {Object}      options.record
     * @returns {Promise<Object>}
     */
    async function enrichCredentialSteps({evaluation, freshVerification = null, presets, record}) {
        if (!Array.isArray(evaluation?.steps)) return evaluation;

        const
            provider = providerFor(record, presets),
            steps    = await Promise.all(evaluation.steps.map(async step => {
                if (!CREDENTIAL_STEP_IDS.includes(step?.id) || step.status !== 'ok' || typeof step.answer !== 'string' || !step.answer) {
                    return step
                }

                if (freshVerification?.[step.id]) {
                    return {...step, verification: publicVerification(freshVerification[step.id])}
                }

                const stat = await fsModule.stat(step.answer).catch(() => null);

                if (!stat) {
                    verificationCache.delete(step.id);
                    return step
                }

                const
                    stepProvider = step.id === 'provider-key' ? provider : null,
                    cached       = verificationCache.get(step.id),
                    elapsed      = cached ? now() - cached.checkedAt : Infinity;

                if (cached && cached.path === step.answer && cached.mtimeMs === stat.mtimeMs && cached.provider === stepProvider &&
                    (cached.verification.status === 'verified' || (elapsed >= 0 && elapsed < VERIFY_RETRY_COOLDOWN_MS))) {
                    return {...step, verification: publicVerification(cached.verification)}
                }

                const rawSecret = await fsModule.readFile(step.answer, 'utf8').catch(() => null),
                      secret    = rawSecret?.trim() ?? '';

                if (!secret) {
                    verificationCache.delete(step.id);
                    return step
                }

                const fresh = await runVerification({provider: stepProvider, stepId: step.id, value: secret});

                verificationCache.set(step.id, {checkedAt: now(), mtimeMs: stat.mtimeMs, path: step.answer, provider: stepProvider, verification: fresh});

                return {...step, verification: publicVerification(fresh)}
            }));

        return {...evaluation, steps}
    }

    /**
     * @summary One live evaluation of a resolved run over the CLI's production observers, enriched
     * with main-process credential verification state.
     * @param {Object} modules
     * @param {Object} resolved From {@link resolveRun}, its `record` the operation's current one
     * @param {Object} [options={}]
     * @param {Object|null} [options.freshVerification=null] Map of `stepId -> verification` just checked by `credential()`.
     * @returns {Promise<Object>} The CLI's `--json` shape: `{runId, recordPath, ...evaluation}`
     */
    async function evaluateRun(modules, {host, record, recordPath, target}, {freshVerification = null} = {}) {
        const
            {cli, presets, recipe} = modules,
            layout                 = layoutFor(cli),
            observers              = cli.productionObservers({layout, host}),
            evaluation             = await recipe.evaluateRecipe({target, record, observers, presets: presets.presets, now}),
            enriched               = await enrichCredentialSteps({evaluation, freshVerification, presets, record});

        return {runId: record.runId, recordPath, fingerprint: runFingerprint(evaluation, record), ...enriched}
    }

    /**
     * @summary The run read from disk and evaluated, with the CLI's settle pass in between: an
     * interrupted effect whose result is observable while the served plane is the target's settles
     * through the shared orchestration, then the run is evaluated again. Nothing to settle → one
     * evaluation.
     * @param {Object} modules
     * @param {Object|null} [requested=null]
     * @returns {Promise<{evaluation: Object, resolved: Object}>} The CLI's `--json` shape, and the run it was read over
     */
    async function settleThenEvaluate(modules, requested = null) {
        const
            resolved   = await resolveRun(modules, requested),
            evaluation = await evaluateRun(modules, resolved);

        if (!evaluation.steps.some(step => step.status === 'reconcile-required')) {
            return {evaluation, resolved}
        }

        const
            {host, record, recordPath} = resolved,
            settled                    = {...resolved, record: await modules.orchestration.settlePending({record, recordPath, host, evaluation})};

        return {evaluation: await evaluateRun(modules, settled), resolved: settled}
    }

    return {
        /**
         * @param {Electron.IpcMainInvokeEvent} event
         * @param {{target: Object|null, fresh: Boolean}} [request] `fresh: true` starts a new run
         *     for the target and leaves the run the broker held as history
         * @returns {Promise<Object>} `{ok: true, evaluation}` — with `retiredRunId` for a fresh run — or a refusal
         */
        async evaluate(event, request = {}) {
            const admitted = await admit(event, SETUP_CHANNELS.evaluate);

            if (!admitted.modules) return admitted;

            if (request?.fresh !== undefined && typeof request.fresh !== 'boolean') {
                return refuse('fresh is a boolean: true starts a new run')
            }

            const
                requested = request?.target ?? null,
                retired   = {};

            try {
                return await serialize(async () => {
                    request?.fresh && (retired.retiredRunId = await startFreshRun(admitted.modules, requested));

                    const {evaluation, resolved} = await settleThenEvaluate(admitted.modules, requested);

                    onPersistence?.({evaluation, record: resolved.record, source: 'evaluate'});

                    return {ok: true, evaluation, ...retired}
                })
            } catch (error) {
                return refuse(`the recipe could not be evaluated: ${error.message}`, retired)
            }
        },

        /**
         * @summary Opens Docker Desktop's download page (`install`) or Docker Desktop itself (`open`)
         * through the shell's host authority. Accepts only those two named actions — never a URL,
         * path, or command from the renderer.
         * @param {Electron.IpcMainInvokeEvent} event
         * @param {{action: ('install'|'open')}} [request]
         * @returns {Promise<Object>} `{ok: true, action}` or `{ok: false, reason}`
         */
        async openDocker(event, request = {}) {
            const admitted = await admit(event, SETUP_CHANNELS.openDocker);

            if (!admitted.modules) return admitted;

            const action = request?.action;

            if (action !== 'install' && action !== 'open') {
                return refuse("openDocker action must be 'install' or 'open'")
            }

            if (typeof openDocker !== 'function') {
                return refuse('open-docker-unavailable: this shell cannot open Docker')
            }

            try {
                const result = await openDocker({action, url: dockerDesktopDownloadUrl});

                if (result && result.ok === false) {
                    return refuse(result.reason ?? 'Docker could not be opened', {action})
                }

                return {ok: true, action}
            } catch (error) {
                return refuse(error?.message ?? 'Docker could not be opened', {action})
            }
        },

        /**
         * @param {Electron.IpcMainInvokeEvent} event
         * @returns {Promise<Object>} `{ok: true, docker, probe}` or a refusal
         */
        async probe(event) {
            const admitted = await admit(event, SETUP_CHANNELS.probe);

            if (!admitted.modules) return admitted;

            const {hostEffects, probe} = admitted.modules;

            try {
                const
                    host   = hostEffects.createHost({fsModule, now}),
                    placed = await probe.probePlacement({target: {kind: 'local'}, readers: probe.createDefaultReaders({run: host.run})}),
                    failed = placed.uncertainty?.find(row => row.reader === 'vmInfo');

                return {
                    ok    : true,
                    docker: failed ? probe.describeUncertainty('vmInfo', failed.reason).class : null,
                    probe : placed
                }
            } catch (error) {
                return refuse(`the placement probe failed: ${error.message}`)
            }
        },

        /**
         * @param {Electron.IpcMainInvokeEvent} event
         * @returns {Promise<Object>} `{ok: true, presets}` or a refusal
         */
        async presets(event) {
            const admitted = await admit(event, SETUP_CHANNELS.presets);

            if (!admitted.modules) return admitted;

            return {ok: true, presets: admitted.modules.presets.presets}
        },

        /**
         * @summary Records one consent for a choice question (the preset; the advanced fold). A
         * credential question is refused here by name: its only ingress is main's window through
         * `credential()`, so no renderer-supplied path is ever admitted. The reply is the
         * re-evaluated run.
         * @param {Electron.IpcMainInvokeEvent} event
         * @param {{stepId: String, answer: String}} request
         * @returns {Promise<Object>}
         */
        async answer(event, request = {}) {
            const admitted = await admit(event, SETUP_CHANNELS.answer);

            if (!admitted.modules) return admitted;

            const
                {hostEffects, presets, recipe} = admitted.modules,
                {answer, stepId}               = request,
                step                           = recipe.RECIPE_STEPS.find(row => row.id === stepId);

            if (!step || step.kind !== recipe.STEP_KINDS.question) {
                return refuse(`'${stepId}' is not a question of this recipe`, {stepId})
            }

            if (step.answer === 'file') {
                return refuse(`'${stepId}' is a credential question: it is answered in main's window, never with a path from the renderer`, {stepId})
            }

            if (typeof answer !== 'string' || !answer) {
                return refuse('an answer is a non-empty string', {stepId})
            }

            if (stepId === 'preset' && !presets.presets.some(preset => preset.id === answer)) {
                return refuse(`'${answer}' is not a preset`, {stepId})
            }

            try {
                return await serialize(async () => {
                    const
                        resolved                   = await resolveRun(admitted.modules, null),
                        {host, record, recordPath} = resolved,
                        consented                  = (await hostEffects.recordConsent({stepId, answer, record, recordPath, host})).record;

                    return {ok: true, evaluation: await evaluateRun(admitted.modules, {...resolved, record: consented})}
                })
            } catch (error) {
                return refuse(`the consent was not recorded: ${error.message}`, {stepId})
            }
        },

        /**
         * @summary Connects this app to the institution the run has started, with the token the setup keeps. The press
         * that sends this is the consent to that one use of the token. The record gives no consent, it only says where
         * the institution is and where the token's file lies, and it counts once its closing row is ok. The token stays
         * in main: no reply and no log line carries it.
         * @param {Electron.IpcMainInvokeEvent} event
         * @returns {Promise<{ok: Boolean, reason: String|null, relaunching: Boolean}>} `not-finished`, `token-missing`, or the
         *     plane broker's own answer
         */
        async connect(event) {
            const admitted = await admit(event, SETUP_CHANNELS.connect);

            if (!admitted.modules) return admitted;

            let bearer, planeBase;

            try {
                const {evaluation, resolved} = await serialize(() => settleThenEvaluate(admitted.modules)),
                      answerOf               = id => evaluation.steps.find(step => step.id === id);

                if (answerOf('done')?.status !== 'ok') {
                    return refuse('not-finished', {relaunching: false})
                }

                planeBase = resolved.target.endpoint;
                bearer    = (await fsModule.readFile(answerOf('plane-credential').answer, 'utf8').catch(() => '')).trim()
            } catch (error) {
                return refuse(`the recipe could not be evaluated: ${error.message}`, {relaunching: false})
            }

            return bearer ? connectPlane({bearer, planeBase, route: ADD_AGENT_ROUTE}) : refuse('token-missing', {relaunching: false})
        },

        /**
         * @summary Consent to one host effect: the shared orchestration (the CLI's own module) runs
         * the one named effect in the recipe's order rules — the settle pass first, an earlier
         * effect that is not `ok` halts it, a refusal (the preset's env set or credential
         * composition) writes nothing and answers in the orchestration's words — and the reply is
         * the re-evaluated run. An effect that ran answers the run whatever came of it: its receipt
         * moved and its row carries the reason, so the card never shows a refusal over a stale row;
         * only a report that moved nothing is a refusal. One serialized operation over the record as
         * disk holds it, so an effect whose acknowledgement write was rejected is found `pending` by
         * the next request and settled by observation, never run again; never a second
         * implementation of the effects here. `newAttempt: true` is the operator's consent to write
         * the witness again: it reaches the orchestration only when the effect's evaluated row lists
         * a new attempt among its `exits`, and is refused by name anywhere else. `fingerprint` is the
         * evaluation's the consent was given on: when an answer, the target or the recipe changed since,
         * the effect is refused, whoever changed it.
         * @param {Electron.IpcMainInvokeEvent} event
         * @param {{effectId: String, fingerprint?: String, newAttempt?: Boolean}} request
         * @returns {Promise<Object>} `{ok: true, evaluation}`, or `{ok: false, reason, effectId}`
         */
        async effect(event, request = {}) {
            const admitted = await admit(event, SETUP_CHANNELS.effect);

            if (!admitted.modules) return admitted;

            const
                {cli, orchestration, verify} = admitted.modules,
                effectId                     = request?.effectId ?? null,
                newAttempt                   = request?.newAttempt === true;

            if (!orchestration.EFFECT_ORDER.includes(effectId)) {
                return refuse(`'${effectId}' is not an effect of this recipe`, {effectId})
            }

            if (!configSourcePath) {
                return refuse('no-brain-root: the preset\'s env set has no config to be checked against', {effectId})
            }

            if (effectId === 'start-wake-receiver' && checkedRuntime.provided && !checkedRuntime.ok) {
                return refuse(checkedRuntime.reason, {effectId})
            }

            try {
                return await serialize(async () => {
                    const
                        {evaluation, resolved}             = await settleThenEvaluate(admitted.modules, null),
                        {host, record, recordPath, target} = resolved,
                        layout                             = layoutFor(cli),
                        reported                           = [];

                    if (request.fingerprint !== undefined && request.fingerprint !== evaluation.fingerprint) {
                        return refuse('steps-changed: an answer or the target changed since this step was shown, so nothing runs', {effectId})
                    }

                    if (newAttempt && !evaluation.steps.find(step => step.effectId === effectId)?.exits?.includes(verify.VERIFY_EXITS.newAttempt)) {
                        const reason = `new-attempt: '${effectId}' does not name a new attempt as its exit, so nothing runs`;

                        effectId === 'verify' && onPersistence?.({evaluation, record, refusalReason: reason, source: 'verify-refused'});

                        return refuse(reason, {effectId})
                    }

                    const performed = await orchestration.performEffects({
                        record, recordPath, host, layout, target, evaluation,
                        configSourcePath,
                        newAttempt,
                        effectIds: [effectId],
                        report   : line => reported.push(String(line))
                    });

                    const
                        receiptOf = from => JSON.stringify((from?.receipts ?? []).find(receipt => receipt.effectId === effectId) ?? null),
                        moved     = receiptOf(performed) !== receiptOf(record);

                    if (reported.length > 0 && !moved) {
                        const reason = reported.join('; ');

                        effectId === 'verify' && onPersistence?.({evaluation, record: performed, refusalReason: reason, source: 'verify-refused'});

                        return refuse(reason, {effectId})
                    }

                    const postEvaluation = await evaluateRun(admitted.modules, {...resolved, record: performed});

                    effectId === 'verify' && onPersistence?.({evaluation: postEvaluation, record: performed, source: 'verify'});

                    return {ok: true, evaluation: postEvaluation}
                })
            } catch (error) {
                const reason = `${effectId} could not run: ${error.message}`;

                effectId === 'verify' && onPersistence?.({evaluation: null, record: null, refusalReason: reason, source: 'verify-refused'});

                return refuse(reason, {effectId})
            }
        },

        /**
         * @summary Opens main's credential window for one credential question, keeps the value as an
         * owner-only file under the setup root, records the file's PATH as the consent, and answers the
         * re-evaluated run with that path. The value never crosses the IPC.
         * @param {Electron.IpcMainInvokeEvent} event
         * @param {{stepId: String}} request
         * @returns {Promise<Object>}
         */
        async credential(event, request = {}) {
            const admitted = await admit(event, SETUP_CHANNELS.credential);

            if (!admitted.modules) return admitted;

            const
                {hostEffects, presets, recipe} = admitted.modules,
                stepId                         = request?.stepId,
                step                           = recipe.RECIPE_STEPS.find(row => row.id === stepId);

            if (!step || step.answer !== 'file') {
                return refuse(`'${stepId}' is not a credential question of this recipe`, {stepId})
            }

            // the run the window is opened FOR, captured before the prompt: the window is modal to
            // its own shell window only, and another window may re-target the run meanwhile
            let expected;

            try {
                expected = await serialize(async () => {
                    const {record, target} = await resolveRun(admitted.modules, null);

                    return {provider: providerFor(record, presets), runId: record.runId, target: JSON.stringify(target)}
                })
            } catch (error) {
                return refuse(`the run could not be resolved: ${error.message}`, {stepId})
            }

            const defaultInvalidMessage = stepId === 'provider-key' ? VERIFY_MESSAGES.geminiInvalid : VERIFY_MESSAGES.githubInvalid;

            let validated = null;

            const value = await promptCredential({
                event,
                intent: {provider: expected.provider, stepId},
                method: 'setup-credential',
                async validate(candidate) {
                    const verification = await runVerification({
                        provider: stepId === 'provider-key' ? expected.provider : null,
                        stepId,
                        value   : candidate
                    });

                    if (verification.status === 'invalid') {
                        return {message: verification.message ?? defaultInvalidMessage, ok: false}
                    }

                    validated = {credential: candidate, verification};

                    return {ok: true}
                }
            });

            if (!value) {
                return refuse('canceled', {stepId})
            }

            const verification = validated?.credential === value
                ? validated.verification
                : await runVerification({
                    provider: stepId === 'provider-key' ? expected.provider : null,
                    stepId,
                    value
                });

            if (verification.status === 'invalid') {
                return refuse(verification.message ?? defaultInvalidMessage, {stepId})
            }

            try {
                const
                    dir      = path.join(setupRoot, 'credentials'),
                    filePath = path.join(dir, stepId);

                // the file write is part of the consent's operation: a second window answered while
                // this consent is still being accepted cannot replace the value its path refers to;
                // and a value answered for one run never lands in another — the run and its target
                // are verified inside the operation before anything is written or admitted
                return await serialize(async () => {
                    const current = await resolveRun(admitted.modules, null);

                    if (current.record.runId !== expected.runId || JSON.stringify(current.target) !== expected.target) {
                        return refuse('the run was re-targeted while the window was open: nothing kept', {stepId})
                    }

                    await fsModule.mkdir(dir, {recursive: true, mode: 0o700});
                    await fsModule.writeFile(filePath, value, {mode: 0o600});
                    await fsModule.chmod(filePath, 0o600);

                    const
                        {host, record, recordPath} = current,
                        reference                  = await hostEffects.admitCredentialReference({answer: filePath, fsModule});

                    if (!reference.ok) {
                        return refuse(reference.reason, {stepId})
                    }

                    const stat = await fsModule.stat(reference.path).catch(() => null);

                    stat
                        ? verificationCache.set(stepId, {checkedAt: now(), mtimeMs: stat.mtimeMs, path: reference.path, provider: stepId === 'provider-key' ? expected.provider : null, verification})
                        : verificationCache.delete(stepId);

                    const consented = (await hostEffects.recordConsent({stepId, answer: reference.path, record, recordPath, host})).record;

                    return {
                        ok        : true,
                        evaluation: await evaluateRun(admitted.modules, {...current, record: consented}, {freshVerification: {[stepId]: verification}}),
                        path      : reference.path
                    }
                })
            } catch (error) {
                return refuse(`the credential was not kept: ${error.message}`, {stepId})
            }
        }
    }
}
