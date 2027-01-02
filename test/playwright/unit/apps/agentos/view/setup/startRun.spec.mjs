import {setup} from '../../../../../setup.mjs';

setup({
    neoConfig: {allowVdomUpdatesInTests: true, useDomApiRenderer: true, unitTestMode: true},
    appConfig: {name: 'SetupStartRunTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect}   from '@playwright/test';
import {readFileSync}   from 'node:fs';
import {mock}           from 'node:test';
import Neo              from '../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core        from '../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                       '../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import BaseContainer    from '../../../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import StateProvider    from '../../../../../../../node_modules/neo.mjs/src/state/Provider.mjs';
import CreateContainer  from '../../../../../../../apps/agentos/view/setup/CreateContainer.mjs';
import SetupRun         from '../../../../../../../apps/agentos/util/SetupRun.mjs';
import {MACHINES, TRUSTED, pinnedSetupHost} from '../../../../../fixture/pinnedSetupHost.mjs';

const
    STEPS   = ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'served-plane', 'start-wake-receiver', 'validation', 'verify'],
    EFFECTS = STEPS.filter(id => id !== 'served-plane' && id !== 'validation');

/**
 * The card over the real broker and the pinned recipe, every question answered: what a person sees before Start.
 * @param {Object} [options]
 * @param {Object} [options.host] A host from {@link pinnedSetupHost} that an earlier card already used
 * @param {Boolean} [options.configured=true] Whether the shell holds the record of an institution
 * @param {Function} [options.onEffect] `(request, index) => void`, called in the shell before each effect is sent
 * @returns {Promise<Object>}
 */
async function openCard({configured = true, host = null, onEffect = null, ...options} = {}) {
    const
        run      = host ?? await pinnedSetupHost({machine: MACHINES.laptop, ...options}),
        calls    = [],
        {broker} = run,
        channels = {setupAnswer: 'answer', setupConnect: 'connect', setupCredential: 'credential', setupEffect: 'effect', setupEvaluate: 'evaluate', setupOpenDocker: 'openDocker', setupPresets: 'presets', setupProbe: 'probe'};

    if (!host) {
        await broker.credential(TRUSTED, {stepId: 'plane-credential'});
        await broker.answer(TRUSTED, {stepId: 'preset', answer: 'hosted'});
        await broker.credential(TRUSTED, {stepId: 'provider-key'});
        await broker.answer(TRUSTED, {stepId: 'desktop-wake', answer: 'enabled'})
    }

    Neo.ns('Neo.main.addon', true).ShellPlane = Object.fromEntries(Object.entries(channels).map(([name, channel]) => [name, async ({windowId, ...request}) => {
        if (name === 'setupEffect') {
            await onEffect?.(request, effectsOf(calls).length)
        }

        calls.push([name, request]);

        return broker[channel](TRUSTED, request)
    }]));

    const
        parent = Neo.create(BaseContainer, {
            windowId     : 7,
            stateProvider: {module: StateProvider, data: {
                setupProgress: {blocking: null, next: null, ok: null, text: null, total: null},
                setupRun     : {dataRoot: null, decisions: null, manualActions: null, planeId: null, preset: null, recipeVersion: null, runId: null},
                shellPlaneConfigured: configured
            }},
            items        : [{module: CreateContainer, reference: 'create-door'}]
        }),
        door   = parent.getReference('create-door');

    door.controller.set({runReadAttempts: 3, runReadIntervalMs: 1});
    await expect.poll(() => door.startState?.total).toBe(STEPS.length);

    return {
        ...run,
        calls,
        door,
        close  : () => parent.destroy(),
        effects: () => effectsOf(calls),
        marks  : () => Object.fromEntries(door.getReference('run-list').vdom.cn.map((item, index) => [STEPS[index], item.cls.find(cls => cls.startsWith('is-')).slice(3)])),
        press  : () => door.onStartClick(),
        record : () => JSON.parse(readFileSync(door.evaluation.recordPath, 'utf8')),
        shown  : () => ({
            button: door.getReference('start-button').text,
            line  : door.getReference('start-line').text,
            title : door.getReference('start-title').text
        })
    }
}

/**
 * @param {Array[]} calls The shell's calls so far
 * @returns {Object[]} The requests that consented to an effect
 */
function effectsOf(calls) {
    return calls.filter(([name]) => name === 'setupEffect').map(([, request]) => request)
}

test.describe('AgentOS.view.setup — one press of Start runs the listed steps', () => {
    test.afterEach(() => {
        delete Neo.main?.addon?.ShellPlane
    });

    test('one press leads from the last answer to the running institution: each listed step once, in the recipe\'s order, with one receipt for the input the list stood for', async () => {
        const card = await openCard(), {door, world} = card, {fingerprint} = door.evaluation, fired = [];

        door.on({
            addAgent        : ()   => fired.push(['addAgent']),
            firstPersistence: data => fired.push(['firstPersistence', data.finishedHere])
        });

        expect(door.getReference('run-list').store.items.filter(row => STEPS.includes(row.id)).map(row => row.id), 'the list is the recipe\'s own rows').toEqual(STEPS);
        expect(card.marks()).toEqual(Object.fromEntries(STEPS.map(id => [id, 'open'])));
        expect(card.shown()).toEqual({button: 'Start', line: 'It is what your agents share: their memory, their mail and their tasks. One press sets it up on this machine, in these 8 steps.', title: 'Start your institution'});
        expect(card.effects(), 'nothing ran before the press').toEqual([]);
        expect(door.getStateProvider().getData('setupProgress.text'), 'the chrome says nothing before a step is done').toBe('');

        world.recallLands = true;
        await card.press();

        expect(card.effects(), 'one consent per effect, each with the list\'s fingerprint').toEqual(EFFECTS.map(effectId => ({effectId, fingerprint})));
        expect(card.record().receipts.map(({effectId, inputDigest, outcome}) => [effectId, outcome, typeof inputDigest])).toEqual(EFFECTS.map(effectId => [effectId, 'accepted', 'string']));
        expect(card.marks()).toEqual(Object.fromEntries(STEPS.map(id => [id, 'done'])));
        expect(card.shown()).toMatchObject({button: 'Add your first agent', title: 'Your institution is running'});
        expect(world.rows).toHaveLength(1);

        // the end stays on screen until the person leaves it
        expect(fired).toEqual([['firstPersistence', true]]);
        await card.press();
        expect(fired.at(-1)).toEqual(['addAgent']);

        card.close()
    });

    /**
     * @summary The finished card of an app that holds no record yet, with what it told its owner.
     * @param {Object} [options] For {@link openCard}
     * @returns {Promise<Object>}
     */
    async function finishedUnconnected(options) {
        const card = await openCard({configured: false, ...options}), fired = [];

        card.world.recallLands = true;
        await card.press();

        for (const name of ['addAgent', 'connected', 'openConnect']) {
            card.door.on(name, () => fired.push(name))
        }

        return {...card, connects: () => card.calls.filter(([name]) => name === 'setupConnect').length, fired}
    }

    test('an app that isn\'t connected yet: the sentence names the token before the press, the label says what the press does first, and the app starts again (#1452 AC-1)', async () => {
        let answer;

        const card = await finishedUnconnected({connectPlane: () => new Promise(resolve => answer = resolve)}), {door, fired} = card,
              button = door.getReference('start-button');

        expect(card.shown()).toEqual({
            button: 'Connect and add your first agent',
            line  : 'One press connects this app to the institution you just started. It uses the GitHub token you gave the setup and keeps it encrypted on this Mac. Then you add your first agent, such as your own Claude Code or Codex.',
            title : 'Your institution is running'
        });
        expect(door.getReference('ask-start').cls).toContain('is-finished');
        expect(card.connects(), 'nothing connects by itself').toBe(0);

        const press = card.press();

        await expect.poll(() => typeof answer).toBe('function');
        expect(card.shown().line).toBe('Connecting this app to it…');
        expect(button.disabled).toBe(true);

        answer({ok: true, reason: null, relaunching: true});
        await press;

        expect(card.shown().line).toBe('Connected. The app starts again and opens the page for your first agent.');
        expect(button.disabled, 'the app is about to end').toBe(true);
        expect(card.connects()).toBe(1);
        expect(fired, 'the relaunch leads there, not this card').toEqual([]);

        card.close()
    });

    test('connected without a restart, the cockpit hears it first and then opens its Add Agent pane (#1452 AC-1)', async () => {
        const card = await finishedUnconnected({connectPlane: async () => ({ok: true, reason: null, relaunching: false})});

        await card.press();
        expect(card.fired).toEqual(['connected', 'addAgent']);

        // the owner publishes the record, and the card then only leads on
        card.door.getStateProvider().setData({shellPlaneConfigured: true});
        await expect.poll(() => card.shown().button).toBe('Add your first agent');
        await card.press();
        expect(card.fired).toEqual(['connected', 'addAgent', 'addAgent']);
        expect(card.connects()).toBe(1);

        card.close()
    });

    for (const [reason, words] of [
        ['rejected',               'It did not accept the token you gave the setup.'],
        ['unreachable',            'It did not answer.'],
        ['encryption-unavailable', 'This Mac can\'t keep the token encrypted, so nothing was stored.'],
        ['another-institution',    'This app already belongs to another one.']
    ]) {
        test(`refused as ${reason}: the card says why, offers Connect, and tries nothing again (#1452 AC-3, AC-4)`, async () => {
            const card = await finishedUnconnected({connectPlane: async () => ({ok: false, reason, relaunching: false})}), {door, fired} = card;

            await card.press();
            expect(card.shown()).toEqual({button: 'Connect', line: `This app is not connected to it yet. ${words}`, title: 'Your institution is running'});
            expect(door.getReference('start-button').disabled).toBe(false);

            await card.press();
            expect(fired, 'the press leads to the form').toEqual(['openConnect']);
            expect(card.connects()).toBe(1);

            card.close()
        })
    }

    test('while it runs: the running step by number and name, the bar, and a stop that never cuts a step; then one press goes on', async () => {
        let release, card;

        const seen = [];

        card = await openCard({onEffect: async (request, index) => {
            const {door} = card;

            seen.push({
                bar  : door.getReference('run-progress').value,
                chrome: door.getStateProvider().getData('setupProgress.text'),
                line : door.getReference('start-line').text,
                marks: card.marks()[request.effectId],
                start: door.getReference('start-button').hidden,
                stop : door.getReference('stop-button').hidden
            });

            if (index === 1) await new Promise(resolve => release = resolve)
        }});

        const {door, world} = card, run = card.press();

        await expect.poll(() => seen.length).toBe(2);
        expect(seen).toEqual([
            {bar: 0, chrome: 'Setup · Step 1 of 8', line: `Step 1 of 8: ${SetupRun.stepWords['write-secrets']}`, marks: 'running', start: true, stop: false},
            {bar: 1, chrome: 'Setup · Step 2 of 8', line: `Step 2 of 8: ${SetupRun.stepWords['write-env']}`,     marks: 'running', start: true, stop: false}
        ]);
        expect(door.getReference('where-change').disabled, 'an answer stays as it is while the steps run').toBe(true);

        // a second press while it runs starts nothing
        await card.press();

        door.controller.onStopClick();
        expect(door.getReference('start-help').text).toBe('The steps after this one wait for you.');
        release();
        await run;

        expect(card.effects().map(({effectId}) => effectId), 'the running step ended, the next one never began').toEqual(['write-secrets', 'write-env']);
        expect(card.shown()).toEqual({button: 'Continue', line: `6 of 8 steps are left. Next: ${SetupRun.stepWords['compose-up']}.`, title: 'Continue the setup'});
        expect(door.getReference('where-change').disabled).toBe(false);

        world.recallLands = true;
        await card.press();
        expect(card.effects().map(({effectId}) => effectId)).toEqual(EFFECTS);
        expect(card.shown().title).toBe('Your institution is running');

        card.close()
    });

    test('a step that fails stops the run with its cause, and Try again goes on from there', async () => {
        const card = await openCard(), {world} = card;

        world.failCompose = true;
        await card.press();

        expect(card.effects().map(({effectId}) => effectId)).toEqual(['write-secrets', 'write-env', 'compose-up']);
        expect(card.shown()).toEqual({button: 'Try again', line: 'Docker compose up exited 1: simulated compose failure', title: 'Step 3 of 8 did not work'});
        expect(card.marks()).toMatchObject({'write-env': 'done', 'compose-up': 'failed', 'register-forge': 'open'});

        world.failCompose = false;
        world.recallLands = true;
        await card.press();

        expect(card.effects().slice(3).map(({effectId}) => effectId), 'what was done is not done again').toEqual(['compose-up', 'register-forge', 'start-wake-receiver', 'verify']);
        expect(card.shown().title).toBe('Your institution is running');

        card.close()
    });

    test('a refusal that left no receipt stops the run too, and says why in the block', async () => {
        const card = await openCard(), {door} = card;

        Neo.main.addon.ShellPlane.setupEffect = async () => ({ok: false, reason: 'Command failed: docker compose up\npulling the image\nno space left on device'});
        await card.press();

        expect(card.shown()).toEqual({button: 'Try again', line: 'No space left on device', title: 'Step 1 of 8 did not work'});
        expect(door.getReference('status-line').text, 'said once').toBe('');

        // one that gives no reason settles just the same
        Neo.main.addon.ShellPlane.setupEffect = async () => ({ok: false, reason: null});
        await card.press();
        expect(card.shown()).toEqual({button: 'Try again', line: 'The command failed and did not say why.', title: 'Step 1 of 8 did not work'});
        expect(door.run.active).toBe(false);

        // what it said was about that reading: a fresh one that knows of no failure takes it back
        await door.reevaluate('unused');
        expect(card.shown()).toMatchObject({button: 'Start', title: 'Start your institution'});

        card.close()
    });

    // a witness whose answer got lost, which never landed, or which was refused: which step runs again, and whether it writes twice
    for (const [name, flag, next] of [
        ['the witness was written and its answer got lost', 'dropAckAfterWrite', {action: 're-check',    button: 'Check again'}],
        ['neither the witness nor its answer landed',       'dropWrite',         {action: 're-check',    button: 'Check again'}],
        ['the plane refused the witness',                   'refuseWrite',       {action: 'write again', button: 'Save it again'}]
    ]) {
        test(`${name}: the run asks a person and writes nothing by itself`, async () => {
            const card = await openCard(), {door, world} = card;

            let writes = 0;

            world.onAddMemory = () => writes++;
            world[flag]       = true;
            await card.press();

            expect(card.effects().map(({effectId}) => effectId), 'each step once').toEqual(EFFECTS);
            expect(writes).toBe(1);
            expect(door.startState).toMatchObject(next);

            world[flag]       = false;
            world.recallLands = true;
            await card.press();

            if (flag === 'dropWrite') {
                // the search found nothing: a second attempt is the person's, and it's said before it's sent
                expect(writes).toBe(1);
                expect(door.startState).toMatchObject({action: 'write again', help: ''});
                await card.press();
                expect(writes, 'the first press warns').toBe(1);
                expect(door.getReference('start-help').text).toBe(SetupRun.decisions['write again'].confirm);
                await card.press()
            }

            expect(writes).toBe(flag === 'dropAckAfterWrite' ? 1 : 2);
            expect(world.rows, 'one row on the plane, whatever happened').toHaveLength(1);
            expect(card.shown().title).toBe('Your institution is running');

            card.close()
        })
    }

    test('closed in the middle and opened again: nothing runs by itself, the steps that are left stand there, and one press goes on', async () => {
        const first = await openCard(), {world} = first;

        world.failCompose = true;
        await first.press();
        first.close();
        world.failCompose = false;

        const second = await openCard({host: first});

        await new Promise(resolve => setTimeout(resolve, 30));
        expect(second.effects()).toEqual([]);
        expect(second.marks()).toMatchObject({'write-secrets': 'done', 'write-env': 'done', 'compose-up': 'failed', verify: 'open'});
        expect(second.shown()).toMatchObject({button: 'Try again'});

        world.recallLands = true;
        await second.press();
        expect(second.effects().map(({effectId}) => effectId)).toEqual(['compose-up', 'register-forge', 'start-wake-receiver', 'verify']);

        second.close()
    });

    // another window takes the wake-ups back before a later step, or before the very step that is now gone from the list
    for (const [refused, left] of [['compose-up', 6], ['start-wake-receiver', 3]]) {
        test(`an answer changed before ${refused}: main refuses it, nothing of the new input runs, and the steps stand there again with it`, async () => {
            const card = await openCard({onEffect: ({effectId}) =>
                effectId === refused && card.door.run.stepIds.length === 8 ? card.broker.answer(TRUSTED, {stepId: 'desktop-wake', answer: 'declined'}) : null
            });

            const {door, world} = card, shownWith = door.evaluation.fingerprint;

            await card.press();

            expect(card.effects().at(-1).effectId).toBe(refused);
            expect(card.record().receipts.map(({effectId}) => effectId), 'it never ran').not.toContain(refused);
            expect(door.evaluation.fingerprint).not.toBe(shownWith);
            expect(card.shown()).toMatchObject({button: 'Continue', line: `Something changed while it ran, so nothing more was started. ${left} of 7 steps are left.`});
            expect([door.run.active, door.minuteTimer, door.getReference('start-button').hidden, door.getReference('stop-button').hidden]).toEqual([false, null, false, true]);

            world.recallLands = true;
            await card.press();
            expect(card.shown().title).toBe('Your institution is running');

            card.close()
        })
    }

    test('a reading that fails while it waits stops the run with its reason, and the next press goes on from there', async () => {
        const card = await openCard(), {door, world} = card, {ShellPlane} = Neo.main.addon, {setupEvaluate} = ShellPlane;

        world.planeSilent        = true;
        ShellPlane.setupEvaluate = async () => ({ok: false, reason: 'Observation unavailable'});
        await card.press();

        expect(card.shown()).toEqual({button: 'Try again', line: 'Observation unavailable', title: 'Step 5 of 8 did not work'});
        expect([door.run.active, door.minuteTimer, door.getReference('start-button').hidden, door.getReference('fresh-run').hidden]).toEqual([false, null, false, true]);
        expect(card.effects().at(-1).effectId, 'nothing ran after the reading').toBe('register-forge');

        ShellPlane.setupEvaluate = setupEvaluate;
        world.planeSilent        = false;
        world.recallLands        = true;
        await card.press();
        expect(card.effects().map(({effectId}) => effectId), 'each effect once').toEqual(EFFECTS);
        expect(card.shown().title).toBe('Your institution is running');

        card.close()
    });

    test('it waits for an institution that is up and doesn\'t answer yet, and hands over when it never does', async () => {
        const card = await openCard(), {calls, world} = card, readings = () => calls.filter(([name]) => name === 'setupEvaluate').length;

        world.planeSilent = true;

        const before = readings();

        await card.press();

        expect(card.effects().map(({effectId}) => effectId), 'no step runs on top of an unanswered one').toEqual(['write-secrets', 'write-env', 'compose-up', 'register-forge']);
        expect(readings() - before).toBe(3);
        expect(card.door.startState).toMatchObject({action: 'run', button: 'Check again', chrome: 'Setup · Step 5 of 8 needs you', mark: 'asks', row: {id: 'served-plane'}});

        world.planeSilent = false;
        world.recallLands = true;
        await card.press();
        expect(card.effects().map(({effectId}) => effectId), 'each effect once').toEqual(EFFECTS);

        card.close()
    });

    test('a step that takes minutes says how many have passed: each step its own, a repeated reading goes on, and nothing counts afterwards', async () => {
        let drawn = 0, readings = [], release, card;

        const
            {prototype} = CreateContainer,
            {applyAsks} = prototype,
            hold        = new Set([0, 1]),
            held        = index => expect.poll(() => hold.has(index)).toBe(false),
            help        = () => card.door.getReference('start-help').text;

        card = await openCard({onEffect: async (request, index) => hold.delete(index) && new Promise(resolve => release = resolve)});
        mock.timers.enable({apis: ['Date', 'setInterval'], now: Date.now()});

        try {
            let run = card.press();

            await held(0);
            mock.timers.tick(59_000);
            expect(help()).toBe('');
            mock.timers.tick(121_000);
            expect(help()).toBe('3 min so far.');

            release();
            await held(1);
            expect(help()).toBe('');
            mock.timers.tick(60_000);
            card.door.controller.onStopClick();
            expect(help()).toBe('1 min so far. The steps after this one wait for you.');
            release();
            await run;

            // it is up and never answers: every reading belongs to the same step
            const {ShellPlane} = Neo.main.addon, {setupEvaluate} = ShellPlane;

            card.world.planeSilent   = true;
            ShellPlane.setupEvaluate = request => {
                mock.timers.tick(60_000);
                readings.push(help());
                return setupEvaluate(request)
            };
            await card.press();
            expect(readings).toEqual(['1 min so far.', '2 min so far. There is no answer yet. It looks again by itself.', '3 min so far. There is no answer yet. It looks again by itself.']);

            prototype.applyAsks = () => drawn++;
            mock.timers.tick(600_000);
            expect(drawn, 'the run has ended').toBe(0);
            prototype.applyAsks = applyAsks;

            hold.add(4);
            card.world.planeSilent = false;
            card.press();
            await held(4);
            prototype.applyAsks = () => drawn++;
            card.close();
            mock.timers.tick(600_000);
            expect(drawn, 'the card is gone').toBe(0);
            release()
        } finally {
            prototype.applyAsks = applyAsks;
            mock.timers.reset()
        }
    });

    test('another institution answers at the address: the run stops there and says whose it is', async () => {
        const card = await openCard({served: {id: 'somebody-else', dataRoot: '/app/.neo-ai-data'}}), readings = () => card.calls.filter(([name]) => name === 'setupEvaluate').length, before = readings();

        await card.press();

        expect(readings() - before, 'a no is read once more, not for a minute').toBe(1);

        expect(card.effects().map(({effectId}) => effectId)).not.toContain('start-wake-receiver');
        expect(card.shown()).toMatchObject({button: 'Try again', title: 'Step 5 of 8 did not work'});
        expect(card.shown().line).toContain('\'somebody-else\'');

        card.close()
    })
});

test.describe('AgentOS.util.SetupRun — where a run stands, from the rows alone', () => {
    const
        effect     = (id, status = 'pending', extra = {}) => ({id, kind: 'effect', effectId: id, status, ...extra}),
        evaluation = (steps, extra = {}) => ({fingerprint: 'shown', steps: [...steps, {id: 'done', kind: 'observation', status: 'unknown'}], ...extra}),
        listed     = evaluation([effect('first'), effect('second', 'pending', {waitsFor: 'first'})]),
        run        = SetupRun.begin(listed);

    test('a step whose input differs from the one shown stops the run', () => {
        expect(SetupRun.next({evaluation: listed, run})).toMatchObject({kind: 'run', row: {id: 'first'}});
        expect(SetupRun.next({evaluation: {...listed, fingerprint: 'another'}, run})).toMatchObject({kind: 'changed'})
    });

    test('a step the list did not hold stops the run, as another version or target of the recipe brings it', () => {
        expect(SetupRun.next({evaluation: evaluation([effect('new'), ...listed.steps.slice(0, 2)]), run})).toMatchObject({kind: 'changed', row: {id: 'new'}});

        const wasDone = SetupRun.begin(evaluation([effect('first', 'ok'), effect('second')]));

        expect(SetupRun.next({evaluation: listed, run: wasDone}), 'a step that was done and isn\'t any more').toMatchObject({kind: 'changed', row: {id: 'first'}})
    });

    test('a step that reads reconcile-required stops the run', () => {
        expect(SetupRun.next({evaluation: evaluation([effect('first', 'reconcile-required'), effect('second')]), run})).toMatchObject({kind: 'ask', row: {id: 'first'}})
    });

    test('only `run` runs by itself: another exit, an open question, or a step that ran in this press hands over', () => {
        const next = (row, ran) => SetupRun.next({evaluation: evaluation([row, effect('second')]), ran, run}).kind;

        expect(next(effect('first', 'pending', {exits: ['run']}))).toBe('run');
        expect(next(effect('first', 'pending', {exits: ['resume']}))).toBe('ask');
        expect(next(effect('first', 'failed', {exits: ['new-attempt']}))).toBe('ask');
        expect(next(effect('first', 'failed'))).toBe('run');
        expect(next(effect('first', 'failed'), ['first'])).toBe('failed');
        expect(next(effect('first', 'pending'), ['first'])).toBe('failed');
        expect(SetupRun.next({evaluation: evaluation([effect('first', 'pending', {waitsFor: 'preset'}), {id: 'preset', kind: 'question', status: 'pending'}]), run}).kind).toBe('ask');
        // a step nobody could read is read again before anything is done to it
        expect(next(effect('first', 'unknown'))).toBe('read')
    });

    test('the only time on the card is what this machine has measured: the full minutes since the running step began', () => {
        const
            running = [{rowId: 'compose-up'}, {rowId: 'served-plane', waiting: true}, {rowId: 'compose-up', stopping: true}].map(state => ({active: true, since: 0, ...state})),
            steps   = STEPS.map(id => EFFECTS.includes(id) ? effect(id) : {id, kind: 'observation', status: 'unknown'}),
            time    = /second|minute|hour|\d+ ?(s|min|h)\b/i,
            words   = (state, now) => Object.values(SetupRun.describe({confirming: {}, evaluation: evaluation(steps), now, run: state, unsettled: []})).filter(value => typeof value === 'string').join('\n');

        expect([words(null, 270_000), ...running.map(state => words(state, 59_999)), ...Object.values(SetupRun.stepWords)].join('\n')).not.toMatch(time);

        for (const state of running) {
            expect(words(state, 270_000)).toContain('4 min so far.');
            expect(words(state, 270_000).replace('4 min so far.', '')).not.toMatch(time)
        }
    })
});
