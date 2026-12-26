import os from 'node:os';

/**
 * @module harness/firstPersistence
 * @summary J3 time-to-first-persistence (TTFP) instrument: reads first persistence (`firstPersistMs`)
 * and verified first persistence (`verifiedFirstPersistMs`) straight from the Brain's setup record,
 * paired with launch context the record cannot know (`firstPaintMs`, machine and candidate provenance,
 * cold/warm/fixture state, and the fail-closed publication rule). Pure ESM (`node:os` only, stateless).
 */

export const FIRST_PERSISTENCE_RECEIPT_PREFIX = 'HARNESS_FIRST_PERSISTENCE_RECEIPT';
export const FIRST_PERSISTENCE_SCHEMA_VERSION = 1;
export const FIRST_PERSISTENCE_CLASSES        = Object.freeze([
    'fresh', 'resumed', 'adopted', 'history-only', 'absent', 'refused', 'unreachable'
]);

const
    COLD_WARM_STATES = Object.freeze(['cold', 'warm', 'fixture']),
    CLOCK_METADATA   = Object.freeze({
        firstPaint          : Object.freeze({event: 'cockpit-first-paint-ready', producer: 'harness/main.mjs#sanitizeFirstPaintReport (process.uptime)'}),
        firstPersist        : Object.freeze({event: 'verify-write-acknowledged', producer: 'ai/services/fleet/verifyEffect.mjs#performVerify (verification.memory.acknowledgedAt)'}),
        verifiedFirstPersist: Object.freeze({event: 'verify-recall-accepted', producer: 'ai/services/fleet/verifyEffect.mjs#performVerify (receipts[verify].acceptedAt)'})
    }),
    REASONS = Object.freeze({
        absent     : 'absent: no verify witness ran during this launch',
        adopted    : 'adopted: witness write acknowledgement was lost and row was adopted via readback; write timing is unmeasurable',
        historyOnly: 'history-only: witness was already accepted before this launch; no verify write occurred',
        refused    : 'refused: plane refused the witness write',
        resumed    : 'resumed: witness memory was written before this launch; only read-only verification completed here',
        unreachable: 'unreachable: witness write acknowledgement did not arrive'
    }),
    isValidMs         = value => typeof value === 'number' && Number.isFinite(value) && value >= 0,
    safeText          = value => typeof value === 'string' && value.trim().length > 0 ? value.trim() : null,
    safeInt           = value => Number.isInteger(value) && value >= 0 ? value : null,
    findVerifyReceipt = record => Array.isArray(record?.receipts) ? record.receipts.find(r => r?.effectId === 'verify') ?? null : null;

function elapsedSinceLaunch(stamp, bootEpochMs) {
    if (typeof bootEpochMs !== 'number' || !Number.isFinite(bootEpochMs) || typeof stamp !== 'string') return null;
    const ms = Date.parse(stamp) - bootEpochMs;
    return Number.isFinite(ms) && ms >= 0 ? ms : null
}

/**
 * @summary Builds a monotonic wall-anchored `now()` clock (`bootEpochMs + uptimeMs()`) for `createHost()`
 * so setup-record stamps share the `firstPaintMs` monotonic origin and resist mid-launch wall-clock jumps.
 * @param {Object}   [options={}]
 * @param {Number}   [options.bootEpochMs] Wall-clock launch epoch anchored once at boot.
 * @param {Function} [options.uptimeMs] Monotonic milliseconds elapsed since process start.
 * @returns {{bootEpochMs: Number, now: Function, uptimeMs: Function}}
 */
export function createLaunchClock({uptimeMs = () => Math.round(process.uptime() * 1000), bootEpochMs = undefined} = {}) {
    const
        readUptime = () => { const value = uptimeMs(); return isValidMs(value) ? Math.round(value) : 0 },
        epoch      = typeof bootEpochMs === 'number' && Number.isFinite(bootEpochMs) ? bootEpochMs : Date.now() - readUptime();

    return {bootEpochMs: epoch, now: () => epoch + readUptime(), uptimeMs: readUptime}
}

/**
 * @summary Reads from a setup record when its first memory was kept, and how, seen from one launch of the shell.
 *
 * The Brain's `verify` effect stamps every step with the shell's clock, so the record holds the answer: a stamp
 * before `bootEpochMs` belongs to an earlier launch. Only a fresh write of this launch has times; every other
 * class returns `null` durations. `history-only` precedes `adopted` so an already-accepted record from a prior
 * launch stays `history-only` even when that prior launch adopted its row via readback.
 * @param {Object|null} record Setup record holding `verification` and `receipts`.
 * @param {Number}      bootEpochMs Launch epoch on the same clock given to `createHost()`.
 * @returns {{classification: String, firstPersistMs: Number|null, verifiedFirstPersistMs: Number|null}}
 */
export function readFirstPersistence(record, bootEpochMs) {
    const
        {attempt, memory, readback, recall} = record?.verification ?? {},
        {acceptedAt}                        = findVerifyReceipt(record) ?? {},
        sinceLaunch                         = stamp => elapsedSinceLaunch(stamp, bootEpochMs),
        classification                      =
            !attempt                                       ? 'absent'       :
            attempt.refused                                ? 'refused'      :
            acceptedAt && sinceLaunch(acceptedAt) === null ? 'history-only' :
            readback?.adopted                              ? 'adopted'      :
            !safeText(memory?.id)                          ? 'unreachable'  :
            sinceLaunch(attempt.dispatchedAt) !== null     ? 'fresh'        : 'resumed',
        fresh = classification === 'fresh';

    return {
        classification,
        firstPersistMs        : fresh ? sinceLaunch(memory.acknowledgedAt) : null,
        verifiedFirstPersistMs: fresh && recall?.hit ? sinceLaunch(acceptedAt) : null
    }
}

function sanitizeCandidateProvenance(candidate) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;

    let owners = null;
    if (candidate.owners && typeof candidate.owners === 'object' && !Array.isArray(candidate.owners)) {
        owners = Object.fromEntries(
            Object.entries(candidate.owners)
                .filter(([, entry]) => entry && typeof entry === 'object')
                .map(([key, entry]) => [key, {name: safeText(entry.name), revision: safeText(entry.revision)}])
        )
    }

    return {
        digest         : safeText(candidate.digest),
        electronVersion: safeText(candidate.electronVersion),
        owners,
        revision       : safeText(candidate.revision),
        source         : safeText(candidate.source)
    }
}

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
 * @summary Collects the six path-free, secret-free hardware fields for J3 TTFP receipts
 * (never hostname, username, homedir, or environment variables).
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
 * @summary Classifies a launch as `'cold'`, `'warm'`, or `'fixture'` from the setup record and evaluation.
 * @param {Object}      [options={}]
 * @param {Object|null} [options.record=null]
 * @param {Object|null} [options.evaluation=null]
 * @param {Number|null} [options.bootEpochMs=null]
 * @param {Boolean}     [options.fixture=false]
 * @returns {'cold'|'warm'|'fixture'}
 */
export function classifyColdWarm({record = null, evaluation = null, bootEpochMs = null, fixture = false} = {}) {
    if (fixture) return 'fixture';
    if (record?.createdAt && elapsedSinceLaunch(record.createdAt, bootEpochMs) === null) return 'warm';

    const
        steps         = Array.isArray(evaluation?.steps) ? evaluation.steps : [],
        composeUpStep = steps.find(step => step?.id === 'compose-up'),
        hasComposeAck = Array.isArray(record?.receipts) && record.receipts.some(r => r?.effectId === 'compose-up' && r?.outcome === 'accepted');

    return (
        (composeUpStep?.status === 'ok' && (composeUpStep?.receipt == null || composeUpStep?.reason === 'observed; not performed by this run')) ||
        (Boolean(evaluation?.runningPlane) && !hasComposeAck)
    ) ? 'warm' : 'cold'
}

/**
 * @summary Computes the fail-closed J3 publication verdict from classification, timings, terminal `done`
 * status, launch profile, and cold/warm/fixture state. Never defaults missing timestamps to `0`.
 * @param {Object} [options={}]
 * @returns {{measured: Boolean, publishable: Boolean, publishableUnmet: String[], refusalReason: String|null, verified: Boolean}}
 */
export function computeFirstPersistenceVerdict({
    classification = 'absent', firstPersistMs = null, verifiedFirstPersistMs = null,
    doneStatus = null, launchProfile = null, coldWarmState = null, refusalReason = null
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
        coldOk        = coldWarmState === 'cold',
        fallbackRefusal =
            knownClass === 'absent' ? REASONS.absent :
            knownClass !== 'fresh'  ? `${knownClass}: first persistence is not measurable from a non-fresh witness` :
            !validPersist           ? 'fresh: firstPersistMs is missing or non-finite' :
            !validVerified          ? 'fresh: verifiedFirstPersistMs is missing or non-finite' :
            !monotonicPair          ? 'fresh: verifiedFirstPersistMs precedes firstPersistMs' :
            !doneOk                 ? `done step is '${doneStatus ?? 'unknown'}', not 'ok'` : null,
        publishableUnmet = [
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
        publishable  : Boolean(verified && profileOk && coldOk && !explicitNote && publishableUnmet.length === 0),
        publishableUnmet,
        refusalReason: verified ? explicitNote : (explicitNote ?? fallbackRefusal),
        verified
    }
}

/**
 * @summary Assembles the path-free, secret-free J3 first-persistence receipt by combining
 * {@link readFirstPersistence} with launch context (`firstPaintMs`, machine/candidate provenance,
 * cold/warm/fixture state, and the fail-closed publication rule).
 * @param {Object} [options={}]
 * @returns {Object}
 */
export function buildFirstPersistenceReceipt({
    record = null, evaluation = null, bootEpochMs = null, firstPaint = null,
    launchProfile = 'checkout-dev', candidate = null, machine = null,
    coldWarmState = null, fixture = false, refusalReason = null
} = {}) {
    const
        resolvedBootEpoch = typeof bootEpochMs === 'number' && Number.isFinite(bootEpochMs) ? bootEpochMs : null,
        {classification, firstPersistMs, verifiedFirstPersistMs} = readFirstPersistence(record, resolvedBootEpoch),
        verifyReceipt     = findVerifyReceipt(record),
        verification      = record?.verification ?? null,
        doneStep          = evaluation?.steps?.find(step => step?.id === 'done') ?? null,
        doneStatus        = safeText(doneStep?.status),
        doneReason        = safeText(doneStep?.reason),
        resolvedColdWarm  = COLD_WARM_STATES.includes(coldWarmState) ? coldWarmState : classifyColdWarm({bootEpochMs: resolvedBootEpoch, evaluation, fixture, record}),
        resolvedProfile   = safeText(launchProfile) ?? 'checkout-dev',
        firstPaintMs      = isValidMs(firstPaint?.firstPaintMs) ? Math.round(firstPaint.firstPaintMs) : null,
        preset            = safeText(record?.consents?.find(r => r?.stepId === 'preset')?.answer)
            ?? safeText(evaluation?.steps?.find(s => s?.id === 'preset')?.answer),
        recordReason      =
            classification === 'adopted'      ? REASONS.adopted :
            classification === 'history-only' ? REASONS.historyOnly :
            classification === 'refused'      ? (safeText(verifyReceipt?.reason) ?? safeText(verification?.attempt?.refused?.reason) ?? REASONS.refused) :
            classification === 'unreachable'  ? (safeText(verifyReceipt?.reason) ?? REASONS.unreachable) :
            classification === 'resumed'      ? (safeText(verifyReceipt?.reason) ?? REASONS.resumed) :
            classification === 'fresh' && verifiedFirstPersistMs !== null && doneStatus !== 'ok' ? (doneReason ? `done (${doneStatus ?? 'unknown'}): ${doneReason}` : null) :
            classification === 'fresh' && firstPersistMs !== null && verifiedFirstPersistMs === null ? (safeText(verifyReceipt?.reason) ?? safeText(verification?.failure?.reason)) : null,
        verdict = computeFirstPersistenceVerdict({
            classification, coldWarmState: resolvedColdWarm, doneStatus, firstPersistMs,
            launchProfile: resolvedProfile, refusalReason: safeText(refusalReason) ?? recordReason, verifiedFirstPersistMs
        });

    return {
        bootEpochMs           : resolvedBootEpoch,
        candidate             : sanitizeCandidateProvenance(candidate),
        classification,
        clocks                : {
            firstPaint          : {...CLOCK_METADATA.firstPaint, ms: firstPaintMs},
            firstPersist        : {...CLOCK_METADATA.firstPersist, ms: firstPersistMs},
            verifiedFirstPersist: {...CLOCK_METADATA.verifiedFirstPersist, ms: verifiedFirstPersistMs}
        },
        coldWarmState         : resolvedColdWarm,
        doneStatus,
        firstPaintMs,
        firstPersistMs,
        launchProfile         : resolvedProfile,
        machine               : sanitizeMachineProvenance(machine ?? collectMachineProvenance()),
        measured              : verdict.measured,
        preset,
        publishable           : verdict.publishable,
        publishableUnmet      : verdict.publishableUnmet,
        refusalReason         : verdict.refusalReason,
        schemaVersion         : FIRST_PERSISTENCE_SCHEMA_VERSION,
        verified              : verdict.verified,
        verifiedFirstPersistMs,
        witness               : {
            marker           : safeText(verification?.attempt?.marker),
            memoryId         : safeText(verification?.memory?.id),
            planeId          : safeText(verification?.planeId) ?? safeText(record?.target?.planeId),
            planeMemoryAt    : safeText(verification?.memory?.at),
            priorAttemptCount: Array.isArray(verification?.priorAttempts) ? verification.priorAttempts.length : 0,
            runId            : safeText(verification?.runId) ?? safeText(record?.runId)
        }
    }
}
