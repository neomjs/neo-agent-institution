import {expect, test}            from '@playwright/test';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import fsPromises                from 'node:fs/promises';
import {tmpdir}                  from 'node:os';
import path                      from 'node:path';
import {
    CONFIG_SOURCE_PATH,
    SETUP_CHANNELS,
    SETUP_MODULE_PATHS,
    createSetupBroker,
    loadSetupModules,
    resolveSetupRoots
} from '../../../../harness/setupBroker.mjs';
import {
    collectMachineProvenance,
    createFirstPersistenceTracker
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

function createBroker({modules, packaged = true, prompt = async () => null, setupRoot = tempDir(), stateRoot = tempDir(), homeDir = tempDir(), loadModules, configSourcePath = '/runtime/ai/configBase.mjs', refusalReason = null, fsModule} = {}) {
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
            packaged,
            promptCredential: prompt,
            refusalReason,
            setupRoot,
            stateRoot,
            now             : () => 1_700_000_000_000
        })
    }
}

test.describe('harness/setupBroker — the main-process handlers behind the setup card', () => {
    test('the channel table and the module table are the preload\'s six keys and the CLI\'s modules', () => {
        expect(Object.keys(SETUP_CHANNELS).sort()).toEqual(['answer', 'credential', 'effect', 'evaluate', 'presets', 'probe']);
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
        expect(resolveSetupRoots({env: {}, homeDir: '/Users/op'})).toEqual({setupRoot: '/Users/op/.neo-ai/setup', stateRoot: '/Users/op/.neo-ai'});
        expect(resolveSetupRoots({env: {NEO_HOST_STATE_ROOT: '/srv/state', NEO_HOST_SETUP_RECORD_ROOT: '/srv/records'}, homeDir: '/Users/op'})).toEqual({setupRoot: '/srv/records', stateRoot: '/srv/state'})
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
        expect(await broker.probe(trusted)).toEqual({ok: true, probe: {target: {kind: 'local'}, host: {totalBytes: 1}, runningPlane: null}})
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
 * Runs the three host effects, so the witness row is the next to act on.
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
 * @summary A broker over the real pinned Brain modules (`verifyEffect.mjs`, `setupOrchestration.mjs`,
 * `firstRunRecipe.mjs`, `hostEffects.mjs`, `setupRunRecord.mjs`) with an injected `persistenceTracker`
 * and a controllable fake monotonic clock so every real `verify` sub-step write flows through
 * `wrapVerifyFs` without touching any external service.
 * @param {Object} [options={}]
 * @returns {Promise<Object>}
 */
async function trackedVerifyHost({
    setupRoot     = tempDir(),
    stateRoot     = tempDir(),
    homeDir       = tempDir(),
    running       = null,
    served        = null,
    rows          = [],
    forge         = null,
    initialClock  = 1000,
    launchProfile = 'packaged-product',
    coldWarmState = null
} = {}) {
    const
        real   = await loadSetupModules({runtimeRoot: BRAIN_ROOT}),
        layout = real.cli.hostLayout({stateRoot, homeDir}),
        clock  = {ms: initialClock},
        emitted = [],
        world  = {
            dropAckAfterWrite: false,
            onAddMemory      : null,
            onRecall         : null,
            recallLands      : false,
            refuseWrite      : false,
            rows,
            skewedTimestamp  : null
        },
        forgeState = forge ?? (running
            ? {state: 'ok', binding: {connectionId: 'forge-0', authProvider: FORGE_DECLARED.authProvider}}
            : {state: 'absent', binding: null});

    let composeUpSucceeded = false;

    const
        isUp  = () => running ?? composeUpSucceeded,
        plane = {
            addMemory: async content => {
                world.onAddMemory?.();

                if (world.refuseWrite) {
                    throw Object.assign(new Error('403 the seat token is not admitted'), {refused: true})
                }

                const row = {
                    id       : `witness-${world.rows.length + 1}`,
                    sessionId: 'tracked-host',
                    timestamp: world.skewedTimestamp ?? '2026-10-04T12:00:00.000Z',
                    ...content
                };

                if (world.dropAckAfterWrite) {
                    world.rows.push(row);
                    throw new Error('socket hang up')
                }

                world.rows.push(row);

                return row
            },
            close      : async () => {},
            recall     : async () => {
                world.onRecall?.();
                return {results: world.recallLands ? world.rows : []}
            },
            recentTurns: async () => ({turns: world.rows, count: world.rows.length, nextCursor: null})
        },
        run   = async (command, args = []) => {
            if (args.includes(FORGE_CLI)) {
                const sub = args[args.indexOf(FORGE_CLI) + 1];

                if (sub === 'status') {
                    return {stdout: JSON.stringify({ok: true, dataDir: '/app/.neo-ai-data', declared: FORGE_DECLARED, declaredReason: null, state: forgeState.state, reason: null, binding: forgeState.binding, tombstoned: false}), stderr: ''}
                }

                if (sub === 'init') {
                    forgeState.state = 'ok';
                    return {stdout: JSON.stringify({ok: true, applied: true, version: 1}), stderr: ''}
                }

                if (sub === 'register') {
                    forgeState.binding = {connectionId: 'forge-1', authProvider: FORGE_DECLARED.authProvider};
                    return {stdout: JSON.stringify({ok: true, connectionId: 'forge-1', endpoint: FORGE_DECLARED.endpoint, authProvider: FORGE_DECLARED.authProvider}), stderr: ''}
                }
            }

            if (command === 'docker' && args[0] === 'ps' && args.includes('label=com.docker.compose.service=mc-server')) {
                return {stdout: isUp() ? 'pinned-mc-server\n' : '', stderr: ''}
            }

            if (command === 'docker' && args[0] === 'inspect' && args.includes('{{json .Mounts}}')) {
                let source = null;

                try {
                    const match = readFileSync(layout.envFile, 'utf8').match(/^NEO_WAKE_RECEIVER_RECORDS_HOST_DIR=(.+)$/m);

                    source = match ? path.resolve(match[1].trim()) : null
                } catch {}

                return {stdout: JSON.stringify(source ? [{Destination: '/app/wake-receiver-records', Source: source}] : []), stderr: ''}
            }

            if (command === 'docker' && args[0] === 'compose' && args.includes('up')) {
                composeUpSucceeded = true;
                return {stdout: '', stderr: ''}
            }

            return {stdout: '', stderr: ''}
        },
        probe = async () => ({...MACHINES.roomy, observed: {}, runningPlane: isUp() ? {project: layout.composeProject} : null}),
        modules = {
            ...real,
            hostEffects  : {...real.hostEffects, createHost: options => real.hostEffects.createHost({
                ...options,
                platform: () => 'linux',
                run
            })},
            orchestration: {...real.orchestration, performEffects: options => real.orchestration.performEffects({...options, createPlaneClient: () => plane})},
            probe        : {...real.probe, probePlacement: probe},
            cli          : {...real.cli, productionObservers: ({layout, host}) => real.cli.productionObservers({
                layout,
                host,
                healthcheck: async () => {
                    const answering = served ?? (isUp() ? {id: layout.target.planeId, dataRoot: layout.target.dataRoot} : null);

                    if (!answering) throw new Error(`connect ECONNREFUSED ${new URL(layout.target.endpoint).host}`);

                    return {status: 'healthy', plane: answering}
                },
                probe,
                validate: async ({preset}) => ({embedding: {dimension: preset.vectorDimension, ok: true}, provider: {ok: true}})
            })}
        },
        tracker = createFirstPersistenceTracker({
            bootEpochMs  : 1_760_000_000_000,
            candidate    : {digest: 'f'.repeat(64), electronVersion: '43.8.1', owners: {}, source: 'packaged'},
            coldWarmState,
            launchProfile,
            machine      : collectMachineProvenance(),
            onReceipt    : receipt => emitted.push(receipt),
            uptimeMs     : () => clock.ms
        }),
        broker = createSetupBroker({
            configSourcePath  : path.join(BRAIN_ROOT, CONFIG_SOURCE_PATH),
            homeDir,
            isTrustedSender   : event => event === trusted,
            loadModules       : async () => modules,
            now               : () => 1_700_000_000_000,
            packaged          : true,
            persistenceTracker: tracker,
            promptCredential  : async () => 'ghp_fixtureValueNeverReal0123456789',
            setupRoot,
            stateRoot
        });

    return {broker, clock, emitted, forge: forgeState, homeDir, profile: layout.target, setupRoot, stateRoot, tracker, world}
}

async function prepareToVerify(run) {
    await consented(run, null, null);

    for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge']) {
        expect(rowOf(await run.broker.effect(trusted, {effectId}), effectId), effectId).toMatchObject({status: 'ok'})
    }
}

test.describe('harness/setupBroker + firstPersistence over real pinned Brain verifyEffect.mjs', () => {
    test('arm 1: cold two-step verify latches T1 < T2 across write and recall, keeps envelopes intact, and ignores skewed plane timestamps', async () => {
        const run = await trackedVerifyHost();

        await prepareToVerify(run);

        run.world.skewedTimestamp = '2020-01-01T00:00:00.000Z';
        run.world.onAddMemory     = () => { run.clock.ms = 4200 };
        run.world.recallLands     = false;

        const first = await run.broker.effect(trusted, {effectId: 'verify'});

        expect(Object.keys(first).sort()).toEqual(['evaluation', 'ok']);
        expect(first.ok).toBe(true);
        expect(rowOf(first, 'verify')).toMatchObject({status: 'pending'});
        expect(rowOf(first, 'done')).toMatchObject({status: 'pending'});

        expect(run.tracker.buildReceipt({firstPaint: {firstPaintMs: 910}})).toMatchObject({
            classification        : 'fresh',
            stage                 : 'written',
            coldWarmState         : 'cold',
            recordOrigin          : 'created',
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
        expect(rowOf(second, 'verify')).toMatchObject({status: 'ok'});
        expect(rowOf(second, 'done')).toMatchObject({status: 'ok'});

        const verified = run.tracker.buildReceipt({firstPaint: {firstPaintMs: 910}});

        expect(verified).toMatchObject({
            classification        : 'fresh',
            stage                 : 'verified',
            coldWarmState         : 'cold',
            recordOrigin          : 'created',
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
        expect(verified.firstPersistMs).toBeLessThan(verified.verifiedFirstPersistMs);

        // Repeat no-op verify preserves the latched fresh measurement
        run.clock.ms = 12000;
        await run.broker.effect(trusted, {effectId: 'verify'});
        expect(run.tracker.buildReceipt()).toMatchObject({
            classification        : 'fresh',
            firstPersistMs        : 4200,
            verifiedFirstPersistMs: 7900,
            publishable           : true
        })
    });

    test('arm 2: cross-broker resumed verify classifies resumed with null timings and publishable: false', async () => {
        const first = await trackedVerifyHost();

        await prepareToVerify(first);
        first.world.onAddMemory = () => { first.clock.ms = 3000 };
        first.world.recallLands = false;
        expect((await first.broker.effect(trusted, {effectId: 'verify'})).ok).toBe(true);
        expect(first.tracker.buildReceipt().firstPersistMs).toBe(3000);

        // New launch resumes the same setup record and completes recall only
        const second = await trackedVerifyHost({
            setupRoot   : first.setupRoot,
            stateRoot   : first.stateRoot,
            homeDir     : first.homeDir,
            forge       : first.forge,
            rows        : first.world.rows,
            running     : true,
            initialClock: 5500
        });

        second.world.recallLands = true;
        await second.broker.evaluate(trusted, {});

        const landed = await second.broker.effect(trusted, {effectId: 'verify'});

        expect(landed.ok).toBe(true);
        expect(rowOf(landed, 'done')).toMatchObject({status: 'ok'});
        expect(second.tracker.buildReceipt()).toMatchObject({
            classification        : 'resumed',
            recordOrigin          : 'resumed',
            coldWarmState         : 'warm',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        })
    });

    test('arm 3: same-launch dropped-ack adopted classifies unreachable then adopted with null timings', async () => {
        const run = await trackedVerifyHost();

        await prepareToVerify(run);

        run.world.dropAckAfterWrite = true;
        run.world.onAddMemory       = () => { run.clock.ms = 3500 };

        const dropped = await run.broker.effect(trusted, {effectId: 'verify'});

        expect(dropped.ok).toBe(true);
        expect(rowOf(dropped, 'verify')).toMatchObject({status: 'reconcile-required'});
        expect(run.world.rows).toHaveLength(1);
        expect(run.tracker.buildReceipt()).toMatchObject({
            classification        : 'unreachable',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        });

        run.world.dropAckAfterWrite = false;
        run.world.recallLands       = true;
        run.world.onRecall          = () => { run.clock.ms = 6200 };

        const adopted = await run.broker.effect(trusted, {effectId: 'verify'});

        expect(adopted.ok).toBe(true);
        expect(rowOf(adopted, 'done')).toMatchObject({status: 'ok'});
        expect(run.tracker.buildReceipt()).toMatchObject({
            classification        : 'adopted',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        })
    });

    test('arm 4: already-accepted record in a new launch classifies history-only with zero writes and publishable: false', async () => {
        const first = await trackedVerifyHost();

        await prepareToVerify(first);
        first.world.recallLands = true;
        first.world.onAddMemory = () => { first.clock.ms = 2100 };
        first.world.onRecall    = () => { first.clock.ms = 2600 };

        expect(rowOf(await first.broker.effect(trusted, {effectId: 'verify'}), 'done')).toMatchObject({status: 'ok'});

        const second = await trackedVerifyHost({
            setupRoot: first.setupRoot,
            stateRoot: first.stateRoot,
            homeDir  : first.homeDir,
            forge    : first.forge,
            rows     : first.world.rows,
            running  : true
        });

        second.world.recallLands = true;
        const evaluated = await second.broker.evaluate(trusted, {});

        expect(evaluated.ok).toBe(true);
        expect(rowOf(evaluated, 'done')).toMatchObject({status: 'ok'});
        expect(second.tracker.buildReceipt()).toMatchObject({
            classification        : 'history-only',
            recordOrigin          : 'resumed',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        });

        const noopVerify = await second.broker.effect(trusted, {effectId: 'verify'});

        expect(noopVerify.ok).toBe(true);
        expect(rowOf(noopVerify, 'done')).toMatchObject({status: 'ok'});
        expect(first.world.rows).toHaveLength(1);
        expect(second.tracker.buildReceipt()).toMatchObject({
            classification        : 'history-only',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            publishable           : false
        })
    });

    test('arm 5: refused witness write recovers as fresh on explicit newAttempt: true and records priorAttemptCount', async () => {
        const run = await trackedVerifyHost();

        await prepareToVerify(run);

        run.world.refuseWrite = true;
        const refused = await run.broker.effect(trusted, {effectId: 'verify'});

        expect(refused.ok).toBe(true);
        expect(rowOf(refused, 'verify')).toMatchObject({status: 'failed', exits: ['new-attempt']});
        expect(run.tracker.buildReceipt()).toMatchObject({
            classification        : 'refused',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false,
            refusalReason         : expect.stringContaining('403')
        });

        run.world.refuseWrite = false;
        run.world.recallLands = true;
        run.world.onAddMemory = () => { run.clock.ms = 5100 };
        run.world.onRecall    = () => { run.clock.ms = 5600 };

        const recovered = await run.broker.effect(trusted, {effectId: 'verify', newAttempt: true});

        expect(recovered.ok).toBe(true);
        expect(rowOf(recovered, 'done')).toMatchObject({status: 'ok'});
        expect(run.tracker.buildReceipt()).toMatchObject({
            classification        : 'fresh',
            stage                 : 'verified',
            firstPersistMs        : 5100,
            verifiedFirstPersistMs: 5600,
            measured              : true,
            verified              : true,
            publishable           : true,
            refusalReason         : null,
            witness               : {priorAttemptCount: 1}
        })
    });

    test('arm 6: pre-existing running plane is classified warm (measured & verified, never publishable)', async () => {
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

        const run = await trackedVerifyHost({setupRoot, stateRoot, homeDir, running: true});

        await consented(run, null, null);
        run.world.recallLands = true;
        run.world.onAddMemory = () => { run.clock.ms = 2400 };
        run.world.onRecall    = () => { run.clock.ms = 2900 };

        const verified = await run.broker.effect(trusted, {effectId: 'verify'});

        expect(verified.ok).toBe(true);
        expect(rowOf(verified, 'done')).toMatchObject({status: 'ok'});

        const receipt = run.tracker.buildReceipt();

        expect(receipt).toMatchObject({
            classification        : 'fresh',
            stage                 : 'verified',
            recordOrigin          : 'created',
            coldWarmState         : 'warm',
            firstPersistMs        : 2400,
            verifiedFirstPersistMs: 2900,
            measured              : true,
            verified              : true,
            publishable           : false
        });
        expect(receipt.publishableUnmet.some(item => item.includes('coldWarmState'))).toBe(true)
    });

    test('arm 7: untrusted sender throws first and leaves persistenceTracker completely untouched', async () => {
        const run = await trackedVerifyHost();

        await expect(run.broker.evaluate({sender: 'forged'}, {})).rejects.toThrow('shell-setup-evaluate: untrusted sender');
        await expect(run.broker.effect({sender: 'forged'}, {effectId: 'verify'})).rejects.toThrow('shell-setup-effect: untrusted sender');

        expect(run.emitted).toEqual([]);
        expect(run.tracker.buildReceipt()).toMatchObject({
            classification        : 'absent',
            stage                 : 'absent',
            recordOrigin          : null,
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        })
    })
});
