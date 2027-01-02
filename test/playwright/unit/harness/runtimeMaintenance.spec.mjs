import {expect, test}                                                                  from '@playwright/test';
import fs                                                                              from 'node:fs/promises';
import path                                                                            from 'node:path';
import os                                                                              from 'node:os';
import * as verifier                                                                   from 'neo-agent-brain/runtime-generation';
import * as references                                                                 from 'neo-agent-brain/runtime-generation-lease';
import * as journal                                                                    from 'neo-agent-brain/launch-admission-journal';
import * as leases                                                                     from 'neo-agent-brain/file-lease';
import {pathToFileURL}                                                                 from 'node:url';
import {fileURLToPath}                                                                 from 'node:url';
import {materializeRuntimeGeneration, removeOwnedRuntimeTree}                          from '../../../../harness/runtimeGeneration.mjs';
import {holdPackageTransaction, inspectPackageSlot, publishPackageSlots}               from '../../../../harness/packageSlots.mjs';
import {WAKE_RECEIVER_LAUNCH_AGENT}                                                    from '../../../../harness/wakeReceiver.mjs';
import {RUNTIME_MAINTENANCE_LEASED_DEADLINE_MS, retireRuntimeGenerations, runtimeMaintenanceReporter, startRuntimeMaintenance}
                                                                                       from '../../../../harness/runtimeMaintenance.mjs';

/** @summary Builds a real sealed generation using the production publisher and a fixture binary probe. */
async function generation(root, directory, revision) {
    const bundlePath  = path.join(root, 'build-' + revision, 'Neo Harness.app');
    const runtimeRoot = path.join(bundlePath, 'Contents/Resources/organism');
    const executable  = path.join(bundlePath, 'Contents/MacOS/Neo Harness');
    const receipt     = {electronVersion: '43.5.0', owners: Object.fromEntries(['product', 'brain', 'engine'].map(name =>
        [name, {revision: revision.repeat(40)}]))};
    await fs.mkdir(runtimeRoot, {recursive: true});
    await fs.mkdir(path.dirname(executable), {recursive: true});
    await fs.writeFile(path.join(runtimeRoot, 'organism-build-info.json'), JSON.stringify(receipt));
    await fs.writeFile(executable, 'fixture executable\n', {mode: 0o755});
    const options = {bundlePath, runtimeRoot, executable, directory, verifier, references,
        probe: () => ({platform: process.platform, arch: process.arch, electronVersion: '43.5.0',
            nodeVersion: process.versions.node, moduleAbi: process.versions.modules, launchProtocol: verifier.LAUNCH_ADMISSION_PROTOCOL})};
    return {bundlePath, options, value: await materializeRuntimeGeneration(options)};
}

/** @summary Supplies the real journal codec with one original surviving or terminal Start. */
function seat(runtime, state = 'running', flags = {}) {
    return {state, ownershipUnresolved: false, cleanupUnresolved: false, ...flags,
        start: {version: 2, agentId: 'seat', identity: 'neo-gpt-sophie', harnessType: 'codex',
            pid            : 42, pidStartedAt: 'Thu Oct 15 09:00:00 2026', startedAt: '2026-10-15T09:00:00.000Z',
            cwd            : '/workspace', instanceHome: '/seat', launchCommand: '/harness', launchInterpreter: null,
            profileArg     : null, leaseRequired: false, runtime: verifier.runtimeGenerationPin(runtime), planSha256: 'd'.repeat(64),
            profile        : null, admissionGeneration: null,
            bridgeAuthority: {version: 1, source: 'registry-file', registryRoot: '/registry', publicKeySha256: 'e'.repeat(64)}, targets: []}};
}

test.describe('harness/runtimeMaintenance — actual guarded retirement', () => {
    let root, directory, current, rollback, unused, owner, journalDirectory;
    const snapshot      = (seats = [], generations = []) => ({version: journal.ADMISSION_SNAPSHOT_VERSION, seats, generations});
    const transactionFn = () => holdPackageTransaction({directory: path.join(root, 'installer'), acquireLease: leases.holdFileLease});
    const options       = () => ({
        directory, currentGeneration: current.value, journalDirectory, verifier, references, journal, leases,
        wakeReceiverPlistPath  : path.join(root, 'home', 'Library', 'LaunchAgents', WAKE_RECEIVER_LAUNCH_AGENT),
        wakeReceiverCustodyPath: path.join(root, 'state', 'wake-receiver', 'setup-custody.json')
    });
    const emptyCensus   = async () => ({state: 'observed', reason: null, processes: []});
    const maintain      = overrides => retireRuntimeGenerations(options(), {transactionFn, inspectProcesses: emptyCensus, ...overrides});
    test.beforeEach(async () => {
        root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-maintenance-')));
        directory = path.join(root, 'runtime');
        current = await generation(root, directory, '1');
        rollback = await generation(root, directory, '2');
        unused = await generation(root, directory, '3');
        journalDirectory = path.join(root, 'fleet/launch-admission');
        owner = journal.openLaunchAdmissionJournal({directory: journalDirectory,
            validateSnapshot: journal.isAdmissionSnapshot, emptySnapshot: snapshot()});
        const packageGuard = transactionFn(), referenceGuard = references.holdRuntimeGenerationReferences({directory});
        try {
            publishPackageSlots({directory, verifier, references, packageGuard, referenceGuard,
                slots: [inspectPackageSlot(current.bundlePath), inspectPackageSlot(rollback.bundlePath), inspectPackageSlot(current.bundlePath + '.restoring')]});
        } finally { referenceGuard.release(); packageGuard.release() }
    });
    test.afterEach(async () => { owner.close(); await removeOwnedRuntimeTree(root) });

    test('a foreign artifact and a corrupt digest are reported without stranding a verified orphan', async () => {
        const pool = path.join(directory,'wake-artifacts-v1'), incoming = path.join(pool,'orphan');
        await fs.mkdir(pool,{mode:0o700});
        await fs.mkdir(incoming,{mode:0o700});
        await fs.writeFile(path.join(incoming,'hook'),'hook',{mode:0o444});
        await fs.chmod(incoming,0o555);
        const {digest} = await verifier.inventoryRuntimePayload(incoming);
        await fs.rename(incoming,path.join(pool,digest));
        await fs.writeFile(path.join(pool,'.DS_Store'),'foreign');
        const corrupt = 'f'.repeat(64);
        await fs.mkdir(path.join(pool,corrupt),{mode:0o555});
        const result = await maintain();
        expect(result.state).toBe('observed');
        expect(result.artifacts).toEqual(expect.arrayContaining([
            {id:'.DS_Store',state:'retained',reason:'wake-artifact-unrecognized-entry'},
            {id:corrupt,state:'retained',reason:'wake-artifact-integrity-failed'}, {id:digest,state:'removed'}
        ]));
        expect((await fs.readdir(pool)).sort()).toEqual(['.DS_Store',corrupt]);
        const warnings = [], report = runtimeMaintenanceReporter({warn:message => warnings.push(message),log(){}});
        report(result); report(await maintain());
        expect(warnings.sort()).toEqual(['HARNESS_RUNTIME_MAINTENANCE_DEFERRED wake-artifact-integrity-failed',
            'HARNESS_RUNTIME_MAINTENANCE_DEFERRED wake-artifact-unrecognized-entry']);
        owner.write(snapshot([seat(unused.value,'running')]));
        const blocked = await maintain();
        expect(blocked).toMatchObject({state:'deferred',reason:'wake-artifact-journal-reference-unknown'});
        report(blocked); report(await maintain());
        expect(warnings.filter(line => line.endsWith('wake-artifact-journal-reference-unknown'))).toHaveLength(1);
    });

    test('normal maintenance removes only a verified unused generation and protects installed, rollback and host', async () => {
        const result = await maintain({inspectProcesses: async input => {
            expect(transactionFn).toThrow(/held/);
            expect(() => references.holdRuntimeGenerationReferences({directory})).toThrow(/held/);
            expect(input.directories).toHaveLength(1);
            return emptyCensus();
        }});
        expect(result.state).toBe('observed');
        expect(result.generations.find(row => row.id === unused.value.id), JSON.stringify(result)).toMatchObject({state: 'removed'});
        await expect(fs.stat(unused.value.directory)).rejects.toMatchObject({code: 'ENOENT'});
        expect(await verifier.readRuntimeGeneration({directory: current.value.directory})).toEqual(current.value);
        expect(await verifier.readRuntimeGeneration({directory: rollback.value.directory})).toEqual(rollback.value);
        expect((await fs.readdir(directory)).filter(name => name.startsWith('.retiring-'))).toEqual([]);
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
    });

    for (const [state, flags] of [['running', {}], ['exited', {ownershipUnresolved: true}], ['stopped', {cleanupUnresolved: true}]]) {
        test(`zero children retains a ${state} original Start with ${JSON.stringify(flags)}`, async () => {
            owner.write(snapshot([seat(unused.value, state, flags)]));
            const result = await maintain();
            expect(result.generations.find(row => row.id === unused.value.id).state).toBe('retained');
            expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
        });
    }

    test('an unrevoked admission protects the original runtime even without a roster seat', async () => {
        owner.write(snapshot([], [{id: 'orphan', agentId: 'seat', identity: 'neo-gpt-sophie', state: 'active', reason: null,
            reservedAt: '2026-10-15T09:00:00Z', activatedAt: null, revokedAt: null, definitionHash: 'f'.repeat(64),
            runtime   : verifier.runtimeGenerationPin(unused.value), credentialBindings: {}, residentBindings: {}, servers: []}]));
        const result = await maintain();
        expect(result.generations.find(row => row.id === unused.value.id).reasons).toContainEqual({code: 'admission-reference-held', subject: 'seat'});
    });

    test('unknown census or a lingering child retains a terminal generation', async () => {
        owner.write(snapshot([seat(unused.value, 'exited')]));
        for (const census of [{state: 'unknown', processes: []}, {state: 'observed', processes: [{pid: 42, directories: [unused.value.directory]}]}]) {
            const result = await maintain({inspectProcesses: async () => census});
            expect(result.generations.find(row => row.id === unused.value.id).state).toBe('retained');
            expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
        }
        expect((await maintain()).generations.find(row => row.id === unused.value.id).state).toBe('removed');
    });

    test('missing package evidence and legacy-writer snapshots cannot authorize removal', async () => {
        owner.write({...snapshot(), version: 6});
        expect((await maintain()).generations.find(row => row.id === unused.value.id).reasons).toContainEqual({code: 'runtime-references-unknown'});
        owner.write(snapshot());
        await fs.unlink(path.join(directory, '.package-slots.json'));
        expect((await maintain()).generations.find(row => row.id === unused.value.id).reasons).toContainEqual({code: 'package-protection-unknown'});
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
    });

    test('fresh journal evidence after the process await prevents a stale absence decision', async () => {
        const result = await maintain({inspectProcesses: async () => {
            owner.write(snapshot([seat(unused.value)]));
            return emptyCensus();
        }});
        expect(result.generations.find(row => row.id === unused.value.id).reasons).toContainEqual({code: 'seat-pin-held', subject: 'seat'});
        expect(await fs.stat(unused.value.directory)).toBeTruthy();
    });

    test('a modified payload never reaches quarantine or the removal callback', async () => {
        await fs.chmod(unused.value.executable, 0o755);
        await fs.writeFile(unused.value.executable, 'changed');
        await fs.chmod(unused.value.executable, 0o555);
        let   removals = 0;
        const result   = await maintain({removeTree: async () => { removals++ }});
        expect(removals).toBe(0);
        expect(result.generations.find(row => row.id === unused.value.id).reasons).toContainEqual({code: 'runtime-integrity-failed'});
    });

    test('an interrupted removal resumes from its inode-bound receipt after the manifest is gone', async () => {
        let interrupted;
        await maintain({removeTree: async target => {
            interrupted = target;
            await fs.chmod(target, 0o700);
            await fs.unlink(path.join(target, verifier.RUNTIME_GENERATION_RECORD));
            throw Error('fixture interrupted removal');
        }});
        expect(interrupted).toContain('/.retiring-');
        await expect(fs.stat(unused.value.directory)).rejects.toMatchObject({code: 'ENOENT'});
        const result = await maintain();
        expect(result.generations.find(row => row.id === unused.value.id).state).toBe('removed');
        await expect(fs.stat(interrupted)).rejects.toMatchObject({code: 'ENOENT'});
        expect((await fs.readdir(directory)).filter(name => name.startsWith('.retiring-'))).toEqual([]);
    });

    test('a failure before rename leaves the published seal intact and clears only the orphan receipt', async () => {
        await maintain({renameTree() { throw Error('fixture interrupted before rename') }});
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
        owner.write(snapshot([seat(unused.value)]));
        const result = await maintain();
        expect(result.generations.some(row => row.state === 'receipt-cleared')).toBe(true);
        expect(result.generations.some(row => row.state === 'removed')).toBe(false);
        expect((await fs.readdir(directory)).filter(name => name.startsWith('.retiring-'))).toEqual([]);
    });

    test('a held file in quarantine prevents cleanup after interrupted removal', async () => {
        let interrupted;
        await maintain({removeTree: async target => { interrupted = target; throw Error('fixture stop') }});
        const result = await maintain({inspectProcesses: async () => ({state: 'observed', processes: [{pid: 42, directories: [interrupted]}]})});
        expect(result.generations.find(row => row.id === unused.value.id).reasons).toContainEqual({code: 'runtime-process-held', subject: 42});
        expect(await fs.stat(interrupted)).toBeTruthy();
    });

    test('a substituted quarantine inode is retained and never adopted as the removal target', async () => {
        let interrupted;
        await maintain({removeTree: async target => { interrupted = target; throw Error('fixture stop') }});
        await fs.rename(interrupted, interrupted + '-original');
        await fs.mkdir(interrupted, {mode: 0o700});
        await fs.writeFile(path.join(interrupted, 'keep'), 'foreign');
        let   removals = 0;
        const result   = await maintain({removeTree: async () => { removals++ }});
        expect(removals).toBe(0);
        expect(result.generations.some(row => row.state === 'retained')).toBe(true);
        expect(await fs.readFile(path.join(interrupted, 'keep'), 'utf8')).toBe('foreign');
    });

    test('a pass whose await never settles releases both leases at its deadline and names the step', async () => {
        const lease = path.join(directory, references.RUNTIME_REFERENCE_LEASE);
        let entered, later, strike;
        const result = await retireRuntimeGenerations({...options(), deadlineMs: 200}, {
            transactionFn,
            inspectProcesses: () => {
                entered = fs.readFile(lease, 'utf8');
                later   = new Promise(resolve => setTimeout(resolve, 100)).then(() => fs.readFile(lease, 'utf8'));
                later.then(strike, strike);
                return new Promise(() => {})
            },
            // The deadline strikes once the lease was read twice: on a slow machine a clock would end the pass before.
            setTimeoutFn: (callback, ms) => { if (ms === 200) strike = callback; return 0 }
        });
        expect(result).toMatchObject({state: 'deferred', reason: 'pass-deadline', phase: {step: 'census', id: unused.value.id}});
        // A stuck step does not pulse: the lease's lastPulse stays where the pass last made progress.
        expect(JSON.parse(await later).lastPulse).toBe(JSON.parse(await entered).lastPulse);
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
        expect((await fs.readdir(directory)).filter(name => name.startsWith('.retiring-'))).toEqual([]);
    });

    test('a verify that never settles keeps no seat Start or install waiting', async () => {
        let entered;
        const verifying = new Promise(resolve => { entered = resolve });
        const stuck     = {...verifier, readRuntimeGeneration: () => { entered(); return new Promise(() => {}) }};
        const pass      = retireRuntimeGenerations({...options(), verifier: stuck, deadlineMs: 300}, {transactionFn, inspectProcesses: emptyCensus});
        await verifying;
        // a seat Start's bounded wait gets the reference lease while the verify hangs
        expect((await references.waitForRuntimeGenerationReferences({directory, deadlineMs: 50})).release()).toBe(true);
        expect(transactionFn().release()).toBe(true);
        expect(await pass).toMatchObject({state: 'deferred', reason: 'pass-deadline', phase: {step: 'verify', id: unused.value.id}});
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
    });

    test('a census that never settles keeps a seat Start waiting no longer than the leased deadline', async () => {
        let entered;
        const inCensus = new Promise(resolve => { entered = resolve });
        const pass     = retireRuntimeGenerations({...options(), deadlineMs: 5000, leasedDeadlineMs: 100},
            {transactionFn, inspectProcesses: () => { entered(); return new Promise(() => {}) }});
        await inCensus;
        expect((await references.waitForRuntimeGenerationReferences({directory, deadlineMs: 1000})).release()).toBe(true);
        expect(await pass).toMatchObject({state: 'deferred', reason: 'lease-deadline', phase: {step: 'census', id: unused.value.id}});
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
    });

    test('the leased deadline stays below the time a seat Start waits for the lease', () => {
        expect(RUNTIME_MAINTENANCE_LEASED_DEADLINE_MS).toBeLessThan(references.RUNTIME_REFERENCE_START_WAIT_MS);
    });

    test('a wake-artifact directory read that never settles frees both leases at the leased deadline', async () => {
        test.setTimeout(15000);
        owner.write(snapshot([seat(unused.value)]));
        const pool = path.join(directory, 'wake-artifacts-v1'), readdir = fs.readdir;
        await fs.mkdir(pool, {mode: 0o700});
        fs.readdir = (target, ...rest) => target === pool ? new Promise(() => {}) : readdir.call(fs, target, ...rest);
        try {
            const started = Date.now(),
                  result  = await retireRuntimeGenerations({...options(), deadlineMs: 10000, leasedDeadlineMs: 1000},
                      {transactionFn, inspectProcesses: emptyCensus});
            expect(Date.now() - started, 'released at the leased deadline, not the pass deadline').toBeLessThan(5000);
            expect(result).toMatchObject({state: 'deferred', reason: 'lease-deadline', phase: {step: 'wake-scan'}});
            expect(transactionFn().release()).toBe(true);
            expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true)
        } finally { fs.readdir = readdir }
    });

    /** @summary Seals one unreferenced wake artifact under its digest in `pool`, as the publisher would. */
    async function sealArtifact(pool, content) {
        const incoming = path.join(pool, 'incoming');
        await fs.mkdir(incoming, {mode: 0o700});
        await fs.writeFile(path.join(incoming, 'hook'), content, {mode: 0o444});
        await fs.chmod(incoming, 0o555);
        const {digest} = await verifier.inventoryRuntimePayload(incoming);
        await fs.rename(incoming, path.join(pool, digest));
        return digest
    }

    test('a wake-artifact verify that never settles starts no further artifact work, and the scheduler backs off', async () => {
        test.setTimeout(15000);
        owner.write(snapshot([seat(unused.value)]));
        const pool = path.join(directory, 'wake-artifacts-v1');
        await fs.mkdir(pool, {mode: 0o700});
        const artifacts = [await sealArtifact(pool, 'one'), await sealArtifact(pool, 'two')].sort();
        let entered, inventories = 0, removals = 0, pass, tick, passes = 0;
        const verifying = new Promise(resolve => { entered = resolve });
        const stuck     = {...verifier, inventoryRuntimePayload(dir, ...rest) {
            if (path.dirname(dir) !== pool) return verifier.inventoryRuntimePayload(dir, ...rest);
            inventories++;
            entered();
            return new Promise(() => {})
        }};
        const maintenance = startRuntimeMaintenance(({signal}) => {
            passes++;
            return pass = retireRuntimeGenerations({...options(), verifier: stuck, deadlineMs: 10000, leasedDeadlineMs: 1000, signal},
                {transactionFn, inspectProcesses: emptyCensus, removeTree: async target => { removals++; return removeOwnedRuntimeTree(target) }})
        }, {intervalMs: 1000, maxBackoffMs: 4000, now: () => 0, setIntervalFn(callback) { tick = callback; return {unref() {}} }, clearIntervalFn() {}});
        await verifying;
        const result = await pass;
        expect(result).toMatchObject({state: 'deferred', reason: 'lease-deadline', phase: {step: 'wake-verify'}});
        expect(inventories, 'no artifact after the stuck one is read').toBe(1);
        expect(removals, 'no removal starts after the halt').toBe(0);
        expect((await fs.readdir(pool)).sort()).toEqual(artifacts);
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
        await new Promise(resolve => setImmediate(resolve));
        tick();
        await new Promise(resolve => setImmediate(resolve));
        expect(passes, 'the next tick waits out the back-off').toBe(1);
        await maintenance.close()
    });

    /** @summary Holds a pass inside its first removal under `parent`, fires the leased deadline there, then lets the removal finish or reject with `failure`. */
    async function haltDuringRemoval(parent, failure) {
        let leased, resume, entered, removals = 0;
        const inRemoval = new Promise(resolve => { entered = resolve }),
              paused    = new Promise(resolve => { resume = resolve });
        const pending   = retireRuntimeGenerations({...options(), deadlineMs: 10000, leasedDeadlineMs: 1000}, {transactionFn,
            inspectProcesses: emptyCensus,
            removeTree      : async target => {
                if (path.dirname(target) === parent) { removals++; entered(); await paused; if (failure) throw failure }
                return removeOwnedRuntimeTree(target)
            },
            setTimeoutFn    : (callback, ms) => { if (ms === 1000) leased = callback; return 0 },
            clearTimeoutFn() {}});
        await inRemoval;
        leased();
        resume();
        return {result: await pending, removals}
    }

    test('a leased deadline during the last wake-artifact removal still defers the pass, so the scheduler backs off', async () => {
        owner.write(snapshot([seat(unused.value)]));
        const pool = path.join(directory, 'wake-artifacts-v1');
        await fs.mkdir(pool, {mode: 0o700});
        const only = await sealArtifact(pool, 'one');
        const {result} = await haltDuringRemoval(pool);
        expect(result).toMatchObject({state: 'deferred', reason: 'lease-deadline', phase: {step: 'wake-remove', id: only}});
        expect(await fs.readdir(pool), 'the removal in flight finished').toEqual([]);
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
    });

    test('the last wake-artifact removal failing after a leased deadline still defers the pass, so the scheduler backs off', async () => {
        owner.write(snapshot([seat(unused.value)]));
        const pool = path.join(directory, 'wake-artifacts-v1');
        await fs.mkdir(pool, {mode: 0o700});
        const only = await sealArtifact(pool, 'one');
        const {result} = await haltDuringRemoval(pool, Object.assign(Error('io'), {code: 'EIO'}));
        expect(result).toMatchObject({state: 'deferred', reason: 'lease-deadline', phase: {step: 'wake-remove', id: only}});
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
    });

    test('a generation removal failing after a leased deadline leaves as the halt with its phase, starting no artifact scan', async () => {
        const {result} = await haltDuringRemoval(directory, Object.assign(Error('io'), {code: 'EIO'}));
        expect(result).toMatchObject({state: 'deferred', reason: 'lease-deadline', phase: {step: 'remove', id: unused.value.id}});
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
    });

    test('a wake-artifact removal that fails without a halt keeps its filesystem error, and the pass settles', async () => {
        owner.write(snapshot([seat(unused.value)]));
        const pool = path.join(directory, 'wake-artifacts-v1');
        await fs.mkdir(pool, {mode: 0o700});
        const only   = await sealArtifact(pool, 'one');
        const result = await retireRuntimeGenerations(options(), {transactionFn, inspectProcesses: emptyCensus,
            removeTree: async () => { throw Object.assign(Error('io'), {code: 'EIO'}) }});
        expect(result).toMatchObject({state: 'observed', artifacts: [{id: only, state: 'retained', reason: 'EIO'}]});
    });

    test('a leased deadline during a wake-artifact removal starts no later artifact and reports the removal phase', async () => {
        owner.write(snapshot([seat(unused.value)]));
        const pool = path.join(directory, 'wake-artifacts-v1');
        await fs.mkdir(pool, {mode: 0o700});
        const [first, second] = [await sealArtifact(pool, 'one'), await sealArtifact(pool, 'two')].sort();
        const {result, removals} = await haltDuringRemoval(pool);
        expect(result).toMatchObject({state: 'deferred', reason: 'lease-deadline', phase: {step: 'wake-remove', id: first}});
        expect(removals, 'no later artifact starts after the halt').toBe(1);
        expect(await fs.readdir(pool), 'the removal in flight finished').toEqual([second]);
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
    });

    test('a generation replaced during its lease-free verify is retained, not removed', async () => {
        const swapping = {...verifier, async readRuntimeGeneration(input) {
            if (input.directory === unused.value.directory) {
                await fs.rename(input.directory, input.directory + '-original');
                await fs.cp(input.directory + '-original', input.directory, {recursive: true});
            }
            return verifier.readRuntimeGeneration(input);
        }};
        let   removals = 0;
        const result   = await retireRuntimeGenerations({...options(), verifier: swapping},
            {transactionFn, inspectProcesses: emptyCensus, removeTree: async () => { removals++ }});
        expect(removals).toBe(0);
        expect(result.generations.find(row => row.id === unused.value.id).reasons).toContainEqual({code: 'runtime-generation-changed'});
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);
    });

    test('an owner abort ends a pass stuck in a step at once', async () => {
        const controller = new AbortController();
        const result     = await retireRuntimeGenerations({...options(), signal: controller.signal},
            {transactionFn, inspectProcesses: () => { controller.abort(); return new Promise(() => {}) }});
        expect(result).toMatchObject({state: 'deferred', reason: 'pass-aborted', phase: {step: 'census', id: unused.value.id}});
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
    });

    test('a halt never abandons a removal in flight: a successor cannot take custody until it finishes', async () => {
        const controller = new AbortController();
        let resume, entered;
        const paused    = new Promise(resolve => { resume = resolve });
        const inRemoval = new Promise(resolve => { entered = resolve });
        const pending   = retireRuntimeGenerations({...options(), signal: controller.signal, deadlineMs: 50}, {transactionFn,
            inspectProcesses: emptyCensus, removeTree: async target => { entered(target); await paused; return removeOwnedRuntimeTree(target) }});
        const target = await inRemoval;
        controller.abort();
        await new Promise(resolve => setTimeout(resolve, 100)); // past the deadline as well
        // a successor reaches neither lease, so it cannot retain or replace the tree under the removal
        expect(transactionFn).toThrow(/held/);
        expect(() => references.holdRuntimeGenerationReferences({directory})).toThrow(/held/);
        expect((await retireRuntimeGenerations(options(), {transactionFn, inspectProcesses: emptyCensus})).state).toBe('deferred');
        expect(await fs.stat(target)).toBeTruthy();
        resume();
        const result = await pending;
        expect(result, 'the halt leaves after the removal, with its phase').toMatchObject({state: 'deferred', reason: 'pass-aborted', phase: {step: 'remove', id: unused.value.id}});
        expect(result.generations.find(row => row.id === unused.value.id)).toMatchObject({state: 'removed'});
        await expect(fs.stat(target)).rejects.toMatchObject({code: 'ENOENT'});
        expect(await verifier.readRuntimeGeneration({directory: current.value.directory})).toEqual(current.value);
        expect(await verifier.readRuntimeGeneration({directory: rollback.value.directory})).toEqual(rollback.value);
        expect(transactionFn().release()).toBe(true);
        expect(references.holdRuntimeGenerationReferences({directory}).release()).toBe(true);
    });

    test('a concurrent reference owner defers maintenance without creating retirement state', async () => {
        const held = references.holdRuntimeGenerationReferences({directory});
        try {
            expect((await maintain()).state).toBe('deferred');
            expect((await fs.readdir(directory)).filter(name => name.startsWith('.retiring-'))).toEqual([]);
        } finally { held.release() }
        expect(transactionFn().release()).toBe(true);
    });

    test('AC-3: maintenance retains a generation referenced by the wake-receiver plist or setup-custody across upgrades until the receiver switches to a newer generation', async () => {
        const
            brainRoot  = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../node_modules/neo-agent-brain'),
            {serializeWakeReceiverPlist} = await import(pathToFileURL(path.join(brainRoot, 'ai/services/fleet/wakeReceiverSetup.mjs')).href),
            templateXml = await fs.readFile(path.join(brainRoot, 'deploy/host/com.neomjs.agent-os-wake.plist'), 'utf8'),
            plistPath   = path.join(root, 'home', 'Library', 'LaunchAgents', WAKE_RECEIVER_LAUNCH_AGENT),
            stateDir    = path.join(root, 'state', 'wake-receiver'),
            custodyPath = path.join(stateDir, 'setup-custody.json'),
            manifestPath = path.join(stateDir, 'manifest.json'),
            maintainWithWake = overrides => retireRuntimeGenerations({
                ...options(),
                wakeReceiverCustodyPath: custodyPath,
                wakeReceiverPlistPath  : plistPath
            }, {transactionFn, inspectProcesses: emptyCensus, ...overrides}),
            writePlistFor = async gen => {
                await fs.mkdir(path.dirname(plistPath), {recursive: true});
                await fs.writeFile(plistPath, serializeWakeReceiverPlist({
                    executable       : gen.executable,
                    extraEnv         : {ELECTRON_RUN_AS_NODE: '1'},
                    manifestPath,
                    runtimeGeneration: gen,
                    runtimeRoot      : gen.runtimeRoot,
                    stateDir,
                    templateXml
                }), 'utf8')
            },
            writeCustodyFor = async (gen, extras = {}) => {
                await fs.mkdir(stateDir, {recursive: true});
                await fs.writeFile(custodyPath, JSON.stringify({
                    executable       : gen.executable,
                    installState     : 'active',
                    label            : 'com.neomjs.agent-os-wake',
                    manifestPath,
                    plistPath,
                    runtimeGeneration: verifier.runtimeGenerationPin(gen),
                    runtimeRoot      : gen.runtimeRoot,
                    schemaVersion    : 1,
                    stateDir,
                    ...extras
                }, null, 2), 'utf8')
            };

        // 1. Plist alone references `unused`: retained across sweep.
        await writePlistFor(unused.value);
        let result = await maintainWithWake();
        expect(result.generations.find(row => row.id === unused.value.id)).toMatchObject({
            reasons: expect.arrayContaining([{code: 'wake-receiver-reference-held', subject: 'launch-agent'}]),
            state  : 'retained'
        });
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value);

        // 2. Custody alone references `unused` (plist absent): still retained.
        await fs.unlink(plistPath);
        await writeCustodyFor(unused.value);
        result = await maintainWithWake();
        expect(result.generations.find(row => row.id === unused.value.id)).toMatchObject({
            reasons: expect.arrayContaining([{code: 'wake-receiver-reference-held', subject: 'setup-custody'}]),
            state  : 'retained'
        });

        // 3. Mid-upgrade (`installState: 'installing'`, plist already on `current`, `previousOwned` still on `unused`): `unused` remains retained!
        await writePlistFor(current.value);
        await writeCustodyFor(current.value, {
            installState : 'installing',
            previousOwned: {
                executable       : unused.value.executable,
                runtimeGeneration: verifier.runtimeGenerationPin(unused.value),
                runtimeRoot      : unused.value.runtimeRoot
            }
        });
        result = await maintainWithWake();
        expect(result.generations.find(row => row.id === unused.value.id)).toMatchObject({
            reasons: expect.arrayContaining([{code: 'wake-receiver-reference-held', subject: 'setup-custody'}]),
            state  : 'retained'
        });

        // 4. Fresh wake-receiver evidence after the process census await prevents a stale absence decision.
        await writeCustodyFor(current.value);
        result = await maintainWithWake({
            inspectProcesses: async () => {
                await writePlistFor(unused.value);
                return emptyCensus()
            }
        });
        expect(result.generations.find(row => row.id === unused.value.id)).toMatchObject({
            reasons: expect.arrayContaining([{code: 'wake-receiver-reference-held', subject: 'launch-agent'}]),
            state  : 'retained'
        });

        // 5. Once BOTH plist and active custody switch to `current`, `unused` retires cleanly!
        await writePlistFor(current.value);
        await writeCustodyFor(current.value);
        result = await maintainWithWake();
        expect(result.generations.find(row => row.id === unused.value.id)).toMatchObject({state: 'removed'});
        await expect(fs.stat(unused.value.directory)).rejects.toMatchObject({code: 'ENOENT'})
    });

    test('AC-3: unreadable, malformed, symlinked, or omitted wake-receiver plist/custody fails safe and prunes nothing', async () => {
        const
            plistPath   = path.join(root, 'home', 'Library', 'LaunchAgents', WAKE_RECEIVER_LAUNCH_AGENT),
            stateDir    = path.join(root, 'state', 'wake-receiver'),
            custodyPath = path.join(stateDir, 'setup-custody.json'),
            maintainWithWake = (overrides = {}) => retireRuntimeGenerations({
                ...options(),
                wakeReceiverCustodyPath: custodyPath,
                wakeReceiverPlistPath  : plistPath,
                ...overrides
            }, {transactionFn, inspectProcesses: emptyCensus});

        await fs.mkdir(path.dirname(plistPath), {recursive: true});
        await fs.mkdir(stateDir, {recursive: true});

        const malformedPlists = [
            ['binary plist', 'bplist00\u0000\u0001'],
            ['comment-injected plist', '<?xml version="1.0"?><plist version="1.0"><dict><!-- comment --><key>ProgramArguments</key><array><string>/bin/sh</string></array></dict></plist>'],
            ['truncated XML', '<plist version="1.0"><dict><key>ProgramArguments</key>'],
            ['duplicate --neo-runtime-generation', `<?xml version="1.0"?><plist version="1.0"><dict><key>ProgramArguments</key><array><string>/bin/node</string><string>--neo-runtime-generation=${current.value.directory}</string><string>--neo-runtime-generation=${unused.value.directory}</string></array></dict></plist>`]
        ];

        for (const [label, content] of malformedPlists) {
            await fs.writeFile(plistPath, content, 'utf8');
            const result = await maintainWithWake();

            expect(result.generations.find(row => row.id === unused.value.id), label).toMatchObject({
                reasons: expect.arrayContaining([{code: 'wake-receiver-references-unknown'}]),
                state  : 'retained'
            });
            expect(await verifier.readRuntimeGeneration({directory: unused.value.directory}), label).toEqual(unused.value)
        }

        await fs.unlink(plistPath);

        const malformedCustody = [
            ['invalid JSON', '{not json'],
            ['unknown schemaVersion', JSON.stringify({schemaVersion: 99})],
            ['malformed runtimeGeneration pin', JSON.stringify({schemaVersion: 1, runtimeGeneration: {id: 'not-a-pin'}})]
        ];

        for (const [label, content] of malformedCustody) {
            await fs.writeFile(custodyPath, content, 'utf8');
            const result = await maintainWithWake();

            expect(result.generations.find(row => row.id === unused.value.id), label).toMatchObject({
                reasons: expect.arrayContaining([{code: 'wake-receiver-references-unknown'}]),
                state  : 'retained'
            });
            expect(await verifier.readRuntimeGeneration({directory: unused.value.directory}), label).toEqual(unused.value)
        }

        // Symlinked custody file fails safe.
        const realTarget = path.join(root, 'target.json');

        await fs.writeFile(realTarget, JSON.stringify({schemaVersion: 1}), 'utf8');
        await fs.unlink(custodyPath);
        await fs.symlink(realTarget, custodyPath);
        const symlinkResult = await maintainWithWake();

        expect(symlinkResult.generations.find(row => row.id === unused.value.id)).toMatchObject({
            reasons: expect.arrayContaining([{code: 'wake-receiver-references-unknown'}]),
            state  : 'retained'
        });
        await fs.unlink(custodyPath);

        // Omitted wake-receiver paths fail safe (never silently skip wake-receiver checks in production).
        const omittedResult = await maintainWithWake({wakeReceiverCustodyPath: null, wakeReceiverPlistPath: null});

        expect(omittedResult.generations.find(row => row.id === unused.value.id)).toMatchObject({
            reasons: expect.arrayContaining([{code: 'wake-receiver-references-unknown'}]),
            state  : 'retained'
        });
        expect(await verifier.readRuntimeGeneration({directory: unused.value.directory})).toEqual(unused.value)
    });
});

test('maintenance cadence coalesces overlap and teardown joins the active pass', async () => {
    let tick, release, entered, calls = 0, cleared = false, closed = false;
    const started     = new Promise(resolve => { entered = resolve });
    const gate        = new Promise(resolve => { release = resolve });
    const maintenance = startRuntimeMaintenance(async () => { calls++; entered(); await gate }, {
        setIntervalFn(callback) { tick = callback; return {unref() {}} },
        clearIntervalFn() { cleared = true }
    });
    await started;
    tick(); tick();
    expect(calls).toBe(1);
    const closing = maintenance.close().then(() => { closed = true });
    await Promise.resolve();
    expect(cleared).toBe(true);
    expect(closed).toBe(false);
    release(); await closing;
    tick(); await Promise.resolve();
    expect(calls).toBe(1);
});

test('a pass that halts at its deadline waits longer before the next, and a settled pass resets the wait', async () => {
    const flush   = () => new Promise(resolve => setImmediate(resolve));
    const results = [{state: 'deferred', reason: 'pass-deadline'}, {state: 'deferred', reason: 'lease-deadline'}, {state: 'observed'}, {state: 'observed'}];
    let tick, clock = 0, calls = 0;
    const maintenance = startRuntimeMaintenance(async () => { calls++; return results.shift() }, {
        intervalMs: 1000, maxBackoffMs: 4000, now: () => clock,
        setIntervalFn(callback) { tick = callback; return {unref() {}} }, clearIntervalFn() {}
    });
    const at = async time => { clock = time; tick(); await flush() };
    await flush();
    expect(calls).toBe(1);                      // first halt: the next pass waits twice the cadence
    await at(1000);  expect(calls).toBe(1);
    await at(2000);  expect(calls).toBe(2);     // second halt: four times the cadence, which is the cap
    await at(5000);  expect(calls).toBe(2);
    await at(6000);  expect(calls).toBe(3);     // settles: the cadence applies again
    await at(7000);  expect(calls).toBe(4);
    await maintenance.close();
});

test('teardown aborts the running pass and never waits past its close bound', async () => {
    let seen;
    const maintenance = startRuntimeMaintenance(({signal} = {}) => { seen = signal; return new Promise(() => {}) }, {
        closeTimeoutMs: 20, setIntervalFn() { return {unref() {}} }, clearIntervalFn() {}
    });
    await maintenance.close();
    expect(seen?.aborted).toBe(true);
});
