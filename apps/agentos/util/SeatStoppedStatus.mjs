import Base           from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import Participation  from './Participation.mjs';
import SeatExitReason from './SeatExitReason.mjs';
import SourceHealth   from './SourceHealth.mjs';
import ViewerTime     from './ViewerTime.mjs';

const
    dateOnlyRe         = /^\d{4}-\d{2}-\d{2}$/,
    processExitReasonRe = /^(?:the agent (?:closed its output|is gone); it ended with |the ACP agent process ended unexpectedly\b)/i;

/**
 * @summary Pure classifier and formatter for a stopped seat's conversation status bar and empty card.
 *
 * Projects the real cockpit facts held on {@link AgentOS.model.FleetAgent} (`state`, `exitReason`,
 * `controlReason`, `participationStatus`, `participationReason`, `participationSince`,
 * `launchRefusal`, `pendingAction`, and `sources`) plus the stop instant observed live by the pane,
 * without inventing timestamps from old messages or misclassifying a failed Start as an unplanned
 * exit. Provides the single {@link #isStopped} predicate shared across conversation views.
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

        if (stopped.startError) {
            detail = `${stopped.startError}. No live session stream is open.`
        } else if (stopped.reason) {
            detail = `${stopped.reason}${stopped.sinceText ? ` (${stopped.sinceText})` : ''}. No live session stream is open.`
        } else {
            detail = 'This seat is not running right now, so no live session stream is open.'
        }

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
     * @param {Object}      [options={}] Formatting options forwarded to {@link #describe}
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
     * @param {Object|null} record                      Selected FleetAgent record or field bag
     * @param {Object}      [options={}]                Formatting and observed-lifecycle options
     * @param {String}      [options.locale]            Optional locale override forwarded to ViewerTime
     * @param {Number}      [options.now]               Optional epoch ms reference for same-day formatting
     * @param {Boolean}     [options.startFailed=false] True when the latest observed Start attempt failed
     * @param {String|null} [options.stoppedAt=null]    ISO instant observed when a live seat stopped
     * @param {String}      [options.timeZone]          Optional IANA time zone override forwarded to ViewerTime
     * @returns {Object}
     * @static
     */
    static describe(record, options={}) {
        let endedByItself = SeatStoppedStatus.isEndedByItself(record, options),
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
     * @summary Formats a real known stop, exit, or bench timestamp; omits the timestamp whenever
     * neither `exitReason.exitedAt`, an observed live Stop instant, nor `participationSince` exists.
     * @param {Object|null} record                   Selected FleetAgent record or field bag
     * @param {Object}      [options={}]             Formatting options
     * @param {String}      [options.locale]         Optional locale override
     * @param {Number}      [options.now]            Optional epoch ms reference
     * @param {String|null} [options.stoppedAt=null] ISO instant captured when the user stopped a live seat
     * @param {String}      [options.timeZone]       Optional IANA time zone override
     * @returns {{text: String|null, title: String|null}}
     * @static
     */
    static formatSince(record, options={}) {
        let candidates = [
                {prefix: 'off since',     raw: record?.exitReason?.exitedAt},
                {prefix: 'off since',     raw: options.stoppedAt},
                {prefix: 'benched since', raw: record?.participationStatus === 'operator_benched' ? record?.participationSince : null}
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
     * @summary Reports whether the seat ended on its own without a Stop from Fleet Manager,
     * excluding failed Start attempts so a failed Start never reads `'Ended by itself'`.
     * @param {Object|null} record                      Selected FleetAgent record or field bag
     * @param {Object}      [options={}]                Classification options
     * @param {Boolean}     [options.startFailed=false] True when the latest observed Start attempt failed
     * @returns {Boolean}
     * @static
     */
    static isEndedByItself(record, options={}) {
        if (options.startFailed) return false;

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

        if (controlReason?.kind === 'exited') return true;

        return controlReason?.kind === 'failed' && SeatStoppedStatus.isProcessExitReason(controlReason.reason)
    }

    /**
     * @summary Reports whether a Brain `controlReason.reason` string describes an already-running
     * ACP process exiting unexpectedly (distinct from a failed `start` / `initialize` handshake).
     * @param {*} reason Raw controlReason reason text
     * @returns {Boolean}
     * @static
     */
    static isProcessExitReason(reason) {
        let trimmed = SeatStoppedStatus.trimmedString(reason);

        return Boolean(trimmed && processExitReasonRe.test(trimmed))
    }

    /**
     * @summary Canonical predicate reporting whether a FleetAgent record is currently stopped.
     * @param {Object|null} record FleetAgent record or field bag
     * @returns {Boolean}
     * @static
     */
    static isStopped(record) {
        let state = record?.state;

        return state === 'off' || state === 'stopped'
    }

    /**
     * @summary Extracts the concise honest reason why the seat is stopped, if the cockpit knows one,
     * leaving Start-attempt failures to {@link #resolveStartState}.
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
            controlReason && (
                controlReason.kind === 'exited' ||
                controlReason.kind === 'cleanup' ||
                (controlReason.kind === 'unavailable' && !options.startFailed) ||
                (controlReason.kind === 'failed' && SeatStoppedStatus.isEndedByItself(record, options))
            )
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
     * @summary Resolves Start button availability, pending state, and honest Start refusal or
     * failure text without duplicating controller state.
     * @param {Object|null} record                      Selected FleetAgent record or field bag
     * @param {Object}      [options={}]                Start-classification options
     * @param {Boolean}     [options.startFailed=false] True when the latest observed Start attempt failed
     * @returns {{disabled: Boolean, error: String|null, starting: Boolean, title: String|null}}
     * @static
     */
    static resolveStartState(record, options={}) {
        let pendingAction     = SeatStoppedStatus.trimmedString(record?.pendingAction),
            starting          = pendingAction === 'start',
            controlReason     = record?.controlReason ?? null,
            endedByItself     = SeatStoppedStatus.isEndedByItself(record, options),
            startControlError = null,
            refusal, hasSources, runtime, runtimeUnwired, disabled, error, title, detail;

        if (controlReason && !endedByItself) {
            if (controlReason.kind === 'failed' || (options.startFailed && controlReason.kind === 'unavailable')) {
                detail            = SeatStoppedStatus.trimmedString(controlReason.reason);
                startControlError = detail
                    ? (/^start failed\b/i.test(detail) ? detail : `Start failed: ${detail}`)
                    : 'Start failed'
            } else if (controlReason.action === 'start' && !SourceHealth.isRowControlReasonKind(controlReason.kind)) {
                startControlError = SeatStoppedStatus.trimmedString(controlReason.reason)
            }
        }

        refusal        = SeatStoppedStatus.trimmedString(record?.launchRefusal);
        hasSources     = Boolean(record?.sources && typeof record.sources === 'object');
        runtime        = hasSources ? SourceHealth.normalizeFleetSources(record.sources).runtime : null;
        runtimeUnwired = Boolean(runtime && runtime.state !== 'wired');
        disabled       = Boolean(starting || pendingAction || refusal || runtimeUnwired || controlReason?.kind === 'unauthorized');
        error          = starting ? null : (startControlError ?? refusal ?? null);
        title          = refusal ?? (runtimeUnwired ? runtime?.reason ?? 'Runtime source unavailable' : null);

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
