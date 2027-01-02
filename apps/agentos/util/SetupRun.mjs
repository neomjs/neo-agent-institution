import Base      from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import SetupAsks from './SetupAsks.mjs';

/**
 * @summary What one press of the setup card's **Start** covers, where the run stands, and the words for it.
 *
 * The list is the recipe's evaluation itself: its steps after the questions, in its order. The press is the consent to
 * every listed step that is left, with the answers it was shown with (`fingerprint`, which main writes and compares).
 * A step starts by itself only while its row offers `run`. Everything else waits for a person.
 * @class AgentOS.util.SetupRun
 * @extends Neo.core.Base
 */
class SetupRun extends Base {
    /**
     * Why main did not connect this app to the finished institution, in a person's words, by main's reason.
     * @member {Object} connectReasons
     * @static
     */
    static connectReasons = Object.freeze({
        'another-account'       : 'The token you gave the setup belongs to another account than the one this app runs as.',
        'another-institution'   : 'This app already belongs to another one.',
        'encryption-unavailable': 'This Mac can\'t keep the token encrypted, so nothing was stored.',
        rejected                : 'It did not accept the token you gave the setup.',
        'token-missing'         : 'The file with your token is gone.',
        unreachable             : 'It did not answer.'
    })
    /**
     * The button for what only a person decides, and the sentence a costly one says before its second press.
     * @member {Object} decisions
     * @static
     */
    static decisions = Object.freeze({
        're-check'         : Object.freeze({button: 'Check again'}),
        'start a fresh run': Object.freeze({button: 'Start over', confirm: 'Starting over asks the questions again. Nothing is deleted. Press Start over once more to do it.'}),
        'write again'      : Object.freeze({button: 'Save it again', confirm: 'The first memory can end up there twice. Press Save it again once more to do it.'})
    })
    /**
     * The steps in a person's words, by the recipe's id. A step without words here says the recipe's own summary.
     * @member {Object} stepWords
     * @static
     */
    static stepWords = Object.freeze({
        'compose-up'         : 'Build your institution and start it in Docker',
        'register-forge'     : 'Connect it to GitHub, where your repositories are',
        'served-plane'       : 'Check that it answers',
        'start-wake-receiver': 'Install the background service that wakes your agents',
        validation           : 'Ask the model one test question',
        verify               : 'Save a first memory and read it back',
        'write-env'          : 'Write the settings file',
        'write-secrets'      : 'Write your answers to files only you can read'
    })

    static config = {
        /**
         * @member {String} className='AgentOS.util.SetupRun'
         * @protected
         */
        className: 'AgentOS.util.SetupRun'
    }

    /**
     * @summary The consent one press gives: the listed steps that are left, and the fingerprint they were shown with.
     * @param {Object} evaluation
     * @returns {{fingerprint: String|undefined, stepIds: String[]}}
     */
    static begin(evaluation) {
        return {
            fingerprint: evaluation.fingerprint,
            stepIds    : SetupRun.getSteps(evaluation.steps).filter(({status}) => status !== 'ok').map(({id}) => id)
        }
    }

    /**
     * @summary The button and the help for what only a person decides.
     * @param {Object} row
     * @param {Object} facts `{confirming, unsettled}` from {@link #describe}
     * @returns {{action: String, button: String, help: String}}
     * @protected
     */
    static decide(row, {confirming, unsettled}) {
        let action               = row.exits?.includes('new-attempt') ? 'write again' : unsettled.includes(row.id) ? 'start a fresh run' : 're-check',
            {button, confirm=''} = SetupRun.decisions[action];

        return {action, button, help: confirming.action === action && confirming.id === row.id ? confirm : ''}
    }

    /**
     * @summary What the Start block and the chrome's setup line show: where the run stands, and the one action that fits.
     * @param {Object}      data
     * @param {Object}      data.confirming `{action, id}` of a costly action that was pressed once
     * @param {Boolean}     data.connected  False while this app holds no record of an institution
     * @param {Object|null} data.connection `{active, reason, relaunching}` of the press that connects this app
     * @param {Object}      data.evaluation
     * @param {Number}      [data.now]      Milliseconds, as `run.since` is
     * @param {Object|null} data.run        `{active, end, fingerprint, reason, rowId, since, stepIds, stopping, waiting}`
     * @param {String[]}    data.unsettled  The steps a re-check in this card left unsettled
     * @returns {{action: String, button: String, chrome: String, done: Number, finished: Boolean, help: String, line: String, mark: String|null, row: Object, title: String, total: Number}}
     */
    static describe({confirming, connected, connection, evaluation, now=Date.now(), run, unsettled}) {
        let steps       = SetupRun.getSteps(evaluation.steps),
            total       = steps.length,
            done        = steps.filter(({status}) => status === 'ok').length,
            // a fresh evaluation can drop the very step that runs, when an answer changed elsewhere
            active      = run?.active && steps.find(({id}) => id === run.rowId),
            {kind, row} = active ? {kind: 'running', row: active} : SetupRun.next({evaluation, run: SetupRun.begin(evaluation)}),
            number      = `Step ${steps.indexOf(row) + 1} of ${total}`,
            state       = {
                action: 'run',
                button: done ? 'Continue' : 'Start',
                help  : 'Keep Docker open meanwhile. You can stop after any step and go on later.',
                line  : done ? `${total - done} of ${total} steps are left. Next: ${SetupRun.getWords(row)}.` : `It is what your agents share: their memory, their mail and their tasks. One press sets it up on this machine, in these ${total} steps.`,
                mark  : null,
                title : done ? 'Continue the setup' : 'Start your institution',
                ...SetupRun.describeStand({confirming, connected, connection, kind, left: total - done, now, number, row, run, total, unsettled})
            };

        return {
            ...state,
            chrome: kind === 'running' ? `Setup · ${number}` : state.mark ? `Setup · ${state.title}` : done ? `Setup · ${done} of ${total} steps done` : '',
            done,
            finished: kind === 'finished',
            row,
            total
        }
    }

    /**
     * @summary The end of the setup. It leads to the first agent, and where this app isn't connected yet, the same press
     * connects it first. That press uses the token the setup keeps, so the sentence beside it says so.
     * @param {Object} facts `{connected, connection}` from {@link #describe}
     * @returns {{action: String, button: String, help: String, line: String, title: String}}
     * @protected
     */
    static describeEnd({connected, connection}) {
        let title = 'Your institution is running';

        if (connected) {
            return {action: 'add agent', button: 'Add your first agent', help: '', line: 'Now bring your first agent, such as your own Claude Code or Codex.', title}
        }

        if (connection?.reason) {
            return {
                action: 'connect by hand',
                button: 'Connect',
                help  : 'There you enter its address and your token yourself.',
                line  : `This app is not connected to it yet. ${SetupRun.connectReasons[connection.reason] ?? SetupRun.getCause(connection.reason)}`,
                title
            }
        }

        return {
            action: 'connect',
            button: 'Connect and add your first agent',
            help  : '',
            line  : connection?.relaunching ? 'Connected. The app starts again and opens the page for your first agent.' :
                connection?.active ? 'Connecting this app to it…' :
                'One press connects this app to the institution you just started. It uses the GitHub token you gave the setup and keeps it encrypted on this Mac. Then you add your first agent, such as your own Claude Code or Codex.',
            title
        }
    }

    /**
     * @summary The words wherever a run does more than wait for its next press.
     * @param {Object} facts `{confirming, connected, connection, kind, left, now, number, row, run, total, unsettled}` from {@link #describe}
     * @returns {Object}
     * @protected
     */
    static describeStand(facts) {
        let {kind, left, now, number, row, run, total} = facts,
            minutes                                    = Math.floor((now - run?.since) / 60000),
            refused                                    = run?.end === 'refused';

        if (kind === 'running') {
            return {
                // what has passed is measured, whether the step is alive isn't
                help : [
                    minutes > 0 && `${minutes} min so far.`,
                    run.stopping ? 'The steps after this one wait for you.' :
                    run.waiting ? 'There is no answer yet. It looks again by itself.' :
                    row.id === 'compose-up' && 'The first time, Docker downloads and builds everything, so this takes a while. Keep this app open, you can do something else meanwhile.'
                ].filter(Boolean).join(' '),
                line : `${number}: ${SetupRun.getWords(row)}`,
                mark : 'running',
                title: 'Your institution is starting'
            }
        }

        if (kind === 'finished') {
            return SetupRun.describeEnd(facts)
        }

        if (run?.end === 'changed') {
            return {line: `Something changed while it ran, so nothing more was started. ${left} of ${total} steps are left.`}
        }

        // it failed in this press, by its own receipt, or a reading says no
        if (refused || run?.end === 'failed' || row.status === 'failed' && (kind === 'read' || row.receipt)) {
            return {
                ...(kind === 'ask' ? SetupRun.decide(row, facts) : {button: 'Try again', help: 'Trying again starts with this step.'}),
                line : SetupRun.getCause(refused ? SetupAsks.formatReason(run.reason) : SetupAsks.formatStepReason(row)),
                mark : 'failed',
                title: `${number} did not work`
            }
        }

        if (kind === 'ask') {
            return {
                ...SetupRun.decide(row, facts),
                line : row.id === 'verify' ? 'The first memory was sent, but it has not turned up yet.' : 'It was interrupted, and nothing shows whether it finished.',
                mark : 'asks',
                title: `${number} needs you`
            }
        }

        return kind === 'read'
            ? {button: 'Check again', help: '', line: `${SetupRun.getWords(row)}: there is no answer yet. It may still be starting.`, mark: 'asks', title: `${number} needs you`}
            : {}
    }

    /**
     * @summary The sentence of a failure that says why: the last line, when a command wrote many. All of it stands under
     * Details.
     * @param {String} reason
     * @returns {String}
     */
    static getCause(reason) {
        let line = reason.split('\n').map(text => text.trim()).filter(text => text && !text.startsWith('Command failed:')).at(-1);

        return line ? line[0].toUpperCase() + line.slice(1) : 'The command failed and did not say why.'
    }

    /**
     * @summary The steps one press can cover, done ones included: the recipe's rows from its first effect on, without
     * questions, skipped steps and the closing row.
     * @param {Object[]} [rows=[]] The evaluation's rows
     * @returns {Object[]}
     */
    static getSteps(rows=[]) {
        let first = rows.findIndex(({kind}) => kind === 'effect');

        return first < 0 ? [] : rows.slice(first).filter(({id, kind, skipped}) => id !== 'done' && kind !== 'question' && !skipped)
    }

    /**
     * @summary A step in a person's words.
     * @param {Object} row
     * @returns {String}
     */
    static getWords({id, summary}) {
        return SetupRun.stepWords[id] ?? summary ?? id
    }

    /**
     * @summary Where a run stands. The recipe's rows decide: a step names what it waits for, and its exits say who may press.
     *
     * - `run`: the step may start
     * - `read`: an answer is missing that only another reading brings
     * - `ask`: a person decides
     * - `failed`: it ran in this press and isn't done
     * - `changed`: an answer, the target or the list isn't what the press was given for
     * - `finished`: the recipe's closing row is ok
     * @param {Object}   data
     * @param {Object}   data.evaluation
     * @param {String[]} [data.ran=[]] The steps this press has started
     * @param {Object}   data.run      From {@link #begin}
     * @returns {{kind: String, row: Object}}
     */
    static next({evaluation, ran=[], run}) {
        let {fingerprint, steps} = evaluation,
            find                 = id => steps.find(row => row.id === id),
            row                  = steps.find(({kind, status}) => kind === 'effect' && status !== 'ok'),
            kind                 = 'run';

        if (!row) {
            row  = SetupRun.getSteps(steps).find(({status}) => status !== 'ok') ?? find('done');
            kind = row.status === 'ok' ? 'finished' : 'read'
        } else if (fingerprint !== run.fingerprint || !run.stepIds.includes(row.id)) {
            kind = 'changed'
        } else if (row.waitsFor) {
            row  = find(row.waitsFor);
            kind = row.kind === 'observation' ? 'read' : 'ask'
        } else if (row.status === 'reconcile-required' || row.exits && !row.exits.includes('run')) {
            kind = 'ask'
        } else if (row.status === 'unknown') {
            kind = 'read'
        } else if (ran.includes(row.id)) {
            kind = 'failed'
        }

        return {kind, row}
    }
}

export default Neo.setupClass(SetupRun);
