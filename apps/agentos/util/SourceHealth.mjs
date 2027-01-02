import Base                    from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import {FLEET_COCKPIT_SOURCES} from '../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';
import SeatSleep               from './SeatSleep.mjs';

/**
 * @summary Closed source-health contract shared by the Fleet cockpit's store-backed cards and
 * serializable dock blueprints. It preserves the DTO's roster / repo / runtime / lane provenance under a
 * three-way honesty split: GENUINE absence (absent key or declared `not-wired`) is calm; a present
 * fact the contract REJECTS (malformed, cross-axis, contradictory) is `invalid` — operator-visible
 * and attention-bearing, never a healthy fact and never silently absent.
 */

const
    FLEET_SOURCE_KEYS           = Object.freeze(['roster', 'repoStatus', 'runtime', 'lane']),
    ROW_CONTROL_REASON_KINDS    = Object.freeze(['cleanup', 'pending', 'failed', 'unavailable', 'exited']),
    ROW_CONTROL_REASON_KIND_SET = new Set(ROW_CONTROL_REASON_KINDS);

const
    FLEET_SOURCE_BY_KEY = Object.freeze({
        roster    : FLEET_COCKPIT_SOURCES.roster,
        repoStatus: FLEET_COCKPIT_SOURCES.repoStatus,
        runtime   : FLEET_COCKPIT_SOURCES.runtime,
        // Lane claims are folded from the A2A mailbox page already held by the Brain.
        lane      : FLEET_COCKPIT_SOURCES.a2a
    });

/**
 * Static normalization and display-state utilities for Fleet source provenance.
 * @class AgentOS.util.SourceHealth
 * @extends Neo.core.Base
 */
class SourceHealth extends Base {
    static FLEET_SOURCE_KEYS        = FLEET_SOURCE_KEYS
    static ROW_CONTROL_REASON_KINDS = ROW_CONTROL_REASON_KINDS

    /**
     * @summary Return true when `kind` is one of the row-mapped `controlReason` kinds emitted by
     * {@link mapFleetSessionHealth} (rather than an active C2 lifecycle round-trip kind).
     * @param {*} kind
     * @returns {Boolean}
     */
    static isRowControlReasonKind(kind) {
        return ROW_CONTROL_REASON_KIND_SET.has(kind)
    }

    static config = {
        /**
         * @member {String} className='AgentOS.util.SourceHealth'
         * @protected
         */
        className: 'AgentOS.util.SourceHealth'
    }

    /**
     * @summary Normalize one `fleetCockpitStatus` row-source fact onto the closed render vocabulary.
     * `missing`, `not-wired`, and `invalid` cannot carry confidence; `wired` is usable only with
     * `observed` or `inferred`. When supplied, `expectedSource` closes the fact over its DTO-owned
     * producer. Absent input fails closed to the calm `not-wired`; unknown, inherited-shaped,
     * malformed, cross-axis, and contradictory PRESENT values read `invalid` — rejected evidence is
     * never conflated with absence.
     * @param {*} value Source-health input.
     * @param {String|null} expectedSource Canonical producer literal for this source axis.
     * @returns {{source: String|null, state: String, confidence: String, reason: String|null}}
     */
    static normalizeSourceFact(value, expectedSource = null) {
        // GENUINE absence: no fact was supplied at all (the absent-key path). Only this shape may be
        // calm — an ABSENT producer is not the same fact as a REJECTED answer, and conflating them
        // would let validation failure normalize into a green surface.
        if (value === null || value === undefined) {
            return {source: null, state: 'not-wired', confidence: 'none', reason: null}
        }

        // PRESENT but not a plain own-key object: rejected evidence, not absence.
        if (!SourceHealth.#isPlainObject(value)) {
            return {source: null, state: 'invalid', confidence: 'none', reason: 'malformed source fact'}
        }

        const
            source     = Object.hasOwn(value, 'source') && typeof value.source === 'string' && value.source.trim()
                ? value.source.trim()
                : null,
            state      = Object.hasOwn(value, 'state') ? value.state : null,
            confidence = Object.hasOwn(value, 'confidence') ? value.confidence : null,
            // the producer's retained cause survives normalization VERBATIM (trimmed): the abnormal
            // summary must name source AND reason, and a reason invented here would be a fabrication —
            // absent stays null. Carried on every branch: a fact failing closed keeps the cause that
            // explains WHY it failed closed.
            reason     = Object.hasOwn(value, 'reason') && typeof value.reason === 'string' && value.reason.trim()
                ? value.reason.trim()
                : null;

        // A PRESENT fact naming no producer — or the wrong one — is rejected evidence: `invalid`,
        // never `not-wired`. The retained reason survives; the rejection itself is the fallback cause.
        if (!source || expectedSource && source !== expectedSource) {
            return {source, state: 'invalid', confidence: 'none', reason: reason ?? 'source fact failed producer validation'}
        }

        // `missing` and `not-wired` cannot CARRY confidence: only the explicit `none` pairing is the
        // declared shape. A present fact asserting `missing`/`not-wired` WITH an observation
        // confidence is a contradictory pair — rejected evidence, never accepted onto the calm or
        // answered-abnormal vocabulary (accepting impossible confidence on absence states would
        // recreate the exact rejected-evidence→nominal conflation `invalid` exists to remove).
        if (state === 'missing') {
            return confidence === 'none'
                ? {source, state: 'missing', confidence: 'none', reason}
                : {source, state: 'invalid', confidence: 'none', reason: reason ?? 'source fact failed contract validation'}
        }

        if (state === 'wired' && (confidence === 'observed' || confidence === 'inferred')) {
            return {source, state: 'wired', confidence, reason}
        }

        // The producer explicitly declares expected absence — the ONE present shape allowed to be
        // calm, and only with the explicit `none` confidence it is declared with.
        if (state === 'not-wired') {
            return confidence === 'none'
                ? {source, state: 'not-wired', confidence: 'none', reason}
                : {source, state: 'invalid', confidence: 'none', reason: reason ?? 'source fact failed contract validation'}
        }

        // Everything else is a present fact this contract cannot read (unknown state, cross-axis
        // value, contradictory confidence): rejected evidence, operator-visible.
        return {source, state: 'invalid', confidence: 'none', reason: reason ?? 'source fact failed contract validation'}
    }

    /**
     * @summary Normalize one named Fleet source axis against its exact DTO producer. Unknown axes fail
     * closed rather than inheriting the generic source-fact behavior.
     * @param {String} sourceKey `roster` · `repoStatus` · `runtime` · `lane`
     * @param {*} value Source-health input; malformed values fail closed.
     * @returns {{source: String|null, state: String, confidence: String}}
     */
    static normalizeFleetSourceFact(sourceKey, value) {
        return Object.hasOwn(FLEET_SOURCE_BY_KEY, sourceKey)
            ? SourceHealth.normalizeSourceFact(value, FLEET_SOURCE_BY_KEY[sourceKey])
            : SourceHealth.normalizeSourceFact(null)
    }

    /**
     * @summary Normalize the four per-row Fleet source facts. Extra future keys are ignored so this
     * card-grain contract can evolve independently from broader cockpit DTO capabilities. The
     * lane axis is available to its card and detail pane; the card health summary keeps its existing
     * runtime / repository / roster axes.
     * @param {*} value Source collection; malformed values fail closed.
     * @returns {{roster: Object, repoStatus: Object, runtime: Object, lane: Object}}
     */
    static normalizeFleetSources(value) {
        const input = SourceHealth.#isPlainObject(value) ? value : {};

        return Object.fromEntries(SourceHealth.FLEET_SOURCE_KEYS.map(key => [
            key,
            SourceHealth.normalizeFleetSourceFact(key, Object.hasOwn(input, key) ? input[key] : null)
        ]))
    }

    /**
     * @summary Summarize the three normalized source facts into ONE honest word-line for the card's
     * source strip — the "no acronym wall" contract that retires the three 9px markers on the compact
     * card: all-wired → "all sources nominal"; otherwise NAME the abnormal source(s), action-owning
     * `runtime` first, with a `+N` overflow when several are degraded. Visible text names sources in
     * full words (Runtime / Repository / Roster) — the same names the accessible label carries, so the
     * card and the a11y tree never diverge. Summary and the (detail-view) markers agree by construction
     * — both read this same {@link #normalizeFleetSources} output, so the card can never summarize a
     * state the facts deny.
     * @param {*} value Source collection; malformed values fail closed (→ not-wired → named abnormal).
     * @returns {{level: String, text: String, ariaLabel: String}} `level` is `ok` (all nominal) or `bad`.
     */
    static summarizeFleetSources(value) {
        const
            sources = SourceHealth.normalizeFleetSources(value),
            // directly-understandable full words, never opaque acronyms — the visible strip carries the
            // same names as the accessible label so no RUN/REP/ROS wall is reintroduced on the card
            labels  = {runtime: 'Runtime', repoStatus: 'Repository', roster: 'Roster'},
            // action-owning runtime first: the abnormal source the operator most needs named leads
            order    = ['runtime', 'repoStatus', 'roster'],
            abnormal = order.filter(key => sources[key].state !== 'wired');

        if (abnormal.length === 0) {
            return {level: 'ok', text: 'all sources nominal', ariaLabel: 'Source health: all sources nominal.'}
        }

        return SourceHealth.#buildAbnormalSummary(sources, abnormal, labels)
    }

    /**
     * @summary The strip's ANSWERED-abnormal summary — the one interpretation of `not-wired` shared
     * with the aggregate attention fold: a `missing` fact is a producer ANSWERING that something is
     * gone (renders, with its name and retained reason, and carries weight); `not-wired` is expected
     * absence (earns zero pixels here exactly as it carries zero weight there — rendering it was the
     * second permanent default-state line the operator verdict retired). Split from
     * {@link #summarizeFleetSources} so the legacy any-abnormal summary stays available to the
     * detail/drill surfaces that enumerate every fact.
     * @param {*} value Source collection; malformed values fail closed.
     * @returns {{level: String, text: String, ariaLabel: String}} `level` is `ok` (nothing answered
     *     abnormal — the strip renders nothing) or `bad`.
     */
    static summarizeAnsweredAbnormal(value) {
        const
            sources = SourceHealth.normalizeFleetSources(value),
            labels  = {runtime: 'Runtime', repoStatus: 'Repository', roster: 'Roster'},
            order   = ['runtime', 'repoStatus', 'roster'],
            // missing = a producer ANSWERED that something is gone; invalid = a present answer this
            // contract REJECTED. Both are operator-visible truth; only genuine absence (`not-wired`,
            // whether declared or absent-key) stays silent.
            abnormal = order.filter(key => sources[key].state === 'missing' || sources[key].state === 'invalid');

        if (abnormal.length === 0) {
            return {level: 'ok', text: '', ariaLabel: 'Source health: nothing answered abnormal.'}
        }

        return SourceHealth.#buildAbnormalSummary(sources, abnormal, labels)
    }

    /**
     * @summary Shared abnormal-line composer: leading source name (+N overflow) with the leading
     * source's retained reason when one exists — name-only otherwise, never a fabricated cause.
     * @param {Object} sources Normalized source facts.
     * @param {String[]} abnormal Abnormal keys, action-owning order.
     * @param {Object} labels Full-word labels.
     * @returns {{level: String, text: String, ariaLabel: String}}
     * @private
     */
    static #buildAbnormalSummary(sources, abnormal, labels) {

        const
            first = abnormal[0],
            extra = abnormal.length > 1 ? ` +${abnormal.length - 1}` : '',
            // the leading abnormal source's retained cause rides the line — name AND reason, the
            // operator-ratified bar for a rendered exception. A reasonless fact renders name-only
            // (never a fabricated cause); the text node downstream keeps the whole line inert.
            reason = sources[first].reason ? ` · ${sources[first].reason}` : '';

        return {
            level    : 'bad',
            text     : `${labels[first]} not nominal${extra}${reason}`,
            ariaLabel: `Source health: ${abnormal.map(key => labels[key]).join(', ')} not nominal.${sources[first].reason ? ` ${labels[first]}: ${sources[first].reason}.` : ''}`
        }
    }

    /**
     * @summary Normalize one DTO row's source facts and session state as one atomic honesty contract. A
     * lifecycle/runtime mismatch downgrades runtime provenance to `not-wired` + `none`, so downstream
     * cards cannot show `RUN OBSERVED` or enable controls while the lifecycle fact itself is unusable.
     * Every word of the Fleet's lifecycle contract (`neo-agent-brain/fleet-contract`) maps onto the
     * card's vocabulary with the control it obliges: `running` ok · `stopping` ok + a pending stop ·
     * `stopped` off · `failed` off + Start (the helper cleanup first while it is owed) · `unavailable`
     * off + Start · `exited` off + Start, named as the exit it was. `unknown` and any word outside the
     * contract are rejected evidence (`invalid`), never relabelled.
     * @param {*} lifecycle Lifecycle input; malformed values fail closed.
     * @param {*} sources Source collection; malformed values fail closed.
     * @returns {{controlReason: Object|undefined, sources: Object, state: String}} `controlReason` is
     *     the card's `{action, kind, reason}` when the word obliges one.
     */
    static mapFleetSessionHealth(lifecycle, sources) {
        const
            normalizedSources = SourceHealth.normalizeFleetSources(sources),
            runtime           = normalizedSources.runtime,
            downgradeRuntime  = () => ({
                sources: {
                    ...normalizedSources,
                    // a lifecycle/source CONTRADICTION is rejected evidence, not absence — `invalid`
                    // keeps it operator-visible and attention-bearing; the producer's retained cause
                    // survives, with the contradiction named as the fallback
                    runtime: {source: runtime.source, state: 'invalid', confidence: 'none', reason: runtime.reason ?? 'lifecycle and runtime facts contradict'}
                },
                state: 'off'
            });

        if (runtime.state !== 'wired') {
            return {sources: normalizedSources, state: 'off'}
        }

        if (!SourceHealth.#isPlainObject(lifecycle)) {
            return downgradeRuntime()
        }

        const
            lifecycleSource     = Object.hasOwn(lifecycle, 'source') && typeof lifecycle.source === 'string'
                ? lifecycle.source.trim()
                : null,
            state               = Object.hasOwn(lifecycle, 'state') ? lifecycle.state : null,
            lifecycleConfidence = Object.hasOwn(lifecycle, 'confidence') ? lifecycle.confidence : null;

        if (!lifecycleSource || lifecycleSource !== runtime.source || lifecycleConfidence !== runtime.confidence) {
            return downgradeRuntime()
        }

        const
            retainedReason = fallback => typeof lifecycle.failureReason === 'string' && lifecycle.failureReason.trim()
                ? lifecycle.failureReason.trim()
                : runtime.reason ?? fallback,
            off            = controlReason => ({controlReason, sources: normalizedSources, state: 'off'});

        switch (state) {
            case 'running':
                return {sources: normalizedSources, state: 'ok'};
            case 'stopping':
                // Stop was requested and the process is being signalled: still up, so Start reads
                // "already up"; the pending stop is the card's control status, never a second Stop
                return {controlReason: {action: 'stop', kind: 'pending', reason: 'stopping'}, sources: normalizedSources, state: 'ok'};
            case 'stopped':
                return {sources: normalizedSources, state: 'off'};
            case 'failed':
                return lifecycle.cleanupUnresolved === true
                    ? off({action: 'stop',  kind: 'cleanup', reason: retainedReason('helper cleanup unresolved')})
                    : off({action: 'start', kind: 'failed',  reason: retainedReason('a start or stop ended in an error')});
            case 'unavailable':
                return off({action: 'start', kind: 'unavailable', reason: retainedReason('the harness cannot be launched on this host')});
            case 'exited':
                // a read-only word from the first durable-custody builds (recovery re-persists it as
                // `stopped`): off, and the card names what happened instead of relabelling it
                return off({action: 'start', kind: 'exited', reason: 'the harness exited on its own'});
            default:
                // `unknown` (the row producer's word for a record naming no state) and any word
                // outside the contract: rejected evidence — no CARD word passes through here either
                return downgradeRuntime()
        }
    }

    /**
     * @summary Resolve one roster row's display state as ONE atomic honesty contract shared by the
     * AgentCard, the detail pane and the HealthBar, so the card grain and the glance tally can never
     * diverge.
     *
     * The five permanent states answer the operator's five questions — working (`ok`), idle, stuck
     * (`wedged`: running, no progress), rate-limited (`limited`), offline (`off`) — plus intentional
     * rest (`sleeping`) when a wired `ok` or `idle` seat carries an active `record.sleep` window
     * ({@link AgentOS.util.SeatSleep#normalize}). Sleep never masks fault, offline, or benched
     * states (`benched`, `unobserved`, `off`, `wedged`, `limited`). Why a seat is offline is the
     * row's `reason`, never a state of its own:
     * - **`benched`** — the roster marks it `operator_benched`. The bench is a roster fact, so it
     *   holds whether or not Fleet runs the seat.
     * - **`stopped`** — Fleet supervises the process (a wired runtime) and knows it stopped.
     * - **`unobserved`** — Fleet supervises no process for the seat, so it holds no session truth.
     *   The seat may well be working in its own harness; that is the presence band's to say.
     *
     * Only a wired runtime's session state renders as-is: supervision vocabulary (stuck above all)
     * renders only where supervision exists. An unrecognized runtime state passes through too, so a
     * new state still reads as its literal word until it earns a label.
     * @param {Object} data
     * @param {String|null} [data.participationStatus] The roster's participation fact.
     * @param {Object|String|null} [data.sleep] The seat's intentional sleep projection (`who_is_online.asleep`).
     * @param {Object|null} [data.sources] The row's source facts (normalized here; malformed fails closed).
     * @param {String|null} [data.state] The row's raw state field.
     * @returns {{reason: String|null, state: String}} `state` is `ok` · `idle` · `sleeping` · `wedged`
     *     · `limited` · `off` (or a wired runtime's unrecognized state); `reason` is `benched` ·
     *     `stopped` · `unobserved` for `off`, else `null`.
     */
    static resolveFleetDisplayState({participationStatus, sleep, sources, state} = {}) {
        if (participationStatus === 'operator_benched') {
            return {reason: 'benched', state: 'off'}
        }

        if (SourceHealth.normalizeFleetSources(sources).runtime.state !== 'wired') {
            return {reason: 'unobserved', state: 'off'}
        }

        state ??= 'off';

        if ((state === 'ok' || state === 'idle') && SeatSleep.normalize(sleep)) {
            return {reason: null, state: 'sleeping'}
        }

        return {reason: state === 'off' ? 'stopped' : null, state}
    }

    /**
     * @summary Return only the session-state field from {@link mapFleetSessionHealth} for consumers
     * that do not persist the normalized source collection.
     * @param {*} lifecycle Lifecycle input; malformed values fail closed.
     * @param {*} sources Source collection; malformed values fail closed.
     * @returns {String} `ok` · `idle` · `wedged` · `limited` · `off`
     */
    static mapFleetSessionState(lifecycle, sources) {
        return SourceHealth.mapFleetSessionHealth(lifecycle, sources).state
    }

    /**
     * @summary Return true only for own-key JSON-style objects; reject arrays, class instances, and
     * inherited/prototype-shaped input before it reaches the source-health contract.
     * @param {*} value
     * @returns {Boolean}
     * @private
     */
    static #isPlainObject(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return false
        }

        const prototype = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null
    }
}

export default Neo.setupClass(SourceHealth);
