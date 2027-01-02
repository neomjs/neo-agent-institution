import {expect, test}            from '@playwright/test';
import {EventEmitter}            from 'node:events';
import http                      from 'node:http';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync} from 'node:fs';
import fsPromises                from 'node:fs/promises';
import {tmpdir}                  from 'node:os';
import path                      from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import * as runtimeVerifier      from 'neo-agent-brain/runtime-generation';
import * as runtimeReferences    from 'neo-agent-brain/runtime-generation-lease';
import {
    CONFIG_SOURCE_PATH,
    SETUP_CHANNELS,
    SETUP_MODULE_PATHS,
    VERIFY_RETRY_COOLDOWN_MS,
    createSetupBroker,
    dockerDesktopDownloadUrl,
    loadSetupModules,
    registerSetupChannels,
    resolveSetupRoots
} from '../../../../harness/setupBroker.mjs';
import {PROMPT_CHANNELS, createCredentialPrompt}         from '../../../../harness/credentialPrompt.mjs';
import {VERIFY_MESSAGES, isForgeToken, verifySetupCredential} from '../../../../harness/credentialVerify.mjs';
import {deriveCopySpecs, stageOwners} from '../../../../harness/pack.mjs';
import {materializeRuntimeGeneration, removeOwnedRuntimeTree} from '../../../../harness/runtimeGeneration.mjs';
import {WAKE_RECEIVER_LAUNCH_AGENT, readReceiverLaunchAgent, settleWakeReceiver} from '../../../../harness/wakeReceiver.mjs';
import {
    buildFirstPersistenceReceipt,
    collectMachineProvenance,
    createLaunchClock,
    readFirstPersistence
} from '../../../../harness/firstPersistence.mjs';
import {BRAIN_ROOT, FORGE_CLI, FORGE_DECLARED, MACHINES, TRUSTED, hostChanges, pinnedSetupHost} from '../../fixture/pinnedSetupHost.mjs';

const tempDir = () => mkdtempSync(path.join(tmpdir(), 'setup-broker-'));

/**
 * A gate whose arrivals can be awaited. `hold()` parks a caller until the test releases it;
 * `entered()` resolves with that caller's release once it has arrived, however long the broker takes
 * to get there. Elapsed time is never the witness of an arrival.
 * @returns {{entered: Function, hold: Function, waiting: Number}}
 */
function arrivalGate() {
    const
        arrived  = [],
        watchers = [];

    return {
        get waiting() { return arrived.length },
        entered: () => new Promise(resolve => arrived.length > 0 ? resolve(arrived.shift()) : watchers.push(resolve)),
        hold   : () => new Promise(release => watchers.length > 0 ? watchers.shift()(release) : arrived.push(release))
    }
}

/**
 * The Brain modules the broker reaches, as fakes with the exported names it calls — the recipe's
 * step table, a record module over an in-memory record, a host-effect module that records consents,
 * the presets table, a probe, and the CLI's observers.
 */
function fakeModules({evaluations = []} = {}) {
    const
        calls   = [],
        persisted = [],
        STEPS   = [
            {id: 'placement', kind: 'observation'},
            {id: 'preset', kind: 'question'},
            {id: 'plane-credential', kind: 'question', answer: 'file'},
            {id: 'advanced', kind: 'question', optional: true},
            {id: 'write-env', kind: 'effect', effectId: 'write-env'}
        ];

    return {
        calls,
        persisted,
        modules: {
            recipe: {
                RECIPE_VERSION: 1,
                RECIPE_STEPS  : STEPS,
                STEP_KINDS    : {question: 'question', effect: 'effect', observation: 'observation'},
                evaluateRecipe: async options => {
                    calls.push(['evaluateRecipe', {target: options.target, consents: options.record.consents.map(row => row.stepId)}]);

                    // the effect rows read the record's receipts the way the recipe does: an accepted
                    // receipt reads ok, a pending one reconcile-required, none pending
                    const effectRow = effectId => {
                        const receipt = options.record.receipts.find(row => row.effectId === effectId);

                        return {id: effectId, kind: 'effect', effectId, status: !receipt ? 'pending' : receipt.outcome === 'accepted' ? 'ok' : 'reconcile-required', receipt: receipt?.outcome ?? null}
                    };

                    return evaluations.shift() ?? {recipeVersion: 1, target: options.target, binding: 'bound', bindingReason: null, steps: [{id: 'placement', status: 'ok'}, effectRow('write-secrets'), effectRow('write-env'), effectRow('compose-up')], terminal: null}
                }
            },
            record: {
                RETIRE_REASONS   : {versionChanged: 'version-changed', targetChanged: 'target-changed'},
                createSetupRecord: ({runId, target, recipeVersion}) => ({runId, target, recipeVersion, consents: [], receipts: []}),
                setupRecordPath  : (root, runId) => path.join(root, `${runId}.json`),
                readSetupRecord  : async filePath => { try { return {record: JSON.parse(readFileSync(filePath, 'utf8')), problem: null} } catch { return {record: null, problem: 'unreadable'} } },
                runTarget        : ({record = null, named = {}, profile = {}}) => ({...profile, ...record?.target, ...Object.fromEntries(Object.entries(named).filter(([, value]) => value != null))}),
                describeBinding  : (record, {recipeVersion, target}) => record.recipeVersion !== recipeVersion ? 'version-mismatch' : JSON.stringify(record.target) !== JSON.stringify(target) ? 'target-mismatch' : 'bound',
                // the real module re-binds the record to the new target and retires the old proof into history
                retireCurrentProof: (record, {reason, target}) => ({...record, target, consents: [], receipts: [], retired: reason})
            },
            hostEffects: {
                createHost             : () => ({run: async () => ({stdout: '', stderr: ''}), fsModule: null, now: Date.now}),
                persistSetupRecord     : async (recordPath, record) => { persisted.push({recordPath, record}); const {writeFileSync} = await import('node:fs'); writeFileSync(recordPath, JSON.stringify(record)) },
                admitCredentialReference: async ({answer}) => {
                    try { statSync(answer); return {ok: true, path: answer} } catch { return {ok: false, reason: 'the answer is not the path of an existing file'} }
                },
                recordConsent          : async ({stepId, answer, record, recordPath}) => {
                    const next = {...record, consents: [...record.consents, {stepId, answer, consentedAt: '2026-10-02T10:00:00.000Z'}]};
                    const {writeFileSync} = await import('node:fs');
                    writeFileSync(recordPath, JSON.stringify(next));
                    return {record: next}
                }
            },
            presets: {presets: [{id: 'hosted'}, {id: 'local-small'}]},
            probe  : {
                createDefaultReaders: ({run}) => ({run}),
                probePlacement      : async ({target}) => ({target, host: {totalBytes: 1}, runningPlane: null})
            },
            // the shared orchestration: one effect at a time in the recipe's order, a receipt per
            // applied effect, a refusal reported and nothing written; the settle pass flips a
            // pending receipt to accepted when the evaluation says the served plane matches
            orchestration: {
                EFFECT_ORDER  : ['write-secrets', 'write-env', 'compose-up'],
                performEffects: async ({record, recordPath, effectIds, report, configSourcePath, evaluation}) => {
                    calls.push(['performEffects', {effectIds, configSourcePath, hasEvaluation: Boolean(evaluation)}]);

                    if (record.consents.some(row => row.answer === 'refuse-me')) {
                        report('the preset \'refuse-me\' declares an env key the profile does not consume');

                        return record
                    }

                    const next = {...record, receipts: [...record.receipts, ...(effectIds ?? ['write-secrets', 'write-env', 'compose-up']).map(effectId => ({effectId, outcome: 'accepted'}))]};
                    const {writeFileSync} = await import('node:fs');

                    writeFileSync(recordPath, JSON.stringify(next));

                    return next
                },
                settlePending: async ({record, recordPath, evaluation}) => {
                    calls.push(['settlePending', {reconcile: evaluation.steps.filter(step => step.status === 'reconcile-required').map(step => step.id)}]);

                    const next = {...record, receipts: record.receipts.map(receipt => receipt.outcome === 'pending' ? {...receipt, outcome: 'accepted'} : receipt)};
                    const {writeFileSync} = await import('node:fs');

                    writeFileSync(recordPath, JSON.stringify(next));

                    return next
                }
            },
            cli: {
                hostLayout         : ({stateRoot}) => ({envFile: path.join(stateRoot, 'config', 'local-agent-os.env'), secretsDir: path.join(stateRoot, 'secrets')}),
                productionObservers: ({layout}) => ({layout})
            }
        }
    }
}

const trusted = TRUSTED;

const scriptedVerifyCredential = async ({stepId, value}) => {
    if (stepId === 'provider-key' && isForgeToken(value)) {
        return {login: null, message: VERIFY_MESSAGES.forgeTokenAsKey, status: 'invalid'}
    }

    return stepId === 'plane-credential'
        ? {login: 'fixture-owner', message: null, status: 'verified'}
        : {login: null, message: null, status: 'verified'}
};

function createBroker({modules, packaged = true, prompt = async () => null, openDocker = null, setupRoot = tempDir(), stateRoot = tempDir(), homeDir = tempDir(), loadModules, configSourcePath = '/runtime/ai/configBase.mjs', refusalReason = null, fsModule, verifyCredential = scriptedVerifyCredential} = {}) {
    return {
        setupRoot,
        stateRoot,
        homeDir,
        broker: createSetupBroker({
            configSourcePath,
            fsModule,
            homeDir,
            isTrustedSender : event => event === trusted,
            loadModules     : loadModules === undefined ? (modules ? async () => modules : null) : loadModules,
            openDocker,
            packaged,
            promptCredential: prompt,
            refusalReason,
            setupRoot,
            stateRoot,
            verifyCredential,
            now             : () => 1_700_000_000_000
        })
    }
}

test.describe('harness/setupBroker — the main-process handlers behind the setup card', () => {
    test('the channel table and the module table are the preload\'s keys and the CLI\'s modules', () => {
        expect(Object.keys(SETUP_CHANNELS).sort()).toEqual(['answer', 'connect', 'credential', 'effect', 'evaluate', 'openDocker', 'presets', 'probe']);
        expect(Object.values(SETUP_CHANNELS).every(channel => channel.startsWith('shell-setup-'))).toBe(true);
        expect(SETUP_MODULE_PATHS).toEqual({
            cli          : 'ai/scripts/setup/firstRun.mjs',
            hostEffects  : 'ai/services/fleet/hostEffects.mjs',
            orchestration: 'ai/services/fleet/setupOrchestration.mjs',
            presets      : 'ai/services/fleet/placementPresets.mjs',
            probe        : 'ai/services/fleet/probePlacement.mjs',
            recipe       : 'ai/services/fleet/firstRunRecipe.mjs',
            record       : 'ai/services/fleet/setupRunRecord.mjs',
            verify       : 'ai/services/fleet/verifyEffect.mjs'
        })
    });

    test('the roots follow the CLI\'s environment names, with the host state root\'s defaults', () => {
        expect(resolveSetupRoots({env: {}, homeDir: '/Users/op'})).toEqual({homeDir: '/Users/op', setupRoot: '/Users/op/.neo-ai/setup', stateRoot: '/Users/op/.neo-ai'});
        expect(resolveSetupRoots({env: {NEO_HOST_STATE_ROOT: '/srv/state', NEO_HOST_SETUP_RECORD_ROOT: '/srv/records'}, homeDir: '/Users/op'}))
            .toEqual({homeDir: '/Users/op', setupRoot: '/srv/records', stateRoot: '/srv/state'})
    });

    test('a diagnostic run keeps every path the setup writes under its own root, whatever the environment names', async () => {
        const
            {homeDir, setupRoot, stateRoot} = resolveSetupRoots({
                env      : {NEO_HOST_SETUP_RECORD_ROOT: '/Users/op/.neo-ai/setup', NEO_HOST_STATE_ROOT: '/Users/op/.neo-ai'},
                homeDir  : '/Users/op',
                smokeRoot: '/tmp/smoke'
            }),
            {cli}  = await loadSetupModules({runtimeRoot: BRAIN_ROOT}),
            layout = cli.hostLayout({homeDir, stateRoot});

        expect(setupRoot).toBe('/tmp/smoke/home/.neo-ai/setup');
        expect(layout).toMatchObject({
            envFile                 : '/tmp/smoke/home/.neo-ai/config/local-agent-os.env',
            homeDir                 : '/tmp/smoke/home',
            receiverlessWakeStateDir: '/tmp/smoke/home/.neo-ai/wake-receiver-disabled',
            secretsDir              : '/tmp/smoke/home/.neo-ai/secrets',
            stateRoot               : '/tmp/smoke/home/.neo-ai',
            tenantFamilyRosterDir   : '/tmp/smoke/home/.neo-ai/tenant-family-roster',
            wakeManifestPath        : '/tmp/smoke/home/.neo-ai/wake-receiver/manifest.json',
            wakePlistPath           : `/tmp/smoke/home/Library/LaunchAgents/${WAKE_RECEIVER_LAUNCH_AGENT}`,
            wakeStateDir            : '/tmp/smoke/home/.neo-ai/wake-receiver'
        });
        expect(JSON.stringify(layout), 'nothing else in the layout leads to the person\'s own home').not.toContain('/Users/op')
    });

    test('a step that ran and a fresh evaluation tell the shell to look at the host again, after the card has its reply', async () => {
        const
            calls    = [],
            handlers = {},
            broker   = Object.fromEntries(Object.keys(SETUP_CHANNELS).map(name => [name, async (event, request) => {
                calls.push(name);
                return {name, request}
            }]));

        registerSetupChannels({
            getBroker      : async () => broker,
            handle         : (channel, handler) => handlers[channel] = handler,
            isTrustedSender: event => event.sender === TRUSTED,
            onHostRead     : () => {calls.push('host')}
        });

        expect(Object.keys(handlers).sort()).toEqual(Object.values(SETUP_CHANNELS).sort());

        for (const [name, channel] of Object.entries(SETUP_CHANNELS)) {
            calls.length = 0;
            expect(await handlers[channel]({sender: TRUSTED}, {a: 1})).toEqual({name, request: {a: 1}});
            expect(calls, name).toEqual(['effect', 'evaluate'].includes(name) ? [name, 'host'] : [name]);

            calls.length = 0;
            await expect(handlers[channel]({sender: 'other'}, {})).rejects.toThrow(`${channel}: untrusted sender`);
            expect(calls, `${name}: an untrusted sender reaches nothing`).toEqual([])
        }
    });

    test('every handler refuses an untrusted sender by throwing, a browser boot and a boot without a Brain root by name', async () => {
        const {modules} = fakeModules();

        for (const name of Object.keys(SETUP_CHANNELS)) {
            await expect(createBroker({modules}).broker[name]({sender: 'other'}, {})).rejects.toThrow(`${SETUP_CHANNELS[name]}: untrusted sender`);
            expect((await createBroker({modules, packaged: false}).broker[name](trusted, {})).reason).toMatch(/^not-packaged/);
            expect((await createBroker({loadModules: null}).broker[name](trusted, {})).reason).toMatch(/^no-brain-root/);
            expect((await createBroker({loadModules: null, refusalReason: 'runtime-refused: runtime verification failed (runtime-integrity-failed)'}).broker[name](trusted, {})).reason)
                .toBe('runtime-refused: runtime verification failed (runtime-integrity-failed)')
        }
    });

    test('evaluate creates the run\'s record once, evaluates over the CLI\'s observers for the state root, and answers the CLI\'s --json shape', async () => {
        const
            {calls, modules, persisted} = fakeModules(),
            {broker, setupRoot, stateRoot} = createBroker({modules});

        const first = await broker.evaluate(trusted, {target: null});

        expect(first.ok).toBe(true);
        expect(first.evaluation).toMatchObject({binding: 'bound', recipeVersion: 1});
        expect(first.evaluation.steps[0]).toEqual({id: 'placement', status: 'ok'});
        expect(first.evaluation.runId).toMatch(/^[0-9a-f-]{36}$/);
        expect(first.evaluation.recordPath).toBe(path.join(setupRoot, `${first.evaluation.runId}.json`));
        expect(persisted.length, 'the record is persisted at creation').toBe(1);
        expect(calls[0][1].target).toEqual({});

        const second = await broker.evaluate(trusted, {target: {planeId: 'outside-plane'}});

        expect(second.evaluation.runId, 'one run per boot').toBe(first.evaluation.runId);
        expect(calls[1][1].target, 'a named target field joins the record\'s bound target').toEqual({planeId: 'outside-plane'});
        expect(modules.cli.hostLayout({stateRoot}).envFile).toBe(path.join(stateRoot, 'config', 'local-agent-os.env'))
    });

    test('a later boot resumes the newest record under the setup root instead of starting another run', async () => {
        const
            {modules}          = fakeModules(),
            {broker, setupRoot} = createBroker({modules}),
            first              = await broker.evaluate(trusted, {}),
            again              = createBroker({modules, setupRoot}).broker;

        expect((await again.evaluate(trusted, {})).evaluation.runId).toBe(first.evaluation.runId)
    });

    test('answer records a preset consent and re-evaluates; a non-question, an empty answer, an unknown preset and a pasted credential value are refused and never recorded', async () => {
        const
            {calls, modules}   = fakeModules(),
            {broker, setupRoot} = createBroker({modules});

        await broker.evaluate(trusted, {});

        const consented = await broker.answer(trusted, {stepId: 'preset', answer: 'hosted'});

        expect(consented.ok).toBe(true);
        expect(calls.at(-1), 'the re-evaluation sees the consent').toEqual(['evaluateRecipe', {target: {}, consents: ['preset']}]);

        expect(await broker.answer(trusted, {stepId: 'placement', answer: 'x'})).toEqual({ok: false, reason: '\'placement\' is not a question of this recipe', stepId: 'placement'});
        expect(await broker.answer(trusted, {stepId: 'preset', answer: ''})).toEqual({ok: false, reason: 'an answer is a non-empty string', stepId: 'preset'});
        expect(await broker.answer(trusted, {stepId: 'preset', answer: 'nope'})).toEqual({ok: false, reason: '\'nope\' is not a preset', stepId: 'preset'});

        // the credential route is main's window only: a pasted value AND a renderer-supplied path
        // of a real readable file are refused before any admission, and nothing is written
        const readable = path.join(setupRoot, 'outside-input');

        writeFileSync(readable, 'ghp_pastedTokenNeverReal');

        for (const answer of ['ghp_pastedTokenNeverReal', readable]) {
            expect(await broker.answer(trusted, {stepId: 'plane-credential', answer})).toEqual({ok: false, reason: '\'plane-credential\' is a credential question: it is answered in main\'s window, never with a path from the renderer', stepId: 'plane-credential'})
        }

        const record = JSON.parse(readFileSync(path.join(setupRoot, `${consented.evaluation.runId}.json`), 'utf8'));

        expect(record.consents.map(row => row.stepId), 'only the preset reached the record').toEqual(['preset']);
        expect(JSON.stringify(record)).not.toContain('ghp_');
        expect(JSON.stringify(record)).not.toContain('outside-input')
    });

    test('the run owner serializes its record operations: two answers landing together both reach the record, a cold evaluate and an answer resolve one run, and a rejected operation leaves the chain usable', async () => {
        const
            {calls, modules}   = fakeModules(),
            {broker, setupRoot} = createBroker({modules});

        // a slow persistence: the first consent's write is still in flight when the second answer lands
        const
            original = modules.hostEffects.recordConsent,
            gate     = arrivalGate();

        modules.hostEffects.recordConsent = async options => {
            await gate.hold();

            return original(options)
        };

        // cold: the evaluate and the answer start together — one run, both operations on it
        const [first, second] = await (async () => {
            const pending = [broker.evaluate(trusted, {}), broker.answer(trusted, {stepId: 'preset', answer: 'hosted'}), broker.answer(trusted, {stepId: 'advanced', answer: 'unfolded'})];

            // the chain lets one consent in at a time: each is released as it arrives
            (await gate.entered())();
            (await gate.entered())();

            return Promise.all(pending)
        })();

        expect(first.ok && second.ok).toBe(true);

        const record = JSON.parse(readFileSync(path.join(setupRoot, `${first.evaluation.runId}.json`), 'utf8'));

        expect(record.consents.map(row => `${row.stepId}=${row.answer}`), 'both consents survive').toEqual(['preset=hosted', 'advanced=unfolded']);
        expect(new Set(calls.filter(([name]) => name === 'evaluateRecipe').map(([, {consents}]) => consents.length)).size, 'each evaluation saw its own prefix of the consents').toBeGreaterThan(1);

        // a rejected operation surfaces to its caller and the next one still runs
        modules.hostEffects.recordConsent = async () => { throw new Error('disk full') };

        expect((await broker.answer(trusted, {stepId: 'preset', answer: 'local-small'})).reason).toBe('the consent was not recorded: disk full');

        modules.hostEffects.recordConsent = original;

        expect((await broker.answer(trusted, {stepId: 'preset', answer: 'local-small'})).ok).toBe(true)
    });

    test('credential: main\'s window supplies the value, the broker keeps it as an owner-only file under the setup root and records the PATH; cancel refuses by name; a non-credential step is refused', async () => {
        const
            prompts            = [],
            {modules}          = fakeModules(),
            {broker, setupRoot} = createBroker({modules, prompt: async ({method}) => { prompts.push(method); return prompts.length === 1 ? null : 'ghp_fixtureValueNeverReal' }});

        await broker.evaluate(trusted, {});

        expect(await broker.credential(trusted, {stepId: 'preset'})).toEqual({ok: false, reason: '\'preset\' is not a credential question of this recipe', stepId: 'preset'});
        expect(await broker.credential(trusted, {stepId: 'plane-credential'})).toEqual({ok: false, reason: 'canceled', stepId: 'plane-credential'});

        const kept = await broker.credential(trusted, {stepId: 'plane-credential'});

        expect(prompts).toEqual(['setup-credential', 'setup-credential']);
        expect(kept.ok).toBe(true);
        expect(kept.path).toBe(path.join(setupRoot, 'credentials', 'plane-credential'));
        expect(statSync(kept.path).mode & 0o777, 'owner-only').toBe(0o600);
        expect(readFileSync(kept.path, 'utf8')).toBe('ghp_fixtureValueNeverReal');
        expect(JSON.stringify(kept.evaluation), 'the reply carries the path, never the value').not.toContain('ghp_');

        const record = JSON.parse(readFileSync(path.join(setupRoot, `${kept.evaluation.runId}.json`), 'utf8'));

        expect(record.consents).toEqual([{stepId: 'plane-credential', answer: kept.path, consentedAt: '2026-10-02T10:00:00.000Z'}])
    });

    test('the provider key\'s window is told the consented preset\'s provider, and a forge token in the key\'s place is refused with nothing kept (#1361)', async () => {
        const
            intents             = [],
            values              = ['github_pat_neverReal', 'ghp_neverReal', 'glpat-neverReal', 'key-neverReal'],
            {modules}           = fakeModules(),
            {broker, setupRoot} = createBroker({modules, prompt: async ({intent}) => { intents.push(intent); return values.shift() }}),
            keyPath             = path.join(setupRoot, 'credentials', 'provider-key');

        modules.recipe.RECIPE_STEPS = [...modules.recipe.RECIPE_STEPS, {id: 'provider-key', kind: 'question', answer: 'file'}];
        modules.presets             = {presets: [{id: 'hosted', env: {NEO_MODEL_PROVIDER: 'gemini'}}, {id: 'local-small'}]};

        const {evaluation} = await broker.answer(trusted, {stepId: 'preset', answer: 'hosted'});

        for (const kind of ['fine-grained', 'classic', 'GitLab']) {
            expect(await broker.credential(trusted, {stepId: 'provider-key'}), kind).toEqual({ok: false, reason: VERIFY_MESSAGES.forgeTokenAsKey, stepId: 'provider-key'})
        }

        expect(existsSync(keyPath), 'no file').toBe(false);
        expect(JSON.parse(readFileSync(path.join(setupRoot, `${evaluation.runId}.json`), 'utf8')).consents.map(row => row.stepId), 'no consent').toEqual(['preset']);

        expect((await broker.credential(trusted, {stepId: 'provider-key'})).ok).toBe(true);
        expect(readFileSync(keyPath, 'utf8')).toBe('key-neverReal');
        expect(intents).toEqual(Array(4).fill({provider: 'gemini', stepId: 'provider-key'}))
    });

    test('two credential windows answered together: the second value is not written until the first consent is accepted, and each consent refers to its own value', async () => {
        const
            values             = ['ghp_firstValueNeverReal', 'ghp_secondValueNeverReal'],
            seenAtConsent      = [],
            seenAtAcceptance   = [],
            gate               = arrivalGate(),
            {modules}          = fakeModules(),
            original           = modules.hostEffects.recordConsent,
            {broker, setupRoot} = createBroker({modules, prompt: async () => values.shift()}),
            filePath           = path.join(setupRoot, 'credentials', 'plane-credential');

        // the consent's persistence pauses until the test releases it, and records what the
        // referenced file holds when it arrives and when it is accepted
        modules.hostEffects.recordConsent = async options => {
            seenAtConsent.push(readFileSync(options.answer, 'utf8'));
            await gate.hold();
            seenAtAcceptance.push(readFileSync(options.answer, 'utf8'));

            return original(options)
        };

        await broker.evaluate(trusted, {});

        const
            first        = broker.credential(trusted, {stepId: 'plane-credential'}),
            second       = broker.credential(trusted, {stepId: 'plane-credential'}),
            releaseFirst = await gate.entered();

        // a grace window for a second write that must not come: its expiry cannot fail a correct
        // broker, it only gives a broken one the time to show
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(values, 'both windows were answered').toEqual([]);
        expect(readFileSync(filePath, 'utf8'), 'the second window\'s value waits behind the first consent').toBe('ghp_firstValueNeverReal');
        expect(gate.waiting, 'no second consent arrived while the first is in flight').toBe(0);

        releaseFirst();
        await first;
        (await gate.entered())();
        await second;

        expect(seenAtConsent, 'each consent arrived over its own value').toEqual(['ghp_firstValueNeverReal', 'ghp_secondValueNeverReal']);
        expect(seenAtAcceptance, 'and was accepted over it').toEqual(['ghp_firstValueNeverReal', 'ghp_secondValueNeverReal']);
        expect(readFileSync(filePath, 'utf8')).toBe('ghp_secondValueNeverReal');

        modules.hostEffects.recordConsent = original
    });

    test('a credential answered for one run never lands in another: a window opened for target A is refused once a second window re-targets the run to B; the same target stays A', async () => {
        const
            gate      = arrivalGate(),
            {modules} = fakeModules(),
            {broker, setupRoot} = createBroker({modules, prompt: () => gate.hold()}),
            targetA   = {planeId: 'plane-a', dataRoot: '/srv/a', endpoint: 'http://127.0.0.1:3102'},
            targetB   = {planeId: 'plane-b', dataRoot: '/srv/b', endpoint: 'http://127.0.0.1:3102'};

        const first = await broker.evaluate(trusted, {target: targetA});

        expect(first.evaluation.target).toEqual(targetA);

        // the window opens for A and is held; a second trusted window re-targets the run to B
        const
            held    = broker.credential(trusted, {stepId: 'plane-credential'}),
            answerA = await gate.entered();

        const retargeted = await broker.evaluate(trusted, {target: targetB});

        expect(retargeted.evaluation.target).toEqual(targetB);

        // the held window answers: refused, nothing written, nothing recorded
        answerA('ghp_answeredForA');

        expect(await held).toEqual({ok: false, reason: 'the run was re-targeted while the window was open: nothing kept', stepId: 'plane-credential'});
        expect(existsSync(path.join(setupRoot, 'credentials', 'plane-credential')), 'no file for the refused value').toBe(false);

        const record = JSON.parse(readFileSync(path.join(setupRoot, `${first.evaluation.runId}.json`), 'utf8'));

        expect(record.target).toEqual(targetB);
        expect(record.consents).toEqual([]);

        // the same-target control: a window opened for B, an evaluate for B meanwhile, the answer lands
        const
            heldSame = broker.credential(trusted, {stepId: 'plane-credential'}),
            answerB  = await gate.entered();

        await broker.evaluate(trusted, {target: targetB});
        answerB('ghp_answeredForB');

        const kept = await heldSame;

        expect(kept.ok).toBe(true);
        expect(JSON.parse(readFileSync(path.join(setupRoot, `${first.evaluation.runId}.json`), 'utf8')).consents.map(row => row.stepId)).toEqual(['plane-credential']);
        expect(readFileSync(kept.path, 'utf8')).toBe('ghp_answeredForB')
    });

    test('effect runs the one consented effect through the shared orchestration, serialized, and answers the re-evaluated run; an unknown effect and a boot without a config source are refused by name', async () => {
        const
            {calls, modules} = fakeModules(),
            {broker}         = createBroker({modules});

        await broker.evaluate(trusted, {});

        expect(await broker.effect(trusted, {effectId: 'nope'})).toEqual({ok: false, reason: '\'nope\' is not an effect of this recipe', effectId: 'nope'});
        expect((await createBroker({modules, configSourcePath: null}).broker.effect(trusted, {effectId: 'write-env'})).reason).toMatch(/^no-brain-root/);

        const reply = await broker.effect(trusted, {effectId: 'write-env'});

        expect(reply.ok).toBe(true);
        expect(reply.evaluation.steps.find(step => step.id === 'write-env')).toMatchObject({status: 'ok', receipt: 'accepted'});
        expect(reply.evaluation.steps.find(step => step.id === 'compose-up')).toMatchObject({status: 'pending'});
        expect(calls.filter(([name]) => name === 'performEffects')).toEqual([['performEffects', {effectIds: ['write-env'], configSourcePath: '/runtime/ai/configBase.mjs', hasEvaluation: true}]]);
        expect(calls.filter(([name]) => name === 'settlePending'), 'nothing to settle: no settle pass ran').toEqual([]);
        expect(SETUP_MODULE_PATHS.orchestration).toBe('ai/services/fleet/setupOrchestration.mjs');
        expect(CONFIG_SOURCE_PATH).toBe('ai/configBase.mjs')
    });

    test('a refused effect answers in the orchestration\'s words and writes nothing', async () => {
        const
            {calls, modules}   = fakeModules(),
            {broker, setupRoot} = createBroker({modules});

        const first = await broker.evaluate(trusted, {});

        modules.presets.presets.push({id: 'refuse-me'});
        await broker.answer(trusted, {stepId: 'preset', answer: 'refuse-me'});

        expect(await broker.effect(trusted, {effectId: 'write-secrets'})).toEqual({ok: false, reason: 'the preset \'refuse-me\' declares an env key the profile does not consume', effectId: 'write-secrets'});

        const record = JSON.parse(readFileSync(path.join(setupRoot, `${first.evaluation.runId}.json`), 'utf8'));

        expect(record.receipts).toEqual([]);
        expect(calls.filter(([name]) => name === 'performEffects').length).toBe(1)
    });

    test('re-check: an interrupted effect settles through the shared pass before the run is read, on evaluate', async () => {
        const
            {calls, modules}   = fakeModules(),
            {broker, setupRoot} = createBroker({modules});

        const first = await broker.evaluate(trusted, {});

        // an effect interrupted before its receipt was written: the record holds a pending receipt
        const recordPath = path.join(setupRoot, `${first.evaluation.runId}.json`);

        writeFileSync(recordPath, JSON.stringify({...JSON.parse(readFileSync(recordPath, 'utf8')), receipts: [{effectId: 'write-env', outcome: 'pending'}]}));

        // a fresh broker resumes the record (the shell was restarted mid-effect)
        const again = createBroker({modules, setupRoot}).broker;
        const reply = await again.evaluate(trusted, {});

        expect(calls.filter(([name]) => name === 'settlePending')).toEqual([['settlePending', {reconcile: ['write-env']}]]);
        expect(reply.evaluation.steps.find(step => step.id === 'write-env')).toMatchObject({status: 'ok', receipt: 'accepted'})
    });

    test('probe and presets answer the Brain modules\' own tables', async () => {
        const
            {modules} = fakeModules(),
            {broker}  = createBroker({modules});

        expect(await broker.presets(trusted)).toEqual({ok: true, presets: [{id: 'hosted'}, {id: 'local-small'}]});
        expect(await broker.probe(trusted)).toEqual({ok: true, docker: null, probe: {target: {kind: 'local'}, host: {totalBytes: 1}, runningPlane: null}})
    });

    test('a record from another recipe version retires its proof the way the CLI does, and the evaluation says so', async () => {
        const
            {modules}          = fakeModules(),
            {broker, setupRoot} = createBroker({modules});

        const first = await broker.evaluate(trusted, {});

        modules.recipe.RECIPE_VERSION = 2;

        const again = createBroker({modules, setupRoot}).broker;

        await again.evaluate(trusted, {});

        const record = JSON.parse(readFileSync(path.join(setupRoot, `${first.evaluation.runId}.json`), 'utf8'));

        expect(record.retired).toBe('version-changed')
    })
});

const TARGET = {planeId: 'plane-a', dataRoot: '/srv/plane-a', endpoint: 'http://127.0.0.1:3102'};

/**
 * A temp layout's filesystem with the record writes and the secret-file writes counted. The Brain's
 * writer lands every file through a rename, so a rename onto a record is one record write and a
 * rename into the secrets directory is the `write-secrets` handler at work. `failRecordWrite` names
 * the record write (1-based, since `recordWrites` was last reset) that rejects.
 */
function countingDisk({setupRoot, stateRoot}) {
    const
        secretsDir = path.join(stateRoot, 'secrets'),
        disk       = {
            failRecordWrite: null,
            recordWrites   : 0,
            secretWrites   : [],
            handlerRuns    : () => disk.secretWrites.filter(name => name === disk.secretWrites[0]).length,
            fsModule       : {
                ...fsPromises,
                rename: async (from, to) => {
                    if (path.dirname(to) === setupRoot && to.endsWith('.json') && ++disk.recordWrites === disk.failRecordWrite) {
                        throw Object.assign(new Error('EIO: i/o error, rename'), {code: 'EIO'})
                    }

                    path.dirname(to) === secretsDir && disk.secretWrites.push(path.basename(to));

                    return fsPromises.rename(from, to)
                }
            }
        };

    return disk
}

/**
 * The broker over the pinned Brain's own recipe, record, host-effect and orchestration modules: the
 * replay guard these arms read is theirs, never a double's. Only the host is scripted — what each
 * observer reports (`observed`, read at every evaluation) and the counting disk.
 */
async function brainBacked({setupRoot = tempDir(), stateRoot = tempDir(), homeDir = tempDir(), disk = countingDisk({setupRoot, stateRoot}), observed = {}} = {}) {
    const
        real      = await loadSetupModules({runtimeRoot: BRAIN_ROOT}),
        observers = {
            desktopWake : async () => observed.desktopWake  ?? {supported: true, action: 'install and start'},
            envCarrier  : async () => observed.envCarrier   ?? {present: false, reason: 'not performed'},
            runningPlane: async () => observed.runningPlane ?? {present: false, reason: 'the compose project is not running'},
            secretFiles : async () => observed.secretFiles  ?? {present: false, reason: 'no secret files observed'},
            servedPlane : async () => observed.servedPlane  ?? {id: 'another-plane', dataRoot: '/srv/another'},
            wakeReceiver: async () => observed.wakeReceiver ?? {present: false, running: false, reason: 'not installed'}
        },
        modules   = {...real, cli: {...real.cli, productionObservers: () => observers}},
        {broker}  = createBroker({modules, setupRoot, stateRoot, homeDir, fsModule: disk.fsModule, configSourcePath: path.join(BRAIN_ROOT, CONFIG_SOURCE_PATH), prompt: async () => 'ghp_fixtureValueNeverReal0123456789abcdefgh'});

    return {broker, disk, homeDir, observed, setupRoot, stateRoot}
}

/**
 * Starts the run and consents to the preset, plane credential, and desktop wake choice.
 * @param {Object} run
 * @param {Object|null} [target=TARGET] The target bound by hand; `null` is the card's own request, which names none
 * @param {String|null} [desktopWake='enabled']
 * @returns {Promise<String>} The run's record path
 */
async function consented({broker}, target = TARGET, desktopWake = 'enabled') {
    const first = await broker.evaluate(trusted, {target});

    expect((await broker.answer(trusted, {stepId: 'preset', answer: 'local-small'})).ok).toBe(true);
    expect((await broker.credential(trusted, {stepId: 'plane-credential'})).ok).toBe(true);

    if (desktopWake !== null) {
        expect((await broker.answer(trusted, {stepId: 'desktop-wake', answer: desktopWake})).ok).toBe(true)
    }

    return first.evaluation.recordPath
}

/**
 * Runs `write-secrets` with the record write that would acknowledge it rejected: the handler ran,
 * the record on disk holds the pending receipt.
 */
async function interruptedAfterTheHandler({broker, disk}) {
    disk.recordWrites    = 0;
    disk.failRecordWrite = 2;

    const reply = await broker.effect(trusted, {effectId: 'write-secrets'});

    disk.failRecordWrite = null;

    return reply
}

const receiptsOnDisk = recordPath => JSON.parse(readFileSync(recordPath, 'utf8')).receipts.map(receipt => [receipt.effectId, receipt.outcome]);

test.describe('harness/setupBroker over the Brain\'s own modules — every operation starts from the record on disk', () => {
    test('an effect whose acknowledgement write was rejected is never replayed: the same broker reads the pending receipt back, and so does a fresh one', async () => {
        const
            run            = await brainBacked(),
            {broker, disk} = run,
            recordPath     = await consented(run);

        expect(await interruptedAfterTheHandler(run)).toEqual({ok: false, reason: 'write-secrets could not run: EIO: i/o error, rename', effectId: 'write-secrets'});
        expect(disk.handlerRuns(), 'the handler ran once').toBe(1);
        expect(receiptsOnDisk(recordPath), 'the record holds the pending receipt').toEqual([['write-secrets', 'pending']]);

        // the same broker asks again: the effect settles only by its own observation, no secret file
        // shows here, so the orchestration halts behind the unsettled row and says why
        const again = await broker.effect(trusted, {effectId: 'write-secrets'});

        expect(disk.handlerRuns(), 'never replayed by the same broker').toBe(1);
        expect(again).toEqual({ok: false, reason: "'write-secrets' was interrupted and is not settled, so nothing runs past it: no secret files observed", effectId: 'write-secrets'});
        expect(receiptsOnDisk(recordPath)).toEqual([['write-secrets', 'reconcile-required']]);

        // the shell restarted: a fresh broker over the same roots
        const restarted = await brainBacked({setupRoot: run.setupRoot, stateRoot: run.stateRoot, disk});

        await restarted.broker.effect(trusted, {effectId: 'write-secrets'});

        expect(disk.handlerRuns(), 'never replayed by a fresh broker').toBe(1);
        expect(receiptsOnDisk(recordPath)).toEqual([['write-secrets', 'reconcile-required']])
    });

    test('a consent recorded after a rejected acknowledgement write is added to the record on disk: the pending receipt stays', async () => {
        const
            run            = await brainBacked(),
            {broker, disk} = run,
            recordPath     = await consented(run);

        await interruptedAfterTheHandler(run);

        expect((await broker.answer(trusted, {stepId: 'advanced', answer: 'unfolded'})).ok).toBe(true);

        const record = JSON.parse(readFileSync(recordPath, 'utf8'));

        expect(record.consents.map(row => row.stepId)).toEqual(['preset', 'plane-credential', 'desktop-wake', 'advanced']);
        expect(receiptsOnDisk(recordPath), 'the consent did not overwrite the guard').toEqual([['write-secrets', 'pending']]);

        await broker.effect(trusted, {effectId: 'write-secrets'});

        expect(disk.handlerRuns(), 'and the effect is still never replayed').toBe(1)
    });

    test('an interrupted host-file effect whose result the host shows settles on the next request, with no plane of the target answering, and the run goes on', async () => {
        const
            run                      = await brainBacked(),
            {broker, disk, observed} = run,
            recordPath               = await consented(run);

        await interruptedAfterTheHandler(run);

        expect(receiptsOnDisk(recordPath)).toEqual([['write-secrets', 'pending']]);

        // the host shows the secret files; the default observation keeps another plane answering
        observed.secretFiles = {present: true, digest: null, problem: null};

        const next = await broker.effect(trusted, {effectId: 'write-env'});

        expect(next.ok, next.reason).toBe(true);
        expect(disk.handlerRuns(), 'write-secrets settled by observation, never run again').toBe(1);
        expect(receiptsOnDisk(recordPath)).toEqual([['write-secrets', 'accepted'], ['write-env', 'accepted']]);
        expect(JSON.parse(readFileSync(recordPath, 'utf8')).receipts[0]).toMatchObject({effectId: 'write-secrets', settledBy: 'observation'});
        expect(existsSync(path.join(run.stateRoot, 'config', 'local-agent-os.env')), 'the next effect wrote the carrier').toBe(true)
    });

    test('control: an effect whose record writes land is acknowledged, and once the host shows its result it never runs again', async () => {
        const
            run                      = await brainBacked(),
            {broker, disk, observed} = run,
            recordPath               = await consented(run);

        expect((await broker.effect(trusted, {effectId: 'write-secrets'})).ok).toBe(true);
        expect(disk.handlerRuns()).toBe(1);
        expect(receiptsOnDisk(recordPath)).toEqual([['write-secrets', 'accepted']]);

        observed.secretFiles = {present: true, digest: null, problem: null};

        const again = await broker.effect(trusted, {effectId: 'write-secrets'});

        expect(again.evaluation.steps.find(step => step.id === 'write-secrets')).toMatchObject({status: 'ok', receipt: 'accepted'});
        expect(disk.handlerRuns(), 'no second run').toBe(1)
    });

    test('a bound record that cannot be read refuses every record operation and is left as it is: no effect, no consent, no fresh run in its place', async () => {
        const
            run            = await brainBacked(),
            {broker, disk} = run,
            recordPath     = await consented(run),
            refusals       = async () => [
                (await broker.effect(trusted, {effectId: 'write-secrets'})).reason,
                (await broker.answer(trusted, {stepId: 'advanced', answer: 'unfolded'})).reason,
                (await broker.evaluate(trusted, {})).reason
            ];

        writeFileSync(recordPath, '{not json');

        expect(await refusals()).toEqual([
            expect.stringMatching(/^write-secrets could not run: the run's record could not be read \(malformed: /),
            expect.stringMatching(/^the consent was not recorded: the run's record could not be read \(malformed: /),
            expect.stringMatching(/^the recipe could not be evaluated: the run's record could not be read \(malformed: /)
        ]);
        expect(readFileSync(recordPath, 'utf8'), 'the damaged record is not overwritten').toBe('{not json');

        rmSync(recordPath);

        expect(await refusals()).toEqual([
            'write-secrets could not run: the run\'s record could not be read (absent): nothing runs over an unread record',
            'the consent was not recorded: the run\'s record could not be read (absent): nothing runs over an unread record',
            'the recipe could not be evaluated: the run\'s record could not be read (absent): nothing runs over an unread record'
        ]);
        expect(disk.handlerRuns(), 'nothing ran').toBe(0);
        expect(readdirSync(run.setupRoot).filter(name => name.endsWith('.json')), 'no fresh run took its place').toEqual([])
    });

    test('a fresh run binds a new record for the target and names the run it retires: the retired record stays as it was, nothing is replayed, and a later boot resumes the new run', async () => {
        const run = await brainBacked(), {broker, disk} = run, recordPath = await consented(run);

        await interruptedAfterTheHandler(run);

        const
            retiredRunId = path.basename(recordPath, '.json'),
            stuck        = await broker.evaluate(trusted, {}),
            retired      = readFileSync(recordPath, 'utf8'),
            fresh        = await broker.evaluate(trusted, {target: TARGET, fresh: true}),
            status       = (reply, id) => reply.evaluation.steps.find(step => step.id === id).status;

        expect(status(stuck, 'write-secrets')).toBe('reconcile-required');
        expect(fresh).toMatchObject({ok: true, retiredRunId});
        expect(fresh.evaluation.runId).not.toBe(retiredRunId);
        expect([status(fresh, 'preset'), status(fresh, 'write-secrets')], 'the fresh run asks again and holds no receipt').toEqual(['pending', 'pending']);
        expect(readFileSync(recordPath, 'utf8'), 'the retired record is not rewritten').toBe(retired);
        expect(JSON.parse(readFileSync(fresh.evaluation.recordPath, 'utf8'))).toMatchObject({runId: fresh.evaluation.runId, consents: [], receipts: [], history: []});
        expect(disk.handlerRuns(), 'no effect ran for the fresh run').toBe(1);

        expect((await broker.answer(trusted, {stepId: 'preset', answer: 'local-small'})).evaluation.runId).toBe(fresh.evaluation.runId);
        expect(readFileSync(recordPath, 'utf8'), 'the retired record took no consent').toBe(retired);

        const later = await brainBacked({setupRoot: run.setupRoot, stateRoot: run.stateRoot});

        expect((await later.broker.evaluate(trusted, {})).evaluation.runId, 'a later boot resumes the fresh run').toBe(fresh.evaluation.runId);
        expect(await (await brainBacked()).broker.evaluate(trusted, {target: TARGET, fresh: true}), 'nothing on disk: nothing retired').toMatchObject({ok: true, retiredRunId: null})
    });

    test('a fresh run is the one request a broker answers over a record it cannot read, and the damaged record is left as it is', async () => {
        const run = await brainBacked(), {broker} = run, recordPath = await consented(run);

        writeFileSync(recordPath, '{not json');

        expect((await broker.evaluate(trusted, {})).ok).toBe(false);

        const fresh = await broker.evaluate(trusted, {target: TARGET, fresh: true});

        expect(fresh).toMatchObject({ok: true, retiredRunId: path.basename(recordPath, '.json')});
        expect(readFileSync(recordPath, 'utf8')).toBe('{not json');
        expect((await broker.answer(trusted, {stepId: 'preset', answer: 'local-small'})).ok, 'the run takes consents again').toBe(true)
    });

    test('a fresh run whose record write the host rejects binds nothing, and a fresh that is not a boolean starts nothing', async () => {
        const run = await brainBacked(), {broker, disk} = run, recordPath = await consented(run), records = () => readdirSync(run.setupRoot).filter(name => name.endsWith('.json'));

        disk.recordWrites    = 0;
        disk.failRecordWrite = 1;

        const rejected = await broker.evaluate(trusted, {target: TARGET, fresh: true});

        disk.failRecordWrite = null;

        expect(rejected.ok).toBe(false);
        expect(rejected.reason).toMatch(/^the recipe could not be evaluated: EIO/);
        expect(rejected).not.toHaveProperty('retiredRunId');

        for (const fresh of ['true', 1, null]) {
            expect(await broker.evaluate(trusted, {target: TARGET, fresh})).toEqual({ok: false, reason: 'fresh is a boolean: true starts a new run'})
        }

        expect(records(), 'no second record').toEqual([path.basename(recordPath)]);
        expect((await broker.evaluate(trusted, {})).evaluation.runId, 'the broker still holds the run it had').toBe(path.basename(recordPath, '.json'))
    })
});

const rowOf = (reply, id) => reply.evaluation?.steps.find(step => step.id === id) ?? null;

/**
 * Runs the host effects, so the witness row is the next to act on.
 * @param {Object} run
 * @returns {Promise<void>}
 */
async function toTheWitness({broker}) {
    for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver']) {
        expect(rowOf(await broker.effect(trusted, {effectId}), effectId), effectId).toMatchObject({status: 'ok'})
    }
}

test.describe('harness/setupBroker over the pinned recipe — the run to done, with nothing real behind it', () => {
    test('the card\'s own cold request names no target and binds the plane its profile declares; verify answers the run while its recall has not landed, and done is ok over one witness write', async () => {
        const
            run                      = await pinnedSetupHost(),
            {broker, profile, world} = run,
            recordPath               = await consented(run, null),
            record                   = JSON.parse(readFileSync(recordPath, 'utf8'));

        expect(profile.planeId, 'the pinned layout declares a plane').toBeTruthy();
        expect(record.target, 'the run is bound to it, with nothing bound by hand').toEqual(profile);
        expect(record.history, 'bound when it was created: a first run retires nothing').toEqual([]);

        for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver']) {
            expect(rowOf(await broker.effect(trusted, {effectId}), effectId), effectId).toMatchObject({status: 'ok'})
        }

        expect(world.commands.filter(command => command.startsWith('docker compose -p ')).length, 'single compose-up invocation without retired publication restarts').toBe(1);

        // the witness is written and read back; its recall has not landed
        const waiting = await broker.effect(trusted, {effectId: 'verify'});

        expect(waiting.ok, 'an effect that ran and waits answers the run, not a refusal').toBe(true);
        expect(rowOf(waiting, 'verify')).toMatchObject({status: 'pending', reason: expect.stringContaining('the plane\'s semantic recall did not return it yet')});
        expect(rowOf(waiting, 'done')).toMatchObject({status: 'pending', reason: expect.stringContaining('the witness was not recalled yet')});

        world.recallLands = true;

        const landed = await broker.effect(trusted, {effectId: 'verify'});

        expect(rowOf(landed, 'verify')).toMatchObject({status: 'ok'});
        expect(rowOf(landed, 'done')).toMatchObject({status: 'ok', reason: expect.stringContaining('recalled through the served plane')});

        // a plain run never writes an accepted witness again
        await broker.effect(trusted, {effectId: 'verify'});

        expect(world.rows.length, 'one witness write').toBe(1)
    });

    test('connect hands the kept token and the run\'s address to the plane broker, only once the closing row is ok, and no reply carries the token (#1452 AC-2, AC-4)', async () => {
        const
            handed                   = [],
            run                      = await pinnedSetupHost({connectPlane: async request => { handed.push(request); return {ok: true, reason: null, relaunching: true} }}),
            {broker, profile, world} = run;

        await consented(run, null);
        expect(await broker.connect(trusted), 'nothing has run').toEqual({ok: false, reason: 'not-finished', relaunching: false});

        await toTheWitness(run);
        await broker.effect(trusted, {effectId: 'verify'});
        expect(await broker.connect(trusted), 'the first memory has not turned up').toEqual({ok: false, reason: 'not-finished', relaunching: false});
        expect(handed, 'the token stayed where it was').toEqual([]);

        world.recallLands = true;

        const
            landed = await broker.effect(trusted, {effectId: 'verify'}),
            reply  = await broker.connect(trusted, {bearer: 'ghp_fromTheCard', planeBase: 'https://elsewhere.example'});

        expect(rowOf(landed, 'done').status).toBe('ok');
        expect(reply).toEqual({ok: true, reason: null, relaunching: true});
        expect(handed, 'main\'s own answers, whatever the card sends').toEqual([{bearer: 'ghp_fixtureValueNeverReal0123456789', planeBase: profile.endpoint, route: '/fleet/add-agent'}]);

        rmSync(rowOf(landed, 'plane-credential').answer);
        expect((await broker.connect(trusted)).ok, 'the token\'s file is gone').toBe(false);
        expect(handed).toHaveLength(1)
    });

    test('a refused witness write: the row fails in the plane\'s words and names a new attempt; a plain run writes nothing, the new attempt writes once under its own marker and keeps the old one', async () => {
        const
            run             = await pinnedSetupHost(),
            {broker, world} = run,
            recordPath      = await consented(run, null),
            section         = () => JSON.parse(readFileSync(recordPath, 'utf8')).verification;

        await toTheWitness(run);

        world.refuseWrite = true;

        const refused = await broker.effect(trusted, {effectId: 'verify'});

        expect(refused.ok, 'the effect ran: the run is the answer').toBe(true);
        expect(rowOf(refused, 'verify')).toMatchObject({status: 'failed', reason: expect.stringContaining('the plane refused the witness write'), exits: ['new-attempt'], duplicatePossible: false});

        world.refuseWrite = false;
        await broker.effect(trusted, {effectId: 'verify'});

        expect(world.rows.length, 'a refused witness is never written again without the operator\'s new attempt').toBe(0);

        const
            refusedMarker = section().attempt.marker,
            again         = await broker.effect(trusted, {effectId: 'verify', newAttempt: true});

        expect(again.ok).toBe(true);
        expect(world.rows.length, 'the new attempt wrote once').toBe(1);
        expect(section().attempt.marker, 'under a marker of its own').not.toBe(refusedMarker);
        expect(section().priorAttempts.map(attempt => attempt.marker), 'and the refused attempt is kept').toEqual([refusedMarker]);
        expect(world.rows[0].prompt).toContain(section().attempt.marker)
    });

    test('a lost acknowledgement: re-check is the effect without a new attempt and writes nothing; once a search did not find the row the new attempt is named beside it, with the Brain\'s warning, and writes once', async () => {
        const
            run             = await pinnedSetupHost(),
            {broker, world} = run;

        await consented(run, null);
        await toTheWitness(run);

        world.dropWrite = true;

        expect(rowOf(await broker.effect(trusted, {effectId: 'verify'}), 'verify')).toMatchObject({status: 'reconcile-required', exits: ['resume'], duplicatePossible: false});
        // a plain evaluation never searches the plane: the row stays as it is
        expect(rowOf(await broker.evaluate(trusted, {}), 'verify')).toMatchObject({exits: ['resume']});

        const searched = rowOf(await broker.effect(trusted, {effectId: 'verify'}), 'verify');

        expect(searched).toMatchObject({status: 'reconcile-required', exits: ['resume', 'new-attempt'], duplicatePossible: true, reason: expect.stringContaining('consent to a new attempt writes a second row')});
        expect(world.rows.length, 're-check wrote nothing').toBe(0);

        world.dropWrite   = false;
        world.recallLands = true;

        expect(rowOf(await broker.effect(trusted, {effectId: 'verify', newAttempt: true}), 'done')).toMatchObject({status: 'ok'});
        expect(world.rows.length, 'one write').toBe(1)
    });

    test('newAttempt is refused by name wherever the evaluated row does not name it, and nothing runs: another effect, the witness before its first attempt, the accepted witness; a value that is not true is no new attempt', async () => {
        const
            run             = await pinnedSetupHost(),
            {broker, world} = run,
            recordPath      = await consented(run, null),
            refusal         = effectId => ({ok: false, reason: `new-attempt: '${effectId}' does not name a new attempt as its exit, so nothing runs`, effectId});

        expect(await broker.effect(trusted, {effectId: 'write-secrets', newAttempt: true})).toEqual(refusal('write-secrets'));
        expect(receiptsOnDisk(recordPath), 'no receipt moved').toEqual([]);
        expect(existsSync(path.join(run.stateRoot, 'secrets')), 'no secret file').toBe(false);

        await toTheWitness(run);

        expect(await broker.effect(trusted, {effectId: 'verify', newAttempt: true}), 'before a first attempt the row names run').toEqual(refusal('verify'));
        expect(world.rows.length).toBe(0);

        world.recallLands = true;

        // not `true`: a plain run
        expect(rowOf(await broker.effect(trusted, {effectId: 'verify', newAttempt: 'yes'}), 'verify')).toMatchObject({status: 'ok', exits: []});
        expect(await broker.effect(trusted, {effectId: 'verify', newAttempt: true}), 'an accepted witness names no exit').toEqual(refusal('verify'));
        expect(world.rows.length, 'one witness row, never a second').toBe(1)
    });

    test('an effect runs for what its consent was given on: once an answer changed, the older fingerprint is refused and nothing runs; the same answers keep it from step to step', async () => {
        const
            run          = await pinnedSetupHost(),
            {broker}     = run,
            recordPath   = await consented(run, null),
            evaluate     = async () => (await broker.evaluate(trusted, {})).evaluation,
            shown        = (await evaluate()).fingerprint,
            afterSecrets = await broker.effect(trusted, {effectId: 'write-secrets', fingerprint: shown});

        expect(shown).toMatch(/^[a-f0-9]{64}$/);
        expect(rowOf(afterSecrets, 'write-secrets')).toMatchObject({status: 'ok'});
        expect(afterSecrets.evaluation.fingerprint, 'a step that ran changes no answer').toBe(shown);

        await broker.answer(trusted, {stepId: 'desktop-wake', answer: 'declined'});

        const receipts = receiptsOnDisk(recordPath);

        expect(await broker.effect(trusted, {effectId: 'write-env', fingerprint: shown})).toEqual({
            effectId: 'write-env',
            ok      : false,
            reason  : 'steps-changed: an answer or the target changed since this step was shown, so nothing runs'
        });
        expect(receiptsOnDisk(recordPath), 'no receipt moved').toEqual(receipts);

        const {fingerprint} = await evaluate();

        expect(fingerprint).not.toBe(shown);
        expect(rowOf(await broker.effect(trusted, {effectId: 'write-env', fingerprint}), 'write-env')).toMatchObject({status: 'ok'});

        // another run over the same answers is another consent
        expect((await broker.evaluate(trusted, {fresh: true})).evaluation.fingerprint).not.toBe(fingerprint)
    });

    test('a report that moved nothing stays a refusal in the orchestration\'s words: a preset the config does not carry writes no file and no receipt', async () => {
        const emptyConfig = path.join(tempDir(), 'configBase.mjs');

        writeFileSync(emptyConfig, 'export default {};\n');

        const
            run        = await pinnedSetupHost({configSourcePath: emptyConfig}),
            recordPath = await consented(run);

        expect(await run.broker.effect(trusted, {effectId: 'write-secrets'})).toEqual({ok: false, reason: expect.stringContaining('refused before any write'), effectId: 'write-secrets'});
        expect(receiptsOnDisk(recordPath)).toEqual([]);
        expect(existsSync(path.join(run.stateRoot, 'secrets')), 'no secret file').toBe(false);
        expect(run.world.commands).toEqual([])
    });

    test('a host that already runs a plane is read and never written: its env file, its secret files and its running project make the three host effects ok by observation, and a forced call changes nothing', async () => {
        const
            setupRoot  = tempDir(),
            stateRoot  = tempDir(),
            homeDir    = tempDir(),
            envFile    = path.join(stateRoot, 'config', 'local-agent-os.env'),
            secretsDir = path.join(stateRoot, 'secrets'),
            recordsDir = path.join(stateRoot, 'wake-receiver', 'records'),
            rosterDir  = path.join(stateRoot, 'tenant-family-roster'),
            initialEnv = `NEO_PLANE_ID=the-live-plane\nNEO_WAKE_RECEIVER_RECORDS_HOST_DIR=${recordsDir}\nNEO_TENANT_FAMILY_ROSTER_HOST_DIR=${rosterDir}\n`;

        mkdirSync(path.dirname(envFile), {recursive: true});
        mkdirSync(secretsDir, {mode: 0o700, recursive: true});
        mkdirSync(path.dirname(recordsDir), {mode: 0o700, recursive: true});
        mkdirSync(recordsDir, {mode: 0o700, recursive: true});
        mkdirSync(rosterDir, {mode: 0o700, recursive: true});
        writeFileSync(envFile, initialEnv, {mode: 0o600});

        for (const name of ['fleet-plane-token', 'mcp-auth-token']) {
            writeFileSync(path.join(secretsDir, name), `the live ${name}`, {mode: 0o600})
        }

        const run = await pinnedSetupHost({setupRoot, stateRoot, homeDir, running: true, served: {id: 'the-live-plane', dataRoot: '/srv/live'}});

        await consented(run);

        for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge']) {
            expect(rowOf(await run.broker.effect(trusted, {effectId}), effectId), effectId).toMatchObject({status: 'ok', reason: 'observed; not performed by this run'})
        }

        expect(rowOf(await run.broker.evaluate(trusted, {}), 'served-plane')).toMatchObject({status: 'failed', reason: expect.stringContaining('a different plane is answering')});
        expect(readFileSync(envFile, 'utf8'), 'the env file is as it was').toBe(initialEnv);
        expect(readFileSync(path.join(secretsDir, 'fleet-plane-token'), 'utf8'), 'so is the plane token').toBe('the live fleet-plane-token');
        expect(run.world.commands, 'no command reached the host').toEqual([])
    });

    test('the scripted host flatters no target: the plane that comes up is the profile\'s, the host commands are recorded and never run, and every file lands under the run\'s temp roots', async () => {
        const run = await pinnedSetupHost();

        await consented(run);

        for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge']) {
            expect((await run.broker.effect(trusted, {effectId})).ok, effectId).toBe(true)
        }

        // bound by hand to another id, the run reads the profile's plane as a different one
        expect(rowOf(await run.broker.evaluate(trusted, {}), 'served-plane')).toMatchObject({status: 'failed', reason: "served plane id is 'neo-local-canonical', expected 'plane-a': a different plane is answering"});
        expect((await run.broker.effect(trusted, {effectId: 'start-wake-receiver'})).ok, 'receiver waits behind mismatched served-plane').toBe(false);
        const changing = hostChanges(run.world.commands);

        expect(changing).toHaveLength(1);
        expect(changing[0]).toMatch(/^docker compose -p neo-local-agent-os --env-file .+ up -d --wait$/);
        expect(changing[0]).toContain(path.join(run.stateRoot, 'config', 'local-agent-os.env'));
        expect(readdirSync(path.join(run.stateRoot, 'secrets')).length, 'the secret files are in the temp state root').toBeGreaterThan(0);
        expect(readdirSync(run.setupRoot).some(name => name.endsWith('.json')), 'the record is in the temp setup root').toBe(true);

        // a later boot resumes that record: a request that names nothing keeps its binding, never the profile's
        const resumed = await pinnedSetupHost({setupRoot: run.setupRoot, stateRoot: run.stateRoot, homeDir: run.homeDir});

        expect((await resumed.broker.evaluate(trusted, {target: null})).evaluation.target).toEqual(TARGET)
    });

    test('declining desktop-wake on darwin and running on linux both skip start-wake-receiver, bind wake-receiver-disabled, and reach done without touching LaunchAgents', async () => {
        const declined = await pinnedSetupHost({platform: 'darwin'});

        await consented(declined, null, 'declined');
        declined.world.recallLands = true;

        for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'verify']) {
            expect((await declined.broker.effect(trusted, {effectId})).ok, `declined:${effectId}`).toBe(true)
        }

        const declinedEval = await declined.broker.evaluate(trusted, {});

        expect(rowOf(declinedEval, 'start-wake-receiver')).toMatchObject({status: 'ok', skipped: true});
        expect(rowOf(declinedEval, 'done')).toMatchObject({status: 'ok'});
        expect(existsSync(path.join(declined.stateRoot, 'wake-receiver-disabled', 'records'))).toBe(true);
        expect(existsSync(path.join(declined.homeDir, 'Library'))).toBe(false);
        expect(declined.world.commands.some(cmd => cmd.startsWith('launchctl'))).toBe(false);

        const linux = await pinnedSetupHost({platform: 'linux'});

        await consented(linux, null, null);
        linux.world.recallLands = true;

        for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'verify']) {
            expect((await linux.broker.effect(trusted, {effectId})).ok, `linux:${effectId}`).toBe(true)
        }

        const linuxEval = await linux.broker.evaluate(trusted, {});

        expect(rowOf(linuxEval, 'desktop-wake')).toMatchObject({status: 'ok', skipped: true});
        expect(rowOf(linuxEval, 'start-wake-receiver')).toMatchObject({status: 'ok', skipped: true});
        expect(rowOf(linuxEval, 'done')).toMatchObject({status: 'ok'});
        expect(existsSync(path.join(linux.stateRoot, 'wake-receiver-disabled', 'records'))).toBe(true);
        expect(existsSync(path.join(linux.homeDir, 'Library'))).toBe(false)
    });

    test('effect passes no retired publication hook to performEffects and leaks no consented secret across IPC', async () => {
        const
            {modules}       = fakeModules(),
            secret          = 'ghp_planeWitnessSecretNeverCrossesIpc987654',
            seenEffectCalls = [];

        modules.orchestration.performEffects = async call => {
            seenEffectCalls.push(call);

            const next = {...call.record, receipts: [...call.record.receipts, ...call.effectIds.map(effectId => ({effectId, outcome: 'accepted'}))]};

            writeFileSync(call.recordPath, JSON.stringify(next));

            return next
        };

        const {broker} = createBroker({modules, prompt: async () => secret});

        await broker.evaluate(trusted, {target: {endpoint: 'http://127.0.0.1:3102', planeId: 'plane-pub', dataRoot: '/srv/pub'}});
        const credReply = await broker.credential(trusted, {stepId: 'plane-credential'});

        expect(credReply.ok).toBe(true);
        expect(JSON.stringify(credReply)).not.toContain(secret);

        const okReply = await broker.effect(trusted, {effectId: 'compose-up'});

        expect(okReply.ok).toBe(true);
        expect(JSON.stringify(okReply)).not.toContain(secret);
        expect(seenEffectCalls).toHaveLength(1);
        expect(seenEffectCalls[0]).not.toHaveProperty('publication')
    });

    test('cold setup settles write-env and compose-up to ok without leaking secrets; a fresh-run update rewrites .env and recomposes cleanly', async () => {
        const
            run          = await pinnedSetupHost(),
            {broker}     = run,
            envFile      = path.join(run.stateRoot, 'config', 'local-agent-os.env');

        await consented(run, null);

        expect(rowOf(await broker.effect(trusted, {effectId: 'write-secrets'}), 'write-secrets')).toMatchObject({status: 'ok'});
        expect(rowOf(await broker.effect(trusted, {effectId: 'write-env'}), 'write-env')).toMatchObject({status: 'ok'});

        const composed = await broker.effect(trusted, {effectId: 'compose-up'});

        expect(composed.ok, composed.reason).toBe(true);
        expect(rowOf(composed, 'write-env')).toMatchObject({status: 'ok'});
        expect(rowOf(composed, 'compose-up')).toMatchObject({status: 'ok'});
        expect(JSON.stringify(composed)).not.toContain('ghp_fixtureValueNeverReal');

        // Fresh-run update changing a host setting (desktop-wake enabled -> declined): write-env rewrites the
        // carrier and compose-up recomposes cleanly with the updated setting
        const fresh = await broker.evaluate(trusted, {fresh: true});

        expect(fresh.ok, fresh.reason).toBe(true);
        expect((await broker.answer(trusted, {stepId: 'preset', answer: 'local-small'})).ok).toBe(true);
        expect((await broker.credential(trusted, {stepId: 'plane-credential'})).ok).toBe(true);
        expect((await broker.answer(trusted, {stepId: 'desktop-wake', answer: 'declined'})).ok).toBe(true);
        expect(rowOf(await broker.effect(trusted, {effectId: 'write-secrets'}), 'write-secrets')).toMatchObject({status: 'ok'});

        const updatedEnv = await broker.effect(trusted, {effectId: 'write-env'});

        expect(updatedEnv.ok, updatedEnv.reason).toBe(true);
        expect(rowOf(updatedEnv, 'write-env')).toMatchObject({status: 'ok', receipt: 'accepted'});

        const updatedCompose = await broker.effect(trusted, {effectId: 'compose-up'});

        expect(updatedCompose.ok, updatedCompose.reason).toBe(true);
        expect(rowOf(updatedCompose, 'write-env')).toMatchObject({status: 'ok'});
        expect(rowOf(updatedCompose, 'compose-up')).toMatchObject({status: 'ok', receipt: 'accepted'});
        expect(readFileSync(envFile, 'utf8')).toContain('wake-receiver-disabled')
    });

    test('blocked earlier effect performs zero host changes and failed compose-up moves its receipt to failed', async () => {
        const blocked = await pinnedSetupHost();

        await consented(blocked, null);

        const early = await blocked.broker.effect(trusted, {effectId: 'compose-up'});

        expect(early.ok).toBe(false);
        expect(hostChanges(blocked.world.commands)).toEqual([]);

        const failed = await pinnedSetupHost();

        await consented(failed, null);

        expect(rowOf(await failed.broker.effect(trusted, {effectId: 'write-secrets'}), 'write-secrets')).toMatchObject({status: 'ok'});
        expect(rowOf(await failed.broker.effect(trusted, {effectId: 'write-env'}), 'write-env')).toMatchObject({status: 'ok'});

        failed.world.failCompose = true;

        const composeFailed = await failed.broker.effect(trusted, {effectId: 'compose-up'});

        expect(composeFailed.ok, 'failed compose-up moved its receipt and answers the evaluated run').toBe(true);
        expect(rowOf(composeFailed, 'compose-up')).toMatchObject({status: 'failed'});
        expect(hostChanges(failed.world.commands)).toHaveLength(1)
    })
});

/**
 * @summary Wraps {@link pinnedSetupHost} with a monotonic wall-anchored launch clock and `onPersistence`
 * collector so real `verifyEffect.mjs` records flow directly into `readFirstPersistence` and
 * `buildFirstPersistenceReceipt`.
 * @param {Object} [options={}]
 * @returns {Promise<Object>}
 */
async function observedVerifyHost({bootEpochMs = 1_760_000_000_000, initialClock = 1000, launchProfile = 'packaged-product', fixture = false, ...rest} = {}) {
    const
        clock     = {ms: initialClock},
        launchClk = createLaunchClock({bootEpochMs, uptimeMs: () => clock.ms}),
        snapshots = [],
        host      = await pinnedSetupHost({platform: 'linux', ...rest, now: launchClk.now, onPersistence: snapshot => snapshots.push(snapshot)}),
        latestReceipt = ({firstPaint = null} = {}) => {
            const last = snapshots.at(-1) ?? {};

            return buildFirstPersistenceReceipt({
                bootEpochMs  : launchClk.bootEpochMs,
                candidate    : {digest: 'f'.repeat(64), electronVersion: '43.8.1', owners: {}, source: 'packaged'},
                evaluation   : last.evaluation ?? null,
                firstPaint,
                fixture,
                launchProfile,
                machine      : collectMachineProvenance(),
                record       : last.record ?? null,
                refusalReason: last.refusalReason ?? null
            })
        };

    return {...host, bootEpochMs: launchClk.bootEpochMs, clock, latestReceipt, snapshots}
}

async function prepareToVerify(run) {
    await consented(run, null, null);

    for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge']) {
        expect(rowOf(await run.broker.effect(trusted, {effectId}), effectId), effectId).toMatchObject({status: 'ok'})
    }
}

test.describe('harness/setupBroker + readFirstPersistence over real pinned Brain verifyEffect.mjs', () => {
    test('cold two-step verify reads T1 < T2 straight from the setup record, ignores skewed memory.at, and stays stable on repeat verify', async () => {
        const run = await observedVerifyHost();

        await prepareToVerify(run);

        run.world.skewedTimestamp = '2020-01-01T00:00:00.000Z';
        run.world.onAddMemory     = () => { run.clock.ms = 4200 };
        run.world.recallLands     = false;

        const first = await run.broker.effect(trusted, {effectId: 'verify'});

        expect(Object.keys(first).sort()).toEqual(['evaluation', 'ok']);
        expect(first.ok).toBe(true);
        expect(rowOf(first, 'verify')).toMatchObject({status: 'pending'});
        expect(run.latestReceipt({firstPaint: {firstPaintMs: 910}})).toMatchObject({
            classification        : 'fresh',
            coldWarmState         : 'cold',
            firstPaintMs          : 910,
            firstPersistMs        : 4200,
            verifiedFirstPersistMs: null,
            measured              : true,
            verified              : false,
            publishable           : false,
            witness               : {planeMemoryAt: '2020-01-01T00:00:00.000Z'}
        });

        run.world.recallLands = true;
        run.world.onRecall    = () => { run.clock.ms = 7900 };

        const second = await run.broker.effect(trusted, {effectId: 'verify'});

        expect(second.ok).toBe(true);
        expect(rowOf(second, 'done')).toMatchObject({status: 'ok'});

        const verified = run.latestReceipt({firstPaint: {firstPaintMs: 910}});

        expect(verified).toMatchObject({
            classification        : 'fresh',
            coldWarmState         : 'cold',
            doneStatus            : 'ok',
            preset                : 'local-small',
            firstPaintMs          : 910,
            firstPersistMs        : 4200,
            verifiedFirstPersistMs: 7900,
            measured              : true,
            verified              : true,
            publishable           : true,
            publishableUnmet      : [],
            refusalReason         : null,
            witness               : {memoryId: 'witness-1', planeMemoryAt: '2020-01-01T00:00:00.000Z', priorAttemptCount: 0}
        });

        // Repeat no-op verify leaves the record untouched and reads the identical timings
        run.clock.ms = 12_000;
        await run.broker.effect(trusted, {effectId: 'verify'});
        expect(run.latestReceipt()).toMatchObject({
            classification        : 'fresh',
            firstPersistMs        : 4200,
            verifiedFirstPersistMs: 7900,
            publishable           : true
        })
    });

    test('cross-launch resumed recall classifies resumed + warm, and a later launch over an accepted record classifies history-only', async () => {
        const launch1 = await observedVerifyHost({bootEpochMs: 1_760_000_000_000});

        await prepareToVerify(launch1);
        launch1.world.onAddMemory = () => { launch1.clock.ms = 3000 };
        launch1.world.recallLands = false;
        expect((await launch1.broker.effect(trusted, {effectId: 'verify'})).ok).toBe(true);
        expect(launch1.latestReceipt().firstPersistMs).toBe(3000);

        // Launch 2 (+1h) resumes and lands recall only
        const launch2 = await observedVerifyHost({
            bootEpochMs : 1_760_003_600_000,
            setupRoot   : launch1.setupRoot,
            stateRoot   : launch1.stateRoot,
            homeDir     : launch1.homeDir,
            forge       : launch1.forge,
            rows        : launch1.world.rows,
            running     : true,
            initialClock: 5500
        });

        launch2.world.recallLands = true;
        expect((await launch2.broker.effect(trusted, {effectId: 'verify'})).ok).toBe(true);
        expect(launch2.latestReceipt()).toMatchObject({
            classification        : 'resumed',
            coldWarmState         : 'warm',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        });

        // Launch 3 (+2h) evaluates the already-accepted record without writing
        const launch3 = await observedVerifyHost({
            bootEpochMs: 1_760_007_200_000,
            setupRoot  : launch1.setupRoot,
            stateRoot  : launch1.stateRoot,
            homeDir    : launch1.homeDir,
            forge      : launch1.forge,
            rows       : launch1.world.rows,
            running    : true
        });

        expect((await launch3.broker.evaluate(trusted, {})).ok).toBe(true);
        expect(launch1.world.rows).toHaveLength(1);
        expect(launch3.latestReceipt()).toMatchObject({
            classification        : 'history-only',
            coldWarmState         : 'warm',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            publishable           : false
        })
    });

    test('dropped ack -> unreachable, readback adoption -> adopted, and a subsequent launch -> history-only (never adopted)', async () => {
        const launch1 = await observedVerifyHost({bootEpochMs: 1_760_000_000_000});

        await prepareToVerify(launch1);
        launch1.world.dropAckAfterWrite = true;
        launch1.world.onAddMemory       = () => { launch1.clock.ms = 3500 };

        expect(rowOf(await launch1.broker.effect(trusted, {effectId: 'verify'}), 'verify')).toMatchObject({status: 'reconcile-required'});
        expect(launch1.latestReceipt()).toMatchObject({
            classification        : 'unreachable',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            publishable           : false
        });

        // Launch 2 (+1h) adopts the row from readback and recalls it
        const launch2 = await observedVerifyHost({
            bootEpochMs : 1_760_003_600_000,
            setupRoot   : launch1.setupRoot,
            stateRoot   : launch1.stateRoot,
            homeDir     : launch1.homeDir,
            forge       : launch1.forge,
            rows        : launch1.world.rows,
            running     : true,
            initialClock: 6200
        });

        launch2.world.recallLands = true;
        expect(rowOf(await launch2.broker.effect(trusted, {effectId: 'verify'}), 'done')).toMatchObject({status: 'ok'});
        expect(launch2.latestReceipt()).toMatchObject({
            classification        : 'adopted',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            publishable           : false
        });

        // Launch 3 (+2h) reads that already-accepted adopted record: history-only MUST precede adopted
        const launch3 = await observedVerifyHost({
            bootEpochMs: 1_760_007_200_000,
            setupRoot  : launch1.setupRoot,
            stateRoot  : launch1.stateRoot,
            homeDir    : launch1.homeDir,
            forge      : launch1.forge,
            rows       : launch1.world.rows,
            running    : true
        });

        expect((await launch3.broker.evaluate(trusted, {})).ok).toBe(true);
        expect(readFirstPersistence(launch3.snapshots.at(-1).record, launch3.bootEpochMs)).toEqual({
            classification        : 'history-only',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null
        });
        expect(launch3.latestReceipt()).toMatchObject({
            classification        : 'history-only',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            publishable           : false
        })
    });

    test('refused witness write recovers as fresh on explicit newAttempt: true with priorAttemptCount: 1', async () => {
        const run = await observedVerifyHost();

        await prepareToVerify(run);
        run.world.refuseWrite = true;

        expect(rowOf(await run.broker.effect(trusted, {effectId: 'verify'}), 'verify')).toMatchObject({status: 'failed', exits: ['new-attempt']});
        expect(run.latestReceipt()).toMatchObject({
            classification        : 'refused',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            publishable           : false,
            refusalReason         : expect.stringContaining('403')
        });

        run.world.refuseWrite = false;
        run.world.recallLands = true;
        run.world.onAddMemory = () => { run.clock.ms = 5100 };
        run.world.onRecall    = () => { run.clock.ms = 5600 };

        expect(rowOf(await run.broker.effect(trusted, {effectId: 'verify', newAttempt: true}), 'done')).toMatchObject({status: 'ok'});
        expect(run.latestReceipt()).toMatchObject({
            classification        : 'fresh',
            firstPersistMs        : 5100,
            verifiedFirstPersistMs: 5600,
            measured              : true,
            verified              : true,
            publishable           : true,
            refusalReason         : null,
            witness               : {priorAttemptCount: 1}
        })
    });

    test('pre-existing running plane is classified warm (never publishable) and untrusted senders never trigger onPersistence', async () => {
        const
            setupRoot  = tempDir(),
            stateRoot  = tempDir(),
            homeDir    = tempDir(),
            envFile    = path.join(stateRoot, 'config', 'local-agent-os.env'),
            secretsDir = path.join(stateRoot, 'secrets'),
            recordsDir = path.join(stateRoot, 'wake-receiver-disabled', 'records'),
            rosterDir  = path.join(stateRoot, 'tenant-family-roster');

        mkdirSync(path.dirname(envFile), {recursive: true});
        mkdirSync(secretsDir, {mode: 0o700, recursive: true});
        mkdirSync(recordsDir, {mode: 0o700, recursive: true});
        mkdirSync(rosterDir, {mode: 0o700, recursive: true});
        writeFileSync(envFile, `NEO_PLANE_ID=neo-local-canonical\nNEO_WAKE_RECEIVER_RECORDS_HOST_DIR=${recordsDir}\nNEO_TENANT_FAMILY_ROSTER_HOST_DIR=${rosterDir}\n`, {mode: 0o600});

        for (const name of ['fleet-plane-token', 'mcp-auth-token']) {
            writeFileSync(path.join(secretsDir, name), `pre-existing ${name}`, {mode: 0o600})
        }

        const run = await observedVerifyHost({setupRoot, stateRoot, homeDir, running: true});

        await expect(run.broker.evaluate({sender: 'forged'}, {})).rejects.toThrow('shell-setup-evaluate: untrusted sender');
        await expect(run.broker.effect({sender: 'forged'}, {effectId: 'verify'})).rejects.toThrow('shell-setup-effect: untrusted sender');
        expect(run.snapshots).toEqual([]);

        await consented(run, null, null);
        run.world.recallLands = true;
        run.world.onAddMemory = () => { run.clock.ms = 2400 };
        run.world.onRecall    = () => { run.clock.ms = 2900 };

        expect(rowOf(await run.broker.effect(trusted, {effectId: 'verify'}), 'done')).toMatchObject({status: 'ok'});
        expect(run.latestReceipt()).toMatchObject({
            classification        : 'fresh',
            coldWarmState         : 'warm',
            firstPersistMs        : 2400,
            verifiedFirstPersistMs: 2900,
            measured              : true,
            verified              : true,
            publishable           : false
        })
    })
});

test.describe('harness/setupBroker — AC-2 packaged runtime forwarding & isolated staged Create', () => {
    const
        genId    = 'a'.repeat(64),
        digest   = 'b'.repeat(64),
        genDir   = `/owned/runtime/${genId}`,
        genPin   = Object.freeze({
            id           : genId,
            directory    : genDir,
            runtimeRoot  : `${genDir}/host.runtime/Contents/Resources/organism`,
            executable   : `${genDir}/host.runtime/Contents/MacOS/Neo Harness`,
            payloadDigest: digest
        }),
        validRuntime = Object.freeze({
            runtimeRoot: genPin.runtimeRoot,
            executable : genPin.executable,
            generation : genPin,
            env        : Object.freeze({ELECTRON_RUN_AS_NODE: '1'})
        });

    test('forwards packaged runtime verbatim into cli.hostLayout only when packaged and provided, and refuses incomplete packaged runtime inputs before writing on start-wake-receiver', async () => {
        const
            seenLayouts = [],
            {modules}   = fakeModules();

        modules.orchestration.EFFECT_ORDER = ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver'];
        modules.cli.hostLayout = options => {
            seenLayouts.push(options);

            return {envFile: path.join(options.stateRoot, 'config', 'local-agent-os.env'), secretsDir: path.join(options.stateRoot, 'secrets')}
        };

        const
            setupRoot = tempDir(),
            stateRoot = tempDir(),
            homeDir   = tempDir(),
            broker    = createSetupBroker({
                configSourcePath: '/runtime/ai/configBase.mjs',
                homeDir,
                isTrustedSender : event => event === trusted,
                loadModules     : async () => modules,
                packaged        : true,
                promptCredential: async () => null,
                runtime         : validRuntime,
                setupRoot,
                stateRoot
            });

        expect((await broker.evaluate(trusted, {})).ok).toBe(true);
        expect(seenLayouts.length).toBeGreaterThan(0);
        expect(seenLayouts[0]).toEqual({
            homeDir,
            runtime  : validRuntime,
            stateRoot
        });

        // Omitting runtime keeps hostLayout runtime-free for checkout/fixture callers.
        seenLayouts.length = 0;
        const noRuntimeBroker = createSetupBroker({
            configSourcePath: '/runtime/ai/configBase.mjs',
            homeDir,
            isTrustedSender : event => event === trusted,
            loadModules     : async () => modules,
            packaged        : true,
            promptCredential: async () => null,
            setupRoot       : tempDir(),
            stateRoot
        });

        expect((await noRuntimeBroker.evaluate(trusted, {})).ok).toBe(true);
        expect(seenLayouts[0]).not.toHaveProperty('runtime');

        // Incomplete packaged runtime inputs fail loud on start-wake-receiver BEFORE performEffects runs or writes anything.
        const incompleteCases = [
            ['empty object', {}, /runtimeRoot.*executable.*generation.*ELECTRON_RUN_AS_NODE/],
            ['missing executable', {...validRuntime, executable: null}, /executable/],
            ['missing generation', {...validRuntime, generation: null}, /generation/],
            ['missing ELECTRON_RUN_AS_NODE', {...validRuntime, env: {}}, /ELECTRON_RUN_AS_NODE/],
            ['mismatched generation executable', {...validRuntime, executable: `${genDir}/host.runtime/Contents/MacOS/Other`}, /disagrees with generation\.executable/]
        ];

        for (const [label, badRuntime, pattern] of incompleteCases) {
            let performCalls = 0;

            const guardedModules = {
                ...modules,
                orchestration: {
                    ...modules.orchestration,
                    performEffects: async (...args) => {
                        performCalls++;

                        return modules.orchestration.performEffects(...args)
                    }
                }
            };
            const
                badSetupRoot = tempDir(),
                badBroker    = createSetupBroker({
                    configSourcePath: '/runtime/ai/configBase.mjs',
                    homeDir,
                    isTrustedSender : event => event === trusted,
                    loadModules     : async () => guardedModules,
                    packaged        : true,
                    promptCredential: async () => null,
                    runtime         : badRuntime,
                    setupRoot       : badSetupRoot,
                    stateRoot
                });

            const refused = await badBroker.effect(trusted, {effectId: 'start-wake-receiver'});

            expect(refused.ok, label).toBe(false);
            expect(refused.effectId, label).toBe('start-wake-receiver');
            expect(refused.reason, label).toMatch(/^packaged-runtime-incomplete:/);
            expect(refused.reason, label).toMatch(pattern);
            expect(performCalls, `${label}: nothing executed`).toBe(0);
            expect(readdirSync(badSetupRoot), `${label}: nothing written`).toEqual([])
        }
    });

    test('isolated staged package Create (no checkout, no ambient system Node) emits a LaunchAgent plist that passes harness/wakeReceiver.mjs discovery cleanly', async () => {
        const
            root        = realpathSync(mkdtempSync(path.join(tmpdir(), 'packaged-create-e2e-'))),
            productRoot = path.join(root, 'product'),
            bundlePath  = path.join(root, 'Neo Harness.app'),
            organismDir = path.join(bundlePath, 'Contents', 'Resources', 'organism'),
            electronBin = path.join(bundlePath, 'Contents', 'MacOS', 'Neo Harness'),
            runtimeDir  = path.join(root, 'userData', 'brain', 'runtime'),
            setupRoot   = path.join(root, 'host-state', 'setup'),
            stateRoot   = path.join(root, 'host-state'),
            homeDir     = path.join(root, 'home');

        try {
            // Minimal product allowlist fixture so stageOwners stages the real Brain setup surface into an isolated bundle.
            const specs = deriveCopySpecs();

            specs.product.trees.forEach(tree => mkdirSync(path.join(productRoot, tree), {recursive: true}));
            specs.product.files.forEach(file => {
                mkdirSync(path.dirname(path.join(productRoot, file)), {recursive: true});
                writeFileSync(path.join(productRoot, file), 'fixture', 'utf8')
            });

            stageOwners({roots: {brainRoot: BRAIN_ROOT, productRoot}, stageDir: organismDir});

            // Self-contained staged organism metadata + minimal module stubs so imports resolve strictly inside the staged generation.
            writeFileSync(path.join(organismDir, 'package.json'), JSON.stringify({name: 'neo-harness-organism', private: true, type: 'module'}), 'utf8');
            writeFileSync(path.join(organismDir, 'organism-build-info.json'), JSON.stringify({
                electronVersion: '43.5.0',
                owners         : {
                    product: {revision: '1'.repeat(40)},
                    brain  : {revision: '2'.repeat(40)},
                    engine : {revision: '3'.repeat(40)}
                }
            }), 'utf8');
            mkdirSync(path.join(organismDir, 'node_modules', 'commander'), {recursive: true});
            writeFileSync(path.join(organismDir, 'node_modules', 'commander', 'package.json'), JSON.stringify({name: 'commander', type: 'module', main: 'index.js'}), 'utf8');
            writeFileSync(path.join(organismDir, 'node_modules', 'commander', 'index.js'), 'export class Command { name(){return this} description(){return this} option(){return this} parse(){return this} opts(){return {}} }\n', 'utf8');
            mkdirSync(path.join(organismDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'client'), {recursive: true});
            writeFileSync(path.join(organismDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'package.json'), JSON.stringify({name: '@modelcontextprotocol/sdk', type: 'module'}), 'utf8');
            writeFileSync(path.join(organismDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'client', 'index.js'), 'export class Client {}\n', 'utf8');
            writeFileSync(path.join(organismDir, 'node_modules', '@modelcontextprotocol', 'sdk', 'client', 'streamableHttp.js'), 'export class StreamableHTTPClientTransport {}\n', 'utf8');
            mkdirSync(path.join(organismDir, 'node_modules', 'fs-extra'), {recursive: true});
            writeFileSync(path.join(organismDir, 'node_modules', 'fs-extra', 'package.json'), JSON.stringify({name: 'fs-extra', type: 'module', main: 'index.js'}), 'utf8');
            writeFileSync(path.join(organismDir, 'node_modules', 'fs-extra', 'index.js'), "import fs from 'node:fs/promises';\nexport default fs;\n", 'utf8');
            mkdirSync(path.join(organismDir, 'node_modules', 'better-sqlite3'), {recursive: true});
            writeFileSync(path.join(organismDir, 'node_modules', 'better-sqlite3', 'package.json'), JSON.stringify({name: 'better-sqlite3', type: 'module', main: 'index.js'}), 'utf8');
            writeFileSync(path.join(organismDir, 'node_modules', 'better-sqlite3', 'index.js'), 'export default class Database {}\n', 'utf8');
            mkdirSync(path.join(organismDir, 'node_modules', 'protobufjs'), {recursive: true});
            writeFileSync(path.join(organismDir, 'node_modules', 'protobufjs', 'package.json'), JSON.stringify({name: 'protobufjs', type: 'module'}), 'utf8');
            writeFileSync(path.join(organismDir, 'node_modules', 'protobufjs', 'minimal.js'), 'export default {};\n', 'utf8');
            mkdirSync(path.join(organismDir, 'node_modules', 'dotenv'), {recursive: true});
            writeFileSync(path.join(organismDir, 'node_modules', 'dotenv', 'package.json'), JSON.stringify({name: 'dotenv', type: 'module', exports: {'./config': './config.js'}}), 'utf8');
            writeFileSync(path.join(organismDir, 'node_modules', 'dotenv', 'config.js'), 'export {};\n', 'utf8');
            mkdirSync(path.dirname(electronBin), {recursive: true});
            writeFileSync(electronBin, '#!/bin/sh\nexit 0\n', {mode: 0o755});

            const generation = await materializeRuntimeGeneration({
                bundlePath,
                directory  : runtimeDir,
                executable : electronBin,
                probe      : () => ({
                    arch           : process.arch,
                    electronVersion: '43.5.0',
                    launchProtocol : runtimeVerifier.LAUNCH_ADMISSION_PROTOCOL,
                    moduleAbi      : process.versions.modules,
                    nodeVersion    : process.versions.node,
                    platform       : process.platform
                }),
                references : runtimeReferences,
                runtimeRoot: organismDir,
                verifier   : runtimeVerifier
            });

            // Remove the source bundle completely: Create must succeed solely from the sealed runtime generation.
            rmSync(bundlePath, {force: true, recursive: true});

            const
                stagedModules           = await loadSetupModules({runtimeRoot: generation.runtimeRoot}),
                {parseLaunchAgentPlist} = await import(pathToFileURL(path.join(generation.runtimeRoot, 'ai/services/fleet/wakeReceiverSetup.mjs')).href),
                wakeService             = {loaded: false, plistPath: null, running: false},
                forge                   = {binding: null, state: 'absent'},
                packagedRuntime         = {
                    env        : {ELECTRON_RUN_AS_NODE: '1'},
                    executable : generation.executable,
                    generation,
                    runtimeRoot: generation.runtimeRoot
                };

            let composeRecordsDir  = null,
                composeUpSucceeded = false;

            const
                envRecordsDir = () => {
                    try {
                        const match = readFileSync(path.join(stateRoot, 'config', 'local-agent-os.env'), 'utf8')
                            .match(/^NEO_WAKE_RECEIVER_RECORDS_HOST_DIR=(.+)$/m);

                        return match ? path.resolve(match[1].trim()) : null
                    } catch {
                        return null
                    }
                },
                run = async (command, args = []) => {
                    if (args.includes(FORGE_CLI)) {
                        const action = args[args.indexOf(FORGE_CLI) + 1];

                        if (action === 'status') {
                            return {stdout: JSON.stringify({ok: true, dataDir: '/app/.neo-ai-data', declared: FORGE_DECLARED, declaredReason: null, state: forge.state, reason: null, binding: forge.binding, tombstoned: false}), stderr: ''}
                        }

                        if (action === 'init') {
                            forge.state = 'ok';
                            return {stdout: JSON.stringify({ok: true, applied: true, version: 1}), stderr: ''}
                        }

                        if (action === 'register') {
                            forge.binding = {authProvider: FORGE_DECLARED.authProvider, connectionId: 'forge-1'};
                            return {stdout: JSON.stringify({ok: true, authProvider: FORGE_DECLARED.authProvider, connectionId: 'forge-1', endpoint: FORGE_DECLARED.endpoint}), stderr: ''}
                        }
                    }

                    if (command === 'docker' && args[0] === 'ps' && args.includes('label=com.docker.compose.service=mc-server')) {
                        return {stdout: composeUpSucceeded ? 'staged-mc-server\n' : '', stderr: ''}
                    }

                    if (command === 'docker' && args[0] === 'inspect' && args.includes('{{json .Mounts}}')) {
                        return {stdout: JSON.stringify(composeRecordsDir ? [{Destination: '/app/wake-receiver-records', Source: composeRecordsDir}] : []), stderr: ''}
                    }

                    if (command === 'docker' && args[0] === 'compose' && args.includes('up')) {
                        composeUpSucceeded = true;
                        composeRecordsDir  = envRecordsDir();
                        return {stdout: '', stderr: ''}
                    }

                    if (command === 'launchctl') {
                        if (args[0] === 'print') {
                            if (!wakeService.loaded || !wakeService.plistPath) {
                                throw new Error('Could not find service "com.neomjs.agent-os-wake" in domain')
                            }

                            const
                                parsed   = parseLaunchAgentPlist(readFileSync(wakeService.plistPath, 'utf8'), {allowComments: false}),
                                argLines = (parsed.ProgramArguments ?? []).map(arg => `\t\t${arg}`),
                                envLines = Object.entries(parsed.EnvironmentVariables ?? {}).map(([key, value]) => `\t\t${key} => ${value}`);

                            return {
                                stdout: [
                                    `\tstate = ${wakeService.running ? 'running' : 'not running'}`,
                                    ...(wakeService.running ? ['\tpid = 4242'] : []),
                                    `\tpath = ${wakeService.plistPath}`,
                                    `\tprogram = ${parsed.ProgramArguments?.[0] ?? ''}`,
                                    `\tworking directory = ${parsed.WorkingDirectory ?? ''}`,
                                    '\targuments = {',
                                    ...argLines,
                                    '\t}',
                                    '\tenvironment = {',
                                    ...envLines,
                                    '\t}'
                                ].join('\n'),
                                stderr: ''
                            }
                        }

                        if (args[0] === 'bootstrap') {
                            wakeService.loaded    = true;
                            wakeService.running   = true;
                            wakeService.plistPath = args[2] ?? wakeService.plistPath
                        } else if (args[0] === 'bootout') {
                            wakeService.loaded  = false;
                            wakeService.running = false
                        }
                    }

                    return {stdout: '', stderr: ''}
                },
                probe   = async () => ({...MACHINES.roomy, observed: {}, runningPlane: composeUpSucceeded ? {project: 'neo-local-agent-os'} : null}),
                modules = {
                    ...stagedModules,
                    hostEffects: {
                        ...stagedModules.hostEffects,
                        createHost: options => stagedModules.hostEffects.createHost({
                            ...options,
                            platform             : () => 'darwin',
                            probeWakeListener    : async ({host, port}) => wakeService.running
                                ? {listening: true, reason: null, statusCode: 404, wakeReceiver: true}
                                : {listening: false, reason: `connect ECONNREFUSED ${host}:${port}`, statusCode: null, wakeReceiver: false},
                            run,
                            wakeReadinessAttempts: 2,
                            wakeReadinessDelayMs : 0
                        })
                    },
                    probe: {...stagedModules.probe, probePlacement: probe},
                    cli  : {
                        ...stagedModules.cli,
                        productionObservers: ({layout, host}) => stagedModules.cli.productionObservers({
                            layout,
                            host,
                            healthcheck: async () => {
                                if (!composeUpSucceeded) throw new Error('connect ECONNREFUSED 127.0.0.1:3102');

                                return {plane: {dataRoot: layout.target.dataRoot, id: layout.target.planeId}, status: 'healthy'}
                            },
                            probe,
                            validate: async ({preset}) => ({embedding: {dimension: preset.vectorDimension, ok: true}, provider: {ok: true}})
                        })
                    }
                },
                broker = createSetupBroker({
                    configSourcePath: path.join(generation.runtimeRoot, CONFIG_SOURCE_PATH),
                    homeDir,
                    isTrustedSender : event => event === trusted,
                    loadModules     : async () => modules,
                    packaged        : true,
                    promptCredential: async () => 'ghp_fixtureValueNeverReal0123456789',
                    runtime         : packagedRuntime,
                    setupRoot,
                    stateRoot,
                    verifyCredential: scriptedVerifyCredential
                });

            await consented({broker}, null, 'enabled');

            for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver']) {
                const reply = await broker.effect(trusted, {effectId});

                expect(reply.ok, `${effectId}: ${reply.reason}`).toBe(true);
                expect(rowOf(reply, effectId), effectId).toMatchObject({status: 'ok'})
            }

            const
                plistPath   = path.join(homeDir, 'Library', 'LaunchAgents', WAKE_RECEIVER_LAUNCH_AGENT),
                custodyPath = path.join(stateRoot, 'wake-receiver', 'setup-custody.json'),
                emittedXml  = readFileSync(plistPath, 'utf8'),
                parsedPlist = parseLaunchAgentPlist(emittedXml, {allowComments: false}),
                custody     = JSON.parse(readFileSync(custodyPath, 'utf8'));

            // Plist binds exclusively to the sealed packaged runtime generation (never ambient Node or a checkout).
            expect(parsedPlist.ProgramArguments[0]).toBe(generation.executable);
            expect(parsedPlist.ProgramArguments[0]).not.toBe(process.execPath);
            expect(parsedPlist.ProgramArguments).toContain(`--neo-runtime-generation=${generation.directory}`);
            expect(parsedPlist.WorkingDirectory).toBe(generation.runtimeRoot);
            expect(parsedPlist.EnvironmentVariables.ELECTRON_RUN_AS_NODE).toBe('1');

            // Custody records the sealed generation pin cleanly.
            expect(custody.runtimeGeneration).toEqual(runtimeVerifier.runtimeGenerationPin(generation));
            expect(custody.installState).toBe('active');

            // harness/wakeReceiver.mjs discovers the emitted LaunchAgent cleanly on a Finder-style empty env.
            expect(readReceiverLaunchAgent({plistPath})).toEqual({
                manifest: path.join(stateRoot, 'wake-receiver', 'manifest.json'),
                port    : 3199,
                stateDir: path.join(stateRoot, 'wake-receiver')
            });
            expect(settleWakeReceiver({env: {}, planeBase: 'http://127.0.0.1:3102', plistPath})).toEqual({
                base    : 'http://host.docker.internal:3199',
                manifest: path.join(stateRoot, 'wake-receiver', 'manifest.json'),
                origin  : 'launch-agent',
                reason  : null,
                stateDir: path.join(stateRoot, 'wake-receiver')
            })
        } finally {
            await removeOwnedRuntimeTree(root)
        }
    });

    test('harness/main.mjs forwards packaged setup runtime, a diagnostic run\'s root, and wake-receiver retention paths', () => {
        const mainSource = readFileSync(fileURLToPath(new URL('../../../../harness/main.mjs', import.meta.url)), 'utf8');

        expect(mainSource).toContain('buildPackagedSetupRuntime(launcherRuntime)');
        expect(mainSource).toContain("...resolveSetupRoots({env: process.env, homeDir: app.getPath('home'), smokeRoot})");
        expect(mainSource).toContain('wakeReceiverPlistPath');
        expect(mainSource).toContain('wakeReceiverCustodyPath')
    });

    test('openDocker accepts only install and open, supplies the canonical download URL from main, and refuses invalid actions', async () => {
        const
            opened    = [],
            {modules} = fakeModules(),
            {broker}  = createBroker({
                modules,
                openDocker: async payload => {
                    opened.push(payload);
                    return {ok: true}
                }
            });

        expect(await broker.openDocker(trusted, {action: 'install', url: 'https://evil.example/'})).toEqual({ok: true, action: 'install'});
        expect(await broker.openDocker(trusted, {action: 'open'})).toEqual({ok: true, action: 'open'});
        expect(opened).toEqual([
            {action: 'install', url: dockerDesktopDownloadUrl},
            {action: 'open',    url: dockerDesktopDownloadUrl}
        ]);

        const bad = await broker.openDocker(trusted, {action: 'shell'});

        expect(bad).toEqual({ok: false, reason: "openDocker action must be 'install' or 'open'"});

        const unwired = createBroker({modules}).broker;

        expect((await unwired.openDocker(trusted, {action: 'open'})).reason).toMatch(/^open-docker-unavailable/)
    });

    test('probe classifies vmInfo failures through the pinned Brain describeUncertainty and returns docker: null only when Docker answers', async () => {
        for (const [dockerError, expectedClass] of [
            ['spawn docker ENOENT',                                                                          'docker-missing'],
            ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?', 'docker-stopped'],
            ['request returned 500 Internal Server Error for API route and version',                         'unreadable'],
            ['Docker Desktop is unable to start',                                                            'unreadable'],
            [null,                                                                                           null]
        ]) {
            const
                run   = await pinnedSetupHost({machine: MACHINES.laptop, dockerError}),
                reply = await run.broker.probe(trusted);

            expect(reply.ok, String(dockerError)).toBe(true);
            expect(reply.docker, String(dockerError)).toBe(expectedClass);
            expect(reply.probe.observed.vmInfo, String(dockerError)).toBe(dockerError === null)
        }
    });

    test('compose-up broker reply preserves the pinned Brain evaluation verbatim when Docker stops between questions and Start', async () => {
        const stoppedRun = await pinnedSetupHost({machine: MACHINES.laptop});

        await stoppedRun.broker.evaluate(trusted, {});
        await stoppedRun.broker.credential(trusted, {stepId: 'plane-credential'});
        await stoppedRun.broker.answer(trusted, {stepId: 'preset', answer: 'hosted'});
        await stoppedRun.broker.credential(trusted, {stepId: 'provider-key'});
        await stoppedRun.broker.answer(trusted, {stepId: 'desktop-wake', answer: 'enabled'});

        expect(rowOf(await stoppedRun.broker.effect(trusted, {effectId: 'write-secrets'}), 'write-secrets')).toMatchObject({status: 'ok'});
        expect(rowOf(await stoppedRun.broker.effect(trusted, {effectId: 'write-env'}), 'write-env')).toMatchObject({status: 'ok'});

        stoppedRun.world.dockerError = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';

        const reply = await stoppedRun.broker.effect(trusted, {effectId: 'compose-up'});

        expect(reply.ok).toBe(true);
        expect(rowOf(reply, 'compose-up')).toMatchObject({status: 'failed'});
        expect(rowOf(reply, 'compose-up').reason).toContain('docker-volume-query-failed')
    })
});

test.describe('harness/setupBroker — credential validation in the prompt window, offline save, and automatic re-check on evaluate', () => {
    /**
     * @summary Minimal Electron BrowserWindow double that captures opened windows and sent IPC
     * messages so real `createCredentialPrompt` and `createSetupBroker` run end-to-end together.
     */
    function fakeWindowKit() {
        const windows = [];

        class FakeWindow extends EventEmitter {
            static fromWebContents() { return null }

            constructor(options) {
                super();
                this.destroyed   = false;
                this.options     = options;
                this.webContents = Object.assign(new EventEmitter(), {
                    ipc : new EventEmitter(),
                    sent: [],
                    paste() {},
                    send(...args) { this.sent.push(args) }
                });
                windows.push(this)
            }

            destroy() { this.destroyed = true }
            focus() {}
            isDestroyed() { return this.destroyed }
            loadURL() { return Promise.resolve() }
            setContentSize() {}
            show() {}
        }

        return {
            prompt : createCredentialPrompt({BrowserWindow: FakeWindow, Menu: {}, preloadPath: '/shell/credentialPrompt.preload.cjs'}),
            windows
        }
    }

    async function waitForWindow(windows, index) {
        for (let i = 0; i < 50 && !windows[index]; i++) {
            await new Promise(resolve => setTimeout(resolve, 5))
        }

        return windows[index]
    }

    async function waitForErrorCount(win, count) {
        for (let i = 0; i < 100 && win.webContents.sent.filter(([ch]) => ch === PROMPT_CHANNELS.error).length < count; i++) {
            await new Promise(resolve => setTimeout(resolve, 5))
        }
    }

    async function startStandIn(handler) {
        const
            requests = [],
            server   = http.createServer((req, res) => {
                requests.push({headers: {...req.headers}, method: req.method, url: req.url});
                handler(req, res)
            });

        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

        const {port} = server.address();

        return {
            baseUrl : `http://127.0.0.1:${port}`,
            close   : () => new Promise(resolve => server.close(resolve)),
            requests
        }
    }

    test('AC-1/AC-2/AC-3/AC-5: invalid GitHub token, GitLab token, and Gemini key stay open in the credential window and write nothing; valid ones close, save 0600 with zero sidecar files, and return verified metadata with zero secret leakage', async () => {
        const
            validGitHub = 'ghp_realLoopbackValidGitHubToken000111',
            badGitHub   = 'ghp_realLoopbackMadeUpGitHubToken999',
            gitlabToken = 'glpat-realLoopbackGitLabTokenNeverSent',
            validGemini = 'AIzaSyRealLoopbackValidGeminiKey000111',
            badGemini   = 'AIzaSyRealLoopbackBadGeminiKey999999',
            standIn     = await startStandIn((req, res) => {
                if (req.url === '/user') {
                    if (req.headers.authorization === `Bearer ${validGitHub}`) {
                        res.writeHead(200, {'content-type': 'application/json'});
                        res.end(JSON.stringify({login: 'ada-owner'}));
                        return
                    }

                    res.writeHead(401, {'content-type': 'application/json'});
                    res.end(JSON.stringify({message: 'Bad credentials'}));
                    return
                }

                if (req.url === '/v1beta/models?pageSize=1') {
                    if (req.headers['x-goog-api-key'] === validGemini) {
                        res.writeHead(200, {'content-type': 'application/json'});
                        res.end(JSON.stringify({models: []}));
                        return
                    }

                    res.writeHead(400, {'content-type': 'application/json'});
                    res.end(JSON.stringify({error: {message: 'API key not valid'}}));
                    return
                }

                res.writeHead(404);
                res.end()
            }),
            kit         = fakeWindowKit(),
            endpoints   = {gemini: `${standIn.baseUrl}/v1beta/models?pageSize=1`, github: `${standIn.baseUrl}/user`},
            run         = await pinnedSetupHost({
                machine         : MACHINES.laptop,
                promptCredential: kit.prompt,
                verifyCredential: options => verifySetupCredential({...options, endpoints})
            });

        try {
            const first = await run.broker.evaluate(trusted, {});
            const recordPath = first.evaluation.recordPath;

            // 1. GitHub token: GitLab token rejects locally with zero network requests; bad GitHub token stays open, writes NO file and NO consent
            const ghPending = run.broker.credential(trusted, {stepId: 'plane-credential'});
            const ghWin     = await waitForWindow(kit.windows, 0);

            ghWin.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, gitlabToken);
            await waitForErrorCount(ghWin, 2);

            expect(ghWin.destroyed, 'GitLab token keeps GitHub window open').toBe(false);
            expect(ghWin.webContents.sent.at(-1)).toEqual([PROMPT_CHANNELS.error, {checking: false, message: VERIFY_MESSAGES.gitlabTokenAsGitHub}]);
            expect(standIn.requests, 'GitLab token is rejected locally with zero HTTP requests').toHaveLength(0);

            ghWin.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, badGitHub);
            await waitForErrorCount(ghWin, 4);

            expect(ghWin.destroyed, 'bad GitHub token keeps window open').toBe(false);
            expect(ghWin.webContents.sent.at(-1)).toEqual([PROMPT_CHANNELS.error, {checking: false, message: VERIFY_MESSAGES.githubInvalid}]);
            expect(existsSync(path.join(run.setupRoot, 'credentials', 'plane-credential')), 'no token file written').toBe(false);
            expect(JSON.parse(readFileSync(recordPath, 'utf8')).consents).toEqual([]);

            // Valid token submitted in the SAME open window -> settles verified with @login
            ghWin.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, validGitHub);
            const ghKept = await ghPending;

            expect(ghKept.ok).toBe(true);
            expect(ghWin.destroyed).toBe(true);
            expect(statSync(ghKept.path).mode & 0o777).toBe(0o600);
            expect(readFileSync(ghKept.path, 'utf8')).toBe(validGitHub);
            expect(rowOf(ghKept, 'plane-credential').verification).toEqual({login: 'ada-owner', status: 'verified'});

            // 2. Choose hosted preset, then Gemini key: forge token & invalid key stay open, valid key saves
            expect((await run.broker.answer(trusted, {stepId: 'preset', answer: 'hosted'})).ok).toBe(true);

            const gemPending = run.broker.credential(trusted, {stepId: 'provider-key'});
            const gemWin     = await waitForWindow(kit.windows, 1);

            // Forge token rejected inside window without touching Gemini
            const beforeForgeRequests = standIn.requests.length;

            gemWin.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, validGitHub);
            await waitForErrorCount(gemWin, 2);
            expect(gemWin.destroyed).toBe(false);
            expect(gemWin.webContents.sent.at(-1)).toEqual([PROMPT_CHANNELS.error, {checking: false, message: VERIFY_MESSAGES.forgeTokenAsKey}]);
            expect(standIn.requests.length, 'forge token never sent to Gemini').toBe(beforeForgeRequests);

            // Made-up Gemini key rejected inside window, no file written
            gemWin.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, badGemini);
            await waitForErrorCount(gemWin, 4);
            expect(gemWin.destroyed).toBe(false);
            expect(gemWin.webContents.sent.at(-1)).toEqual([PROMPT_CHANNELS.error, {checking: false, message: VERIFY_MESSAGES.geminiInvalid}]);
            expect(existsSync(path.join(run.setupRoot, 'credentials', 'provider-key'))).toBe(false);

            // Valid Gemini key accepted and saved 0600
            gemWin.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, validGemini);
            const gemKept = await gemPending;

            expect(gemKept.ok).toBe(true);
            expect(gemWin.destroyed).toBe(true);
            expect(statSync(gemKept.path).mode & 0o777).toBe(0o600);
            expect(rowOf(gemKept, 'provider-key').verification).toEqual({login: null, status: 'verified'});
            expect(rowOf(gemKept, 'plane-credential').verification).toEqual({login: 'ada-owner', status: 'verified'});

            // No .meta.json sidecar files are created beside stored credentials
            expect(readdirSync(path.join(run.setupRoot, 'credentials')).sort()).toEqual(['plane-credential', 'provider-key']);

            // AC-5: zero secret leakage across IPC payloads, setup record, and HTTP URLs
            const
                recordText  = readFileSync(recordPath, 'utf8'),
                allSurfaces = [
                    JSON.stringify(ghKept),
                    JSON.stringify(gemKept),
                    recordText,
                    JSON.stringify(ghWin.webContents.sent),
                    JSON.stringify(gemWin.webContents.sent),
                    ...standIn.requests.map(req => req.url)
                ].join('\n');

            for (const secret of [validGitHub, badGitHub, gitlabToken, validGemini, badGemini]) {
                expect(allSurfaces, `secret must never leak: ${secret}`).not.toContain(secret)
            }

            expect(standIn.requests.filter(req => req.url.includes('v1beta/models')).every(req => !req.url.includes('key='))).toBe(true)
        } finally {
            await standIn.close()
        }
    });

    test('AC-4: in-memory verdict cache holds verified until file changes, enforces 60s retry cooldown on unverified, checks once on fresh broker start, and writes zero .meta.json files', async () => {
        const
            validGitHub = 'ghp_offlineThenOnlineGitHubToken0001',
            validGemini = 'AIzaSyOfflineThenOnlineGeminiKey0001',
            closedSrv   = http.createServer();

        await new Promise(resolve => closedSrv.listen(0, '127.0.0.1', resolve));

        const closedPort = closedSrv.address().port;

        await new Promise(resolve => closedSrv.close(resolve));

        let clock     = 1_700_000_000_000,
            endpoints = {
                gemini: `http://127.0.0.1:${closedPort}/v1beta/models?pageSize=1`,
                github: `http://127.0.0.1:${closedPort}/user`
            };

        const
            now     = () => clock,
            prompts = [validGitHub, validGemini],
            run     = await pinnedSetupHost({
                machine         : MACHINES.laptop,
                now,
                promptCredential: async () => prompts.shift(),
                verifyCredential: options => verifySetupCredential({...options, endpoints})
            });

        await run.broker.evaluate(trusted, {});
        expect((await run.broker.answer(trusted, {stepId: 'preset', answer: 'hosted'})).ok).toBe(true);

        const ghOffline  = await run.broker.credential(trusted, {stepId: 'plane-credential'});
        const gemOffline = await run.broker.credential(trusted, {stepId: 'provider-key'});

        expect(ghOffline.ok).toBe(true);
        expect(gemOffline.ok).toBe(true);
        expect(rowOf(ghOffline, 'plane-credential').verification).toEqual({login: null, status: 'unverified'});
        expect(rowOf(gemOffline, 'provider-key').verification).toEqual({login: null, status: 'unverified'});
        expect(statSync(ghOffline.path).mode & 0o777).toBe(0o600);
        expect(statSync(gemOffline.path).mode & 0o777).toBe(0o600);

        // Come back online with a real loopback server
        const online = await startStandIn((req, res) => {
            if (req.url === '/user' && req.headers.authorization === `Bearer ${validGitHub}`) {
                res.writeHead(200, {'content-type': 'application/json'});
                res.end(JSON.stringify({login: 'offline-recovered'}));
                return
            }

            if (req.url === '/v1beta/models?pageSize=1' && req.headers['x-goog-api-key'] === validGemini) {
                res.writeHead(200, {'content-type': 'application/json'});
                res.end(JSON.stringify({models: []}));
                return
            }

            res.writeHead(401);
            res.end()
        });

        try {
            endpoints = {
                gemini: `${online.baseUrl}/v1beta/models?pageSize=1`,
                github: `${online.baseUrl}/user`
            };

            // Under the 60s cooldown, repeated evaluations reuse cached `unverified` with zero network calls
            clock += VERIFY_RETRY_COOLDOWN_MS - 1;
            const cooled = await run.broker.evaluate(trusted, {});

            expect(rowOf(cooled, 'plane-credential').verification).toEqual({login: null, status: 'unverified'});
            expect(rowOf(cooled, 'provider-key').verification).toEqual({login: null, status: 'unverified'});
            expect(online.requests, 'no network request before 60s retry cooldown').toHaveLength(0);

            // At 60s elapsed, both credentials re-check once and flip to verified
            clock += 1;
            const rechecked = await run.broker.evaluate(trusted, {});

            expect(rechecked.ok).toBe(true);
            expect(rowOf(rechecked, 'plane-credential').verification).toEqual({login: 'offline-recovered', status: 'verified'});
            expect(rowOf(rechecked, 'provider-key').verification).toEqual({login: null, status: 'verified'});
            expect(online.requests.map(req => req.url).sort()).toEqual(['/user', '/v1beta/models?pageSize=1']);
            expect(JSON.stringify(rechecked)).not.toContain(validGitHub);
            expect(JSON.stringify(rechecked)).not.toContain(validGemini);

            // Verified verdicts hold across arbitrary elapsed time with zero extra HTTP requests while files stay unchanged
            clock += 10 * VERIFY_RETRY_COOLDOWN_MS;
            const cached = await run.broker.evaluate(trusted, {});

            expect(rowOf(cached, 'plane-credential').verification).toEqual({login: 'offline-recovered', status: 'verified'});
            expect(rowOf(cached, 'provider-key').verification).toEqual({login: null, status: 'verified'});
            expect(online.requests, 'verified credentials stay cached while mtimeMs is unchanged').toHaveLength(2);

            // Changing the file's mtimeMs invalidates that step's cached verdict and re-checks it once
            const nextMtime = new Date(statSync(ghOffline.path).mtimeMs + 2_000);

            utimesSync(ghOffline.path, nextMtime, nextMtime);
            await run.broker.evaluate(trusted, {});
            expect(online.requests.slice(2).map(req => req.url)).toEqual(['/user']);

            // A fresh broker instance (second start of the app) checks each credential once, then caches
            const restarted = await pinnedSetupHost({
                homeDir         : run.homeDir,
                machine         : MACHINES.laptop,
                now,
                setupRoot       : run.setupRoot,
                stateRoot       : run.stateRoot,
                verifyCredential: options => verifySetupCredential({...options, endpoints})
            });

            const afterRestart = await restarted.broker.evaluate(trusted, {});

            expect(rowOf(afterRestart, 'plane-credential').verification).toEqual({login: 'offline-recovered', status: 'verified'});
            expect(rowOf(afterRestart, 'provider-key').verification).toEqual({login: null, status: 'verified'});
            expect(online.requests, 'fresh broker checks once per credential').toHaveLength(5);

            await restarted.broker.evaluate(trusted, {});
            expect(online.requests, 'second evaluate on fresh broker hits in-memory cache').toHaveLength(5);
            expect(readdirSync(path.join(run.setupRoot, 'credentials')).sort(), 'zero .meta.json files on disk').toEqual(['plane-credential', 'provider-key'])
        } finally {
            await online.close()
        }
    });

    test('AC-4 negative reconnect: an offline-saved bad token flips to invalid after 60s cooldown and stays throttled between retries', async () => {
        const
            badGitHub = 'ghp_savedOfflineBadToken000000',
            server    = await startStandIn((req, res) => {
                res.writeHead(401, {'content-type': 'application/json'});
                res.end(JSON.stringify({message: 'Bad credentials'}))
            });

        try {
            let clock   = 1_700_000_000_000,
                offline = true;

            const run = await pinnedSetupHost({
                machine         : MACHINES.laptop,
                now             : () => clock,
                promptCredential: async () => badGitHub,
                verifyCredential: options => offline
                    ? Promise.resolve({login: null, message: null, status: 'unverified'})
                    : verifySetupCredential({...options, endpoints: {github: `${server.baseUrl}/user`}})
            });

            await run.broker.evaluate(trusted, {});

            const saved = await run.broker.credential(trusted, {stepId: 'plane-credential'});

            expect(saved.ok).toBe(true);
            expect(rowOf(saved, 'plane-credential').verification).toEqual({login: null, status: 'unverified'});

            offline = false;

            // Immediate evaluation before 60s does not hit GitHub
            const beforeCooldown = await run.broker.evaluate(trusted, {});

            expect(rowOf(beforeCooldown, 'plane-credential').verification).toEqual({login: null, status: 'unverified'});
            expect(server.requests).toHaveLength(0);

            // Once 60s pass, the bad token is checked once and flips to invalid
            clock += VERIFY_RETRY_COOLDOWN_MS;
            const rechecked = await run.broker.evaluate(trusted, {});

            expect(rowOf(rechecked, 'plane-credential').verification).toEqual({login: null, status: 'invalid'});
            expect(server.requests).toHaveLength(1);
            expect(JSON.stringify(rechecked)).not.toContain(badGitHub);

            // Immediate re-evaluation while invalid stays throttled under the 60s cooldown
            clock += VERIFY_RETRY_COOLDOWN_MS - 1;
            const throttled = await run.broker.evaluate(trusted, {});

            expect(rowOf(throttled, 'plane-credential').verification).toEqual({login: null, status: 'invalid'});
            expect(server.requests, 'invalid verdict is not re-probed before 60s').toHaveLength(1);

            // After another 60s, it re-checks once
            clock += 1;
            const retried = await run.broker.evaluate(trusted, {});

            expect(rowOf(retried, 'plane-credential').verification).toEqual({login: null, status: 'invalid'});
            expect(server.requests).toHaveLength(2);
            expect(readdirSync(path.join(run.setupRoot, 'credentials'))).toEqual(['plane-credential'])
        } finally {
            await server.close()
        }
    })
});
