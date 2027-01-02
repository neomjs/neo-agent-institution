import {setup} from '../../../../../setup.mjs';

setup({
    neoConfig: {allowVdomUpdatesInTests: true, useDomApiRenderer: true, unitTestMode: true},
    appConfig: {name: 'SetupCreateContainerTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect}  from '@playwright/test';
import {readFileSync, rmSync, writeFileSync} from 'node:fs';
import path            from 'node:path';
import {pathToFileURL} from 'node:url';
import Neo             from '../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core       from '../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                      '../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import BaseContainer   from '../../../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import StateProvider   from '../../../../../../../node_modules/neo.mjs/src/state/Provider.mjs';
import CreateContainer from '../../../../../../../apps/agentos/view/setup/CreateContainer.mjs';
import SetupAsks       from '../../../../../../../apps/agentos/util/SetupAsks.mjs';
import SetupSteps      from '../../../../../../../apps/agentos/store/SetupSteps.mjs';
import {EXIT_VERBS, FRESH_RUN, actionsFor} from '../../../../../../../apps/agentos/view/setup/StepList.mjs';
import {BRAIN_ROOT, MACHINES, TRUSTED, pinnedSetupHost} from '../../../../../fixture/pinnedSetupHost.mjs';

/**
 * A run on the pinned host that cannot settle: `write-secrets` ran and was acknowledged, then its receipt
 * is set back to `pending` on disk, as an interrupted acknowledgement leaves it, and the host no longer
 * shows the secret files — so no fresh observation matches, and the Brain's own re-check keeps the row
 * `reconcile-required`. Returns the stuck evaluation, the broker's halt for the effect behind it, and the
 * record as the settle pass left it on disk.
 * @returns {Promise<{run: Object, evaluation: Object, halt: Object, recordPath: String, record: String}>}
 */
async function stuckHost() {
    const
        run   = await pinnedSetupHost(),
        first = await run.broker.evaluate(TRUSTED, {});

    await run.broker.answer(TRUSTED, {stepId: 'preset', answer: 'local-small'});
    await run.broker.credential(TRUSTED, {stepId: 'plane-credential'});
    await run.broker.answer(TRUSTED, {stepId: 'desktop-wake', answer: 'enabled'});
    await run.broker.effect(TRUSTED, {effectId: 'write-secrets'});

    const
        recordPath = first.evaluation.recordPath,
        record     = JSON.parse(readFileSync(recordPath, 'utf8'));

    record.receipts = record.receipts.map(receipt => receipt.effectId === 'write-secrets' ? {...receipt, outcome: 'pending'} : receipt);
    writeFileSync(recordPath, JSON.stringify(record));
    rmSync(path.join(run.stateRoot, 'secrets'), {recursive: true, force: true});

    const
        {evaluation} = await run.broker.evaluate(TRUSTED, {}),
        halt         = await run.broker.effect(TRUSTED, {effectId: 'write-env'});

    return {run, evaluation, halt, recordPath, record: readFileSync(recordPath, 'utf8')}
}

/**
 * The pinned recipe's own evaluation in each state of the witness row, on a scripted host: reached
 * through the broker, never written here.
 * @returns {Promise<Object>} `{waiting, ready, lost, searched, accepted, refused}`
 */
async function witnessStates() {
    const
        states   = {},
        consents = async ({broker}) => {
            await broker.evaluate(TRUSTED, {});
            await broker.answer(TRUSTED, {stepId: 'preset', answer: 'local-small'});
            await broker.credential(TRUSTED, {stepId: 'plane-credential'});
            await broker.answer(TRUSTED, {stepId: 'desktop-wake', answer: 'enabled'});

            return (await broker.evaluate(TRUSTED, {})).evaluation
        },
        effects  = async ({broker}, request = {}) => {
            let reply;

            for (const effectId of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver', 'verify']) {
                reply = await broker.effect(TRUSTED, effectId === 'verify' ? {effectId, ...request} : {effectId})
            }

            return reply.evaluation
        },
        lostRun    = await pinnedSetupHost(),
        refusedRun = await pinnedSetupHost();

    states.waiting = await consents(lostRun);

    // the acknowledgement never arrives and no row lands; the second request searches and finds none
    lostRun.world.dropWrite = true;
    states.lost     = await effects(lostRun);
    states.searched = (await lostRun.broker.effect(TRUSTED, {effectId: 'verify'})).evaluation;

    lostRun.world.dropWrite   = false;
    lostRun.world.recallLands = true;
    states.accepted = (await lostRun.broker.effect(TRUSTED, {effectId: 'verify', newAttempt: true})).evaluation;

    await consents(refusedRun);
    refusedRun.world.refuseWrite = true;
    states.refused = await effects(refusedRun);

    return states
}

// the pinned recipe's own answers on the scripted laptop host: a cold run, the preset table, the probe
const
    HOST           = await pinnedSetupHost({machine: MACHINES.laptop}),
    COLD           = (await HOST.broker.evaluate(TRUSTED, {})).evaluation,
    PRESETS        = (await HOST.broker.presets(TRUSTED, {})).presets,
    PROBE          = (await HOST.broker.probe(TRUSTED, {})).probe,
    PLACEMENT      = COLD.steps.find(step => step.id === 'placement').placement,
    WITNESS        = await witnessStates(),
    coldEvaluation = () => structuredClone(COLD),
    // the questions answered: write-secrets is the row to run, every effect after it waits
    consented      = () => structuredClone(WITNESS.waiting),
    // a row in the recipe's step shape, for the one state an arm constructs because no scripted host reaches it
    row            = (id, kind, status, reason, extra = {}) => ({id, kind, status, reason, summary: `${id} summary`, ...extra}),
    put            = (evaluation, replacement) => {
        evaluation.steps[evaluation.steps.findIndex(step => step.id === replacement.id)] = replacement;

        return evaluation
    };

/**
 * Installs a stand-in for the `WS/ShellPlane` main addon's setup remotes, recording every request.
 * Each remote answers from the `replies` map, or the no-shell refusal when the map lacks it.
 */
function stubShell(replies = {}) {
    const calls = [];

    Neo.ns('Neo.main.addon', true).ShellPlane = Object.fromEntries(['setupAnswer', 'setupCredential', 'setupEffect', 'setupEvaluate', 'setupPresets', 'setupProbe'].map(name => [name, async request => {
        calls.push([name, request]);

        const reply = replies[name];

        return typeof reply === 'function' ? reply(request) : (reply ?? {ok: false, reason: 'no-shell'})
    }]));

    return calls
}

/**
 * The door inside a host carrying the view root's provider keys, the way the Viewport declares them.
 */
function createDoor() {
    const host = Neo.create(BaseContainer, {
        windowId     : 7,
        stateProvider: {module: StateProvider, data: {
            setupProgress: {blocking: null, blockingStep: null, next: null, ok: null, started: false, total: null},
            setupRun     : {dataRoot: null, decisions: null, manualActions: null, planeId: null, preset: null, recipeVersion: null, runId: null}
        }},
        items        : [{module: CreateContainer, reference: 'create-door'}]
    });

    const provider = host.getStateProvider();

    // the provider's data is a tree of leaves: read the block leaf by leaf
    const block = (name, keys) => Object.fromEntries(keys.map(key => [key, provider.getData(`${name}.${key}`)]));

    return {
        host,
        door    : host.getReference('create-door'),
        provider,
        progress: () => block('setupProgress', ['ok', 'total', 'next', 'blocking', 'blockingStep', 'started']),
        run     : () => block('setupRun', ['runId', 'recipeVersion', 'preset', 'planeId', 'dataRoot', 'decisions', 'manualActions'])
    }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test.describe('AgentOS.view.setup.CreateContainer — the recipe projected inline, never stored', () => {
    test.afterEach(() => {
        delete Neo.main?.addon?.ShellPlane
    });

    test('a cold run: every row is the evaluation\'s own status and reason, the progress counts ok rows only, nothing is green from a receipt', async () => {
        stubShell({setupEvaluate: {ok: true, evaluation: coldEvaluation()}, setupProbe: {ok: true, probe: PROBE}, setupPresets: {ok: true, presets: PRESETS}});

        const {host, door, progress, run} = createDoor();

        await settle();

        expect(door.store.getCount()).toBe(COLD.steps.length);
        // the store is the evaluation, row for row and in its order; the order itself is the recipe's to state
        expect(door.store.items.map(step => `${step.id}:${step.status}`)).toEqual(COLD.steps.map(step => `${step.id}:${step.status}`));
        expect(door.store.items.map(step => `${step.id}:${step.status}`)).toEqual(expect.arrayContaining(['placement:ok', 'preset:pending', 'advanced:ok', 'compose-up:pending', 'verify:pending', 'done:unknown']));
        expect(door.store.get('served-plane').reason, 'the reason is the recipe\'s text verbatim').toBe('connect ECONNREFUSED 127.0.0.1:3102');
        expect(progress()).toEqual({ok: 2, total: COLD.steps.length, next: 'preset', blocking: null, blockingStep: null, started: false});
        // nothing decided yet: the advanced fold is a default, never a decision; the plane is the run's own
        // binding, there from the first evaluation because the broker binds the profile's
        expect(COLD.target.planeId, 'the cold run names its plane').toBeTruthy();
        expect(run()).toEqual({runId: COLD.runId, recipeVersion: COLD.recipeVersion, preset: null, planeId: COLD.target.planeId, dataRoot: COLD.target.dataRoot, decisions: 0, manualActions: 0});
        expect(door.getReference('quiet-line').hidden).toBe(true);
        expect(door.getReference('served').hidden, 'a shell answered: the served path stays hidden').toBe(true);

        // a receipt alone never greens a row: a row that carries an accepted receipt and reads
        // unknown renders unknown, and the progress does not count it
        const stale = coldEvaluation();

        put(stale, row('write-env', 'effect', 'unknown', 'the carrier could not be read', {effectId: 'write-env', receipt: 'accepted'}));
        door.evaluation = stale;

        expect(door.store.get('write-env').status).toBe('unknown');
        expect(door.store.get('write-env').receipt).toBe('accepted');
        expect(progress()).toEqual({ok: 2, total: COLD.steps.length, next: 'preset', blocking: null, blockingStep: null, started: true});

        host.destroy()
    });

    test('the three blocks read in order: the token open first; where it runs carries the recipe\'s recommendation, both budgets, and three choices under a fold (a refused one visible, disabled, with its shortfall); the credential as a window, then its block answered', async () => {
        const calls = stubShell({
            setupEvaluate  : {ok: true, evaluation: coldEvaluation()},
            setupProbe     : {ok: true, probe: PROBE},
            setupPresets   : {ok: true, presets: PRESETS},
            setupCredential: () => {
                const evaluation = coldEvaluation();

                put(evaluation, row('plane-credential', 'question', 'ok', 'consented', {answer: '/Users/op/.neo-ai/setup/credentials/plane-credential', consentedAt: '2026-10-02T10:22:00.000Z'}));
                return {ok: true, evaluation, path: '/Users/op/.neo-ai/setup/credentials/plane-credential'}
            }
        });

        const {host, door} = createDoor();

        await settle();

        // cold: the token is the open block, the other two are next; the Start block has no row yet
        expect(SetupAsks.describeAsks(door.store)).toEqual({token: 'open', where: 'next', start: 'next', startRow: null});
        expect(door.getReference('ask-token').cls).toContain('is-open');
        expect(door.getReference('ask-where').cls).toContain('is-next');
        expect(door.getReference('token-change').hidden).toBe(true);
        expect(door.getReference('credential-button').text).toBe('Enter your token');
        expect(door.getReference('credential-line').text).toBe('It tells your Agent OS who you are, and it needs no permissions. Your agents get their own tokens later.');
        expect(door.getReference('token-create-link')).toMatchObject({hidden: false, text: 'Create one on GitHub'});
        expect(door.getReference('token-create-link').vdom).toMatchObject({tag: 'a', href: SetupAsks.TOKEN_CREATE_URL, target: '_blank', rel: 'noopener noreferrer'});
        expect(door.getReference('start-button').hidden).toBe(true);

        // where it runs: the recipe's recommendation in its own words, the budgets as the help, the choices folded
        expect(door.getReference('placement-line').text).toBe(`This machine, ${PRESETS[0].label} — fits with 13.0 GiB host margin (headroom 4.0 GiB)`);
        expect(door.getReference('use-button')).toMatchObject({hidden: false, presetId: 'hosted', text: `Use ${PRESETS[0].label}`});
        expect(door.getReference('budget-line').text).toBe('host 32.0 GiB total · 15.5 GiB available · pressure ok · VM 16.0 GiB cap · 13.5 GiB available');
        expect(door.getReference('presets').hidden, 'a recommendation folds the choices').toBe(true);
        expect(door.getReference('provider-key-button').hidden, 'no preset chosen: no key asked').toBe(true);

        door.onOtherChoicesClick();
        expect(door.getReference('presets').hidden).toBe(false);
        expect(door.getReference('other-choices-toggle').text).toBe('Fewer choices');

        const cards = door.getReference('presets').items;

        expect(cards.map(card => card.presetId)).toEqual(['hosted', 'local-small', 'local-full']);
        expect(cards.map(card => card.items[4].disabled), 'refused presets stay visible and disabled').toEqual([false, true, true]);
        expect(cards[1].items[3].text, 'a refused card names the shortfall, never a negative margin').toBe('refused — the host budget falls 2.2 GiB short');
        expect(cards[0].items[3].text, 'a recommended card carries its host margin').toBe('recommended — fits with 13.0 GiB host margin (headroom 4.0 GiB) · 13.0 GiB host margin');
        expect(cards[0].items[1].text, 'the table row, whatever the pin names').toBe(`chat ${PRESETS[0].chatModel} · embed ${PRESETS[0].embedder} · ${PRESETS[0].vectorDimension} dims`);
        expect(cards[0].items[2].text, 'the plane\'s own footprint').toBe('plane 0.4–2.5 GiB · no local models · needs a provider key');
        expect(cards[1].items[2].text, 'the floor is a receipt with a date').toBe('models 15.2 GiB · floor recorded 2026-10-02');
        // the provider key is asked only once the consented preset requires it: until then the row waits, as data
        expect(door.store.get('provider-key').waitsFor).toBe('preset');
        expect(actionsFor(door.store.get('provider-key'))).toEqual([]);

        // the PAT step opens main's window; the renderer holds the kept file's path and never a value
        await door.onCredentialClick();

        expect(calls.filter(([name]) => name === 'setupCredential')).toEqual([['setupCredential', {stepId: 'plane-credential', windowId: 7}]]);
        expect(door.getReference('credential-line').text).toBe('Kept in a file that only you can read.');
        expect(door.getReference('token-create-link').hidden, 'the link leaves once the token is kept').toBe(true);
        expect(JSON.stringify(door.store.items.map(step => step.toJSON?.() ?? step))).not.toMatch(/ghp_|glpat-/);
        // the path and the time stay in Details, never on the front
        expect(door.getReference('step-list').createItemContent(door.store.get('plane-credential'))[3].text)
            .toBe('consented · /Users/op/.neo-ai/setup/credentials/plane-credential · 2026-10-02T10:22:00.000Z');
        // an answer already in the reason is not repeated, and an object answer never stringifies into the cell
        const stepList = door.getReference('step-list');
        expect(stepList.createItemContent({id: 'desktop-wake', status: 'ok', reason: 'declined', answer: 'declined'})[3].text).toBe('declined');
        expect(stepList.createItemContent({id: 'preset', status: 'ok', reason: 'consented', answer: {id: 'hosted'}})[3].text).toBe('consented');

        // the token answered: its block collapses to its line with Change, the next question opens
        expect(SetupAsks.describeAsks(door.store)).toMatchObject({token: 'answered', where: 'open', start: 'next'});
        expect(door.getReference('ask-token').cls).toContain('is-answered');
        expect(door.getReference('token-change').hidden).toBe(false);
        expect(door.getReference('ask-where').cls).toContain('is-open');

        // Change opens the block again until the next evaluation — any fresh observation, equal or not —
        // and makes it the one open block: the question after it falls back to next meanwhile
        door.onChangeClick({component: {askId: 'token'}});
        expect(door.getReference('ask-token').cls).toContain('is-open');
        expect(SetupAsks.describeAsks(door.store, 'token'), 'the reopened block is the one open block').toEqual({token: 'open', where: 'next', start: 'next', startRow: null});
        expect(door.getReference('ask-where').cls).toContain('is-next');
        door.evaluation = structuredClone(door.evaluation);
        expect(door.getReference('ask-token').cls, 'a fresh evaluation closes it').toContain('is-answered');
        expect(door.getReference('ask-where').cls, 'and the progression returns').toContain('is-open');

        host.destroy()
    });

    test('the recommendation sentence: the recipe\'s verdict and reason, the card\'s label; nothing recommended says so; no placement says it is measuring', () => {
        expect(SetupAsks.recommendationText(PLACEMENT, PRESETS)).toBe(`This machine, ${PRESETS[0].label} — ${PLACEMENT.recommended[0].reason}`);
        expect(SetupAsks.recommendationText({recommended: [], possible: [{id: 'hosted', reason: 'no recorded quality floor: a candidate, never recommended by default'}], refused: []}, PRESETS))
            .toBe(`Nothing fits this machine outright; ${PRESETS[0].label} is possible — no recorded quality floor: a candidate, never recommended by default. Choose under Other choices.`);
        expect(SetupAsks.recommendationText({recommended: [], possible: [], refused: [{id: 'local-full', reason: 'short'}]}, PRESETS)).toBe('Nothing fits this machine yet — each choice says why under Other choices.');
        expect(SetupAsks.recommendationText(null, PRESETS)).toBe('Measuring this machine…');
        // the verb map covers every chip verb a row can offer
        expect(Object.keys(SetupAsks.START_VERBS).sort()).toEqual(['open memories', 're-check', 're-read', 'retry', 'run', 'which plane?', 'write again', FRESH_RUN].sort())
    });

    test('an unverified placement: the line names the choice and the host\'s own cause and next step; Read again shows only while it decides the line and asks the setup once', async () => {
        const
            unverified = {
                recommended: [],
                possible   : [],
                unverified : [{id: 'hosted', kind: 'unverified', margins: {host: null, guest: null}, reason: 'the host budget is incomplete (unobserved: vmInfo)', cause: 'Docker is not installed', nextStep: 'install Docker Desktop, then re-read'}],
                refused    : []
            },
            evaluation = coldEvaluation();

        put(evaluation, {...evaluation.steps.find(step => step.id === 'placement'), placement: unverified});

        const calls = stubShell({
            setupEvaluate: {ok: true, evaluation: structuredClone(evaluation)},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS}
        });

        const {host, door} = createDoor();

        await settle();

        expect(door.getReference('placement-line').text).toBe('This machine, Hosted inference (Gemini), not verified yet: Docker is not installed. Next: install Docker Desktop, then re-read.');
        expect(door.getReference('read-again-button').hidden).toBe(false);
        expect(door.getReference('other-choices-toggle').hidden).toBe(false);
        expect(SetupAsks.presetVerdict(unverified, 'hosted')).toEqual({verdict: 'unverified', reason: 'Docker is not installed; next: install Docker Desktop, then re-read', margins: {host: null, guest: null}});

        // one press asks the setup once, as the placement row's re-read chip does
        const evaluates = () => calls.filter(([name]) => name === 'setupEvaluate').length;
        const before    = evaluates();

        await door.onReadAgainClick();
        expect(evaluates()).toBe(before + 1);

        // an unverified choice still decides the line beside a refusal: Read again stays
        const besideRefusal = coldEvaluation();

        put(besideRefusal, {...besideRefusal.steps.find(step => step.id === 'placement'), placement: {...unverified, refused: [{id: 'local-full', reason: 'short'}]}});
        door.evaluation = besideRefusal;
        expect(door.getReference('read-again-button').hidden).toBe(false);

        // Read again hides once a recommendation, a possible choice, a refusal, or a chosen preset decides the line
        for (const [placement, chosen] of [
            [PLACEMENT, null],
            [{recommended: [], possible: [{id: 'hosted', reason: 'no recorded quality floor: a candidate, never recommended by default'}], unverified: unverified.unverified, refused: []}, null],
            [{recommended: [], possible: [], refused: [{id: 'local-full', reason: 'short'}]}, null],
            [unverified, 'hosted']
        ]) {
            const next = coldEvaluation();

            put(next, {...next.steps.find(step => step.id === 'placement'), placement});
            chosen && put(next, row('preset', 'question', 'ok', 'consented', {answer: chosen}));
            door.evaluation = next;

            expect(door.getReference('read-again-button').hidden, `hidden for ${JSON.stringify(placement)} chosen=${chosen}`).toBe(true)
        }

        host.destroy()
    });

    test('start: with both answers in, the Start block owns the first row that is not ok and waits for nothing; its button sends that row\'s own request; a costly write is said in the block first', async () => {
        let evaluation = consented();

        const calls = stubShell({
            setupEvaluate: () => ({ok: true, evaluation: structuredClone(evaluation)}),
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupEffect  : () => ({ok: true, evaluation: structuredClone(evaluation)})
        });

        const {host, door} = createDoor();

        await settle();

        expect(SetupAsks.describeAsks(door.store)).toMatchObject({token: 'answered', where: 'answered', start: 'open'});
        expect(SetupAsks.describeAsks(door.store).startRow.id).toBe('write-secrets');
        expect(door.getReference('ask-start').cls).toContain('is-open');
        expect(door.getReference('placement-line').text).toBe(`This machine, ${PRESETS[1].label} · desktop wakes enabled`);
        expect(door.getReference('start-line').text).toBe(`Step 7 of ${COLD.steps.length}. When it is done: the secret files exist, owner-only.`);
        expect(door.getReference('start-help').text, 'the line below the button disappears before a step').toBe('');
        expect(door.getReference('start-button')).toMatchObject({hidden: false, text: 'Run next step'});

        await door.onStartClick();
        expect(calls.filter(([name]) => name === 'setupEffect').map(([, request]) => request)).toEqual([{effectId: 'write-secrets', windowId: 7}]);

        // Change on an answered block makes it the one active progression: Start offers nothing until it settles
        door.onChangeClick({component: {askId: 'where'}});
        expect(SetupAsks.describeAsks(door.store, 'where')).toEqual({token: 'answered', where: 'open', start: 'next', startRow: null});
        expect(door.getReference('ask-start').cls).toContain('is-next');
        expect(door.getReference('start-button').hidden).toBe(true);
        await door.onStartClick();
        expect(calls.filter(([name]) => name === 'setupEffect').length, 'nothing is dispatched while a question is being edited').toBe(1);
        door.evaluation = structuredClone(door.evaluation);
        expect(door.getReference('ask-start').cls, 'a fresh evaluation restores the progression').toContain('is-open');
        expect(door.getReference('start-button').hidden).toBe(false);

        // the witness row where a second row is possible: the first press says so in the block, and the
        // block's button becomes the press the help names — the second one, the consent — not the row's first exit
        evaluation = structuredClone(WITNESS.searched);
        await door.reevaluate('unused');
        expect(SetupAsks.describeAsks(door.store).startRow.id).toBe('verify');
        expect(door.getReference('start-button').text).toBe('Check again');

        await door.onStepClick({action: 'write again', record: door.store.get('verify')});
        expect(door.getReference('start-help').text).toBe('a second row on the plane is possible · press Write again to write it');
        expect(door.getReference('start-button').text, 'the button the help names').toBe('Write again');
        expect(door.startAction).toBe('write again');

        await door.onStartClick();
        expect(calls.filter(([name]) => name === 'setupEffect').map(([, request]) => request).at(-1), 'the second press, from the block, is the consent').toEqual({effectId: 'verify', newAttempt: true, windowId: 7});
        expect(door.getReference('step-list').confirmingId).toBe(null);
        expect(door.getReference('start-button').text, 'the row\'s first exit again once nothing is pending').toBe('Check again');

        host.destroy()
    });

    test('choosing a preset is one consent, re-evaluated by main; a refusal lands on the status line and changes no row', async () => {
        const calls = stubShell({
            setupEvaluate: {ok: true, evaluation: coldEvaluation()},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupAnswer  : ({answer}) => {
                if (answer !== 'hosted') return {ok: false, reason: `'${answer}' is not a preset`, stepId: 'preset'};

                const evaluation = coldEvaluation();

                put(evaluation, row('preset', 'question', 'ok', 'consented', {answer: 'hosted', consentedAt: '2026-10-02T10:22:00.000Z'}));
                put(evaluation, row('provider-key', 'question', 'pending', 'unanswered', {answer: null}));
                return {ok: true, evaluation}
            }
        });

        const {host, door, progress, run} = createDoor();

        await settle();
        await door.onPresetClick({component: {presetId: 'hosted'}});

        expect(calls.filter(([name]) => name === 'setupAnswer')).toEqual([['setupAnswer', {answer: 'hosted', stepId: 'preset', windowId: 7}]]);
        expect(door.store.get('preset').answer).toBe('hosted');
        expect(door.getReference('presets').items[0].items[4].text).toBe('chosen');
        expect(door.getReference('use-button').hidden, 'the recommended preset is the chosen one').toBe(true);
        // the hosted preset requires a key: the block says so and offers the window, the row too
        expect(door.getReference('placement-line').text).toBe(`This machine, ${PRESETS[0].label} · needs a provider key`);
        expect(door.getReference('provider-key-line')).toMatchObject({hidden: false, text: 'This preset needs a provider key — unanswered'});
        expect(door.getReference('provider-key-button').hidden).toBe(false);
        expect(SetupAsks.describeAsks(door.store).where, 'not answered until the key is kept').not.toBe('answered');
        expect(actionsFor(door.store.get('provider-key')), 'the hosted preset requires a key: the row gets its window').toEqual(['open window']);
        expect(run().preset).toBe('hosted');
        expect(progress()).toEqual({ok: 3, total: COLD.steps.length, next: 'plane-credential', blocking: null, blockingStep: null, started: true});

        await door.onPresetClick({component: {presetId: 'nope'}});

        expect(door.getReference('status-line').text).toBe('The preset \'nope\' was refused: \'nope\' is not a preset');
        expect(door.store.get('preset').answer, 'a refusal changes no row').toBe('hosted');

        host.destroy()
    });

    test('resume: an interrupted effect renders reconcile-required with re-check as its action and no replay; a served mismatch asks which plane', async () => {
        const evaluation = coldEvaluation();

        put(evaluation, row('write-env',    'effect',      'reconcile-required', 'the effect may have run before its receipt was written; a fresh matching observation settles it', {effectId: 'write-env', receipt: 'pending', observed: {present: true, digest: 'abc'}}));
        put(evaluation, row('write-secrets', 'effect',     'ok', 'observed; matches the accepted receipt', {effectId: 'write-secrets', receipt: 'accepted'}));
        put(evaluation, row('served-plane', 'observation', 'failed', 'served plane id is \'other-plane\', expected \'outside-plane\': a different plane is answering', {served: {planeId: 'other-plane', dataRoot: '/srv/other'}}));
        evaluation.target    = {planeId: 'outside-plane', dataRoot: '/Users/op/.neo-ai/plane', endpoint: 'http://127.0.0.1:3102'};

        const calls = stubShell({setupEvaluate: {ok: true, evaluation}, setupProbe: {ok: true, probe: PROBE}, setupPresets: {ok: true, presets: PRESETS}});
        const {host, door, progress, run} = createDoor();

        await settle();

        expect(actionsFor(door.store.get('write-env'))).toEqual(['re-check']);
        expect(actionsFor(door.store.get('write-secrets')), 'an ok effect offers no replay').toEqual([]);
        expect(progress()).toEqual({ok: 3, total: COLD.steps.length, next: 'preset', blocking: 'write-env', blockingStep: 8, started: true});
        expect(run()).toMatchObject({planeId: 'outside-plane', dataRoot: '/Users/op/.neo-ai/plane'});
        expect(door.getReference('lede').text).toBe('Picked up where you stopped. What is done stays done.');

        // re-check is a fresh evaluation, never an effect call
        await door.onStepClick({record: door.store.get('write-env')});
        expect(calls.map(([name]) => name).filter(name => name === 'setupEffect')).toEqual([]);
        expect(calls.filter(([name]) => name === 'setupEvaluate').length).toBe(2);

        await door.onStepClick({record: door.store.get('served-plane')});
        expect(door.getReference('status-line').text).toBe('the served plane is \'other-plane\' at /srv/other; the target is \'outside-plane\'');

        host.destroy()
    });

    test('run: an effect the shell cannot run becomes the operator\'s instruction, counted as a manual action; a shell that runs it answers the fresh evaluation', async () => {
        let wired = false;

        const calls = stubShell({
            setupEvaluate: {ok: true, evaluation: consented()},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupEffect  : ({effectId}) => {
                if (!wired) return {ok: false, reason: 'no-brain-root: the preset\'s env set has no config to be checked against', effectId};

                const evaluation = consented();

                put(evaluation, row('write-secrets', 'effect', 'ok', 'observed; matches the accepted receipt', {effectId: 'write-secrets', receipt: 'accepted'}));
                return {ok: true, evaluation}
            }
        });

        const {host, door} = createDoor();

        await settle();

        // a row that waits for another step has no action: a click on it sends nothing
        expect(door.store.get('write-env').waitsFor).toBe('write-secrets');
        await door.onStepClick({record: door.store.get('write-env')});
        expect(calls.filter(([name]) => name === 'setupEffect')).toEqual([]);

        await door.onStepClick({record: door.store.get('write-secrets')});

        expect(calls.filter(([name]) => name === 'setupEffect')).toEqual([['setupEffect', {effectId: 'write-secrets', windowId: 7}]]);
        expect(door.getReference('status-line').text).toBe(`write-secrets: no-brain-root: the preset's env set has no config to be checked against — run \`${SetupAsks.CLI_COMMAND.replace(' --json', '')}\` on the host, then re-check`);
        expect(door.manualActions).toBe(1);
        expect(door.store.get('write-secrets').status, 'nothing changed locally').toBe('pending');

        wired = true;
        await door.onStepClick({record: door.store.get('write-secrets')});

        expect(door.store.get('write-secrets').status).toBe('ok');
        expect(door.getReference('status-line').text).toBe('');

        host.destroy()
    });

    test('run: a refusal from the orchestration is the shell\'s own word on the effect — the status line speaks, no manual action, the last observation stands', async () => {
        stubShell({
            setupEvaluate: {ok: true, evaluation: consented()},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupEffect  : ({effectId}) => ({ok: false, reason: 'the preset \'hosted\' declares an env key the profile does not consume', effectId})
        });

        const {host, door, progress} = createDoor();

        await settle();
        await door.onStepClick({record: door.store.get('write-secrets')});

        expect(door.getReference('status-line').text).toBe('write-secrets could not run: the preset \'hosted\' declares an env key the profile does not consume');
        expect(door.manualActions).toBe(0);
        expect(door.store.get('write-secrets').status).toBe('pending');
        expect(progress()).toEqual({ok: 6, total: COLD.steps.length, next: 'write-secrets', blocking: null, blockingStep: null, started: true});

        host.destroy()
    });

    test('the witness row offers what its data names: a wait, run, re-check, write again, both in the Brain\'s order, nothing once accepted; the verbs cover exactly the pinned Brain\'s exits', async () => {
        const
            {VERIFY_EXITS} = await import(pathToFileURL(path.join(BRAIN_ROOT, 'ai/services/fleet/verifyEffect.mjs')).href),
            store          = Neo.create(SetupSteps, {}),
            offered        = evaluation => { store.projectEvaluation(evaluation); return actionsFor(store.get('verify')) };

        expect(Object.keys(EXIT_VERBS).sort(), 'one verb per exit the Brain can name').toEqual(Object.values(VERIFY_EXITS).sort());

        expect(offered(WITNESS.waiting), 'it waits for write-secrets: no chip, whatever exit it names').toEqual([]);
        expect(store.get('verify')).toMatchObject({waitsFor: 'write-secrets', exits: ['run']});
        expect(offered(WITNESS.refused)).toEqual(['write again']);
        expect(store.get('verify').duplicatePossible, 'a refused write minted no row').toBe(false);
        expect(offered(WITNESS.lost)).toEqual(['re-check']);
        expect(offered(WITNESS.searched)).toEqual(['re-check', 'write again']);
        expect(store.get('verify').duplicatePossible).toBe(true);
        expect(offered(WITNESS.accepted)).toEqual([]);

        // constructed: the row before its first attempt once nothing is in its way, and wire values of another type
        expect(actionsFor({id: 'verify', kind: 'effect', status: 'pending', waitsFor: null, exits: ['run']})).toEqual(['run']);
        expect(actionsFor({id: 'verify', kind: 'effect', status: 'failed', exits: ['an-exit-of-tomorrow']}), 'an exit without a verb shows no chip').toEqual([]);
        store.projectEvaluation({steps: [{id: 'verify', kind: 'effect', status: 'pending', waitsFor: 7, exits: 'run', duplicatePossible: 'yes'}]});
        expect(store.get('verify')).toMatchObject({waitsFor: null, exits: null, duplicatePossible: false});

        store.destroy()
    });

    test('the witness row\'s clicks: re-check is its effect without a new attempt; write again after a refused write sends at once; where a second row is possible the first press says so in the row and the second sends', async () => {
        let evaluation = structuredClone(WITNESS.searched);

        const calls = stubShell({
            setupEvaluate: () => ({ok: true, evaluation: structuredClone(evaluation)}),
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupEffect  : () => ({ok: true, evaluation: structuredClone(evaluation)})
        });

        const
            {host, door} = createDoor(),
            list         = door.getReference('step-list'),
            effects      = () => calls.filter(([name]) => name === 'setupEffect').map(([, request]) => request),
            cells        = () => list.createItemContent(door.store.get('verify'));

        await settle();

        // two chips, the second the quieter one; the reason is the Brain's own warning
        expect(cells()[4].cn.map(chip => [chip.text, chip.cls.includes('is-quiet')])).toEqual([['re-check', false], ['write again', true]]);
        expect(cells()[3].text).toContain('consent to a new attempt writes a second row');

        // a click beside the chips is the row's first action
        await door.onStepClick({action: null, record: door.store.get('verify')});
        expect(effects(), 're-check resumes the effect and names no new attempt').toEqual([{effectId: 'verify', windowId: 7}]);

        await door.onStepClick({action: 'write again', record: door.store.get('verify')});
        expect(effects().length, 'the first press sends nothing').toBe(1);
        expect(list.confirmingId).toBe('verify');
        expect(cells()[5]).toMatchObject({cls: ['fm-setup-step-confirm'], text: expect.stringContaining('a second row on the plane is possible')});

        await door.onStepClick({action: 'write again', record: door.store.get('verify')});
        expect(effects().at(-1), 'the second press is the consent').toEqual({effectId: 'verify', newAttempt: true, windowId: 7});
        expect(list.confirmingId).toBe(null);
        expect(cells().length).toBe(5);

        // the first press is taken back by any other click, here a row whose click sends nothing
        await door.onStepClick({action: 'write again', record: door.store.get('verify')});
        await door.onStepClick({record: door.store.get('write-secrets')});
        expect(list.confirmingId).toBe(null);

        // and by any fresh evaluation, whichever control asked for it: an answer equal to the held one
        await door.onStepClick({action: 'write again', record: door.store.get('verify')});
        const equal = structuredClone(door.evaluation);
        expect(Neo.isEqual(equal, door.evaluation), 'the control is an equal answer').toBe(true);
        door.evaluation = equal;
        expect(list.confirmingId, 'an equal answer is an observation too').toBe(null);
        expect(cells().length).toBe(5);

        // and a changed one
        await door.onStepClick({action: 'write again', record: door.store.get('verify')});
        const changed = structuredClone(door.evaluation);
        changed.steps[0].reason = 'another reason';
        expect(Neo.isEqual(changed, door.evaluation), 'the control is a changed answer').toBe(false);
        door.evaluation = changed;
        expect(list.confirmingId).toBe(null);
        expect(effects().length, 'none of the three took the write').toBe(2);

        // a refused write minted no row: nothing to confirm, one press sends it
        evaluation = structuredClone(WITNESS.refused);
        await door.reevaluate('unused');
        await door.onStepClick({record: door.store.get('verify')});
        expect(effects().slice(2)).toEqual([{effectId: 'verify', newAttempt: true, windowId: 7}]);
        expect(list.confirmingId).toBe(null);

        // a waiting row says which step it waits for, in place of a chip
        evaluation = structuredClone(WITNESS.waiting);
        await door.reevaluate('unused');
        expect(cells()[4].cn).toEqual([{cls: ['fm-setup-step-wait'], text: 'waits for write-secrets'}]);

        host.destroy()
    });

    test('the fresh-run exit: a host-file effect row still reconcile-required after a re-check in this card offers start a fresh run as its quiet second chip; the first press says what it costs in the row and in the Start block, the second sends fresh: true; the reply replaces the rows under a new run and the lede names the retired one', async () => {
        const
            {evaluation: stuck, run: stuckRun} = await stuckHost(),
            retiredRunId                       = stuck.runId;

        let evaluation = stuck;

        const calls = stubShell({
            // a fresh run is the broker's own answer on the pinned host; every other read is the held run's
            setupEvaluate: async request => request.fresh === true
                ? (evaluation = (await stuckRun.broker.evaluate(TRUSTED, {fresh: true})).evaluation, {ok: true, evaluation: structuredClone(evaluation), retiredRunId})
                : {ok: true, evaluation: structuredClone(evaluation)},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS}
        });

        const
            {host, door, run} = createDoor(),
            list              = door.getReference('step-list'),
            evaluates         = () => calls.filter(([name]) => name === 'setupEvaluate').map(([, request]) => request),
            cells             = id => list.createItemContent(door.store.get(id)),
            chips             = id => cells(id)[4].cn.map(chip => [chip.text, chip.cls.includes('fm-setup-step-fact') ? 'fact' : chip.cls.includes('is-quiet')]);

        await settle();

        // the stuck row offers re-check alone until the operator re-checked it here; the Start block owns it
        expect(door.store.get('write-secrets')).toMatchObject({status: 'reconcile-required', receipt: 'reconcile-required'});
        expect(chips('write-secrets')).toEqual([['re-check', false]]);
        expect(list.freshRunIds).toBe(null);
        expect(door.getReference('start-button').text).toBe('Check again');

        // a re-check is a fresh evaluation, never an effect; the row stays reconcile-required, so it says the
        // fact first and the card's exit joins its controls, quiet — on that row alone
        await door.onStepClick({record: door.store.get('write-secrets')});
        expect(evaluates().at(-1)).toEqual({windowId: 7});
        expect(calls.filter(([name]) => name === 'setupEffect')).toEqual([]);
        expect(chips('write-secrets')).toEqual([['re-checked · unsettled', 'fact'], ['re-check', false], [FRESH_RUN, true]]);
        expect(list.freshRunIds).toEqual(['write-secrets']);
        expect(door.getReference('start-button').text, 'the block keeps the row\'s first exit').toBe('Check again');

        // the first press says the cost in the row and in the block, and sends nothing
        await door.onStepClick({action: FRESH_RUN, record: door.store.get('write-secrets')});
        expect(evaluates().length).toBe(2);
        expect(list.confirmingId).toBe('write-secrets');
        expect(list.confirmingAction).toBe(FRESH_RUN);
        expect(cells('write-secrets')[5]).toMatchObject({cls: ['fm-setup-step-confirm'], text: expect.stringContaining('nothing is deleted')});
        expect(door.getReference('start-help').text).toBe('a fresh run leaves this run\'s record on disk as history, nothing is deleted · press Start a fresh run to start it');
        expect(door.getReference('start-button').text).toBe('Start a fresh run');
        expect(door.startAction).toBe(FRESH_RUN);

        // another row's click takes the first press back; a second first press says it again
        await door.onStepClick({record: door.store.get('placement')});
        expect(list.confirmingId).toBe(null);
        expect(door.getReference('start-button').text).toBe('Check again');
        await door.onStepClick({action: FRESH_RUN, record: door.store.get('write-secrets')});

        // the second press, from the block, is the consent: the broker binds a new run and names the retired one
        await door.onStartClick();
        expect(evaluates().at(-1)).toEqual({fresh: true, windowId: 7});
        expect(evaluation.runId).not.toBe(retiredRunId);
        expect(run().runId).toBe(evaluation.runId);
        expect(door.store.get('write-secrets').status, 'the fresh run asks again').toBe('pending');
        expect(door.store.get('preset').status).toBe('pending');
        expect(door.getReference('lede').text).toBe('Fresh run — the previous run stays on disk as history. Nothing was deleted; a step whose result the host shows reads ok, the others ask again.');
        expect(list.confirmingId).toBe(null);
        expect(list.freshRunIds, 'the old run\'s re-checks do not carry over').toBe(null);
        expect(door.getReference('fresh-run').hidden, 'the card-level exit stays folded while rows are live').toBe(true);
        expect(door.getReference('status-line').text).toBe('');

        // the lede is the fresh run's while its evaluation is held; a re-read of the same run keeps it
        await door.reevaluate('unused');
        expect(door.getReference('lede').text).toContain('Fresh run — the previous run stays on disk as history');

        host.destroy()
    });

    test('the card-level fresh run: a read that is refused leaves no live row and offers the exit with its consent line; one press sends fresh: true; a refused fresh run lands on the status line and the offer stays', async () => {
        let readable = false, freshOk = false;

        const calls = stubShell({
            setupEvaluate: request => request.fresh === true
                ? (freshOk ? {ok: true, evaluation: coldEvaluation(), retiredRunId: 'run-damaged'} : {ok: false, reason: 'the recipe could not be evaluated: EIO'})
                : (readable ? {ok: true, evaluation: coldEvaluation()} : {ok: false, reason: 'the recipe could not be evaluated: the run\'s record could not be read (malformed: Unexpected token)'}),
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS}
        });

        const
            {host, door, run} = createDoor(),
            evaluates         = () => calls.filter(([name]) => name === 'setupEvaluate').map(([, request]) => request);

        await settle();

        expect(door.store.getCount(), 'no live row').toBe(0);
        expect(door.getReference('status-line').text).toBe('The recipe could not be evaluated: the recipe could not be evaluated: the run\'s record could not be read (malformed: Unexpected token)');
        expect(door.getReference('fresh-run').hidden).toBe(false);
        expect(door.getReference('fresh-run-line').text).toContain('nothing is deleted');
        expect(door.getReference('fresh-run-button').text).toBe('Start a fresh run');

        // one press sends the request; a refusal is the shell's word on the status line, the offer stays
        await door.onFreshRunClick();
        expect(evaluates().at(-1)).toEqual({fresh: true, windowId: 7});
        expect(door.getReference('status-line').text).toBe('A fresh run could not start: the recipe could not be evaluated: EIO');
        expect(door.getReference('fresh-run').hidden).toBe(false);
        expect(door.freshRun).toBe(null);

        freshOk = true;
        await door.onFreshRunClick();
        expect(door.store.getCount()).toBe(COLD.steps.length);
        expect(door.getReference('fresh-run').hidden).toBe(true);
        expect(door.getReference('status-line').text).toBe('');
        expect(door.getReference('lede').text).toContain('Fresh run — the previous run stays on disk as history');
        expect(run().runId).toBe(COLD.runId);

        // the held rows turned unknown by a later refused read: the offer returns beside them
        readable = false;
        await door.reevaluate('The recipe could not be re-evaluated');
        expect(door.store.items.every(step => step.status === 'unknown')).toBe(true);
        expect(door.getReference('fresh-run').hidden).toBe(false);

        host.destroy()
    });

    test('a halt behind an unsettled row reaches the status line in the orchestration\'s own words, counted as no manual action, and the last observation stands', async () => {
        const {evaluation, halt} = await stuckHost();

        expect(halt.ok).toBe(false);
        expect(halt.reason).toMatch(/^'write-env' waits for 'write-secrets': it is reconcile-required \(/);

        stubShell({setupEvaluate: {ok: true, evaluation}, setupProbe: {ok: true, probe: PROBE}, setupPresets: {ok: true, presets: PRESETS}, setupEffect: halt});

        const {host, door, progress} = createDoor();

        await settle();

        // the row behind the stuck one waits as data and offers no chip; the halt the shell would answer a
        // request with is the status line verbatim
        expect(door.store.get('write-env').waitsFor).toBe('write-secrets');
        expect(actionsFor(door.store.get('write-env'))).toEqual([]);
        await door.runEffect('write-env');
        expect(door.getReference('status-line').text).toBe(`write-env could not run: ${halt.reason}`);
        expect(door.manualActions).toBe(0);
        expect(door.store.get('write-secrets').status).toBe('reconcile-required');
        expect(progress()).toMatchObject({blocking: 'write-secrets', next: 'write-secrets'});

        host.destroy()
    });

    test('first persistence: the quiet confirmation is the done row\'s own text, fired once with the density count; a repeated evaluation does not fire again', async () => {
        const finished = coldEvaluation();

        finished.steps = finished.steps.map(step => step.kind === 'question'
            ? row(step.id, 'question', 'ok', step.id === 'advanced' ? 'folded: defaults apply' : 'consented', {answer: step.id === 'advanced' ? null : step.id === 'preset' ? 'local-small' : `/kept/${step.id}`})
            : step.kind === 'effect'
                ? row(step.id, 'effect', 'ok', 'observed; matches the accepted receipt', {effectId: step.effectId, receipt: 'accepted'})
                : row(step.id, 'observation', 'ok', step.id === 'done' ? 'a query was answered and a first memory persisted' : 'observed'));
        finished.terminal = finished.steps.find(step => step.id === 'done');

        stubShell({setupEvaluate: {ok: true, evaluation: finished}, setupProbe: {ok: true, probe: PROBE}, setupPresets: {ok: true, presets: PRESETS}});

        const fired = [];
        const {host, door, progress, run} = createDoor();

        door.on('firstPersistence', data => fired.push(data));
        await settle();

        expect(door.getReference('quiet-line').hidden).toBe(false);
        expect(door.getReference('quiet-line').text).toBe('a query was answered and a first memory persisted · local-small · 1024-dim · the set-up card stays in the rail');
        expect(progress()).toEqual({ok: COLD.steps.length, total: COLD.steps.length, next: null, blocking: null, blockingStep: null, started: true});
        // the four non-optional consents and every effect the recipe runs, each a recorded decision
        expect(run()).toMatchObject({preset: 'local-small', decisions: 4 + COLD.steps.filter(step => step.kind === 'effect').length, manualActions: 0});

        // the counting definition: four answered questions (the fold stays a default) + consented effects
        expect(SetupAsks.countDensity(finished)).toEqual({decisions: 4 + COLD.steps.filter(step => step.kind === 'effect').length, manualActions: 0});

        door.evaluation = {...finished};
        expect(fired, 'fired once, with the count').toEqual([{density: {decisions: 4 + COLD.steps.filter(step => step.kind === 'effect').length, manualActions: 0}, evaluation: expect.any(Object), source: door.id}]);

        host.destroy()
    });

    test('served cockpit (no shell): the door shows the CLI\'s command and projects a pasted evaluation through the same list; a non-evaluation is refused in words', async () => {
        const {host, door} = createDoor();

        await settle();

        expect(door.shellAvailable).toBe(false);
        expect(door.getReference('served').hidden).toBe(false);
        expect(door.getReference('questions').hidden).toBe(true);
        expect(door.getReference('served').items[1].text).toBe(SetupAsks.CLI_COMMAND);

        door.getReference('pasted-json').value = 'not json';
        door.onProjectPastedClick();
        expect(door.getReference('status-line').text).toMatch(/^That is not the command's JSON: /);
        expect(door.store.getCount()).toBe(0);

        door.getReference('pasted-json').value = JSON.stringify(coldEvaluation());
        door.onProjectPastedClick();
        expect(door.store.getCount()).toBe(COLD.steps.length);
        expect(door.getReference('status-line').text).toBe('');

        host.destroy()
    });

    test('a failed observation after a green one: every row turns unknown with the read\'s reason and the progress drops; an action refusal keeps the last observation', async () => {
        let evaluateFails = false;

        stubShell({
            setupEvaluate: () => evaluateFails ? {ok: false, reason: 'the recipe modules did not load: ENOENT'} : {ok: true, evaluation: coldEvaluation()},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupAnswer  : {ok: false, reason: 'refused by the fixture', stepId: 'preset'}
        });

        const {host, door, progress} = createDoor();

        await settle();
        expect(progress()).toEqual({ok: 2, total: COLD.steps.length, next: 'preset', blocking: null, blockingStep: null, started: false});

        // an ACTION refusal: the status line speaks, the observation stands
        await door.onPresetClick({component: {presetId: 'hosted'}});
        expect(door.getReference('status-line').text).toBe('The preset \'hosted\' was refused: refused by the fixture');
        expect(door.store.get('placement').status).toBe('ok');
        expect(progress()).toEqual({ok: 2, total: COLD.steps.length, next: 'preset', blocking: null, blockingStep: null, started: false});

        // an OBSERVATION failure: no row stays green from the previous read
        evaluateFails = true;
        await door.onStepClick({record: door.store.get('placement')});   // re-read

        expect(door.getReference('status-line').text).toBe('The recipe could not be re-evaluated: the recipe modules did not load: ENOENT');
        expect(door.store.items.every(step => step.status === 'unknown')).toBe(true);
        expect(door.store.get('placement').reason).toBe('The recipe could not be re-evaluated: the recipe modules did not load: ENOENT');
        expect(progress()).toEqual({ok: 0, total: COLD.steps.length, next: 'placement', blocking: null, blockingStep: null, started: false});
        expect(door.getReference('quiet-line').hidden).toBe(true);

        host.destroy()
    });

    test('a slow refresh never overwrites a newer consent\'s reply: the older observation is dropped', async () => {
        const
            releases = [],
            answered = coldEvaluation();

        put(answered, row('preset', 'question', 'ok', 'consented', {answer: 'hosted', consentedAt: '2026-10-02T10:22:00.000Z'}));
        let evaluations = 0;

        stubShell({
            // the first evaluation (the mount's refresh) answers at once; the second (a re-read)
            // waits until the test releases it, after a preset consent has been admitted
            setupEvaluate: () => ++evaluations === 1 ? {ok: true, evaluation: coldEvaluation()} : new Promise(resolve => releases.push(() => resolve({ok: true, evaluation: coldEvaluation()}))),
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupAnswer  : {ok: true, evaluation: answered}
        });

        const {host, door, progress} = createDoor();

        await settle();

        const slowRead = door.onStepClick({record: door.store.get('placement')});   // re-read, held

        await door.onPresetClick({component: {presetId: 'hosted'}});
        expect(door.store.get('preset').answer, 'the consent is admitted while the read is in flight').toBe('hosted');

        releases.shift()();
        await slowRead;

        expect(door.store.get('preset').answer, 'the older read does not win').toBe('hosted');
        expect(progress()).toEqual({ok: 3, total: COLD.steps.length, next: 'plane-credential', blocking: null, blockingStep: null, started: true});

        host.destroy()
    });

    test('the store\'s progress and the preset verdict helper read the rows alone', () => {
        const store = Neo.create(SetupSteps, {});

        expect(store.projectEvaluation(coldEvaluation())).toBe(COLD.steps.length);
        expect(store.describeProgress()).toEqual({ok: 2, total: COLD.steps.length, next: 'preset', blocking: null, blockingStep: null, started: false});
        expect(store.projectEvaluation(null), 'no steps clears the list').toBe(0);
        expect(store.describeProgress()).toEqual({ok: 0, total: 0, next: null, blocking: null, blockingStep: null, started: false});
        expect(SetupAsks.presetVerdict(PLACEMENT, 'local-full')).toMatchObject({verdict: 'refused', reason: 'the host budget falls 5.9 GiB short'});
        expect(SetupAsks.presetVerdict(PLACEMENT, 'hosted')).toMatchObject({verdict: 'recommended', margins: PLACEMENT.recommended[0].margins});
        // an adverse placement, constructed: a candidate without a recorded floor reads possible, with its reason
        expect(SetupAsks.presetVerdict({recommended: [], possible: [{id: 'hosted', margins: {host: 1, guest: 1}, reason: 'no recorded quality floor: a candidate, never recommended by default'}], refused: []}, 'hosted'))
            .toMatchObject({verdict: 'possible', reason: 'no recorded quality floor: a candidate, never recommended by default'});
        expect(SetupAsks.presetVerdict(null, 'hosted')).toEqual({verdict: 'unknown', reason: 'the placement step has not answered', margins: null});

        store.destroy()
    });

    test('desktop-wake: darwin asks inside Where it runs, toggles both ways on Change, and dispatches step answers; linux auto-skips with no action chip even on Change', async () => {
        const
            calls      = [],
            darwinHost = await pinnedSetupHost({machine: MACHINES.roomy, platform: 'darwin'});

        await darwinHost.broker.evaluate(TRUSTED, {});
        await darwinHost.broker.credential(TRUSTED, {stepId: 'plane-credential'});
        await darwinHost.broker.answer(TRUSTED, {stepId: 'preset', answer: 'local-small'});

        const initialEval = (await darwinHost.broker.evaluate(TRUSTED, {})).evaluation;

        stubShell({
            setupEvaluate: () => ({ok: true, evaluation: structuredClone(initialEval)}),
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupAnswer  : ({stepId, answer}) => {
                calls.push({stepId, answer});
                return darwinHost.broker.answer(TRUSTED, {stepId, answer})
            }
        });

        const {host, door} = createDoor();

        await settle();

        expect(SetupAsks.describeAsks(door.store)).toEqual({token: 'answered', where: 'open', start: 'next', startRow: null});
        expect(door.getReference('wake-enable-button').hidden).toBe(false);
        expect(door.getReference('wake-decline-button').hidden).toBe(false);
        expect(door.getReference('wake-line').hidden).toBe(false);
        expect(door.getReference('wake-line').text).toBe('May the Agent OS wake your agents when there is work for them? It installs a small background service on this Mac. You can change this later.');
        expect(actionsFor(door.store.get('desktop-wake'))).toEqual(['enable', 'decline']);

        await door.onWakeEnableClick();
        expect(calls.at(-1)).toEqual({stepId: 'desktop-wake', answer: 'enabled'});
        expect(door.store.get('desktop-wake')).toMatchObject({status: 'ok', answer: 'enabled', skipped: false});
        expect(SetupAsks.describeAsks(door.store, door.reopened)).toMatchObject({token: 'answered', where: 'answered', start: 'open'});
        expect(door.getReference('placement-line').text).toContain('· desktop wakes enabled');
        expect(actionsFor(door.store.get('desktop-wake'))).toEqual(['decline']);

        door.onChangeClick({component: {askId: 'where'}});
        expect(door.getReference('wake-decline-button').hidden).toBe(false);
        expect(door.getReference('wake-enable-button').hidden).toBe(true);

        await door.onWakeDeclineClick();
        expect(calls.at(-1)).toEqual({stepId: 'desktop-wake', answer: 'declined'});
        expect(door.store.get('desktop-wake')).toMatchObject({status: 'ok', answer: 'declined', skipped: true});
        expect(SetupAsks.describeAsks(door.store, door.reopened)).toMatchObject({token: 'answered', where: 'answered', start: 'open'});
        expect(door.getReference('placement-line').text).toContain('· without desktop wakes');
        expect(actionsFor(door.store.get('desktop-wake'))).toEqual(['enable']);

        door.onChangeClick({component: {askId: 'where'}});
        expect(SetupAsks.describeAsks(door.store, door.reopened)).toMatchObject({token: 'answered', where: 'open', start: 'next'});
        expect(door.getReference('wake-enable-button').hidden).toBe(false);
        expect(door.getReference('wake-decline-button').hidden).toBe(true);

        await door.onWakeEnableClick();
        expect(calls.at(-1)).toEqual({stepId: 'desktop-wake', answer: 'enabled'});
        expect(door.store.get('desktop-wake')).toMatchObject({status: 'ok', answer: 'enabled', skipped: false});
        expect(SetupAsks.describeAsks(door.store, door.reopened)).toMatchObject({token: 'answered', where: 'answered', start: 'open'});
        expect(door.getReference('placement-line').text).toContain('· desktop wakes enabled');
        expect(actionsFor(door.store.get('desktop-wake'))).toEqual(['decline']);

        const linuxHost = await pinnedSetupHost({machine: MACHINES.roomy, platform: 'linux'});

        await linuxHost.broker.evaluate(TRUSTED, {});
        await linuxHost.broker.credential(TRUSTED, {stepId: 'plane-credential'});
        await linuxHost.broker.answer(TRUSTED, {stepId: 'preset', answer: 'local-small'});

        door.evaluation = (await linuxHost.broker.evaluate(TRUSTED, {})).evaluation;

        expect(door.store.get('desktop-wake')).toMatchObject({status: 'ok', skipped: true, capability: {supported: false}});
        expect(actionsFor(door.store.get('desktop-wake'))).toEqual([]);
        expect(SetupAsks.describeAsks(door.store, door.reopened)).toMatchObject({token: 'answered', where: 'answered', start: 'open'});
        expect(door.getReference('wake-enable-button').hidden).toBe(true);
        expect(door.getReference('wake-decline-button').hidden).toBe(true);

        door.onChangeClick({component: {askId: 'where'}});
        expect(door.getReference('wake-enable-button').hidden).toBe(true);
        expect(door.getReference('wake-decline-button').hidden).toBe(true);

        host.destroy()
    });

    test('a cold host whose gated wake receiver probe failed: no progress line before any answer, and the gated failure never blocks the progress after the token is entered (#1368 row 1)', async () => {
        const
            cold = coldEvaluation(),
            answered = coldEvaluation();

        put(cold, row('start-wake-receiver', 'effect', 'failed', 'wake receiver plist present but not running', {effectId: 'start-wake-receiver', receipt: null, waitsFor: 'preset'}));
        put(answered, row('start-wake-receiver', 'effect', 'failed', 'wake receiver plist present but not running', {effectId: 'start-wake-receiver', receipt: null, waitsFor: 'preset'}));
        put(answered, row('plane-credential', 'question', 'ok', 'consented', {answer: '/Users/op/.neo-ai/setup/credentials/plane-credential', consentedAt: '2026-10-02T10:22:00.000Z'}));

        stubShell({
            setupEvaluate  : {ok: true, evaluation: structuredClone(cold)},
            setupProbe     : {ok: true, probe: PROBE},
            setupPresets   : {ok: true, presets: PRESETS},
            setupCredential: () => ({ok: true, evaluation: structuredClone(answered), path: '/Users/op/.neo-ai/setup/credentials/plane-credential'})
        });

        const {host, door, progress} = createDoor();

        await settle();

        expect(progress()).toMatchObject({started: false, blocking: null, blockingStep: null});
        expect(SetupAsks.progressText(progress())).toBe('');

        await door.onCredentialClick();

        expect(progress()).toMatchObject({ok: 3, total: 15, started: true, blocking: null, blockingStep: null});
        expect(SetupAsks.progressText(progress())).toBe('Setup: 3 of 15 steps done');

        host.destroy()
    });

    test('the setup says in plain words what it wants and what comes next (#1368): every sentence of the second table, no id, path, timestamp or command on the front, and the token link asks for no permission', async () => {
        const
            failed   = coldEvaluation(),
            failedRow = row('compose-up', 'effect', 'failed', 'Command failed: docker compose -p neo-local-canonical --env-file /Users/op/.neo-ai/config/plane.env up -d --wait\nError response from daemon: port is already allocated', {effectId: 'compose-up', receipt: 'failed', summary: 'the compose project is running'});

        // the cold lede and the token block before the token is entered
        stubShell({setupEvaluate: {ok: true, evaluation: coldEvaluation()}, setupProbe: {ok: true, probe: PROBE}, setupPresets: {ok: true, presets: PRESETS}});

        const {host, door, progress} = createDoor();

        await settle();

        expect(door.getReference('lede').text).toBe('You need a GitHub token and Docker. A few questions, then one step at a time. Nothing is written until you say so.');
        expect(door.getReference('credential-line').text).toBe('It tells your Agent OS who you are, and it needs no permissions. Your agents get their own tokens later.');
        expect(door.getReference('token-create-link').text).toBe('Create one on GitHub');

        // the link opens GitHub's form with the name and the longest duration, and asks for no permission
        const link = new URL(door.getReference('token-create-link').vdom.href);

        expect(link.origin + link.pathname).toBe('https://github.com/settings/personal-access-tokens/new');
        expect(link.searchParams.get('name')).toBe('Neo Agent OS');
        expect(link.searchParams.get('expires_in')).toBe('366');
        expect([...link.searchParams.keys()].filter(key => /permission|scope/i.test(key)), 'the link asks for no permission').toEqual([]);
        expect(door.getReference('token-create-link').vdom.target).toBe('_blank');

        // the chrome's line is absent until the first step has run
        expect(SetupAsks.progressText(progress())).toBe('');
        expect(SetupAsks.progressText({blocking: null, blockingStep: null, ok: 9, started: true, total: 15})).toBe('Setup: 9 of 15 steps done');
        expect(SetupAsks.progressText({blocking: 'compose-up', blockingStep: 10, ok: 9, started: true, total: 15})).toBe('Setup: step 10 of 15 needs you');

        // the wake-ups sentence
        const wakeStore = Neo.create(SetupSteps, {});

        wakeStore.projectEvaluation({steps: [
            row('preset', 'question', 'ok', 'consented', {answer: 'local-small'}),
            row('desktop-wake', 'question', 'pending', 'unanswered', {answer: null, capability: {supported: true}})
        ]});
        expect(SetupAsks.describeWhere(wakeStore, PRESETS).wakeText).toBe('May the Agent OS wake your agents when there is work for them? It installs a small background service on this Mac. You can change this later.');
        wakeStore.destroy();

        // the Start block before a step: the goal is a goal, and the line below the button disappears
        expect(SetupAsks.describeStart({progress: {ok: 6, total: 15}, start: 'open', startRow: door.store.get('write-secrets')}).line)
            .toBe('Step 7 of 15. When it is done: the secret files exist, owner-only.');
        expect(SetupAsks.describeStart({progress: {ok: 6, total: 15}, start: 'open', startRow: door.store.get('write-secrets')}).help).toBe('');

        // the Start block after a failed step: only the last line of the error, the whole command stays in Details
        failed.steps = failed.steps.map(step => ['placement', 'preset', 'plane-credential', 'provider-key', 'advanced', 'desktop-wake', 'write-secrets', 'write-env'].includes(step.id)
            ? {...step, status: 'ok'}
            : step);
        put(failed, failedRow);
        door.evaluation = failed;

        const failedStep = door.store.items.indexOf(door.store.get('compose-up')) + 1;

        expect(SetupAsks.describeAsks(door.store).startRow.id).toBe('compose-up');
        expect(door.getReference('start-line').text).toBe(`Step ${failedStep} of 15 didn't work. When it is done: the compose project is running.`);
        expect(door.getReference('start-help').text).toBe('Error response from daemon: port is already allocated');
        expect(door.getReference('start-help').text).not.toContain('docker compose');
        expect(door.store.get('compose-up').reason, 'the whole command stays in Details').toContain('docker compose -p neo-local-canonical');

        // the first line after the first step
        expect(SetupAsks.ledeText({runId: 'r1', steps: [{kind: 'effect', receipt: 'accepted'}]}, null, 'cold')).toBe('Picked up where you stopped. What is done stays done.');

        host.destroy()
    })
});
