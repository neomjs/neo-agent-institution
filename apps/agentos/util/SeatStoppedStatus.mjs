import Base           from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import Participation  from './Participation.mjs';
import SeatExitReason from './SeatExitReason.mjs';
import SourceHealth   from './SourceHealth.mjs';
import ViewerTime     from './ViewerTime.mjs';

const dateOnlyRe = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @summary Pure classifier and formatter for a stopped seat's conversation status bar and empty card.
 *
 * Projects the real cockpit facts already held on {@link AgentOS.model.FleetAgent} (`exitReason`,
 * `controlReason`, `participationStatus`, `participationReason`, `participationSince`,
 * `lastActivityAt`, `launchRefusal`, `pendingAction`, and `sources`) without inventing timestamps
 * or causes. Distinguishes deliberate stops (`'Stopped'`) from seats that exited or failed without
 * a Stop from Fleet Manager (`'Ended by itself'`), formats timestamps in the viewer's clock via
 * {@link AgentOS.util.ViewerTime}, and separates Start round-trip feedback from why the seat stopped.
 *
 * @class AgentOS.util.SeatStoppedStatus
 * @extends Neo.core.Base
 */
class SeatStoppedStatus extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatStoppedStatus'
         * @protected
         */
        className: 'AgentOS.util.SeatStoppedStatus'
    }

    /**
     * @summary Builds the empty-state card copy when a stopped seat has no recorded transcript history.
     * @param {Object|null} record       Selected FleetAgent record or field bag
     * @param {Object}      [options={}] Formatting options forwarded to {@link #describe}
     * @returns {{badge: String, detail: String, headline: String, nextStep: String}}
     * @static
     */
    static buildEmptyCardCopy(record, options={}) {
        let displayName = record?.displayName || record?.agentId || 'This seat',
            stopped     = SeatStoppedStatus.describe(record, options),
            detail, suffix;

        if (stopped.endedByItself) {
            suffix = [
                stopped.sinceText ? ` (${stopped.sinceText})` : '',
                stopped.reason ? `: ${stopped.reason}` : ''
            ].join('');

            return {
                badge   : 'Ended by itself',
                detail  : `${displayName} ended without a Stop from Fleet Manager${suffix}.`,
                headline: `${displayName} ended by itself`,
                nextStep: `Next step: start ${displayName} from its card in the Fleet roster to begin a new session.`
            }
        }

        detail = stopped.reason
            ? `${stopped.reason}${stopped.sinceText ? ` (${stopped.sinceText})` : ''}. No live session stream is open.`
            : 'This seat is not running right now, so no live session stream is open.';

        return {
            badge   : 'Seat stopped',
            detail,
            headline: `${displayName} is stopped`,
            nextStep: `Next step: start ${displayName} from its card in the Fleet roster to begin a session and watch turns appear here.`
        }
    }

    /**
     * @summary Builds the reactive StateProvider patch and tooltip receipts for a stopped seat.
     * @param {Object|null} record       Selected FleetAgent record or field bag
     * @param {Object}      [options={}] Formatting and local-start options forwarded to {@link #describe}
     * @returns {{patch: Object, startTitle: String|null, summaryTitle: String|null}}
     * @static
     */
    static buildStatePatch(record, options={}) {
        let stopped = SeatStoppedStatus.describe(record, options);

        return {
            patch: {
                seatStopped         : true,
                startDisabled       : stopped.startDisabled,
                startError          : stopped.startError,
                starting            : stopped.starting,
                stoppedEndedByItself: stopped.endedByItself,
                stoppedReason       : stopped.reason,
                stoppedReasonTitle  : stopped.reasonTitle,
                stoppedSince        : stopped.sinceText,
                stoppedSinceTitle   : stopped.sinceTitle
            },
            startTitle  : stopped.startTitle,
            summaryTitle: stopped.summaryTitle
        }
    }

    /**
     * @summary Returns the cleared reactive StateProvider patch for non-stopped states.
     * @returns {Object}
     * @static
     */
    static clearStatePatch() {
        return {
            seatStopped         : false,
            startDisabled       : false,
            startError          : null,
            starting            : false,
            stoppedEndedByItself: false,
            stoppedReason       : null,
            stoppedReasonTitle  : null,
            stoppedSince        : null,
            stoppedSinceTitle   : null
        }
    }

    /**
     * @summary Builds the complete stopped-seat presentation descriptor for the conversation pane.
     * @param {Object|null} record                        Selected FleetAgent record or field bag
     * @param {Object}      [options={}]                  Formatting and fallback options
     * @param {String|null} [options.fallbackSince=null]  Fallback ISO instant from the last session or entry
     * @param {String}      [options.locale]              Optional locale override forwarded to ViewerTime
     * @param {String|null} [options.localStartError=null] Local standalone start refusal or error
     * @param {Boolean}     [options.localStarting=false] Local standalone start in-flight flag
     * @param {Number}      [options.now]                 Optional epoch ms reference for same-day formatting
     * @param {String}      [options.timeZone]            Optional IANA time zone override forwarded to ViewerTime
     * @returns {Object}
     * @static
     */
    static describe(record, options={}) {
        let endedByItself = SeatStoppedStatus.isEndedByItself(record),
            badgeLabel    = endedByItself ? 'Ended by itself' : 'Stopped',
            since         = SeatStoppedStatus.formatSince(record, options),
            reason        = SeatStoppedStatus.resolveReason(record, options),
            start         = SeatStoppedStatus.resolveStartState(record, options),
            summaryTitle  = [since.title, reason.title].filter(Boolean).join(' · ') || null;

        return {
            badgeLabel,
            endedByItself,
            reason       : reason.text,
            reasonTitle  : reason.title,
            sinceText    : since.text,
            sinceTitle   : since.title,
            startDisabled: start.disabled,
            startError   : start.error,
            starting     : start.starting,
            startTitle   : start.title,
            summaryTitle
        }
    }

    /**
     * @summary Formats the earliest honest off/last-activity timestamp available for a stopped seat.
     * @param {Object|null} record                       Selected FleetAgent record or field bag
     * @param {Object}      [options={}]                 Formatting options
     * @param {String|null} [options.fallbackSince=null] Fallback ISO instant from transcript history
     * @param {String}      [options.locale]             Optional locale override
     * @param {Number}      [options.now]                Optional epoch ms reference
     * @param {String}      [options.timeZone]           Optional time zone override
     * @returns {{text: String|null, title: String|null}}
     * @static
     */
    static formatSince(record, options={}) {
        let candidates = [
                {prefix: 'off since',     raw: record?.exitReason?.exitedAt},
                {prefix: 'off since',     raw: record?.stoppedAt},
                {prefix: 'off since',     raw: record?.exitedAt},
                {prefix: 'benched since', raw: record?.participationStatus === 'operator_benched' ? record?.participationSince : null},
                {prefix: 'since',         raw: record?.lastActivityAt},
                {prefix: 'since',         raw: options.fallbackSince}
            ],
            timeOpts   = {
                ...(options.locale   ? {locale  : options.locale}   : {}),
                ...(options.timeZone ? {timeZone: options.timeZone} : {}),
                ...(Number.isFinite(options.now) ? {now: options.now} : {})
            },
            raw, stamp, trimmed;

        for (const candidate of candidates) {
            raw = candidate.raw;

            if (raw === null || raw === undefined || raw === '') continue;

            trimmed = typeof raw === 'string' ? raw.trim() : null;

            if (trimmed && dateOnlyRe.test(trimmed)) {
                return {
                    text : `${candidate.prefix} ${trimmed}`,
                    title: trimmed
                }
            }

            stamp = ViewerTime.formatViewerTime(raw, timeOpts);

            if (stamp) {
                return {
                    text : `${candidate.prefix} ${stamp.text}`,
                    title: stamp.title
                }
            }
        }

        return {text: null, title: null}
    }

    /**
     * @summary Reports whether the seat ended on its own without a Stop from Fleet Manager.
     * @param {Object|null} record Selected FleetAgent record or field bag
     * @returns {Boolean}
     * @static
     */
    static isEndedByItself(record) {
        let exitReason    = record?.exitReason,
            controlReason = record?.controlReason;

        if (typeof exitReason === 'string' && exitReason.trim()) {
            return true
        }

        if (exitReason && typeof exitReason === 'object' && !Array.isArray(exitReason)) {
            if (
                SeatStoppedStatus.trimmedString(exitReason.state) ||
                SeatStoppedStatus.trimmedString(exitReason.reason) ||
                SeatStoppedStatus.trimmedString(exitReason.exitedAt) ||
                SeatStoppedStatus.trimmedString(exitReason.matchedLine)
            ) {
                return true
            }
        }

        return controlReason?.kind === 'exited' || controlReason?.kind === 'failed'
    }

    /**
     * @summary Extracts the concise honest reason why the seat is stopped, if the cockpit knows one.
     * @param {Object|null} record       Selected FleetAgent record or field bag
     * @param {Object}      [options={}] Formatting options forwarded to SeatExitReason
     * @returns {{text: String|null, title: String|null}}
     * @static
     */
    static resolveReason(record, options={}) {
        let exitReason    = record?.exitReason,
            controlReason = record?.controlReason,
            status        = record?.participationStatus,
            cardLine, explicit, matchedLine, pReason, reasonText, statusWord;

        if (typeof exitReason === 'string') {
            explicit = SeatStoppedStatus.trimmedString(exitReason);

            if (explicit) return {text: explicit, title: explicit}
        } else if (exitReason && typeof exitReason === 'object' && !Array.isArray(exitReason)) {
            cardLine    = SeatExitReason.cardLine(exitReason, options);
            explicit    = SeatStoppedStatus.trimmedString(exitReason.reason);
            matchedLine = SeatStoppedStatus.trimmedString(exitReason.matchedLine);

            if (explicit) {
                return {text: explicit, title: cardLine?.title ?? explicit}
            }

            if (exitReason.state === 'harness-update') {
                return {text: 'Harness update', title: cardLine?.title ?? 'Harness update'}
            }

            if (matchedLine) {
                return {text: matchedLine, title: cardLine?.title ?? matchedLine}
            }

            return {text: null, title: cardLine?.title ?? null}
        }

        if (
            controlReason &&
            (controlReason.kind === 'exited' || controlReason.kind === 'failed' ||
                controlReason.kind === 'unavailable' || controlReason.kind === 'cleanup')
        ) {
            reasonText = SeatStoppedStatus.trimmedString(controlReason.reason);

            if (reasonText) return {text: reasonText, title: reasonText}
        }

        if (status === 'operator_benched' || status === 'temporarily_unreachable') {
            statusWord = status === 'operator_benched' ? 'Benched' : 'Temporarily unreachable';
            pReason    = SeatStoppedStatus.trimmedString(record?.participationReason);
            reasonText = pReason ? `${statusWord}: ${pReason}` : statusWord;

            return {
                text : reasonText,
                title: Participation.detailOf(record) ?? reasonText
            }
        }

        return {text: null, title: null}
    }

    /**
     * @summary Resolves Start button availability, pending state, and honest Start refusal/error text.
     * @param {Object|null} record                         Selected FleetAgent record or field bag
     * @param {Object}      [options={}]                   Local standalone start state
     * @param {String|null} [options.localStartError=null] Local standalone start error
     * @param {Boolean}     [options.localStarting=false]  Local standalone start in-flight flag
     * @returns {{disabled: Boolean, error: String|null, starting: Boolean, title: String|null}}
     * @static
     */
    static resolveStartState(record, options={}) {
        let pendingAction     = SeatStoppedStatus.trimmedString(record?.pendingAction),
            starting          = pendingAction === 'start' || Boolean(options.localStarting),
            controlReason     = record?.controlReason ?? null,
            startControlError = controlReason && controlReason.action === 'start' && !SourceHealth.isRowControlReasonKind(controlReason.kind)
                ? SeatStoppedStatus.trimmedString(controlReason.reason)
                : null,
            localError        = SeatStoppedStatus.trimmedString(options.localStartError),
            refusal           = SeatStoppedStatus.trimmedString(record?.launchRefusal),
            hasSources        = Boolean(record?.sources && typeof record.sources === 'object'),
            runtime           = hasSources ? SourceHealth.normalizeFleetSources(record.sources).runtime : null,
            runtimeUnwired    = Boolean(runtime && runtime.state !== 'wired'),
            disabled          = Boolean(starting || pendingAction || refusal || runtimeUnwired || controlReason?.kind === 'unauthorized'),
            error             = starting ? null : (startControlError ?? localError ?? refusal ?? null),
            title             = refusal ?? (runtimeUnwired ? runtime?.reason ?? 'Runtime source unavailable' : null);

        return {disabled, error, starting, title}
    }

    /**
     * @summary Returns a trimmed non-empty string, or `null` otherwise.
     * @param {*} value Candidate value
     * @returns {String|null}
     * @static
     */
    static trimmedString(value) {
        let trimmed;

        if (typeof value !== 'string') return null;

        trimmed = value.trim();

        return trimmed.length > 0 ? trimmed : null
    }
}

export default Neo.setupClass(SeatStoppedStatus);
