import {expect, test} from '@playwright/test';
import {readFile}       from 'node:fs/promises';
import {
    FIRST_PERSISTENCE_CLASSES,
    FIRST_PERSISTENCE_RECEIPT_PREFIX,
    FIRST_PERSISTENCE_SCHEMA_VERSION,
    buildFirstPersistenceReceipt,
    classifyColdWarm,
    collectMachineProvenance,
    computeFirstPersistenceVerdict,
    createLaunchClock,
    readFirstPersistence
} from '../../../../harness/firstPersistence.mjs';

const
    RUN_ID    = '11111111-2222-4333-8444-555555555555',
    PLANE_ID  = 'neo-local-canonical',
    BOOT      = Date.UTC(2026, 11, 26, 12, 0, 0),
    isoAt     = offsetMs => new Date(BOOT + offsetMs).toISOString(),
    MACHINE   = Object.freeze({arch: 'arm64', cpuCount: 12, cpuModel: 'Apple M3 Pro', osRelease: '24.6.0', platform: 'darwin', totalMemBytes: 36 * 1024 ** 3}),
    CANDIDATE = Object.freeze({
        digest: 'a'.repeat(64), electronVersion: '43.8.1', source: 'packaged',
        owners: {brain: {name: 'neo-agent-brain', revision: 'b'.repeat(40)}, engine: {name: 'neo.mjs', revision: 'c'.repeat(40)}, product: {name: 'neo-agent-institution', revision: 'd'.repeat(40)}}
    });

function verifyRecord({createdAt = isoAt(500), dispatchedAt = isoAt(3000), memory = null, readback = null, recall = null, refused = null, outcome = 'pending', acceptedAt = undefined, reason = null, priorAttempts = [], preset = 'local-small', extraReceipts = []} = {}) {
    return {
        createdAt, runId: RUN_ID, target: {planeId: PLANE_ID},
        consents    : preset ? [{stepId: 'preset', answer: preset}] : [],
        receipts    : [...extraReceipts, {effectId: 'verify', outcome, ...(acceptedAt !== undefined ? {acceptedAt} : {}), ...(reason ? {reason} : {})}],
        verification: {runId: RUN_ID, planeId: PLANE_ID, attempt: {marker: 'marker-1', dispatchedAt, ...(refused ? {refused} : {})}, memory, readback, recall, priorAttempts}
    }
}

const makeEval = ({doneStatus = 'ok', doneReason = 'witnessed; recalled', composeUp = null, preset = 'local-small'} = {}) => ({
    steps: [...(preset ? [{id: 'preset', status: 'ok', answer: preset}] : []), ...(composeUp ? [{id: 'compose-up', ...composeUp}] : []), {id: 'done', status: doneStatus, reason: doneReason}]
});

test.describe('harness/firstPersistence — stateless record reader, clock, provenance & publication rule', () => {
    test('readFirstPersistence covers every witness story, edge-case order, legacy records, and clock boundaries', () => {
        const stories = [
            ['written + recalled', verifyRecord({memory: {id: 'm1', at: '2020-01-01T00:00:00.000Z', acknowledgedAt: isoAt(3800)}, readback: {at: isoAt(3900)}, recall: {at: isoAt(4200), hit: true}, outcome: 'accepted', acceptedAt: isoAt(4200)}), BOOT, {classification: 'fresh', firstPersistMs: 3800, verifiedFirstPersistMs: 4200}],
            ['written + pending recall', verifyRecord({memory: {id: 'm1', at: isoAt(3800), acknowledgedAt: isoAt(3800)}, readback: {at: isoAt(3900)}}), BOOT, {classification: 'fresh', firstPersistMs: 3800, verifiedFirstPersistMs: null}],
            ['written + pending readback', verifyRecord({memory: {id: 'm1', at: isoAt(3800), acknowledgedAt: isoAt(3800)}}), BOOT, {classification: 'fresh', firstPersistMs: 3800, verifiedFirstPersistMs: null}],
            ['refused', verifyRecord({refused: {at: isoAt(3200), reason: '403 denied'}, outcome: 'failed'}), BOOT, {classification: 'refused', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['unreachable (no memory)', verifyRecord({outcome: 'reconcile-required'}), BOOT, {classification: 'unreachable', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['unreachable (whitespace id)', verifyRecord({memory: {id: '   ', acknowledgedAt: isoAt(3800)}, outcome: 'pending'}), BOOT, {classification: 'unreachable', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['adopted (pending recall)', verifyRecord({dispatchedAt: isoAt(-60_000), memory: {id: 'm1', at: isoAt(-59_000)}, readback: {at: isoAt(2000), adopted: true}}), BOOT, {classification: 'adopted', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['adopted (recalled this launch)', verifyRecord({dispatchedAt: isoAt(-60_000), memory: {id: 'm1', at: isoAt(-59_000)}, readback: {at: isoAt(2000), adopted: true}, recall: {at: isoAt(2500), hit: true}, outcome: 'accepted', acceptedAt: isoAt(2500)}), BOOT, {classification: 'adopted', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['resumed (written prior launch, recalled here)', verifyRecord({createdAt: isoAt(-120_000), dispatchedAt: isoAt(-60_000), memory: {id: 'm1', acknowledgedAt: isoAt(-59_000)}, readback: {at: isoAt(-58_000)}, recall: {at: isoAt(2100), hit: true}, outcome: 'accepted', acceptedAt: isoAt(2100)}), BOOT, {classification: 'resumed', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['history-only after normal write', verifyRecord({createdAt: isoAt(-120_000), dispatchedAt: isoAt(-60_000), memory: {id: 'm1', acknowledgedAt: isoAt(-59_000)}, readback: {at: isoAt(-58_000)}, recall: {at: isoAt(-57_000), hit: true}, outcome: 'accepted', acceptedAt: isoAt(-57_000)}), BOOT, {classification: 'history-only', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['history-only after prior adopted write', verifyRecord({createdAt: isoAt(-120_000), dispatchedAt: isoAt(-90_000), memory: {id: 'm1', at: isoAt(-89_000)}, readback: {at: isoAt(-58_000), adopted: true}, recall: {at: isoAt(-57_000), hit: true}, outcome: 'accepted', acceptedAt: isoAt(-57_000)}), BOOT, {classification: 'history-only', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['absent (null)', null, BOOT, {classification: 'absent', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['absent (empty record)', {runId: RUN_ID, receipts: [], verification: null}, BOOT, {classification: 'absent', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['pre-acknowledgedAt legacy record', verifyRecord({memory: {id: 'm-legacy', at: isoAt(3800)}, readback: {at: isoAt(3900)}, recall: {at: isoAt(4200), hit: true}, outcome: 'accepted', acceptedAt: isoAt(4200)}), BOOT, {classification: 'fresh', firstPersistMs: null, verifiedFirstPersistMs: 4200}],
            ['exact 0ms launch boundary', verifyRecord({dispatchedAt: isoAt(0), memory: {id: 'm0', acknowledgedAt: isoAt(0)}, recall: {hit: true}, outcome: 'accepted', acceptedAt: isoAt(0)}), BOOT, {classification: 'fresh', firstPersistMs: 0, verifiedFirstPersistMs: 0}],
            ['1ms before boot -> history-only', verifyRecord({dispatchedAt: isoAt(0), memory: {id: 'm0', acknowledgedAt: isoAt(0)}, recall: {hit: true}, outcome: 'accepted', acceptedAt: isoAt(0)}), BOOT + 1, {classification: 'history-only', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['invalid bootEpochMs (null) fails closed', verifyRecord({memory: {id: 'm1', acknowledgedAt: isoAt(3800)}, recall: {hit: true}, outcome: 'accepted', acceptedAt: isoAt(4200)}), null, {classification: 'history-only', firstPersistMs: null, verifiedFirstPersistMs: null}],
            ['invalid bootEpochMs (NaN) fails closed', verifyRecord({memory: {id: 'm1', acknowledgedAt: isoAt(3800)}}), Number.NaN, {classification: 'resumed', firstPersistMs: null, verifiedFirstPersistMs: null}]
        ];

        for (const [label, record, bootEpochMs, expected] of stories) {
            expect(readFirstPersistence(record, bootEpochMs), label).toEqual(expected)
        }
    });

    test('createLaunchClock keeps setup stamps monotonic and immune to mid-launch NTP wall-clock jumps', () => {
        const realDateNow = Date.now;
        let wallMs = BOOT + 500, uptimeMs = 500;
        Date.now = () => wallMs;

        try {
            const clock = createLaunchClock({uptimeMs: () => uptimeMs});
            expect(clock.bootEpochMs).toBe(BOOT);

            // NTP steps wall clock backward 10 min before dispatch, then forward 2h before acknowledgement
            wallMs = BOOT - 600_000; uptimeMs = 3000;
            const dispatchedAt = new Date(clock.now()).toISOString();

            wallMs = BOOT + 7_200_000; uptimeMs = 3800;
            const acknowledgedAt = new Date(clock.now()).toISOString();

            uptimeMs = 4200;
            const acceptedAt = new Date(clock.now()).toISOString();

            const record = verifyRecord({
                createdAt: new Date(clock.bootEpochMs + 500).toISOString(),
                dispatchedAt, memory: {id: 'mem-ntp', at: '2020-01-01T00:00:00.000Z', acknowledgedAt},
                readback: {at: acceptedAt}, recall: {at: acceptedAt, hit: true}, outcome: 'accepted', acceptedAt
            });

            expect(readFirstPersistence(record, clock.bootEpochMs)).toEqual({
                classification: 'fresh', firstPersistMs: 3800, verifiedFirstPersistMs: 4200
            })
        } finally {
            Date.now = realDateNow
        }
    });

    test('firstPaint coexistence, cold/warm/fixture classification, provenance sanitization, and publication rule', () => {
        expect(FIRST_PERSISTENCE_RECEIPT_PREFIX).toBe('HARNESS_FIRST_PERSISTENCE_RECEIPT');
        expect(FIRST_PERSISTENCE_SCHEMA_VERSION).toBe(1);
        expect(FIRST_PERSISTENCE_CLASSES).toEqual(['fresh', 'resumed', 'adopted', 'history-only', 'absent', 'refused', 'unreachable']);

        const record = verifyRecord({
            memory: {id: 'mem-1', at: '2020-01-01T00:00:00.000Z', acknowledgedAt: isoAt(3800)},
            readback: {at: isoAt(3900)}, recall: {at: isoAt(4200), hit: true},
            outcome: 'accepted', acceptedAt: isoAt(4200), extraReceipts: [{effectId: 'compose-up', outcome: 'accepted'}]
        });

        const coldReceipt = buildFirstPersistenceReceipt({
            bootEpochMs: BOOT, candidate: CANDIDATE, evaluation: makeEval(), firstPaint: {firstPaintMs: 820},
            launchProfile: 'packaged-product', machine: MACHINE, record
        });

        expect(coldReceipt).toEqual({
            bootEpochMs: BOOT, candidate: {...CANDIDATE, revision: null}, classification: 'fresh',
            clocks: {
                firstPaint          : {event: 'cockpit-first-paint-ready', ms: 820, producer: 'harness/main.mjs#sanitizeFirstPaintReport (process.uptime)'},
                firstPersist        : {event: 'verify-write-acknowledged', ms: 3800, producer: 'ai/services/fleet/verifyEffect.mjs#performVerify (verification.memory.acknowledgedAt)'},
                verifiedFirstPersist: {event: 'verify-recall-accepted', ms: 4200, producer: 'ai/services/fleet/verifyEffect.mjs#performVerify (receipts[verify].acceptedAt)'}
            },
            coldWarmState: 'cold', doneStatus: 'ok', firstPaintMs: 820, firstPersistMs: 3800, launchProfile: 'packaged-product',
            machine: MACHINE, measured: true, preset: 'local-small', publishable: true, publishableUnmet: [],
            refusalReason: null, schemaVersion: 1, verified: true, verifiedFirstPersistMs: 4200,
            witness: {marker: 'marker-1', memoryId: 'mem-1', planeId: PLANE_ID, planeMemoryAt: '2020-01-01T00:00:00.000Z', priorAttemptCount: 0, runId: RUN_ID}
        });

        // Cold/warm/fixture detection
        expect(classifyColdWarm({bootEpochMs: BOOT, record, evaluation: makeEval({composeUp: {status: 'ok', receipt: null, reason: 'observed; not performed by this run'}})})).toBe('warm');
        expect(classifyColdWarm({bootEpochMs: BOOT, record: {...record, createdAt: isoAt(-10_000)}, evaluation: makeEval()})).toBe('warm');
        expect(classifyColdWarm({bootEpochMs: BOOT, record, evaluation: makeEval(), fixture: true})).toBe('fixture');

        const warmReceipt = buildFirstPersistenceReceipt({
            bootEpochMs: BOOT, candidate: CANDIDATE, launchProfile: 'packaged-product', machine: MACHINE, record,
            evaluation: makeEval({composeUp: {status: 'ok', receipt: null, reason: 'observed; not performed by this run'}})
        });
        expect(warmReceipt).toMatchObject({coldWarmState: 'warm', measured: true, verified: true, publishable: false});
        expect(warmReceipt.publishableUnmet.some(item => item.includes('coldWarmState'))).toBe(true);

        // Pre-acknowledgedAt legacy record fails closed (never defaults to 0)
        const legacyReceipt = buildFirstPersistenceReceipt({
            bootEpochMs: BOOT, candidate: CANDIDATE, evaluation: makeEval(), launchProfile: 'packaged-product', machine: MACHINE,
            record: verifyRecord({memory: {id: 'mem-legacy', at: isoAt(3800)}, recall: {hit: true}, outcome: 'accepted', acceptedAt: isoAt(4200)})
        });
        expect(legacyReceipt).toMatchObject({classification: 'fresh', firstPersistMs: null, verifiedFirstPersistMs: 4200, measured: false, verified: false, publishable: false});
        expect(legacyReceipt.refusalReason).toContain('firstPersistMs');

        // Inverted timestamps and non-ok done fail closed
        expect(computeFirstPersistenceVerdict({classification: 'fresh', firstPersistMs: 4500, verifiedFirstPersistMs: 4200, doneStatus: 'ok', launchProfile: 'packaged-product', coldWarmState: 'cold'})).toMatchObject({measured: true, verified: false, publishable: false});
        expect(computeFirstPersistenceVerdict({classification: 'fresh', firstPersistMs: 3800, verifiedFirstPersistMs: 4200, doneStatus: 'failed', launchProfile: 'packaged-product', coldWarmState: 'cold'})).toMatchObject({measured: true, verified: false, publishable: false});

        // Machine & candidate provenance strip paths, hostnames, usernames, and secrets
        const machine = collectMachineProvenance({
            osModule: {
                arch: () => 'arm64', cpus: () => [{model: '  Apple M4 Max  '}], homedir: () => '/Users/secret-operator',
                hostname: () => 'secret-laptop.local', platform: () => 'darwin', release: () => '25.0.0', totalmem: () => 64 * 1024 ** 3, userInfo: () => ({username: 'secret-operator'})
            },
            processObj: {arch: 'arm64', platform: 'darwin'}
        });
        const checkoutReceipt = buildFirstPersistenceReceipt({
            bootEpochMs: BOOT, evaluation: makeEval(), launchProfile: 'checkout-dev', machine, record,
            candidate: {artifactPath: '/Users/secret-operator/Neo.app', electronVersion: '43.8.1', revision: 'e'.repeat(40), runtimeRoot: '/Users/secret-operator/brain', secretToken: 'ghp_secretMustNeverAppear', source: 'checkout'}
        });

        expect(checkoutReceipt).toMatchObject({coldWarmState: 'cold', launchProfile: 'checkout-dev', measured: true, verified: true, publishable: false});
        for (const forbidden of ['/Users/', 'secret-operator', 'secret-laptop', 'ghp_', 'runtimeRoot', 'artifactPath']) {
            expect(JSON.stringify(checkoutReceipt)).not.toContain(forbidden)
        }
    });

    test('module purity and main.mjs wiring contract: pure ESM, unconditional first-paint listener, monotonic broker clock', async () => {
        const
            fpSource   = await readFile(new URL('../../../../harness/firstPersistence.mjs', import.meta.url), 'utf8'),
            mainSource = await readFile(new URL('../../../../harness/main.mjs', import.meta.url), 'utf8');

        expect(fpSource).not.toMatch(/from\s+['"]electron['"]/);
        expect(fpSource).not.toMatch(/require\(['"]electron['"]\)/);
        expect(fpSource).not.toContain('wrapVerifyFs');
        expect(fpSource).not.toContain('createFirstPersistenceTracker');

        const
            bootIdx  = mainSource.indexOf("ipcMain.on('shell-boot-report', onBootReport);"),
            paintIdx = mainSource.indexOf("ipcMain.on('shell-first-paint-report', onFirstPaintReport);"),
            diagIdx  = mainSource.indexOf("ipcMain.on('shell-runtime-error', onRuntimeError)");

        expect(bootIdx).toBeGreaterThan(-1);
        expect(paintIdx).toBeGreaterThan(bootIdx);
        expect(paintIdx).toBeLessThan(diagIdx);
        expect(mainSource).toContain('now             : launchClock.now');
        expect(mainSource).toContain('onPersistence   : onSetupPersistence');
        expect(mainSource).toContain('HARNESS_FIRST_PERSISTENCE_RESULTS=');
        expect(mainSource).toContain('firstPersistence : firstPersistenceReceipt')
    })
});
