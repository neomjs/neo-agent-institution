import Base       from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import ViewerTime from './ViewerTime.mjs';

/**
 * @summary Pure, stateless mailbox snapshot envelope validation, subject-ownership checking,
 * honest-state classification, window row projection, and state-line formatting for
 * {@link AgentOS.view.fleet.mailbox.Container}.
 *
 * Isolates the pure contract half of the Fleet mailbox pane from its container lifecycle and
 * buffered grid wiring: structural envelope recognition fails closed so torn or foreign payloads
 * never fabricate an empty inbox or render another resident's rows, question lists enforce their
 * own wire shapes (requiring `since` for expired asks), and copy formatting stays pure and
 * clock-injectable through {@link AgentOS.util.ViewerTime}.
 *
 * @class AgentOS.util.MailboxSnapshot
 * @extends Neo.core.Base
 * @singleton
 */
class MailboxSnapshot extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.MailboxSnapshot'
         * @protected
         */
        className: 'AgentOS.util.MailboxSnapshot',
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

    /**
     * The state lines of the two question lists, in the pane's words: the open questions and the
     * expired asks.
     * @member {Object} QUESTION_LINES
     */
    QUESTION_LINES = Object.freeze({
        expired: Object.freeze({
            degraded  : 'expired asks could not be read',
            empty     : 'no ask expired',
            noun      : 'expired',
            unobserved: 'your expired asks have not been read'
        }),
        open: Object.freeze({
            degraded  : 'your questions could not be read',
            empty     : 'nothing waits for your word',
            noun      : 'open',
            unobserved: 'your open questions have not been read'
        })
    })

    /**
     * @summary Builds the window identity fingerprint (`[view, offset, rows]`) used as the
     * identical-poll gate so view-owned display state survives refreshes carrying the same rows.
     * @param {Object}      [data={}]
     * @param {Boolean}     data.isRows Whether the pane is currently in the `'rows'` state.
     * @param {Object|null} data.source The active list source (`snapshot`, `questions`, or `expired`).
     * @param {String}      data.view   The active view (`'all'`, `'open'`, or `'expired'`).
     * @returns {String|null}
     */
    buildFingerprint({isRows, source, view}={}) {
        return isRows ? JSON.stringify([view, source?.page?.offset ?? 0, source?.rows ?? []]) : null
    }

    /**
     * @summary Classify the pane's active source into one of its mutually exclusive honest states.
     *
     * Fails closed to `'unobserved'` on unrecognized envelopes, cross-subject snapshots, unattributed
     * denials, non-wired/non-granted mail claims, or invalid page windows so a torn payload can
     * never fabricate an empty inbox or render another resident's rows.
     * @param {Object}      [data={}]
     * @param {Object|null} data.expired   The owner-written expired-asks read.
     * @param {Object|null} data.questions The owner-written open-questions read.
     * @param {Object|null} data.record    The drilled-in resident record carrying `githubUsername`.
     * @param {Object|null} data.snapshot  The Fleet mailbox-mirror adapter snapshot.
     * @param {String}      data.view      The active list view (`'all'`, `'open'`, or `'expired'`).
     * @returns {'unobserved'|'denied'|'degraded'|'empty'|'rows'}
     */
    classifyPaneState({expired, questions, record, snapshot, view}={}) {
        let me = this;

        if (view === 'open' || view === 'expired') {
            return me.classifyQuestionsState(view === 'open' ? questions : expired, view)
        }

        if (!snapshot || !me.isRecognizedMirrorEnvelope(snapshot)) {
            return 'unobserved'
        }

        let named = typeof snapshot.admission.subjectAgentId === 'string'
            && snapshot.admission.subjectAgentId.trim().length > 0;

        // A snapshot that names a subject must name THIS resident; foreign mail never borrows the pane.
        if (named && !me.isSnapshotForSubject(snapshot, record)) {
            return 'unobserved'
        }

        // Denials name the subject in their sentence; unattributed denials fail closed.
        if (snapshot.admission.state === 'denied') {
            return named ? 'denied' : 'unobserved'
        }

        // Degrades report on the read itself (including adapter refusals with no resolved subject).
        if (snapshot.capability.state === 'degraded') {
            return 'degraded'
        }

        // Only `granted` over `wired` with a verified subject and real page bounds is a mail claim.
        if (!named || snapshot.capability.state !== 'wired' || snapshot.admission.state !== 'granted' || !me.isRecognizedPage(snapshot.page)) {
            return 'unobserved'
        }

        return snapshot.rows.length === 0 ? 'empty' : 'rows'
    }

    /**
     * @summary Classify a question list read (`open` or `expired`): absent or unrecognized →
     * `'unobserved'`, `'unavailable'` → `'degraded'`, and a complete `'ok'` read by its count →
     * `'empty'` for zero, otherwise `'rows'` (a page can show none of the questions the count holds).
     * @param {Object|null} answer The owner-written questions or expired-asks read.
     * @param {String}      view   The active question list (`'open'` or `'expired'`).
     * @returns {'unobserved'|'degraded'|'empty'|'rows'}
     */
    classifyQuestionsState(answer, view) {
        let me         = this,
            recognized = view === 'expired'
                ? me.isRecognizedExpiredAnswer(answer)
                : me.isRecognizedQuestionsAnswer(answer);

        if (!recognized) {
            return 'unobserved'
        }

        if (answer.state === 'unavailable') {
            return 'degraded'
        }

        if (!me.isRecognizedPage(answer.page) || !Number.isSafeInteger(answer.count)) {
            return 'unobserved'
        }

        return answer.count === 0 ? 'empty' : 'rows'
    }

    /**
     * @summary Format the honest-state line for the active view and state.
     *
     * Denials carry viewer + subject, degrades carry the owner's reason verbatim without attributing
     * a cause the view cannot know, expired empties format their window start via
     * {@link AgentOS.util.ViewerTime}, and question continuation states report the producer's count.
     * @param {Object}      [data={}]
     * @param {Number|null} data.now      Injected wall-clock (ms) for viewer-local date formatting.
     * @param {Object|null} data.record   The resident record (fallback for subject label).
     * @param {Object|null} data.snapshot The all-mail mirror snapshot.
     * @param {Object|null} data.source   The active list source (`snapshot`, `questions`, or `expired`).
     * @param {String}      data.state    Honest state or question continuation line (`unshown` | `stopped` | `more`).
     * @param {String}      data.view     The active list view (`'all'`, `'open'`, or `'expired'`).
     * @returns {String}
     */
    formatStateText({now, record, snapshot, source, state, view}={}) {
        let me = this;

        if (view === 'open' || view === 'expired') {
            let lines = me.QUESTION_LINES[view];

            switch (state) {
                case 'degraded':
                    return `${lines.degraded} · ${source?.reason || 'source unavailable'}`;
                case 'empty': {
                    let since = view === 'expired' ? ViewerTime.formatViewerTime(source?.since, {now})?.text : null;

                    return since ? `${lines.empty} since ${since}` : lines.empty
                }
                case 'unshown':
                    return `${(source?.count ?? 0).toLocaleString('en-US')} ${lines.noun} · none can be shown here`;
                case 'stopped':
                    return `${(source?.count ?? 0).toLocaleString('en-US')} ${lines.noun} · the ones read so far cannot be shown`;
                case 'more':
                    return `${(source?.count ?? 0).toLocaleString('en-US')} ${lines.noun} · more follow`;
                default:
                    return lines.unobserved
            }
        }

        let subject = snapshot?.admission?.subjectAgentId || record?.agentId || 'this agent';

        switch (state) {
            case 'denied':
                return `Access denied: ${snapshot?.admission?.viewerIdentity || 'the viewer'} holds no read grant for ${subject}'s inbox`;
            case 'degraded':
                return `Mailbox unavailable: ${snapshot?.capability?.reason || 'source unavailable'}`;
            case 'empty':
                return `No active messages for ${subject}`;
            default:
                return 'Mailbox feed not wired'
        }
    }

    /**
     * @summary Structural check for `fleetOwnQuestions({expired: true})`: the questions read's own
     * shape plus an own `since` property (ISO string on `'ok'`, `null` on `'unavailable'`), so a
     * plane that ignores `expired` never has its open list rendered as expired asks.
     * @param {Object|null} answer Candidate payload.
     * @returns {Boolean}
     */
    isRecognizedExpiredAnswer(answer) {
        return this.isRecognizedQuestionsAnswer(answer)
            && Object.hasOwn(answer, 'since')
            && (answer.state === 'ok' ? typeof answer.since === 'string' : answer.since === null)
    }

    /**
     * @summary Structural check for the mirror adapter's own `{capability, admission, rows, page}`
     * envelope. A payload missing any of the four members did not come from the producer and fails
     * closed before any state inside it is read.
     * @param {Object|null} snapshot Candidate payload.
     * @returns {Boolean}
     */
    isRecognizedMirrorEnvelope(snapshot) {
        return Boolean(snapshot)
            && typeof snapshot.capability === 'object' && snapshot.capability !== null
            && typeof snapshot.admission  === 'object' && snapshot.admission  !== null
            && typeof snapshot.page       === 'object' && snapshot.page       !== null
            && Array.isArray(snapshot.rows)
    }

    /**
     * @summary Structural check for valid non-negative integer page bounds (`limit > 0`, `offset >= 0`,
     * `count >= 0`) so missing or non-numeric bounds cannot fabricate `NaN` window offsets.
     * @param {Object|null} page Candidate page bounds.
     * @returns {Boolean}
     */
    isRecognizedPage(page) {
        return Boolean(page)
            && Number.isSafeInteger(page.limit)
            && Number.isSafeInteger(page.offset)
            && Number.isSafeInteger(page.count)
            && page.limit  > 0
            && page.offset >= 0
            && page.count  >= 0
    }

    /**
     * @summary Structural check for `fleetOwnQuestions`: `{state, reason, count, rows, page}` where
     * `state` is `'ok'` or `'unavailable'` and `count` is `null` or a safe integer.
     * @param {Object|null} answer Candidate payload.
     * @returns {Boolean}
     */
    isRecognizedQuestionsAnswer(answer) {
        return Boolean(answer)
            && (answer.state === 'ok' || answer.state === 'unavailable')
            && Array.isArray(answer.rows)
            && typeof answer.page === 'object' && answer.page !== null
            && (answer.count === null || Number.isSafeInteger(answer.count))
    }

    /**
     * @summary Verify that the snapshot's admitted `subjectAgentId` matches the resident record's
     * canonical `@githubUsername` identity authority. Fails closed on missing or blank values.
     * @param {Object|null} snapshot The mailbox-mirror snapshot.
     * @param {Object|null} record   The drilled-in resident record carrying `githubUsername`.
     * @returns {Boolean}
     */
    isSnapshotForSubject(snapshot, record) {
        let username = record?.githubUsername,
            subject  = snapshot?.admission?.subjectAgentId;

        if (typeof username !== 'string' || !username.trim()) {
            return false
        }

        if (typeof subject !== 'string' || !subject.trim()) {
            return false
        }

        let trimmed   = username.trim(),
            canonical = trimmed.startsWith('@') ? trimmed : `@${trimmed}`;

        return subject.trim() === canonical
    }

    /**
     * @summary Project one window's raw row bags for the buffered grid: question lists show every
     * question unthreaded (`partOfThread: null, threadCollapsed: false`), while all-mail rows arrive
     * collapsed (`threadCollapsed: true`).
     * @param {Object[]|null} rows          Raw row objects from the active window.
     * @param {Boolean}       questionsView Whether a question list (`'open'` or `'expired'`) is in view.
     * @returns {Object[]}
     */
    projectWindowRows(rows, questionsView) {
        if (!Array.isArray(rows)) {
            return []
        }

        return rows.map(row => questionsView
            ? {...row, partOfThread: null, threadCollapsed: false}
            : {...row, threadCollapsed: true}
        )
    }

    /**
     * @summary Resolve the honest-state line key and whether the pane's automatic question-window
     * asks stopped short of the read's end (revealing the `read on` continuation control).
     * @param {Object}      [data={}]
     * @param {Number|null} data.pendingOffset Offset of an in-flight page request, or `null`.
     * @param {Boolean}     data.questionsView Whether a question list is in view.
     * @param {Boolean}     data.rows          Whether the classified pane state is `'rows'`.
     * @param {Boolean}     data.shown         Whether the store currently displays at least one row.
     * @param {Object|null} data.source        The active list source.
     * @param {String}      [data.state]       The classified pane state (used when `rows` is `false`).
     * @returns {{line: String|null, stopped: Boolean}}
     */
    resolveStateLine({pendingOffset, questionsView, rows, shown, source, state}={}) {
        let isRows  = Boolean(rows),
            stopped = Boolean(questionsView && isRows && !source?.rows?.length && source?.page?.hasMore && pendingOffset === null),
            line    = stopped
                ? (shown ? 'more' : 'stopped')
                : shown
                    ? null
                    : !isRows
                        ? (state ?? null)
                        : pendingOffset === null ? 'unshown' : 'unobserved';

        return {line, stopped}
    }

    /**
     * @summary Extract the plain row projection that {@link AgentOS.view.fleet.mailbox.DetailContainer}
     * renders from a store record.
     * @param {Object} record The store record.
     * @returns {Object}
     */
    rowOf(record) {
        let {from, messageId, priority, relatedTickets, sentAt, status, subject, taskState} = record;

        return {from, messageId, priority, relatedTickets, sentAt, status, subject, taskState}
    }
}

export default Neo.setupClass(MailboxSnapshot);
