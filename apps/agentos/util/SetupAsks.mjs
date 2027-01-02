import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

const
    GiB                     = 1073741824,
    dockerStoppedStepReason = "Docker isn't running. Start Docker Desktop, then try again.",
    dockerUnavailableRe     = /docker-volume-query-failed|(?:cannot|failed to) connect to the docker (?:daemon|api)|is the docker daemon running/i,
    dockerGates             = Object.freeze({
        'docker-missing': Object.freeze({
            action    : 'install',
            buttonText: 'Get Docker Desktop',
            help      : 'This app checks again automatically — setup continues as soon as Docker is running.',
            line      : 'Your local institution runs in Docker, and Docker is not installed on this machine yet. Install Docker Desktop to continue.',
            title     : 'Install Docker to continue'
        }),
        'docker-stopped': Object.freeze({
            action    : 'open',
            buttonText: 'Open Docker',
            help      : 'This app checks again automatically — setup continues as soon as Docker is running.',
            line      : "Docker Desktop is installed, but it isn't running. Open it to continue.",
            title     : "Docker isn't running"
        }),
        unreadable: Object.freeze({
            action    : 'open',
            buttonText: 'Open Docker',
            help      : 'This app checks again automatically — setup continues as soon as Docker answers.',
            line      : 'Docker is starting or could not be read yet. Wait a moment, or open Docker Desktop.',
            title     : 'Waiting for Docker'
        })
    });

/**
 * @summary The Create door's pure readings of one recipe evaluation: a preset's verdict, a run's
 * density, the recommendation sentence, and the three question blocks' states. Rows in, words out;
 * nothing here touches a view or a store's lifecycle, so the door and its tests read the same facts.
 * @class AgentOS.util.SetupAsks
 * @extends Neo.core.Base
 */
class SetupAsks extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SetupAsks'
         * @protected
         */
        className: 'AgentOS.util.SetupAsks'
    }

    /**
     * @summary The CLI's own command, for a served cockpit without a vessel: the operator runs it on
     * the host and pastes its `--json` into the card, which projects it through the same list.
     * @member {String} CLI_COMMAND
     * @static
     */
    static CLI_COMMAND = 'node ai/scripts/setup/firstRun.mjs --json'

    /**
     * @summary Words a byte count as GiB with one decimal; a missing count reads as such.
     * @param {*} bytes
     * @returns {String}
     */
    static gibText(bytes) {
        return Number.isFinite(bytes) ? `${(bytes / GiB).toFixed(1)} GiB` : 'not measured'
    }

    /**
     * @summary A row's question-side word for one preset, from the placement step's verdicts: which
     * list the preset sits in and the recipe's reason for it. An unverified row carries the host's
     * own cause and next step in place of a reason.
     * @param {Object|null} placement The placement step's `{recommended, possible, unverified, refused}`
     * @param {String} presetId
     * @returns {{verdict: String, reason: String, margins: Object|null}} `margins` is the row's `{host, guest}`
     */
    static presetVerdict(placement, presetId) {
        for (const verdict of ['recommended', 'possible', 'unverified', 'refused']) {
            const row = placement?.[verdict]?.find(entry => entry.id === presetId);

            if (row) {
                return {
                    verdict,
                    reason : verdict === 'unverified' ? `${row.cause}; next: ${row.nextStep}` : row.reason ?? '',
                    margins: row.margins ?? null
                }
            }
        }

        return {verdict: 'unknown', reason: 'the placement step has not answered', margins: null}
    }

    /**
     * @summary The density of one completed run — the counting definition, not a measurement: a
     * decision is one answered question (a consent with an answer) or one consent to an effect (an
     * accepted receipt); a manual action is a step whose action was an operator instruction (an
     * effect the vessel could not run itself). Placement is defaulted, never decided, unless the
     * advanced fold was opened.
     * @param {Object|null} evaluation
     * @param {Number} [manualActions=0] The instructions the door handed the operator this session
     * @returns {{decisions: Number, manualActions: Number}}
     */
    static countDensity(evaluation, manualActions = 0) {
        const steps = evaluation?.steps ?? [];

        return {
            decisions: steps.filter(step =>
                (step.kind === 'question' && step.status === 'ok' && step.answer !== null && step.answer !== undefined) ||
                (step.kind === 'effect' && step.receipt === 'accepted')
            ).length,
            manualActions
        }
    }

    /**
     * @summary The Where block's line from the placement's verdicts and the preset table: the
     * recommended preset in the recipe's words, or that nothing is and each choice says why. The card
     * adds the label; the verdict and its reason are the recipe's own, so the card recommends nothing
     * the recipe does not.
     * @param {Object|null} placement The placement step's `{recommended, possible, unverified, refused}`
     * @param {Object[]|null} presets The preset table
     * @returns {String}
     */
    static recommendationText(placement, presets) {
        if (!placement) return 'Measuring this machine…';

        const
            label       = id => presets?.find(row => row.id === id)?.label ?? id,
            recommended = placement.recommended?.[0],
            possible    = placement.possible?.[0],
            unverified  = placement.unverified?.[0];

        if (recommended) return `This machine, ${label(recommended.id)} — ${recommended.reason}`;

        if (possible) return `Nothing fits this machine outright; ${label(possible.id)} is possible — ${possible.reason}. Choose under Other choices.`;

        if (unverified) return `This machine, ${label(unverified.id)}, not verified yet: ${unverified.cause}. Next: ${unverified.nextStep}.`;

        return 'Nothing fits this machine yet — each choice says why under Other choices.'
    }

    /**
     * @summary The budgets line: both budgets as numbers with the pressure verdict.
     * @param {Object|null} probe
     * @returns {String}
     */
    static budgetText(probe) {
        if (!probe?.host) return 'not probed yet';

        const
            {guest, host} = probe,
            hostText      = `host ${SetupAsks.gibText(host.totalBytes)} total · ${SetupAsks.gibText(host.availableBytes)} available · pressure ${host.pressure ?? 'unknown'}`,
            guestText     = guest ? ` · VM ${SetupAsks.gibText(guest.capBytes)} cap · ${SetupAsks.gibText(guest.availableBytes)} available` : ' · no VM observed';

        return `${hostText}${guestText}`
    }

    /**
     * @summary The lede names a fresh or resumed run and its binding; a cold run keeps the door's words.
     * @param {Object|null} evaluation
     * @param {Object|null} freshRun
     * @param {String} coldLede
     * @returns {String}
     */
    static ledeText(evaluation, freshRun, coldLede) {
        if (evaluation?.runId && freshRun?.runId === evaluation.runId) {
            return `Fresh run ${evaluation.runId}${freshRun.retiredRunId ? ` — the run ${freshRun.retiredRunId} stays on disk as history` : ''}. Nothing was deleted; a step whose result the host shows reads ok, the others ask again.`
        }

        if (evaluation?.binding && evaluation.binding !== 'bound' && evaluation.binding !== 'no-record') {
            return `Resumed from the run record (${evaluation.runId ?? 'unknown run'}): ${evaluation.bindingReason ?? evaluation.binding}. Prior consents and receipts are history now; every step reads fresh.`
        }

        if (evaluation?.runId && evaluation.steps?.some(step => step.kind === 'effect' && step.receipt)) {
            return `Resumed from the run record (${evaluation.runId}, bound to ${evaluation.target?.planeId ?? 'this plane'} at ${evaluation.target?.dataRoot ?? 'its data root'}). An interrupted effect is never run again; a fresh observation that matches the plane settles it.`
        }

        return coldLede
    }

    /**
     * @summary Derives the Where block's projection from the store: recommendation vs chosen preset,
     * provider key requirement and verification state, and desktop-wake consent/toggle state.
     * @param {Neo.data.Store|null} store
     * @param {Object[]} [presets=[]]
     * @param {String|null} [reopened=null]
     * @returns {Object}
     */
    static describeWhere(store, presets = [], reopened = null) {
        let step           = id => store?.get(id) ?? null,
            preset         = step('preset'),
            key            = step('provider-key'),
            wake           = step('desktop-wake'),
            placement      = step('placement')?.placement ?? null,
            label          = id => presets?.find(row => row.id === id)?.label ?? id,
            chosen         = preset?.answer ?? null,
            recommended    = placement?.recommended?.[0] ?? null,
            unverified     = placement?.unverified?.[0] ?? null,
            keyNeeded      = Boolean(key) && key.status !== 'ok' && !key.waitsFor,
            keyStatus      = key?.verification?.status ?? null,
            keyInvalid     = key?.status === 'ok' && keyStatus === 'invalid',
            keyChangeable  = reopened === 'where' && key?.status === 'ok' && Boolean(key.answer),
            wakeSupported  = Boolean(wake) && wake.capability?.supported !== false,
            wakeNeeded     = Boolean(chosen) && !keyNeeded && !keyInvalid && Boolean(wake) && wake.status !== 'ok' && !wake.waitsFor,
            wakeFlipAnswer = reopened === 'where' && !wakeNeeded && wakeSupported && wake?.status === 'ok'
                ? (wake.answer === 'declined' ? 'enabled' : wake.answer === 'enabled' ? 'declined' : null)
                : null,
            keySuffix      = keyNeeded
                ? ' · needs a provider key'
                : keyInvalid
                    ? ' · provider key rejected — replace it'
                    : key?.status === 'ok' && key.answer
                        ? keyStatus === 'verified'
                            ? ' · provider key checked'
                            : keyStatus === 'unverified'
                                ? ' · provider key saved (not checked yet)'
                                : ' · provider key saved'
                        : '',
            wakeSuffix     = wakeNeeded ? ' · needs a desktop wake choice' : wake?.answer === 'enabled' ? ' · desktop wakes enabled' : wake?.answer === 'declined' ? ' · without desktop wakes' : '';

        return {
            chosen,
            keyButtonHidden  : !(keyNeeded || keyInvalid || keyChangeable),
            keyLineHidden    : !(keyNeeded || keyInvalid),
            keyNeeded,
            keyText          : keyNeeded
                ? `This preset needs a provider key — ${key.reason ?? 'unanswered'}`
                : keyInvalid
                    ? 'The saved provider key was rejected — enter a valid key.'
                    : '',
            line             : chosen ? `This machine, ${label(chosen)}${keySuffix}${wakeSuffix}` : SetupAsks.recommendationText(placement, presets),
            placement,
            recommended,
            readAgainHidden  : !(unverified && !recommended && !placement?.possible?.[0] && !chosen),
            useHidden        : !recommended || chosen === recommended.id,
            useText          : recommended ? `Use ${label(recommended.id)}` : 'Use this',
            wakeDeclineHidden: !(wakeNeeded || wakeFlipAnswer === 'declined'),
            wakeEnableHidden : !(wakeNeeded || wakeFlipAnswer === 'enabled'),
            wakeNeeded,
            wakeText         : wakeNeeded ? `Desktop wakes — ${wake.reason ?? 'unanswered'}` : ''
        }
    }

    /**
     * @summary Derives the Token block's display line from the `plane-credential` step, showing the
     * verified GitHub login or check state without exposing file paths or timestamps in the card.
     * @param {Object|null} credential
     * @returns {String}
     */
    static tokenLine(credential) {
        if (credential?.status !== 'ok') {
            return 'One token. It lets your agents read and write your repositories, and it signs you in here.'
        }

        let verification = credential.verification;

        if (verification?.status === 'verified' && verification.login) {
            return `Signed in as @${verification.login}`
        }

        if (verification?.status === 'unverified') {
            return 'Token saved — couldn\'t reach GitHub to check it yet'
        }

        if (verification?.status === 'invalid') {
            return 'GitHub didn\'t accept the saved token — enter a valid one'
        }

        return 'Token saved'
    }

    /**
     * @summary Tests whether a step failure or refusal reason reflects Docker not running
     * (including the Brain's primary-store volume probe failure `docker-volume-query-failed`).
     * @param {*} reason
     * @returns {Boolean}
     */
    static isDockerUnavailableReason(reason) {
        return dockerUnavailableRe.test(String(reason ?? ''))
    }

    /**
     * @summary Translates a failure or refusal that means Docker isn't running into plain words, and leaves every
     * other reason verbatim.
     * @param {String} [reason='']
     * @returns {String}
     */
    static formatReason(reason='') {
        return SetupAsks.isDockerUnavailableReason(reason) ? dockerStoppedStepReason : reason
    }

    /**
     * @summary Returns the operator-facing reason for one recipe step: only a failed `compose-up` is translated.
     * @param {Object|null} step
     * @returns {String}
     */
    static formatStepReason(step) {
        const reason = step?.reason ?? '';

        return step?.id === 'compose-up' && step.status === 'failed' ? SetupAsks.formatReason(reason) : reason
    }

    /**
     * @summary Derives the machine-first Docker gate copy and action from the Brain's `vmInfo`
     * uncertainty class. Stands whenever `done?.status !== 'ok'` and lifts only when Docker
     * answers positively (`docker === null`).
     * @param {String|null} docker Brain `describeUncertainty('vmInfo', ...).class`, or `null` when Docker answered
     * @param {Object|null} [done=null] The recipe's `done` step record
     * @returns {{action: ('install'|'open'), buttonText: String, help: String, line: String, title: String}|null}
     */
    static describeDockerGate(docker, done = null) {
        if (!docker || done?.status === 'ok') return null;

        return dockerGates[docker] ?? dockerGates.unreadable
    }

    /**
     * @summary Builds the leaf-complete `setupProgress` and `setupRun` state-provider payload.
     * @param {Neo.data.Store} store
     * @param {Object|null} evaluation
     * @param {Number} manualActions
     * @returns {{setupProgress: Object, setupRun: Object}}
     */
    static describePublishedRun(store, evaluation, manualActions) {
        const density = SetupAsks.countDensity(evaluation, manualActions);

        return {
            setupProgress: store.describeProgress(),
            setupRun     : {
                dataRoot     : evaluation?.target?.dataRoot ?? null,
                decisions    : evaluation ? density.decisions : null,
                manualActions: evaluation ? density.manualActions : null,
                planeId      : evaluation?.target?.planeId ?? null,
                preset       : store.get('preset')?.answer ?? null,
                recipeVersion: evaluation?.recipeVersion ?? null,
                runId        : evaluation?.runId ?? null
            }
        }
    }

    /**
     * @summary The three blocks' states, from the rows alone: **token** is the plane credential, **where** the preset
     * with its provider key and desktop-wake consent when required, **start** opens once both are answered
     * ({@link AgentOS.util.SetupRun} says what it then shows). A credential whose main-process
     * verification settled `invalid` keeps its own block open (`token` or `where`) and holds `start`
     * until replaced, while `unverified` (offline) stays answered. The blocks read in order — the
     * first one not answered is open, the ones before it answered, the ones after it next — and
     * `reopened` names an answered block the operator opened again with Change: it becomes the one
     * open block, and the blocks after it read next until it settles, so one progression is active at a time.
     * @param {Neo.data.Store|null} store The door's projection store
     * @param {String|null} [reopened=null] `token` | `where`
     * @returns {{token: String, where: String, start: String}} Each state is `open` · `answered` · `next`
     */
    static describeAsks(store, reopened = null) {
        const
            step       = id => store?.get(id) ?? null,
            credential = step('plane-credential'),
            preset     = step('preset'),
            key        = step('provider-key'),
            wake       = step('desktop-wake'),
            tokenDone  = credential?.status === 'ok' && credential.verification?.status !== 'invalid',
            keyDone    = !key || (key.status === 'ok' && key.verification?.status !== 'invalid') || Boolean(key.waitsFor),
            wakeDone   = !wake || wake.status === 'ok' || Boolean(wake.waitsFor),
            answered   = {token: tokenDone, where: preset?.status === 'ok' && keyDone && wakeDone},
            order      = ['token', 'where', 'start'],
            normal     = order.indexOf(order.find(id => id === 'start' || !answered[id])),
            reopenedAt = order.indexOf(reopened),
            firstOpen  = reopenedAt > -1 && reopenedAt < normal ? reopenedAt : normal,
            states     = {};

        order.forEach((id, index) => {
            states[id] = index < firstOpen ? 'answered' : index === firstOpen ? 'open' : 'next'
        });

        return states
    }
}

export default Neo.setupClass(SetupAsks);
