import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary Where a Claude Desktop seat's current session opened and where its next session will open,
 * against the folder it should open in, worded once for the card and for Detail. The fact is the
 * roster row's `sessionFolder`:
 * `{state: 'pending'|'ok'|'wrong'|'unknown', expected, observed?, reason?, next?: {state: 'ok'|'unset'|'wrong'|'unknown', observed?, reason?}}`,
 * with `observed` only for `wrong` and `reason` only for `unknown`.
 *
 * Desktop cannot be launched into a folder, so a session can open elsewhere while the launch reads
 * green, and a hand-moved session can read `ok` while `ccd-session-store.state.selectedFolder` is
 * still `null` (`next.state === 'unset'`) or another folder (`next.state === 'wrong'`). Priority
 * order across surfaces: current session `wrong`; `next` `unset` or `wrong` (with the one step that
 * heals it — picking the seat's folder in Claude's new-session box); current `pending`; current
 * `unknown`; and `next` `unknown` (Detail only, because it offers no actionable step). `ok`, an
 * older Brain omitting `next`, and a row that reports no fact say nothing.
 *
 * The card names no path, not even in its title. Paths are Detail's, and Detail says each one once:
 * its Seat row carries only the state word, and the Repository pane carries the full words under its
 * clone path. The launch's `expected` folder is the verdict's authority, because the repository can
 * change or be cleared while that launch runs.
 * @class AgentOS.util.SeatSessionFolder
 * @extends Neo.core.Base
 */
class SeatSessionFolder extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatSessionFolder'
         * @protected
         */
        className: 'AgentOS.util.SeatSessionFolder'
    }

    /**
     * @summary Resolve the winning session-folder defect in priority order:
     * current `wrong`, `next` `unset`/`wrong`, current `pending`, current `unknown`, then
     * Detail-only `next` `unknown`.
     * @param {Object|null} sessionFolder
     * @returns {{kind: String, tone: String, detailOnly?: Boolean}|null}
     * @protected
     */
    static resolve(sessionFolder) {
        if (!sessionFolder || typeof sessionFolder !== 'object') return null;

        const
            {next, state} = sessionFolder,
            nextState     = next?.state;

        if (state === 'wrong') return {kind: 'current-wrong', tone: 'wrong'};
        if (nextState === 'unset') return {kind: 'next-unset', tone: 'wrong'};
        if (nextState === 'wrong') return {kind: 'next-wrong', tone: 'wrong'};
        if (state === 'pending') return {kind: 'current-pending', tone: 'pending'};
        if (state === 'unknown') return {kind: 'current-unknown', tone: 'unknown'};
        if (nextState === 'unknown') return {kind: 'next-unknown', tone: 'unknown', detailOnly: true};

        return null
    }

    /**
     * @summary The presentation tone (`'wrong' | 'pending' | 'unknown' | null`) for the winning
     * state, so card and Detail highlight both current `wrong` and `next` `unset`/`wrong` with the
     * attention token even when the current session is `ok`.
     * @param {Object|null} sessionFolder
     * @returns {'wrong'|'pending'|'unknown'|null}
     */
    static tone(sessionFolder) {
        return SeatSessionFolder.resolve(sessionFolder)?.tone ?? null
    }

    /**
     * @summary The card's line, short enough for the narrowest card, and its title. Omits
     * `next` `unknown` (Detail only).
     * @param {Object|null} sessionFolder
     * @returns {{text: String, title: String, tone: String}|null} `null` when there is nothing to say.
     */
    static cardLine(sessionFolder) {
        const match = SeatSessionFolder.resolve(sessionFolder);

        if (!match || match.detailOnly) return null;

        const
            reason = sessionFolder.reason,
            lines  = {
                'current-pending': {
                    text : 'session not opened yet · open the folder',
                    title: 'No session has opened since the launch. Open the seat\'s folder in Claude\'s Code tab: Detail shows it.'
                },
                'current-unknown': {
                    text : `session folder unknown: ${reason}`,
                    title: `Where the session opened is unknown: ${reason}.`
                },
                'current-wrong': {
                    text : 'session opened in the wrong folder · reopen',
                    title: 'The session opened outside the seat\'s folder, so it loads none of its servers, memory or hooks. Detail shows where; reopen it in the seat\'s folder in Claude\'s Code tab.'
                },
                'next-unset': {
                    text : 'next session has no folder · pick folder',
                    title: 'Claude Desktop has no folder selected for the next session, so a new session will open in scratch. Pick the seat\'s folder in Claude\'s new-session box: Detail shows it.'
                },
                'next-wrong': {
                    text : 'next session: wrong folder · pick folder',
                    title: 'Claude Desktop\'s next session will open outside the seat\'s folder. Detail shows where; pick the seat\'s folder in Claude\'s new-session box.'
                }
            };

        return {...lines[match.kind], tone: match.tone}
    }

    /**
     * @summary The Detail Seat row's state word. The row stays compact; the Repository pane says the rest.
     * @param {Object|null} sessionFolder
     * @returns {String|null} `null` when there is nothing to say.
     */
    static stateWord(sessionFolder) {
        const match = SeatSessionFolder.resolve(sessionFolder);

        if (!match) return null;

        return {
            'current-pending': 'not opened yet',
            'current-unknown': 'folder unknown',
            'current-wrong'  : 'wrong folder',
            'next-unknown'   : 'next folder unknown',
            'next-unset'     : 'next folder unset',
            'next-wrong'     : 'next folder wrong'
        }[match.kind] ?? null
    }

    /**
     * @summary The Repository pane's words under its clone path: what happened, every folder whole, and
     * the next step (except `next` `unknown`, which reports only the reason because it offers no step).
     * The pane's path stands for the launch's folder only while the two are the same. Otherwise the
     * words name the launch's folder, and offer a Restart into the repository the pane shows, since a
     * Restart provisions from the current repository.
     * @param {Object|null} sessionFolder
     * @param {String|null} repoPath The clone path the pane shows, or `null` when none is declared.
     * @returns {String|null} `null` when there is nothing to say.
     */
    static paneText(sessionFolder, repoPath) {
        const match = SeatSessionFolder.resolve(sessionFolder);

        if (!match) return null;

        const
            {expected, next, observed, reason} = sessionFolder,
            here                               = repoPath === expected,
            folder                             = here ? 'this folder' : 'that folder';

        if (match.kind === 'next-unknown') {
            const what = `Where Claude Desktop's next session will open is unknown: ${next.reason}.`;

            return here ? what : `${what} This launch expected ${expected}.`
        }

        const
            what = {
                'current-pending': 'No session has opened since the launch.',
                'current-unknown': `Where the session opened is unknown: ${reason}.`,
                'current-wrong'  : `The session opened in ${observed}, so it loads none of the seat's servers, memory or hooks.`,
                'next-unset'     : 'Claude Desktop has no folder selected for the next session, so a new session will open in scratch.',
                'next-wrong'     : `Claude Desktop's next session will open in ${next?.observed}, outside the seat's folder.`
            }[match.kind],
            step = {
                'current-pending': `Open ${folder} in Claude's Code tab`,
                'current-unknown': `Check that Claude's Code tab has ${folder} open`,
                'current-wrong'  : `Reopen ${folder} in Claude's Code tab`,
                'next-unset'     : `Pick ${folder} in Claude's new-session box`,
                'next-wrong'     : `Pick ${folder} in Claude's new-session box`
            }[match.kind];

        const
            isNext        = match.kind === 'next-unset' || match.kind === 'next-wrong',
            restartClause = repoPath
                ? isNext
                    ? ', or Restart it on the card to launch in this repository, and pick this folder there'
                    : ', or Restart it on the card to launch in this repository'
                : '';

        return here
            ? `${what} ${step}.`
            : `${what} This launch expected ${expected}. ${step}${restartClause}.`
    }
}

export default Neo.setupClass(SeatSessionFolder);
