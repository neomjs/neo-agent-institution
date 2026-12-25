import {expect, test} from '@playwright/test';
import {readFile}       from 'node:fs/promises';
import path             from 'node:path';
import {
    FIRST_PERSISTENCE_CLASSES,
    FIRST_PERSISTENCE_RECEIPT_PREFIX,
    FIRST_PERSISTENCE_SCHEMA_VERSION,
    collectMachineProvenance,
    computeFirstPersistenceVerdict,
    createFirstPersistenceTracker
} from '../../../../harness/firstPersistence.mjs';

const
    RUN_ID     = '11111111-2222-4333-8444-555555555555',
    RUN_ID_2   = '22222222-3333-4444-8555-666666666666',
    PLANE_ID   = 'neo-local-canonical',
    BOOT_EPOCH = 1_760_000_000_000,
    MACHINE    = Object.freeze({
        arch         : 'arm64',
        cpuCount     : 12,
        cpuModel     : 'Apple M3 Pro',
        osRelease    : '24.6.0',
        platform     : 'darwin',
        totalMemBytes: 36 * 1024 ** 3
    }),
    CANDIDATE  = Object.freeze({
        digest         : 'a'.repeat(64),
        electronVersion: '43.8.1',
        owners         : {
            brain  : {name: 'neo-agent-brain', revision: 'b'.repeat(40)},
            engine : {name: 'neo.mjs', revision: 'c'.repeat(40)},
            product: {name: 'neo-agent-institution', revision: 'd'.repeat(40)}
        },
        source         : 'packaged'
    });

/**
 * @summary Builds a synthetic setup record matching `verifyEffect.mjs` sub-step shapes.
 * @param {Object} [options={}]
 * @returns {Object}
 */
function verifyRecord({
    runId         = RUN_ID,
    planeId       = PLANE_ID,
    preset        = 'local-small',
    marker        = 'marker-1',
    memory        = null,
    readback      = null,
    recall        = null,
    failure       = null,
    refused       = null,
    searchedAt    = null,
    priorAttempts = [],
    outcome       = 'pending',
    reason        = 'the witness write is being dispatched',
    extraReceipts = []
} = {}) {
    return {
        runId,
        target      : {planeId},
        consents    : preset ? [{stepId: 'preset', answer: preset}] : [],
        receipts    : [
            ...extraReceipts,
            {effectId: 'verify', outcome, ...(reason ? {reason} : {})}
        ],
        verification: {
            runId,
            planeId,
            sessionId: memory ? 'sess-1' : null,
            attempt  : {
                marker,
                dispatchedAt: '2026-10-04T12:00:00.000Z',
                ...(refused ? {refused} : {}),
                ...(searchedAt ? {searchedAt} : {})
            },
            memory,
            readback,
            recall,
            ...(failure ? {failure} : {}),
            priorAttempts
        }
    }
}

/**
 * @summary Builds a minimal recipe evaluation carrying `done` and optional `compose-up` / `preset` rows.
 * @param {Object} [options={}]
 * @returns {Object}
 */
function makeEvaluation({
    doneStatus = 'ok',
    doneReason = 'witnessed; recalled through the served plane',
    preset     = 'local-small',
    composeUp  = null
} = {}) {
    return {
        steps: [
            ...(preset ? [{id: 'preset', status: 'ok', answer: preset}] : []),
            ...(composeUp ? [{id: 'compose-up', ...composeUp}] : []),
            {id: 'done', status: doneStatus, reason: doneReason}
        ]
    }
}

/**
 * @summary Helper creating a packaged-product cold tracker wired to a mutable monotonic fake clock.
 * @param {Object} [options={}]
 * @returns {{clock: {ms: Number}, emitted: Object[], tracker: Object}}
 */
function createPackagedTracker(options = {}) {
    const
        clock   = {ms: 1000},
        emitted = [],
        tracker = createFirstPersistenceTracker({
            bootEpochMs  : BOOT_EPOCH,
            candidate    : CANDIDATE,
            launchProfile: 'packaged-product',
            machine      : MACHINE,
            onReceipt    : receipt => emitted.push(receipt),
            uptimeMs     : () => clock.ms,
            ...options
        });

    return {clock, emitted, tracker}
}

test.describe('harness/firstPersistence — J3 first-persistence instrument', () => {
    test('1. fresh single-shot: latches distinct clocks, event/producer metadata, and publishable verdict', () => {
        const {clock, emitted, tracker} = createPackagedTracker({
            getFirstPaint: () => ({firstPaintMs: 820})
        });

        tracker.recordRunOrigin('created');
        tracker.observeEvaluation({record: {runId: RUN_ID, consents: [], receipts: []}, evaluation: makeEvaluation({doneStatus: 'pending'})});

        clock.ms = 4000;
        tracker.observeVerifyWrite({record: verifyRecord({marker: 'm1', outcome: 'pending'}), stampMs: clock.ms});

        clock.ms = 4200;
        tracker.observeVerifyWrite({
            record : verifyRecord({
                marker : 'm1',
                memory : {id: 'mem-1', at: '2026-10-04T12:00:04.200Z'},
                outcome: 'pending',
                reason : 'the witness was written; its readback and recall have not landed yet'
            }),
            stampMs: clock.ms
        });

        clock.ms = 4350;
        tracker.observeVerifyWrite({
            record : verifyRecord({
                marker  : 'm1',
                memory  : {id: 'mem-1', at: '2026-10-04T12:00:04.200Z'},
                readback: {at: '2026-10-04T12:00:04.350Z'},
                outcome : 'pending',
                reason  : 'the witness was read back; its recall has not landed yet'
            }),
            stampMs: clock.ms
        });

        clock.ms = 4650;
        const accepted = verifyRecord({
            marker  : 'm1',
            memory  : {id: 'mem-1', at: '2026-10-04T12:00:04.200Z'},
            readback: {at: '2026-10-04T12:00:04.350Z'},
            recall  : {at: '2026-10-04T12:00:04.650Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        tracker.observeVerifyWrite({record: accepted, stampMs: clock.ms});
        const receipt = tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'ok'}),
            moved     : true,
            record    : accepted
        });

        expect(FIRST_PERSISTENCE_RECEIPT_PREFIX).toBe('HARNESS_FIRST_PERSISTENCE_RECEIPT');
        expect(FIRST_PERSISTENCE_SCHEMA_VERSION).toBe(1);
        expect(FIRST_PERSISTENCE_CLASSES).toEqual(['fresh', 'resumed', 'adopted', 'history-only', 'absent', 'refused', 'unreachable']);

        expect(emitted).toHaveLength(1);
        expect(receipt).toEqual({
            bootEpochMs           : BOOT_EPOCH,
            candidate             : {...CANDIDATE, revision: null},
            classification        : 'fresh',
            clocks                : {
                firstPaint: {
                    event   : 'cockpit-first-paint-ready',
                    ms      : 820,
                    producer: 'harness/main.mjs#sanitizeFirstPaintReport (process.uptime)'
                },
                firstPersist: {
                    event   : 'verify-write-acknowledged',
                    ms      : 4200,
                    producer: 'harness/firstPersistence.mjs#wrapVerifyFs (process.uptime)'
                },
                verifiedFirstPersist: {
                    event   : 'verify-recall-accepted',
                    ms      : 4650,
                    producer: 'harness/firstPersistence.mjs#wrapVerifyFs (process.uptime)'
                }
            },
            coldWarmState         : 'cold',
            doneStatus            : 'ok',
            firstPaintMs          : 820,
            firstPersistMs        : 4200,
            launchProfile         : 'packaged-product',
            machine               : MACHINE,
            measured              : true,
            preset                : 'local-small',
            publishable           : true,
            publishableUnmet      : [],
            recordOrigin          : 'created',
            refusalReason         : null,
            schemaVersion         : 1,
            stage                 : 'verified',
            verified              : true,
            verifiedFirstPersistMs: 4650,
            witness               : {
                marker           : 'm1',
                memoryId         : 'mem-1',
                planeId          : PLANE_ID,
                planeMemoryAt    : '2026-10-04T12:00:04.200Z',
                priorAttemptCount: 0,
                runId            : RUN_ID
            }
        })
    });

    test('2. fresh two-step write + failed/pending sub-steps + same-launch recheck latches distinct T1 < T2', () => {
        const {tracker} = createPackagedTracker();

        tracker.recordRunOrigin('created');
        tracker.observeVerifyWrite({record: verifyRecord({marker: 'm2', outcome: 'pending'}), stampMs: 3000});

        const written = verifyRecord({
            marker  : 'm2',
            memory  : {id: 'mem-2', at: '2026-10-04T12:00:03.100Z'},
            readback: {at: '2026-10-04T12:00:03.200Z'},
            outcome : 'pending',
            reason  : 'the witness is written and read back; the plane\'s semantic recall did not return it yet'
        });

        tracker.observeVerifyWrite({record: written, stampMs: 3100});
        const afterWrite = tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'pending', doneReason: 'witnessed; the witness was not recalled yet'}),
            moved     : true,
            record    : written
        });

        expect(afterWrite).toMatchObject({
            classification        : 'fresh',
            stage                 : 'written',
            firstPersistMs        : 3100,
            verifiedFirstPersistMs: null,
            measured              : true,
            verified              : false,
            publishable           : false,
            refusalReason         : expect.stringContaining('semantic recall did not return it yet')
        });

        // A failed read-only sub-step after Write Ack (no attempt.refused) preserves firstPersistMs and stays unverified
        const failedRecall = verifyRecord({
            marker  : 'm2',
            memory  : {id: 'mem-2', at: '2026-10-04T12:00:03.100Z'},
            readback: {at: '2026-10-04T12:00:03.200Z'},
            failure : {step: 'recall', at: '2026-10-04T12:00:05.000Z', reason: 'embedding lane unavailable'},
            outcome : 'failed',
            reason  : 'the plane refused the recall: embedding lane unavailable'
        });

        tracker.observeVerifyWrite({record: failedRecall, stampMs: 5000});
        const afterSubStepFailure = tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'pending', doneReason: 'the witness was not recalled yet'}),
            moved     : true,
            record    : failedRecall
        });

        expect(afterSubStepFailure).toMatchObject({
            classification        : 'fresh',
            stage                 : 'written',
            firstPersistMs        : 3100,
            verifiedFirstPersistMs: null,
            measured              : true,
            verified              : false,
            publishable           : false,
            refusalReason         : 'the plane refused the recall: embedding lane unavailable'
        });

        // Same-launch re-check succeeds at T2 > T1
        const accepted = verifyRecord({
            marker  : 'm2',
            memory  : {id: 'mem-2', at: '2026-10-04T12:00:03.100Z'},
            readback: {at: '2026-10-04T12:00:03.200Z'},
            recall  : {at: '2026-10-04T12:00:08.400Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        tracker.observeVerifyWrite({record: accepted, stampMs: 8400});
        const afterRecheck = tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'ok'}),
            moved     : true,
            record    : accepted
        });

        expect(afterRecheck).toMatchObject({
            classification        : 'fresh',
            stage                 : 'verified',
            firstPersistMs        : 3100,
            verifiedFirstPersistMs: 8400,
            measured              : true,
            verified              : true,
            publishable           : true,
            publishableUnmet      : [],
            refusalReason         : null
        });
        expect(afterRecheck.firstPersistMs).toBeLessThan(afterRecheck.verifiedFirstPersistMs)
    });

    test('3. partial degraded done and fail-closed verdict arithmetic never default missing/invalid values to 0', () => {
        const {tracker} = createPackagedTracker();

        tracker.recordRunOrigin('created');
        tracker.observeVerifyWrite({record: verifyRecord({marker: 'm3', outcome: 'pending'}), stampMs: 2000});
        tracker.observeVerifyWrite({
            record : verifyRecord({marker: 'm3', memory: {id: 'mem-3', at: '2026-10-04T12:00:02.500Z'}, outcome: 'pending'}),
            stampMs: 2500
        });

        const accepted = verifyRecord({
            marker  : 'm3',
            memory  : {id: 'mem-3', at: '2026-10-04T12:00:02.500Z'},
            readback: {at: '2026-10-04T12:00:02.900Z'},
            recall  : {at: '2026-10-04T12:00:03.200Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        tracker.observeVerifyWrite({record: accepted, stampMs: 3200});

        const degraded = tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'pending', doneReason: 'witnessed; served-plane is degraded'}),
            moved     : true,
            record    : accepted
        });

        expect(degraded).toMatchObject({
            classification        : 'fresh',
            stage                 : 'verified',
            doneStatus            : 'pending',
            firstPersistMs        : 2500,
            verifiedFirstPersistMs: 3200,
            measured              : true,
            verified              : false,
            publishable           : false,
            refusalReason         : expect.stringContaining('served-plane is degraded')
        });
        expect(degraded.publishableUnmet.some(item => item.includes('doneStatus'))).toBe(true);

        // Direct fail-closed arithmetic controls on computeFirstPersistenceVerdict
        for (const badMs of [null, undefined, NaN, Infinity, -Infinity, -1, '100', false]) {
            const v = computeFirstPersistenceVerdict({
                classification        : 'fresh',
                firstPersistMs        : badMs,
                verifiedFirstPersistMs: 500,
                doneStatus            : 'ok',
                launchProfile         : 'packaged-product',
                coldWarmState         : 'cold'
            });

            expect(v.measured, String(badMs)).toBe(false);
            expect(v.verified, String(badMs)).toBe(false);
            expect(v.publishable, String(badMs)).toBe(false);
            expect(v.refusalReason, String(badMs)).toBeTruthy()
        }

        // Non-fresh classes fail closed even if numeric timings are passed
        for (const nonFresh of ['resumed', 'adopted', 'history-only', 'absent', 'refused', 'unreachable', 'unknown-class']) {
            const v = computeFirstPersistenceVerdict({
                classification        : nonFresh,
                firstPersistMs        : 100,
                verifiedFirstPersistMs: 200,
                doneStatus            : 'ok',
                launchProfile         : 'packaged-product',
                coldWarmState         : 'cold'
            });

            expect(v.measured, nonFresh).toBe(false);
            expect(v.verified, nonFresh).toBe(false);
            expect(v.publishable, nonFresh).toBe(false);
            expect(v.refusalReason, nonFresh).toBeTruthy()
        }

        // Inverted timestamps fail closed
        const inverted = computeFirstPersistenceVerdict({
            classification        : 'fresh',
            firstPersistMs        : 500,
            verifiedFirstPersistMs: 400,
            doneStatus            : 'ok',
            launchProfile         : 'packaged-product',
            coldWarmState         : 'cold'
        });

        expect(inverted.measured).toBe(true);
        expect(inverted.verified).toBe(false);
        expect(inverted.publishable).toBe(false);
        expect(inverted.refusalReason).toContain('precedes')
    });

    test('4. resumed, same-launch adopted, cross-launch adopted, and history-only all report null times and publishable: false', () => {
        // Cross-launch resumed: prior launch wrote memory; this launch completes recall only
        const resumed = createPackagedTracker();

        resumed.tracker.recordRunOrigin('resumed');
        resumed.tracker.observeEvaluation({
            record    : verifyRecord({marker: 'prior-1', memory: {id: 'mem-prior', at: '2026-10-03T10:00:00.000Z'}, outcome: 'pending'}),
            evaluation: makeEvaluation({doneStatus: 'pending'})
        });

        const resumedAccepted = verifyRecord({
            marker  : 'prior-1',
            memory  : {id: 'mem-prior', at: '2026-10-03T10:00:00.000Z'},
            readback: {at: '2026-10-04T12:00:01.000Z'},
            recall  : {at: '2026-10-04T12:00:02.000Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        resumed.tracker.observeVerifyWrite({record: resumedAccepted, stampMs: 2000});
        const resumedReceipt = resumed.tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'ok'}),
            moved     : true,
            record    : resumedAccepted
        });

        expect(resumedReceipt).toMatchObject({
            classification        : 'resumed',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false,
            coldWarmState         : 'warm',
            recordOrigin          : 'resumed'
        });

        // Same-launch adopted: dispatch -> reconcile-required -> adopted readback -> accepted
        const sameAdopted = createPackagedTracker();

        sameAdopted.tracker.recordRunOrigin('created');
        sameAdopted.tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-adopt', outcome: 'pending'}), stampMs: 1200});
        sameAdopted.tracker.observeVerifyWrite({
            record : verifyRecord({marker: 'm-adopt', outcome: 'reconcile-required', reason: 'acknowledgement did not arrive'}),
            stampMs: 1500
        });
        sameAdopted.tracker.observeVerifyWrite({
            record : verifyRecord({
                marker  : 'm-adopt',
                memory  : {id: 'mem-adopt', at: '2026-10-04T12:00:01.300Z'},
                readback: {at: '2026-10-04T12:00:03.000Z', adopted: true},
                outcome : 'pending',
                reason  : 'the witness row was adopted from a positive read'
            }),
            stampMs: 3000
        });

        const adoptedAccepted = verifyRecord({
            marker  : 'm-adopt',
            memory  : {id: 'mem-adopt', at: '2026-10-04T12:00:01.300Z'},
            readback: {at: '2026-10-04T12:00:03.000Z', adopted: true},
            recall  : {at: '2026-10-04T12:00:03.400Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        sameAdopted.tracker.observeVerifyWrite({record: adoptedAccepted, stampMs: 3400});
        const sameAdoptedReceipt = sameAdopted.tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'ok'}),
            moved     : true,
            record    : adoptedAccepted
        });

        expect(sameAdoptedReceipt).toMatchObject({
            classification        : 'adopted',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        });

        // Cross-launch adopted: pre-existing reconcile-required marker adopted in new launch
        const crossAdopted = createPackagedTracker();

        crossAdopted.tracker.recordRunOrigin('resumed');
        crossAdopted.tracker.observeEvaluation({
            record    : verifyRecord({marker: 'prior-adopt', outcome: 'reconcile-required'}),
            evaluation: makeEvaluation({doneStatus: 'pending'})
        });

        const crossAdoptedAccepted = verifyRecord({
            marker  : 'prior-adopt',
            memory  : {id: 'mem-cross', at: '2026-10-03T10:00:00.000Z'},
            readback: {at: '2026-10-04T12:00:04.000Z', adopted: true},
            recall  : {at: '2026-10-04T12:00:04.500Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        crossAdopted.tracker.observeVerifyWrite({record: crossAdoptedAccepted, stampMs: 4500});
        const crossAdoptedReceipt = crossAdopted.tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'ok'}),
            moved     : true,
            record    : crossAdoptedAccepted
        });

        expect(crossAdoptedReceipt).toMatchObject({
            classification        : 'adopted',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        });

        // History-only: pre-existing accepted witness evaluated with zero writes
        const historyOnly = createPackagedTracker();
        const priorDone   = verifyRecord({
            marker  : 'prior-done',
            memory  : {id: 'mem-done', at: '2026-10-01T08:00:00.000Z'},
            readback: {at: '2026-10-01T08:00:01.000Z'},
            recall  : {at: '2026-10-01T08:00:02.000Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        historyOnly.tracker.recordRunOrigin('resumed');
        historyOnly.tracker.observeEvaluation({record: priorDone, evaluation: makeEvaluation({doneStatus: 'ok'})});

        expect(historyOnly.emitted).toHaveLength(1);
        expect(historyOnly.tracker.buildReceipt()).toMatchObject({
            classification        : 'history-only',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false,
            witness               : {marker: 'prior-done', memoryId: 'mem-done'}
        });

        // Zero-write verify invocation over that already-accepted record stays history-only
        const afterNoopVerify = historyOnly.tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'ok'}),
            moved     : false,
            record    : priorDone
        });

        expect(afterNoopVerify).toMatchObject({
            classification        : 'history-only',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            publishable           : false
        })
    });

    test('5. absent, refused + newAttempt fresh recovery, and unreachable classifications', () => {
        // Absent: never invoked
        const absent = createPackagedTracker();

        expect(absent.tracker.buildReceipt()).toMatchObject({
            classification        : 'absent',
            stage                 : 'absent',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false,
            refusalReason         : 'absent: no verify witness ran during this launch'
        });

        // Refused then recovered via newAttempt with a brand-new marker
        const recovering = createPackagedTracker();

        recovering.tracker.recordRunOrigin('created');
        recovering.tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-refused', outcome: 'pending'}), stampMs: 2000});

        const refusedRec = verifyRecord({
            marker : 'm-refused',
            refused: {at: '2026-10-04T12:00:02.100Z', reason: '403 seat token not admitted'},
            outcome: 'failed',
            reason : 'the plane refused the witness write: 403 seat token not admitted'
        });

        recovering.tracker.observeVerifyWrite({record: refusedRec, stampMs: 2100});
        const refusedReceipt = recovering.tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'pending'}),
            moved     : true,
            record    : refusedRec
        });

        expect(refusedReceipt).toMatchObject({
            classification        : 'refused',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false,
            refusalReason         : expect.stringContaining('403 seat token not admitted')
        });

        // New attempt mints a fresh marker and succeeds
        const priorAttempts = [{marker: 'm-refused', memory: null}];

        recovering.tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-fresh-2', priorAttempts, outcome: 'pending'}), stampMs: 6000});
        recovering.tracker.observeVerifyWrite({
            record : verifyRecord({marker: 'm-fresh-2', priorAttempts, memory: {id: 'mem-rec', at: '2026-10-04T12:00:06.100Z'}, outcome: 'pending'}),
            stampMs: 6100
        });

        const recoveredAcc = verifyRecord({
            marker  : 'm-fresh-2',
            priorAttempts,
            memory  : {id: 'mem-rec', at: '2026-10-04T12:00:06.100Z'},
            readback: {at: '2026-10-04T12:00:06.300Z'},
            recall  : {at: '2026-10-04T12:00:06.500Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        recovering.tracker.observeVerifyWrite({record: recoveredAcc, stampMs: 6500});
        const recoveredReceipt = recovering.tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'ok'}),
            moved     : true,
            record    : recoveredAcc
        });

        expect(recoveredReceipt).toMatchObject({
            classification        : 'fresh',
            stage                 : 'verified',
            firstPersistMs        : 6100,
            verifiedFirstPersistMs: 6500,
            measured              : true,
            verified              : true,
            publishable           : true,
            refusalReason         : null,
            witness               : {marker: 'm-fresh-2', memoryId: 'mem-rec', priorAttemptCount: 1}
        });

        // Unreachable (reconcile-required)
        const unreachable = createPackagedTracker();

        unreachable.tracker.recordRunOrigin('created');
        unreachable.tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-unreach', outcome: 'pending'}), stampMs: 1800});

        const unreachRec = verifyRecord({
            marker : 'm-unreach',
            outcome: 'reconcile-required',
            reason : 'the witness write was dispatched and its acknowledgement did not arrive (socket hang up)'
        });

        unreachable.tracker.observeVerifyWrite({record: unreachRec, stampMs: 2200});
        const unreachReceipt = unreachable.tracker.observeVerifyOutcome({
            evaluation: makeEvaluation({doneStatus: 'pending'}),
            moved     : true,
            record    : unreachRec
        });

        expect(unreachReceipt).toMatchObject({
            classification        : 'unreachable',
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false,
            refusalReason         : expect.stringContaining('socket hang up')
        })
    });

    test('6. malformed memory: {id: null} or blank id fails closed and never latches firstPersistMs', () => {
        for (const badId of [null, '', '   ', undefined, 42]) {
            const {tracker} = createPackagedTracker();

            tracker.recordRunOrigin('created');
            tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-bad', outcome: 'pending'}), stampMs: 1000});
            tracker.observeVerifyWrite({
                record : verifyRecord({
                    marker : 'm-bad',
                    memory : {id: badId, at: '2026-10-04T12:00:02.000Z'},
                    outcome: 'pending'
                }),
                stampMs: 2000
            });
            tracker.observeVerifyWrite({
                record : verifyRecord({
                    marker  : 'm-bad',
                    memory  : {id: badId, at: '2026-10-04T12:00:02.000Z'},
                    readback: {at: '2026-10-04T12:00:02.500Z'},
                    recall  : {at: '2026-10-04T12:00:03.000Z', hit: true},
                    outcome : 'accepted',
                    reason  : null
                }),
                stampMs: 3000
            });

            const receipt = tracker.observeVerifyOutcome({
                evaluation: makeEvaluation({doneStatus: 'ok'}),
                moved     : true,
                record    : verifyRecord({marker: 'm-bad', memory: {id: badId, at: '2026-10-04T12:00:02.000Z'}, recall: {at: '2026-10-04T12:00:03.000Z', hit: true}, outcome: 'accepted'})
            });

            expect(receipt.firstPersistMs, `badId=${String(badId)}`).toBeNull();
            expect(receipt.verifiedFirstPersistMs, `badId=${String(badId)}`).toBeNull();
            expect(receipt.measured, `badId=${String(badId)}`).toBe(false);
            expect(receipt.verified, `badId=${String(badId)}`).toBe(false);
            expect(receipt.publishable, `badId=${String(badId)}`).toBe(false);
            expect(receipt.refusalReason, `badId=${String(badId)}`).toContain('memory.id')
        }
    });

    test('7. wrapVerifyFs commits ONLY after rename resolves; failed rename (EIO) cleans up without false stamps', async () => {
        const
            {clock, tracker} = createPackagedTracker(),
            recordPath       = path.resolve('/tmp/fake-setup/run.json'),
            otherPath        = path.resolve('/tmp/fake-setup/other.json'),
            calls            = [];

        let failNextRename = false;

        const baseFs = {
            readFile : async target => { calls.push(['readFile', target]); return '{}' },
            writeFile: async (target, content) => { calls.push(['writeFile', target, content.length]) },
            rename   : async (from, to) => {
                calls.push(['rename', from, to]);

                if (failNextRename) {
                    throw Object.assign(new Error('EIO: i/o error, rename'), {code: 'EIO'})
                }
            },
            rm: async target => { calls.push(['rm', target]) }
        };

        const wrapped = tracker.wrapVerifyFs({fsModule: baseFs, recordPath});

        // Non-wrapped methods pass through untouched
        expect(wrapped.readFile).toBe(baseFs.readFile);

        // Unrelated file writes/renames are ignored
        clock.ms = 1100;
        await wrapped.writeFile(`${otherPath}.1.tmp`, JSON.stringify(verifyRecord({marker: 'other', outcome: 'pending'})));
        await wrapped.rename(`${otherPath}.1.tmp`, otherPath);
        expect(tracker.buildReceipt().classification).toBe('absent');

        // Dispatch scratch write + rename commits
        clock.ms = 2000;
        const dispatchScratch = `${recordPath}.123.aaa.tmp`;

        await wrapped.writeFile(dispatchScratch, JSON.stringify(verifyRecord({marker: 'm-io', outcome: 'pending'})));
        expect(tracker.buildReceipt().stage, 'not committed before rename').toBe('absent');
        await wrapped.rename(dispatchScratch, recordPath);
        expect(tracker.buildReceipt().stage).toBe('dispatched');

        // Write Ack scratch succeeds, but rename throws EIO -> must NOT commit firstPersistMs
        clock.ms       = 3500;
        failNextRename = true;
        const ackScratch = `${recordPath}.123.bbb.tmp`;

        await wrapped.writeFile(ackScratch, JSON.stringify(verifyRecord({
            marker : 'm-io',
            memory : {id: 'mem-io', at: '2026-10-04T12:00:03.500Z'},
            outcome: 'pending'
        })));
        await expect(wrapped.rename(ackScratch, recordPath)).rejects.toThrow(/EIO/);
        await wrapped.rm(ackScratch, {force: true});

        expect(tracker.buildReceipt()).toMatchObject({
            firstPersistMs        : null,
            verifiedFirstPersistMs: null,
            measured              : false,
            verified              : false,
            publishable           : false
        });

        // Retrying rename of the cleaned-up scratch path does NOT replay the old stashed entry
        failNextRename = false;
        await wrapped.rename(ackScratch, recordPath);
        expect(tracker.buildReceipt().firstPersistMs, 'pendingWrites was cleared in finally/rm').toBeNull();

        // Subsequent real atomic write + rename commits at the new uptime stamp
        clock.ms = 4800;
        const retryScratch = `${recordPath}.123.ccc.tmp`;

        await wrapped.writeFile(retryScratch, JSON.stringify(verifyRecord({
            marker : 'm-io',
            memory : {id: 'mem-io', at: '2026-10-04T12:00:04.800Z'},
            outcome: 'pending'
        })));
        await wrapped.rename(retryScratch, recordPath);
        expect(tracker.buildReceipt().firstPersistMs).toBe(4800)
    });

    test('8. skewed verification.memory.at is stored strictly as provenance and never subtracted from process.uptime()', () => {
        for (const skewedAt of ['2020-01-01T00:00:00.000Z', '2038-05-01T12:34:56.789Z']) {
            const {tracker} = createPackagedTracker({bootEpochMs: 1_760_000_000_000});

            tracker.recordRunOrigin('created');
            tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-skew', outcome: 'pending'}), stampMs: 3000});
            tracker.observeVerifyWrite({
                record : verifyRecord({marker: 'm-skew', memory: {id: 'mem-skew', at: skewedAt}, outcome: 'pending'}),
                stampMs: 3200
            });

            // Also verify clock jitter at recall acceptance clamps to >= firstPersistMs
            const accepted = verifyRecord({
                marker  : 'm-skew',
                memory  : {id: 'mem-skew', at: skewedAt},
                readback: {at: skewedAt},
                recall  : {at: skewedAt, hit: true},
                outcome : 'accepted',
                reason  : null
            });

            tracker.observeVerifyWrite({record: accepted, stampMs: 3150});
            const receipt = tracker.observeVerifyOutcome({
                evaluation: makeEvaluation({doneStatus: 'ok'}),
                moved     : true,
                record    : accepted
            });

            expect(receipt.firstPersistMs).toBe(3200);
            expect(receipt.verifiedFirstPersistMs).toBe(3200);
            expect(receipt.witness.planeMemoryAt).toBe(skewedAt);
            expect(receipt.publishable).toBe(true)
        }
    });

    test('9. cold/warm/fixture/checkout provenance is explicit and receipts carry zero paths or secrets', () => {
        const
            runFresh = (tracker, {composeUp = null} = {}) => {
                tracker.recordRunOrigin('created');
                tracker.observeEvaluation({record: {runId: RUN_ID, consents: [], receipts: []}, evaluation: makeEvaluation({doneStatus: 'pending', composeUp})});
                tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-p', outcome: 'pending'}), stampMs: 2000});
                tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-p', memory: {id: 'mem-p', at: '2026-10-04T12:00:02.100Z'}, outcome: 'pending'}), stampMs: 2100});

                const acc = verifyRecord({marker: 'm-p', memory: {id: 'mem-p', at: '2026-10-04T12:00:02.100Z'}, readback: {at: '2026-10-04T12:00:02.200Z'}, recall: {at: '2026-10-04T12:00:02.400Z', hit: true}, outcome: 'accepted', reason: null});

                tracker.observeVerifyWrite({record: acc, stampMs: 2400});
                return tracker.observeVerifyOutcome({evaluation: makeEvaluation({doneStatus: 'ok', composeUp}), moved: true, record: acc})
            };

        // Cold packaged product -> publishable
        const coldPackaged = runFresh(createPackagedTracker().tracker);

        expect(coldPackaged).toMatchObject({coldWarmState: 'cold', launchProfile: 'packaged-product', measured: true, verified: true, publishable: true, publishableUnmet: []});

        // Warm packaged product (pre-existing compose-up observed) -> verified, not publishable
        const warmPackaged = runFresh(createPackagedTracker().tracker, {
            composeUp: {status: 'ok', receipt: null, reason: 'observed; not performed by this run'}
        });

        expect(warmPackaged).toMatchObject({coldWarmState: 'warm', launchProfile: 'packaged-product', measured: true, verified: true, publishable: false});
        expect(warmPackaged.publishableUnmet.some(item => item.includes('coldWarmState'))).toBe(true);

        // Fixture plane -> coldWarmState stays 'fixture', not publishable
        const fixtureRun = runFresh(createPackagedTracker({coldWarmState: 'fixture', launchProfile: 'packaged-smoke-fixture'}).tracker);

        expect(fixtureRun).toMatchObject({coldWarmState: 'fixture', launchProfile: 'packaged-smoke-fixture', measured: true, verified: true, publishable: false});
        expect(fixtureRun.publishableUnmet.some(item => item.includes('coldWarmState'))).toBe(true);
        expect(fixtureRun.publishableUnmet.some(item => item.includes('launchProfile'))).toBe(true);

        // Checkout dev -> measured & verified, not publishable; strips host paths from candidate & machine
        const machine = collectMachineProvenance({
            osModule: {
                arch    : () => 'arm64',
                cpus    : () => [{model: '  Apple M4 Max  '}, {model: 'Apple M4 Max'}],
                homedir : () => '/Users/secret-operator',
                hostname: () => 'secret-laptop.local',
                platform: () => 'darwin',
                release : () => '25.0.0',
                totalmem: () => 64 * 1024 ** 3,
                userInfo: () => ({username: 'secret-operator'})
            },
            processObj: {arch: 'arm64', platform: 'darwin'}
        });

        expect(machine).toEqual({
            arch         : 'arm64',
            cpuCount     : 2,
            cpuModel     : 'Apple M4 Max',
            osRelease    : '25.0.0',
            platform     : 'darwin',
            totalMemBytes: 64 * 1024 ** 3
        });

        const checkoutRun = runFresh(createFirstPersistenceTracker({
            bootEpochMs  : BOOT_EPOCH,
            candidate    : {
                artifactPath   : '/Users/secret-operator/Downloads/Neo Harness.app',
                bundlePath     : '/Users/secret-operator/bundle',
                electronVersion: '43.8.1',
                executable     : '/Users/secret-operator/bin/node',
                revision       : 'e'.repeat(40),
                runtimeRoot    : '/Users/secret-operator/neomjs/neo-agent-brain',
                secretToken    : 'ghp_secretTokenMustNeverAppear',
                source         : 'checkout'
            },
            launchProfile: 'checkout-dev',
            machine,
            uptimeMs     : () => 2500
        }));

        expect(checkoutRun).toMatchObject({coldWarmState: 'cold', launchProfile: 'checkout-dev', measured: true, verified: true, publishable: false});
        expect(checkoutRun.publishableUnmet.some(item => item.includes('launchProfile'))).toBe(true);

        const serialized = JSON.stringify(checkoutRun);

        expect(serialized).not.toContain('/Users/');
        expect(serialized).not.toContain('secret-operator');
        expect(serialized).not.toContain('secret-laptop');
        expect(serialized).not.toContain('ghp_');
        expect(serialized).not.toContain('runtimeRoot');
        expect(serialized).not.toContain('artifactPath')
    });

    test('10. first-persistence latch invariance: later recomposed verify, refusals, and fresh-restart never overwrite the first fresh persistence', () => {
        const {tracker} = createPackagedTracker();

        tracker.recordRunOrigin('created');
        tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-first', outcome: 'pending'}), stampMs: 2800});
        tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-first', memory: {id: 'mem-first', at: '2026-10-04T12:00:03.000Z'}, outcome: 'pending'}), stampMs: 3000});

        const firstAccepted = verifyRecord({
            marker  : 'm-first',
            memory  : {id: 'mem-first', at: '2026-10-04T12:00:03.000Z'},
            readback: {at: '2026-10-04T12:00:03.500Z'},
            recall  : {at: '2026-10-04T12:00:04.200Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        tracker.observeVerifyWrite({record: firstAccepted, stampMs: 4200});
        tracker.observeVerifyOutcome({evaluation: makeEvaluation({doneStatus: 'ok'}), moved: true, record: firstAccepted});

        // Later recomposed verify in the same launch writes & accepts at later timestamps
        tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-recomposed', preset: 'hosted', outcome: 'pending'}), stampMs: 13000});
        tracker.observeVerifyWrite({record: verifyRecord({marker: 'm-recomposed', preset: 'hosted', memory: {id: 'mem-2', at: '2026-10-04T12:00:14.000Z'}, outcome: 'pending'}), stampMs: 14000});

        const secondAccepted = verifyRecord({
            marker  : 'm-recomposed',
            preset  : 'hosted',
            memory  : {id: 'mem-2', at: '2026-10-04T12:00:14.000Z'},
            readback: {at: '2026-10-04T12:00:15.000Z'},
            recall  : {at: '2026-10-04T12:00:16.000Z', hit: true},
            outcome : 'accepted',
            reason  : null
        });

        tracker.observeVerifyWrite({record: secondAccepted, stampMs: 16000});
        tracker.observeVerifyOutcome({evaluation: makeEvaluation({doneStatus: 'ok', preset: 'hosted'}), moved: true, record: secondAccepted});

        // Later refusal, post-seal degraded evaluation on the same marker, and fresh-restart evaluation cannot clobber the sealed first persistence
        tracker.observeVerifyRefusal({reason: 'new-attempt refused', evaluation: makeEvaluation({doneStatus: 'pending'})});
        tracker.observeEvaluation({record: firstAccepted, evaluation: makeEvaluation({doneStatus: 'failed', doneReason: 'plane later stopped'})});
        tracker.recordRunOrigin('fresh-restart');
        tracker.observeEvaluation({record: {runId: RUN_ID_2, consents: [], receipts: []}, evaluation: makeEvaluation({doneStatus: 'pending'})});

        expect(tracker.buildReceipt({firstPaint: {firstPaintMs: 700}})).toMatchObject({
            classification        : 'fresh',
            stage                 : 'verified',
            doneStatus            : 'ok',
            firstPaintMs          : 700,
            firstPersistMs        : 3000,
            verifiedFirstPersistMs: 4200,
            preset                : 'local-small',
            recordOrigin          : 'created',
            measured              : true,
            verified              : true,
            publishable           : true,
            publishableUnmet      : [],
            refusalReason         : null,
            witness               : {marker: 'm-first', memoryId: 'mem-first', runId: RUN_ID}
        })
    });

    test('module purity and main.mjs wiring contract: zero electron import, unconditional first-paint listener, smoke verdict preserved', async () => {
        const
            fpSource   = await readFile(new URL('../../../../harness/firstPersistence.mjs', import.meta.url), 'utf8'),
            mainSource = await readFile(new URL('../../../../harness/main.mjs', import.meta.url), 'utf8');

        expect(fpSource).not.toMatch(/from\s+['"]electron['"]/);
        expect(fpSource).not.toMatch(/require\(['"]electron['"]\)/);

        const
            bootListenerIndex  = mainSource.indexOf("ipcMain.on('shell-boot-report', onBootReport);"),
            paintListenerIndex = mainSource.indexOf("ipcMain.on('shell-first-paint-report', onFirstPaintReport);"),
            diagBlockIndex     = mainSource.indexOf("ipcMain.on('shell-runtime-error', onRuntimeError)");

        expect(bootListenerIndex).toBeGreaterThan(-1);
        expect(paintListenerIndex).toBeGreaterThan(bootListenerIndex);
        expect(paintListenerIndex).toBeLessThan(diagBlockIndex);
        expect(mainSource).toContain('HARNESS_FIRST_PERSISTENCE_RESULTS=');
        expect(mainSource).toContain('firstPersistence : firstPersistenceReceipt');
        expect(mainSource).toContain('persistenceTracker: firstPersistenceTracker')
    })
});
