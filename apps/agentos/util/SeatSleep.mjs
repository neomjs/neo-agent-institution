import Base       from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import ViewerTime from './ViewerTime.mjs';

/**
 * Closed set of sleep provenance tags emitted by verbose `who_is_online` rows.
 * @type {ReadonlyArray<String>}
 */
const SLEEP_SOURCES = Object.freeze(['seat_sleep', 'sunset_handover']);

/**
 * Strict ISO-8601 date-time with an explicit UTC (`Z`) or numeric (`±HH:MM` / `±HHMM`) timezone
 * designator, matching the Brain `parseWakeAt` contract.
 * @type {RegExp}
 */
const ISO_WITH_ZONE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|([+-])(\d{2}):?(\d{2}))$/i;

/**
 * Built-in presets offered by the Agent Detail "Sleep until…" picker.
 * @type {ReadonlyArray<Object>}
 */
const SEAT_SLEEP_PRESETS = Object.freeze([
    Object.freeze({id: '4h',       hours: 4,    kind: 'hours',    text: 'For 4 hours'}),
    Object.freeze({id: '8h',       hours: 8,    kind: 'hours',    text: 'For 8 hours'}),
    Object.freeze({id: 'morning',  hour : 8,    kind: 'morning',  text: 'Tomorrow 08:00'}),
    Object.freeze({id: 'operator', kind : 'operator',             text: 'Until I wake it'})
]);

/**
 * @summary Normalizes, formats, and writes per-seat intentional sleep windows for Fleet Manager.
 *
 * Consumes either structured `{wakeAt, wakeEarly, since, reason, source}` payloads from the Brain
 * Fleet roster adapter (`who_is_online({verbose: true})`) or legacy `{[identity]: wakeAt}` string
 * maps (`who_is_online.asleep`). Intentional sleep is a calm resting state — never fused with
 * offline, stopped, or error states.
 *
 * @class AgentOS.util.SeatSleep
 * @extends Neo.core.Base
 */
class SeatSleep extends Base {
    static PRESETS = SEAT_SLEEP_PRESETS
    static SOURCES = SLEEP_SOURCES

    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatSleep'
         * @protected
         */
        className: 'AgentOS.util.SeatSleep'
    }

    /**
     * @summary Canonical `@<login>` identity for a roster row or `FleetAgent` record.
     * @param {Object|String|null} rowOrRecord
     * @returns {String|null}
     */
    static identityOf(rowOrRecord) {
        if (!rowOrRecord) return null;

        if (typeof rowOrRecord === 'string') {
            const cleaned = rowOrRecord.trim().replace(/^@+/, '');

            return cleaned ? `@${cleaned}` : null
        }

        const raw = rowOrRecord.githubUsername || rowOrRecord.agentId || rowOrRecord.id || null;

        if (typeof raw !== 'string') return null;

        const cleaned = raw.trim().replace(/^@+/, '');

        return cleaned ? `@${cleaned}` : null
    }

    /**
     * @summary Validates and trims a sleep `wakeAt` value (`'operator'` or parseable timestamp).
     * @param {*} value
     * @returns {String|null}
     */
    static normalizeWakeAt(value) {
        if (typeof value !== 'string') return null;

        const trimmed = value.trim();

        if (!trimmed) return null;
        if (trimmed === 'operator') return 'operator';

        return Number.isNaN(Date.parse(trimmed)) ? null : trimmed
    }

    /**
     * @summary Parses an operator-entered custom wake time for `setSeatSleep`, requiring either
     * `'operator'` or a valid ISO-8601 date-time with an explicit timezone (`Z` or `±HH:MM` / `±HHMM`).
     * Zone-free timestamps are rejected instead of being forwarded ambiguously to the Brain; valid
     * zoned timestamps normalize to canonical UTC ISO strings.
     * @param {*} value
     * @returns {String|null}
     */
    static parseCustomWakeAt(value) {
        if (typeof value !== 'string') return null;

        const trimmed = value.trim();

        if (!trimmed) return null;
        if (trimmed === 'operator') return 'operator';

        const match = ISO_WITH_ZONE.exec(trimmed);

        if (!match) return null;

        const
            year   = Number(match[1]),
            month  = Number(match[2]),
            day    = Number(match[3]),
            hour   = Number(match[4]),
            minute = Number(match[5]),
            second = Number(match[6] ?? '0'),
            zone   = match[7];

        if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
            return null
        }

        const dateCheck = new Date(Date.UTC(year, month - 1, day));

        if (dateCheck.getUTCFullYear() !== year || dateCheck.getUTCMonth() !== month - 1 || dateCheck.getUTCDate() !== day) {
            return null
        }

        if (zone.toUpperCase() !== 'Z') {
            const offHour = Number(match[9]),
                  offMin  = Number(match[10]);

            if (offHour > 23 || offMin > 59) return null
        }

        const ms = Date.parse(trimmed);

        return Number.isFinite(ms) ? new Date(ms).toISOString() : null
    }

    /**
     * @summary Normalizes either a structured sleep object (`{wakeAt, wakeEarly?, since?, reason?, source?}`)
     * or a legacy wake-time string (`'operator'` or ISO timestamp) into one uniform shape, or `null` when
     * awake or malformed.
     * @param {Object|String|null} raw
     * @returns {{wakeAt: String, wakeEarly: Boolean|null, since: String|null, reason: String|null, source: String|null}|null}
     */
    static normalize(raw) {
        if (raw == null) return null;

        if (typeof raw === 'string') {
            const wakeAt = SeatSleep.normalizeWakeAt(raw);

            return wakeAt ? {
                wakeAt,
                wakeEarly: wakeAt === 'operator' ? false : null,
                since    : null,
                reason   : null,
                source   : null
            } : null
        }

        if (typeof raw !== 'object' || Array.isArray(raw)) return null;
        if (raw.state === 'awake') return null;

        const wakeAt = SeatSleep.normalizeWakeAt(raw.wakeAt);

        if (!wakeAt) return null;

        const reason = typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null;

        return {
            wakeAt,
            wakeEarly: typeof raw.wakeEarly === 'boolean' ? raw.wakeEarly : (wakeAt === 'operator' ? false : null),
            since    : typeof raw.since === 'string' && raw.since.trim() ? raw.since.trim() : null,
            reason,
            source   : SLEEP_SOURCES.includes(raw.source) ? raw.source : null
        }
    }

    /**
     * @summary Resolves one roster row's sleep projection, preferring `row.sleep` and falling back
     * to a top-level `{[identity]: wakeAt}` `asleep` map when present.
     * @param {Object|null} row
     * @param {Object|null} [asleepMap=null]
     * @returns {Object|null}
     */
    static resolveRowSleep(row, asleepMap = null) {
        const direct = SeatSleep.normalize(row?.sleep);

        if (direct) return direct;
        if (!asleepMap || typeof asleepMap !== 'object' || Array.isArray(asleepMap)) return null;

        const identity = SeatSleep.identityOf(row);

        if (identity && Object.hasOwn(asleepMap, identity)) {
            return SeatSleep.normalize(asleepMap[identity])
        }

        if (typeof row?.id === 'string' && Object.hasOwn(asleepMap, row.id)) {
            return SeatSleep.normalize(asleepMap[row.id])
        }

        return null
    }

    /**
     * @summary Computes a UTC ISO timestamp or `'operator'` for one preset from {@link AgentOS.util.SeatSleep.PRESETS}.
     * The `morning` preset always targets the next local calendar day at `preset.hour` (default 08:00),
     * honoring local DST transitions rather than picking today during early-morning hours.
     * @param {Object} preset
     * @param {Number} [now=Date.now()]
     * @returns {String|null}
     */
    static presetWakeAt(preset, now = Date.now()) {
        if (!preset) return null;

        if (preset.kind === 'operator') {
            return 'operator'
        }

        if (preset.kind === 'hours' && Number.isFinite(preset.hours) && preset.hours > 0) {
            return new Date(now + preset.hours * 3_600_000).toISOString()
        }

        if (preset.kind === 'morning') {
            const base   = new Date(now),
                  target = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1, preset.hour ?? 8, 0, 0, 0);

            return target.toISOString()
        }

        return null
    }

    /**
     * @summary Formats one seat's sleep state for the roster card, Agent Detail ledger, and Sleep panel.
     * Returns `null` when the seat is awake or the payload is invalid.
     * @param {Object|String|null} raw
     * @param {Object} [options={}] {@link AgentOS.util.ViewerTime#formatViewerTime} options (`now`, `locale`, `timeZone`).
     * @returns {{ariaLabel: String, cardText: String, detailText: String, earlyMuted: Boolean, ledgerText: String, operatorOnly: Boolean, reason: String|null, sleep: Object, title: String}|null}
     */
    static describe(raw, options = {}) {
        const sleep = SeatSleep.normalize(raw);

        if (!sleep) return null;

        const
            operatorOnly = sleep.wakeAt === 'operator',
            formatted    = operatorOnly ? null : ViewerTime.formatViewerTime(sleep.wakeAt, options),
            since        = sleep.since ? ViewerTime.formatViewerTime(sleep.since, options) : null,
            wakePhrase   = operatorOnly ? 'until operator' : `until ${formatted?.text ?? sleep.wakeAt}`,
            earlyMuted   = !operatorOnly && sleep.wakeEarly === false,
            cardParts    = [`Sleeping ${wakePhrase}`],
            detailParts  = [operatorOnly ? 'Sleeping until operator wakes it' : `Sleeping ${wakePhrase}`],
            titleParts   = [operatorOnly ? 'Sleeping until operator wakes it' : `Sleeping until ${formatted?.title ?? sleep.wakeAt}`];

        if (sleep.reason) {
            cardParts.push(sleep.reason);
            detailParts.push(sleep.reason);
            titleParts.push(`reason: ${sleep.reason}`)
        }

        if (earlyMuted) {
            cardParts.push('early wakes muted');
            detailParts.push('early high-priority wakes muted');
            titleParts.push('early high-priority wakes muted')
        }

        if (since) {
            titleParts.push(`since ${since.title}`)
        }

        if (sleep.source === 'sunset_handover') {
            titleParts.push('via sunset handover')
        }

        const
            cardText   = cardParts.join(' · '),
            detailText = detailParts.join(' · '),
            ledgerText = earlyMuted ? `${wakePhrase} · muted` : wakePhrase,
            title      = titleParts.join(' · ');

        return {
            ariaLabel: `${detailText}.`,
            cardText,
            detailText,
            earlyMuted,
            ledgerText,
            operatorOnly,
            reason   : sleep.reason,
            sleep,
            title
        }
    }

    /**
     * @summary Classifies a `setSeatSleep` wire error or refusal envelope into bounded UI copy
     * and whether the connected Fleet lacks the `setSeatSleep` verb.
     * @param {Object|Error|null} errorOrResult
     * @returns {{reason: String, unsupported: Boolean}}
     */
    static refusalOf(errorOrResult) {
        if (errorOrResult?.status === 'not-wired') {
            return {reason: 'this Fleet does not offer sleep controls yet', unsupported: true}
        }

        if (errorOrResult?.status === 'rejected') {
            return {
                reason     : typeof errorOrResult.reason === 'string' && errorOrResult.reason.trim()
                    ? errorOrResult.reason.trim()
                    : 'the Fleet refused the sleep change',
                unsupported: false
            }
        }

        switch (errorOrResult?.fleetWireState) {
            case 'unsupported-method':
                return {reason: 'this Fleet does not offer sleep controls yet', unsupported: true}
            case 'refused':
                return {reason: 'the Fleet refused the sleep change', unsupported: false}
            case 'degraded':
            case 'operation-failed':
                return {reason: 'the plane did not take the sleep change', unsupported: false}
        }

        return {
            reason     : errorOrResult?.fleetConnectionState === 'unreachable'
                ? 'the Fleet is unreachable'
                : 'the sleep request failed',
            unsupported: false
        }
    }

    /**
     * @summary Executes one operator `setSeatSleep` write against the Fleet registry bridge without throwing.
     * @param {Object|null} bridge
     * @param {Object} params `{action: 'sleep'|'wake', targetIdentity, wakeAt?, wakeEarly?, reason?}`
     * @returns {Promise<{changed?: Boolean, ok: Boolean, reason?: String, seatSleep?: Object, unsupported?: Boolean}>}
     */
    static async write(bridge, params) {
        if (typeof bridge?.setSeatSleep !== 'function') {
            return {ok: false, reason: 'this Fleet does not offer sleep controls yet', unsupported: true}
        }

        let result;

        try {
            result = await bridge.setSeatSleep(params)
        } catch (error) {
            return {ok: false, ...SeatSleep.refusalOf(error)}
        }

        if (!result || result.status === 'not-wired' || result.status === 'rejected') {
            return {ok: false, ...SeatSleep.refusalOf(result)}
        }

        if (!result.seatSleep) {
            return {ok: false, reason: 'the Fleet answered without the sleep record', unsupported: false}
        }

        return {
            changed  : Boolean(result.changed),
            ok       : true,
            seatSleep: result.seatSleep
        }
    }
}

export default Neo.setupClass(SeatSleep);
