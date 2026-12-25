import os   from 'node:os';
import path from 'node:path';

/**
 * @module harness/firstPersistence
 * @summary J3 time-to-first-persistence (TTFP) instrument: separates first **paint** (`firstPaintMs`)
 * from first **persistence** (`firstPersistMs`, the first fresh `verify` witness write acknowledged
 * through the served plane during this launch) and **verified** first persistence
 * (`verifiedFirstPersistMs`, that fresh witness read back and recalled with a healthy `done` step).
 *
 * Pure ESM (`node:os` + `node:path` only, zero `electron` dependency). Atomic record writes are
 * observed at the `writeFileAtomic` rename boundary via `wrapVerifyFs`, stamping local monotonic
 * `process.uptime()` ms on scratch `writeFile` and committing only after `rename` resolves onto
 * `recordPath`. `verification.memory.at` is kept strictly as provenance (`witness.planeMemoryAt`)
 * and never subtracted from `process.uptime()`. Receipts carry zero host paths or secrets.
 */

/**
 * Log prefix emitted to `main.log` (via `console.log` tee) when a persistence receipt settles.
 * @type {String}
 */
export const FIRST_PERSISTENCE_RECEIPT_PREFIX = 'HARNESS_FIRST_PERSISTENCE_RECEIPT';

/**
 * Finite witness classifications for one launch's first-persistence observation.
 * @type {ReadonlyArray<String>}
 */
export const FIRST_PERSISTENCE_CLASSES = Object.freeze([
    'fresh',
    'resumed',
    'adopted',
    'history-only',
    'absent',
    'refused',
    'unreachable'
]);

/**
 * Schema version for emitted first-persistence receipts.
 * @type {Number}
 */
export const FIRST_PERSISTENCE_SCHEMA_VERSION = 1;

const
    COLD_WARM_STATES = Object.freeze(['cold', 'warm', 'fixture']),
    RECORD_ORIGINS   = Object.freeze(['created', 'resumed', 'fresh-restart']),
    CLOCK_METADATA   = Object.freeze({
        firstPaint: Object.freeze({
            event   : 'cockpit-first-paint-ready',
            producer: 'harness/main.mjs#sanitizeFirstPaintReport (process.uptime)'
        }),
        firstPersist: Object.freeze({
            event   : 'verify-write-acknowledged',
            producer: 'harness/firstPersistence.mjs#wrapVerifyFs (process.uptime)'
        }),
        verifiedFirstPersist: Object.freeze({
            event   : 'verify-recall-accepted',
            producer: 'harness/firstPersistence.mjs#wrapVerifyFs (process.uptime)'
        })
    }),
    REASONS = Object.freeze({
        absent        : 'absent: no verify witness ran during this launch',
        adopted       : 'adopted: witness write acknowledgement was lost and row was adopted via readback; write timing is unmeasurable',
        historyOnly   : 'history-only: witness was already accepted before this launch; no verify write occurred',
        malformedAck  : 'malformed witness acknowledgement: verification.memory.id is missing',
        resumed       : 'resumed: witness memory was written before this launch; only read-only verification completed here',
        unreachable   : 'unreachable: witness write acknowledgement did not arrive',
        refused       : 'refused: plane refused the witness write'
    });

const
    isValidMs       = value => typeof value === 'number' && Number.isFinite(value) && value >= 0,
    safeText        = value => typeof value === 'string' && value.trim().length > 0 ? value.trim() : null,
    safeInt         = value => Number.isInteger(value) && value >= 0 ? value : null,
    hasMemoryId     = verification => safeText(verification?.memory?.id) !== null,
    findVerifyReceipt = record => Array.isArray(record?.receipts) ? record.receipts.find(r => r?.effectId === 'verify') ?? null : null;

/**
 * @summary Reduces candidate build identity to allowlisted path-free, secret-free provenance fields.
 * @param {Object|null} candidate
 * @returns {Object|null}
 * @private
 */
function sanitizeCandidateProvenance(candidate) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        return null
    }

    let owners = null;

    if (candidate.owners && typeof candidate.owners === 'object' && !Array.isArray(candidate.owners)) {
        owners = {};

        for (const [key, entry] of Object.entries(candidate.owners)) {
            if (!entry || typeof entry !== 'object') continue;
            owners[key] = {name: safeText(entry.name), revision: safeText(entry.revision)}
        }
    }

    return {
        digest         : safeText(candidate.digest),
        electronVersion: safeText(candidate.electronVersion),
        owners,
        revision       : safeText(candidate.revision),
        source         : safeText(candidate.source)
    }
}

/**
 * @summary Reduces machine provenance to the six allowlisted path-free, secret-free hardware fields.
 * @param {Object|null} machine
 * @returns {{arch: String|null, cpuCount: Number|null, cpuModel: String|null, osRelease: String|null, platform: String|null, totalMemBytes: Number|null}}
 * @private
 */
function sanitizeMachineProvenance(machine) {
    return {
        arch         : safeText(machine?.arch),
        cpuCount     : safeInt(machine?.cpuCount),
        cpuModel     : safeText(machine?.cpuModel),
        osRelease    : safeText(machine?.osRelease),
        platform     : safeText(machine?.platform),
        totalMemBytes: safeInt(machine?.totalMemBytes)
    }
}

/**
 * @summary Collects the path-free, secret-free machine class for J3 TTFP receipts (never hostname,
 * username, homedir, or environment variables).
 * @param {Object} [options={}]
 * @param {Object} [options.osModule=os] Injectable `node:os`-shaped module.
 * @param {Object} [options.processObj=process] Injectable `process`-shaped object.
 * @returns {{arch: String|null, cpuCount: Number|null, cpuModel: String|null, osRelease: String|null, platform: String|null, totalMemBytes: Number|null}}
 */
export function collectMachineProvenance({osModule = os, processObj = process} = {}) {
    const
        read = fn => { try { return fn() } catch { return null } },
        cpus = read(() => { const list = osModule?.cpus?.(); return Array.isArray(list) ? list : null });

    return sanitizeMachineProvenance({
        arch         : safeText(processObj?.arch) ?? read(() => osModule?.arch?.()),
        cpuCount     : cpus ? cpus.length : null,
        cpuModel     : cpus?.map(cpu => safeText(cpu?.model)).find(Boolean) ?? null,
        osRelease    : read(() => osModule?.release?.()),
        platform     : safeText(processObj?.platform) ?? read(() => osModule?.platform?.()),
        totalMemBytes: read(() => osModule?.totalmem?.())
    })
}

/**
 * @summary Computes the fail-closed J3 first-persistence verdict from observed classification,
 * clocks, terminal `done` status, launch profile, and cold/warm/fixture state. Never defaults
 * missing or non-finite timestamps to `0`.
 * @param {Object}      [options={}]
 * @param {String|null} [options.classification='absent'] One of {@link FIRST_PERSISTENCE_CLASSES}.
 * @param {Number|null} [options.firstPersistMs=null] Monotonic ms from launch to acknowledged write.
 * @param {Number|null} [options.verifiedFirstPersistMs=null] Monotonic ms from launch to accepted recall.
 * @param {String|null} [options.doneStatus=null] Terminal `done` step status (`'ok'` required for verified).
 * @param {String|null} [options.launchProfile=null] Launch profile (`'packaged-product'` required for publishable).
 * @param {String|null} [options.coldWarmState=null] `'cold' | 'warm' | 'fixture'` (`'cold'` required for publishable).
 * @param {String|null} [options.refusalReason=null] Explicit refusal/incomplete reason from witness or broker.
 * @returns {{measured: Boolean, publishable: Boolean, publishableUnmet: String[], refusalReason: String|null, verified: Boolean}}
 */
export function computeFirstPersistenceVerdict({
    classification         = 'absent',
    firstPersistMs         = null,
    verifiedFirstPersistMs = null,
    doneStatus             = null,
    launchProfile          = null,
    coldWarmState          = null,
    refusalReason          = null
} = {}) {
    const
        knownClass    = FIRST_PERSISTENCE_CLASSES.includes(classification) ? classification : 'absent',
        validPersist  = isValidMs(firstPersistMs),
        validVerified = isValidMs(verifiedFirstPersistMs),
        monotonicPair = validPersist && validVerified && verifiedFirstPersistMs >= firstPersistMs,
        doneOk        = doneStatus === 'ok',
        explicitNote  = safeText(refusalReason),
        measured      = knownClass === 'fresh' && validPersist,
        verified      = measured && monotonicPair && doneOk,
        profileOk     = launchProfile === 'packaged-product',
        coldOk        = coldWarmState === 'cold';

    const fallbackRefusal = knownClass === 'absent'
        ? REASONS.absent
        : knownClass !== 'fresh'
            ? `${knownClass}: first persistence is not measurable from a non-fresh witness`
            : !validPersist
                ? 'fresh: firstPersistMs is missing or non-finite'
                : !validVerified
                    ? 'fresh: verifiedFirstPersistMs is missing or non-finite'
                    : !monotonicPair
                        ? 'fresh: verifiedFirstPersistMs precedes firstPersistMs'
                        : !doneOk
                            ? `done step is '${doneStatus ?? 'unknown'}', not 'ok'`
                            : null;

    const publishableUnmet = [
        knownClass !== 'fresh' && `classification (${knownClass}: only a fresh verify write during this launch is publishable)`,
        !validPersist          && 'firstPersistMs (missing or non-finite)',
        !validVerified         && 'verifiedFirstPersistMs (missing or non-finite)',
        validPersist && validVerified && !monotonicPair && 'verifiedFirstPersistMs (precedes firstPersistMs)',
        !doneOk                && `doneStatus (${doneStatus ?? 'unknown'}: terminal done step must be ok in the same evaluation)`,
        !profileOk             && `launchProfile (${launchProfile ?? 'unknown'}: published J3 requires packaged-product)`,
        !coldOk                && `coldWarmState (${coldWarmState ?? 'unknown'}: published J3 requires cold, not warm or fixture)`,
        verified && Boolean(explicitNote) && `refusalReason (${explicitNote})`
    ].filter(Boolean);

    return {
        measured,
        publishable     : Boolean(verified && profileOk && coldOk && !explicitNote && publishableUnmet.length === 0),
        publishableUnmet,
        refusalReason   : verified ? explicitNote : (explicitNote ?? fallbackRefusal),
        verified
    }
}

/**
 * @summary Creates the per-launch first-persistence state machine observing `verify` atomic record
 * writes via `wrapVerifyFs`, correlating `firstPaintMs` with `firstPersistMs` and
 * `verifiedFirstPersistMs` on one monotonic clock, and producing fail-closed receipts.
 * @param {Object}               [options={}]
 * @param {Function}             [options.uptimeMs] Monotonic ms since process start.
 * @param {Number|null}          [options.bootEpochMs=null] Process start wall-clock epoch (provenance only).
 * @param {String}               [options.launchProfile='checkout-dev'] Launch profile name.
 * @param {Object|Function|null} [options.candidate=null] Path-free build identity object or lazy resolver.
 * @param {Object|null}          [options.machine=null] Machine class object; defaults to {@link collectMachineProvenance}.
 * @param {Function|null}        [options.onReceipt=null] Optional sink invoked with each settled receipt.
 * @param {String|null}          [options.coldWarmState=null] Optional initial state (`'cold' | 'warm' | 'fixture'`).
 * @param {Function|null}        [options.getFirstPaint=null] Optional fallback `() => ({firstPaintMs}|null)`.
 * @returns {Object} Tracker API: `{recordRunOrigin, observeEvaluation, observeVerifyWrite, observeVerifyOutcome, observeVerifyRefusal, buildReceipt, wrapVerifyFs}`.
 */
export function createFirstPersistenceTracker({
    uptimeMs      = () => Math.round(process.uptime() * 1000),
    bootEpochMs   = null,
    launchProfile = 'checkout-dev',
    candidate     = null,
    machine       = null,
    onReceipt     = null,
    coldWarmState = null,
    getFirstPaint = null
} = {}) {
    const
        resolvedMachine    = sanitizeMachineProvenance(machine ?? collectMachineProvenance()),
        resolvedBootEpoch  = typeof bootEpochMs === 'number' && Number.isFinite(bootEpochMs) ? bootEpochMs : null,
        fixedFixture       = coldWarmState === 'fixture',
        freshAttempts      = new Map(),
        preExistingMarkers = new Set();

    let
        currentColdWarm               = COLD_WARM_STATES.includes(coldWarmState) ? coldWarmState : 'cold',
        recordOrigin                  = null,
        preset                        = null,
        classification                = 'absent',
        stage                         = 'absent',
        doneStatus                    = null,
        doneReason                    = null,
        refusalReason                 = REASONS.absent,
        lastObservedMarker            = null,
        latchedFirstPersistMs         = null,
        latchedVerifiedFirstPersistMs = null,
        latchedMarker                 = null,
        latchedRunId                  = null,
        verifyAttemptedThisLaunch     = false,
        emittedHistoryOnly            = false,
        witness                       = {marker: null, memoryId: null, planeId: null, planeMemoryAt: null, priorAttemptCount: 0, runId: null};

    const
        hasFreshLatch = () => latchedFirstPersistMs !== null,
        isSealed      = () => latchedFirstPersistMs !== null && latchedVerifiedFirstPersistMs !== null,
        readUptimeMs  = () => { const value = uptimeMs(); return isValidMs(value) ? Math.round(value) : null };

    /** @summary Resolves and sanitizes candidate provenance lazily. */
    function resolveCandidate() {
        try { return sanitizeCandidateProvenance(typeof candidate === 'function' ? candidate() : candidate) }
        catch { return null }
    }

    /** @summary Extracts the consented preset from a record or evaluation without overwriting a sealed preset. */
    function extractPreset({record, evaluation}) {
        if (isSealed() && preset !== null) return;

        const value = safeText(record?.consents?.find(r => r?.stepId === 'preset')?.answer)
            ?? safeText(evaluation?.steps?.find(s => s?.id === 'preset')?.answer);

        if (value) preset = value
    }

    /** @summary Promotes `'cold'` to `'warm'` when a pre-existing running plane is observed. */
    function detectPreExistingPlane({record, evaluation}) {
        if (fixedFixture || currentColdWarm !== 'cold') return;

        const
            steps         = Array.isArray(evaluation?.steps) ? evaluation.steps : [],
            composeUpStep = steps.find(step => step?.id === 'compose-up'),
            hasComposeAck = Array.isArray(record?.receipts) && record.receipts.some(r => r?.effectId === 'compose-up' && r?.outcome === 'accepted');

        if (
            (composeUpStep?.status === 'ok' && composeUpStep?.receipt == null) ||
            (composeUpStep?.status === 'ok' && composeUpStep?.reason === 'observed; not performed by this run') ||
            (Boolean(evaluation?.runningPlane) && !hasComposeAck)
        ) {
            currentColdWarm = 'warm'
        }
    }

    /** @summary Updates witness provenance from `record.verification` (`memory.at` stored as provenance only). */
    function updateWitnessFromRecord(record) {
        const verification = record?.verification;

        if (!verification || typeof verification !== 'object') return;

        witness = {
            marker           : safeText(verification.attempt?.marker),
            memoryId         : safeText(verification.memory?.id),
            planeId          : safeText(verification.planeId) ?? safeText(record?.target?.planeId),
            planeMemoryAt    : safeText(verification.memory?.at),
            priorAttemptCount: Array.isArray(verification.priorAttempts) ? verification.priorAttempts.length : 0,
            runId            : safeText(verification.runId) ?? safeText(record?.runId)
        }
    }

    /** @summary Updates classification/stage/reason only while no fresh persistence has latched. */
    function setUnlatched(nextClass, nextReason, record = null, nextStage = nextClass) {
        if (hasFreshLatch()) return;

        classification = nextClass;
        stage          = nextStage;
        refusalReason  = nextReason;
        record && updateWitnessFromRecord(record)
    }

    /**
     * @summary Builds the complete path-free, secret-free first-persistence receipt snapshot.
     * @param {Object}      [options={}]
     * @param {Object|null} [options.firstPaint] Optional first-paint report `{firstPaintMs}`.
     * @returns {Object}
     */
    function buildReceipt({firstPaint} = {}) {
        const
            paintSource            = firstPaint !== undefined ? firstPaint : (typeof getFirstPaint === 'function' ? getFirstPaint() : null),
            firstPaintMs           = isValidMs(paintSource?.firstPaintMs) ? Math.round(paintSource.firstPaintMs) : null,
            firstPersistMs         = classification === 'fresh' && isValidMs(latchedFirstPersistMs) ? latchedFirstPersistMs : null,
            verifiedFirstPersistMs = classification === 'fresh' && isValidMs(latchedVerifiedFirstPersistMs) ? latchedVerifiedFirstPersistMs : null,
            effectiveRefusal       = refusalReason
                ?? (classification === 'fresh' && stage === 'verified' && doneStatus !== 'ok'
                    ? (doneReason ? `done (${doneStatus ?? 'unknown'}): ${doneReason}` : `done step is '${doneStatus ?? 'unknown'}', not 'ok'`)
                    : null),
            verdict                = computeFirstPersistenceVerdict({
                classification,
                coldWarmState         : currentColdWarm,
                doneStatus,
                firstPersistMs,
                launchProfile,
                refusalReason         : effectiveRefusal,
                verifiedFirstPersistMs
            });

        return {
            bootEpochMs           : resolvedBootEpoch,
            candidate             : resolveCandidate(),
            classification,
            clocks                : {
                firstPaint          : {...CLOCK_METADATA.firstPaint, ms: firstPaintMs},
                firstPersist        : {...CLOCK_METADATA.firstPersist, ms: firstPersistMs},
                verifiedFirstPersist: {...CLOCK_METADATA.verifiedFirstPersist, ms: verifiedFirstPersistMs}
            },
            coldWarmState         : currentColdWarm,
            doneStatus,
            firstPaintMs,
            firstPersistMs,
            launchProfile,
            machine               : {...resolvedMachine},
            measured              : verdict.measured,
            preset,
            publishable           : verdict.publishable,
            publishableUnmet      : verdict.publishableUnmet,
            recordOrigin,
            refusalReason         : verdict.refusalReason,
            schemaVersion         : FIRST_PERSISTENCE_SCHEMA_VERSION,
            stage,
            verified              : verdict.verified,
            verifiedFirstPersistMs,
            witness               : {...witness}
        }
    }

    /** @summary Builds and dispatches the current receipt to `onReceipt` if configured. */
    function emitReceipt() {
        const receipt = buildReceipt();

        onReceipt?.(receipt);
        return receipt
    }

    /**
     * @summary Records how the broker obtained this run's record (`'created'`, `'resumed'`, or `'fresh-restart'`).
     * @param {String|Object} input Origin string or `{origin}` envelope.
     */
    function recordRunOrigin(input) {
        const origin = typeof input === 'string' ? input : input?.origin ?? null;

        if (!RECORD_ORIGINS.includes(origin) || isSealed()) return;

        recordOrigin = origin;

        if (origin === 'resumed' && !fixedFixture) {
            currentColdWarm = 'warm'
        }
    }

    /**
     * @summary Observes a live recipe evaluation for pre-existing markers, preset consent,
     * pre-existing running-plane warmth, already-accepted `history-only` records, and `done` status.
     * @param {Object}      [options={}]
     * @param {Object|null} [options.record=null]
     * @param {Object|null} [options.evaluation=null]
     */
    function observeEvaluation({record = null, evaluation = null} = {}) {
        const
            doneStep      = evaluation?.steps?.find(step => step?.id === 'done') ?? null,
            verifyReceipt = findVerifyReceipt(record),
            verification  = record?.verification ?? null,
            marker        = safeText(verification?.attempt?.marker);

        extractPreset({evaluation, record});
        detectPreExistingPlane({evaluation, record});

        if (marker && !freshAttempts.has(marker)) {
            preExistingMarkers.add(marker);
            lastObservedMarker ??= marker
        }

        if (
            !hasFreshLatch() &&
            !verifyAttemptedThisLaunch &&
            verifyReceipt?.outcome === 'accepted' &&
            verification?.recall?.hit === true &&
            (!marker || !freshAttempts.has(marker))
        ) {
            const changed = classification !== 'history-only';

            setUnlatched('history-only', REASONS.historyOnly, record);
            doneStatus = doneStep?.status ?? doneStatus;
            doneReason = doneStep?.reason ?? doneReason;

            if (changed && !emittedHistoryOnly) {
                emittedHistoryOnly = true;
                emitReceipt()
            }

            return
        }

        if (doneStep && !(isSealed() && doneStatus === 'ok')) {
            const matchesLatched = !isSealed() || (latchedMarker && marker === latchedMarker && (!latchedRunId || record?.runId === latchedRunId));

            if (matchesLatched) {
                doneStatus = doneStep.status ?? null;
                doneReason = doneStep.reason ?? null
            }
        }
    }

    /**
     * @summary Executes the state machine over one committed atomic record write during `verify`.
     * @param {Object}      [options={}]
     * @param {Object|null} [options.record=null] Parsed setup record promoted onto `recordPath`.
     * @param {Number|null} [options.stampMs] Monotonic uptime ms captured at write time.
     */
    function observeVerifyWrite({record = null, stampMs} = {}) {
        verifyAttemptedThisLaunch = true;

        const
            validStamp    = stampMs === undefined ? readUptimeMs() : (isValidMs(stampMs) ? Math.round(stampMs) : null),
            verification  = record?.verification ?? null,
            verifyReceipt = findVerifyReceipt(record),
            marker        = safeText(verification?.attempt?.marker);

        extractPreset({evaluation: null, record});

        if (!verification || !marker || !verifyReceipt) return;

        // 1. Fresh Dispatch before plane.addMemory leaves
        if (
            marker !== lastObservedMarker &&
            !freshAttempts.has(marker) &&
            !preExistingMarkers.has(marker) &&
            verification.memory === null &&
            verifyReceipt.outcome === 'pending' &&
            !verification.attempt?.refused &&
            !verification.attempt?.searchedAt
        ) {
            freshAttempts.set(marker, {
                acknowledgedAtMs: null,
                adopted         : false,
                dispatchedAtMs  : validStamp,
                marker,
                runId           : safeText(verification.runId) ?? safeText(record?.runId),
                verifiedAtMs    : null
            });
            lastObservedMarker = marker;
            setUnlatched('fresh', verifyReceipt.reason ?? 'verify write dispatched; acknowledgement not yet persisted', record, 'dispatched');
            return
        }

        const entry = freshAttempts.get(marker) ?? null;

        lastObservedMarker = marker;

        // 2. Adopted row (lost ack discovered via positive readback)
        if (verification.readback?.adopted === true) {
            entry && (entry.adopted = true);
            setUnlatched('adopted', REASONS.adopted, record);
            return
        }

        // 3. Refused write before any row was minted
        if (verifyReceipt.outcome === 'failed' && Boolean(verification.attempt?.refused)) {
            setUnlatched('refused', verifyReceipt.reason ?? verification.attempt.refused.reason ?? REASONS.refused, record);
            return
        }

        // 4. Ambiguous / Unreachable write (reconcile-required)
        if (verifyReceipt.outcome === 'reconcile-required') {
            setUnlatched('unreachable', verifyReceipt.reason ?? REASONS.unreachable, record);
            return
        }

        // 5. Write Ack for a fresh, non-adopted attempt of this launch
        if (entry && !entry.adopted && entry.acknowledgedAtMs === null && verification.memory !== null) {
            if (!hasMemoryId(verification)) {
                setUnlatched('fresh', REASONS.malformedAck, record, 'dispatched');
                return
            }

            if (validStamp === null) {
                setUnlatched('fresh', 'invalid uptime clock reading at witness write acknowledgement', record, 'dispatched');
                return
            }

            entry.acknowledgedAtMs = validStamp;

            if (latchedFirstPersistMs === null) {
                latchedFirstPersistMs = validStamp;
                latchedMarker         = marker;
                latchedRunId          = entry.runId;
                classification        = 'fresh';
                stage                 = 'written';
                refusalReason         = verifyReceipt.outcome === 'accepted'
                    ? null
                    : (verifyReceipt.reason ?? 'witness written; readback and recall not yet accepted');
                updateWitnessFromRecord(record)
            }
        }

        // 6. Accepted (recall hit)
        if (verifyReceipt.outcome === 'accepted' && verification.recall?.hit === true) {
            if (entry && !entry.adopted && entry.acknowledgedAtMs !== null && hasMemoryId(verification)) {
                if (validStamp === null) {
                    !isSealed() && (refusalReason = 'invalid uptime clock reading at witness recall acceptance');
                    return
                }

                entry.verifiedAtMs = Math.max(entry.acknowledgedAtMs, validStamp);

                if (latchedVerifiedFirstPersistMs === null && latchedFirstPersistMs !== null) {
                    latchedVerifiedFirstPersistMs = Math.max(latchedFirstPersistMs, validStamp);
                    latchedMarker                 = marker;
                    latchedRunId                  = entry.runId;
                    classification                = 'fresh';
                    stage                         = 'verified';
                    refusalReason                 = null;
                    updateWitnessFromRecord(record)
                }
            } else if (entry?.adopted) {
                setUnlatched('adopted', REASONS.adopted, record)
            } else if (entry && entry.acknowledgedAtMs === null) {
                setUnlatched('fresh', REASONS.malformedAck, record, 'dispatched')
            } else {
                setUnlatched('resumed', REASONS.resumed, record)
            }

            return
        }

        // 7. Pending or failed read-only sub-step after Write Ack, or cross-launch resumed sub-step
        if (entry && !entry.adopted && entry.acknowledgedAtMs !== null) {
            if (!isSealed()) {
                classification = 'fresh';
                stage          = 'written';
                refusalReason  = verifyReceipt.reason ?? verification.failure?.reason ?? 'witness written; readback or recall did not complete';
                updateWitnessFromRecord(record)
            }

            return
        }

        if (!entry && hasMemoryId(verification)) {
            setUnlatched('resumed', verifyReceipt.reason ?? REASONS.resumed, record)
        }
    }

    /**
     * @summary Reconciles the post-`verify` evaluation and emits the settled receipt to `onReceipt`.
     * @param {Object}      [options={}]
     * @param {Object|null} [options.record=null]
     * @param {Object|null} [options.evaluation=null]
     * @param {Boolean}     [options.moved=false]
     * @param {String[]}    [options.reported=[]]
     * @returns {Object} The emitted receipt.
     */
    function observeVerifyOutcome({record = null, evaluation = null, moved = false, reported = []} = {}) {
        verifyAttemptedThisLaunch = true;

        const
            doneStep      = evaluation?.steps?.find(step => step?.id === 'done') ?? null,
            verifyReceipt = findVerifyReceipt(record),
            verification  = record?.verification ?? null,
            marker        = safeText(verification?.attempt?.marker);

        extractPreset({evaluation, record});
        detectPreExistingPlane({evaluation, record});

        if (isSealed() && (doneStatus === 'ok' || (latchedMarker && marker && marker !== latchedMarker))) {
            return emitReceipt()
        }

        if (doneStep) {
            doneStatus = doneStep.status ?? null;
            doneReason = doneStep.reason ?? null
        }

        if (!hasFreshLatch()) {
            if (verifyReceipt?.outcome === 'accepted' && verification?.recall?.hit === true && (!marker || !freshAttempts.has(marker))) {
                if (verification.readback?.adopted === true) {
                    setUnlatched('adopted', REASONS.adopted, record)
                } else if (!moved && classification !== 'resumed') {
                    setUnlatched('history-only', REASONS.historyOnly, record)
                } else if (classification === 'absent') {
                    setUnlatched('resumed', REASONS.resumed, record)
                }
            } else if (verifyReceipt?.outcome === 'reconcile-required') {
                setUnlatched('unreachable', verifyReceipt.reason ?? reported[0] ?? REASONS.unreachable, record)
            } else if (verifyReceipt?.outcome === 'failed' && Boolean(verification?.attempt?.refused)) {
                setUnlatched('refused', verifyReceipt.reason ?? verification.attempt.refused.reason ?? reported[0] ?? REASONS.refused, record)
            }
        }

        return emitReceipt()
    }

    /**
     * @summary Records a refused, gate-halted, or throwing `verify` invocation and emits the receipt
     * without overwriting an already-latched fresh persistence or prior non-absent classification.
     * @param {Object}      [options={}]
     * @param {Object|null} [options.record=null]
     * @param {Object|null} [options.evaluation=null]
     * @param {String|null} [options.reason=null]
     * @param {Error|null}  [options.error=null]
     * @returns {Object} The emitted receipt.
     */
    function observeVerifyRefusal({record = null, evaluation = null, reason = null, error = null} = {}) {
        verifyAttemptedThisLaunch = true;

        const
            doneStep = evaluation?.steps?.find(step => step?.id === 'done') ?? null,
            message  = safeText(reason) ?? (error?.message ? String(error.message) : 'verify was refused');

        extractPreset({evaluation, record});
        detectPreExistingPlane({evaluation, record});

        if (hasFreshLatch()) return emitReceipt();

        if (doneStep) {
            doneStatus = doneStep.status ?? null;
            doneReason = doneStep.reason ?? null
        }

        if (!['history-only', 'adopted', 'resumed', 'unreachable'].includes(classification)) {
            setUnlatched('refused', message, record?.verification ? record : null)
        }

        return emitReceipt()
    }

    /**
     * @summary Wraps ONLY `writeFile`, `rename`, and `rm` of `fsModule` for `recordPath`'s atomic
     * scratch siblings (`${absoluteRecordPath}.*`), committing `observeVerifyWrite` only after
     * `rename` resolves onto `absoluteRecordPath` and cleaning up in `finally` and `rm`.
     * @param {Object} options
     * @param {Object} options.fsModule `node:fs/promises`-shaped surface.
     * @param {String} options.recordPath Target setup record file path.
     * @returns {Object} Wrapped fsModule preserving every other method unchanged.
     */
    function wrapVerifyFs({fsModule, recordPath}) {
        if (!fsModule || typeof recordPath !== 'string' || recordPath.length === 0) {
            return fsModule
        }

        const
            absoluteRecordPath = path.resolve(recordPath),
            scratchPrefix      = `${absoluteRecordPath}.`,
            pendingWrites      = new Map(),
            isScratchTarget    = target => typeof target === 'string' && path.resolve(target).startsWith(scratchPrefix);

        return {
            ...fsModule,
            async writeFile(target, content, ...rest) {
                const result = await fsModule.writeFile(target, content, ...rest);

                if (isScratchTarget(target)) {
                    const text = typeof content === 'string' ? content : (Buffer.isBuffer(content) ? content.toString('utf8') : null);

                    if (text !== null) {
                        try {
                            const parsed = JSON.parse(text);

                            if (parsed && typeof parsed === 'object') {
                                pendingWrites.set(path.resolve(target), {record: parsed, stampMs: readUptimeMs()})
                            }
                        } catch {}
                    }
                }

                return result
            },
            async rename(from, to) {
                const
                    resolvedFrom = typeof from === 'string' ? path.resolve(from) : null,
                    resolvedTo   = typeof to === 'string' ? path.resolve(to) : null,
                    pending      = resolvedFrom ? pendingWrites.get(resolvedFrom) : null;

                try {
                    const result = await fsModule.rename(from, to);

                    if (pending && resolvedTo === absoluteRecordPath) {
                        observeVerifyWrite({record: pending.record, stampMs: pending.stampMs})
                    }

                    return result
                } finally {
                    resolvedFrom && pendingWrites.delete(resolvedFrom)
                }
            },
            async rm(target, ...rest) {
                typeof target === 'string' && pendingWrites.delete(path.resolve(target));
                return typeof fsModule.rm === 'function' ? fsModule.rm(target, ...rest) : undefined
            }
        }
    }

    return {
        buildReceipt,
        observeEvaluation,
        observeVerifyOutcome,
        observeVerifyRefusal,
        observeVerifyWrite,
        recordRunOrigin,
        wrapVerifyFs
    }
}
