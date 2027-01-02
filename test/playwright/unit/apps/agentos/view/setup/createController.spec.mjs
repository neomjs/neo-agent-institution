import {setup} from '../../../../../setup.mjs';

setup({
    neoConfig: {allowVdomUpdatesInTests: true, useDomApiRenderer: true, unitTestMode: true},
    appConfig: {name: 'SetupCreateControllerTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect}    from '@playwright/test';
import Neo               from '../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core         from '../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                        '../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import BaseContainer     from '../../../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import StateProvider     from '../../../../../../../node_modules/neo.mjs/src/state/Provider.mjs';
import {resolveCallback} from '../../../../../../../node_modules/neo.mjs/src/util/Function.mjs';
import CreateContainer   from '../../../../../../../apps/agentos/view/setup/CreateContainer.mjs';
import CreateController  from '../../../../../../../apps/agentos/view/setup/CreateController.mjs';
import {MACHINES, TRUSTED, pinnedSetupHost} from '../../../../../fixture/pinnedSetupHost.mjs';

const
    HOST           = await pinnedSetupHost({machine: MACHINES.laptop}),
    COLD           = (await HOST.broker.evaluate(TRUSTED, {})).evaluation,
    PRESETS        = (await HOST.broker.presets(TRUSTED, {})).presets,
    PROBE          = (await HOST.broker.probe(TRUSTED, {})).probe,
    coldEvaluation = () => structuredClone(COLD),
    settle         = () => new Promise(resolve => setTimeout(resolve, 0));

function stubShell(replies = {}) {
    const calls = [];

    Neo.ns('Neo.main.addon', true).ShellPlane = Object.fromEntries(
        ['setupAnswer', 'setupCredential', 'setupEffect', 'setupEvaluate', 'setupOpenDocker', 'setupPresets', 'setupProbe'].map(name => [name, async request => {
            calls.push([name, request]);

            const reply = replies[name];

            return typeof reply === 'function' ? reply(request) : (reply ?? {ok: false, reason: 'no-shell'})
        }])
    );

    return calls
}

function createDoor() {
    const host = Neo.create(BaseContainer, {
        windowId     : 7,
        stateProvider: {module: StateProvider, data: {
            setupProgress: {blocking: null, next: null, ok: null, total: null},
            setupRun     : {dataRoot: null, decisions: null, manualActions: null, planeId: null, preset: null, recipeVersion: null, runId: null}
        }},
        items        : [{module: CreateContainer, reference: 'create-door'}]
    });

    const door = host.getReference('create-door');

    return {host, door, controller: door.controller}
}

test.describe('AgentOS.view.setup.CreateController — controller attachment, handler resolution, shim parity, and teardown', () => {
    test.afterEach(() => {
        delete Neo.main?.addon?.ShellPlane
    });

    test('attaches CreateController on construction, drives initial refresh, and owns ticket sequencing state', async () => {
        const calls = stubShell({
            setupEvaluate: {ok: true, evaluation: coldEvaluation()},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS}
        });

        const {host, door, controller} = createDoor();

        expect(controller).toBeInstanceOf(CreateController);
        expect(controller.className).toBe('AgentOS.view.setup.CreateController');
        expect(controller.component).toBe(door);
        expect(controller.windowId).toBe(7);
        expect(Object.hasOwn(door, 'ticketSeq')).toBe(false);
        expect(Object.hasOwn(door, 'admittedTicket')).toBe(false);

        await settle();

        expect(calls.map(([name]) => name)).toEqual(['setupEvaluate', 'setupProbe', 'setupPresets']);
        expect(calls.every(([, request]) => request.windowId === 7)).toBe(true);
        expect(controller.ticketSeq).toBe(1);
        expect(controller.admittedTicket).toBe(1);
        expect(door.store.getCount()).toBe(COLD.steps.length);

        host.destroy()
    });

    test('resolves child button handlers and StepList itemClick directly on CreateController', async () => {
        const calls = stubShell({
            setupEvaluate: {ok: true, evaluation: coldEvaluation()},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS}
        });

        const {host, door, controller} = createDoor();

        await settle();

        const buttonRefs = [
            ['credential-button',    'onCredentialClick'],
            ['details-toggle',       'onDetailsClick'],
            ['docker-action-button', 'onDockerActionClick'],
            ['fresh-run-button',     'onFreshRunClick'],
            ['other-choices-toggle', 'onOtherChoicesClick'],
            ['project-button',       'onProjectPastedClick'],
            ['provider-key-button',  'onProviderKeyClick'],
            ['read-again-button',    'onReadAgainClick'],
            ['start-button',         'onStartClick'],
            ['token-change',         'onChangeClick'],
            ['use-button',           'onUseClick'],
            ['wake-decline-button',  'onWakeDeclineClick'],
            ['wake-enable-button',   'onWakeEnableClick'],
            ['where-change',         'onChangeClick']
        ];

        for (const [ref, handlerName] of buttonRefs) {
            const
                button   = door.getReference(ref),
                resolved = resolveCallback(button.handler, button);

            expect(button.handler, `${ref} declares controller handler`).toBe(handlerName);
            expect(resolved.scope, `${ref} resolves scope to CreateController`).toBe(controller);
            expect(resolved.fn,    `${ref} resolves method on CreateController`).toBe(controller[handlerName])
        }

        // Firing through actual button callHandler mutates state via CreateController
        const detailsBtn = door.getReference('details-toggle');

        detailsBtn.callHandler({component: detailsBtn});
        expect(door.detailsOpen).toBe(true);
        expect(door.getReference('step-list').hidden).toBe(false);
        expect(detailsBtn.text).toBe('Hide details');

        // StepList itemClick resolves through CreateController#onStepClick
        const stepList = door.getReference('step-list');

        stepList.fire('itemClick', {action: 're-read', record: door.store.get('placement')});
        await settle();
        expect(calls.filter(([name]) => name === 'setupEvaluate').length).toBe(2);

        host.destroy()
    });

    test('resolves PresetCardsContainer up.onPresetClick through CreateContainer shim into CreateController', async () => {
        const answered = coldEvaluation();

        answered.steps[answered.steps.findIndex(step => step.id === 'preset')] = {
            id: 'preset', kind: 'question', status: 'ok', reason: 'consented',
            summary: 'preset summary', answer: 'hosted', consentedAt: '2026-10-02T10:22:00.000Z'
        };

        const calls = stubShell({
            setupEvaluate: {ok: true, evaluation: coldEvaluation()},
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS},
            setupAnswer  : {ok: true, evaluation: answered}
        });

        const {host, door, controller} = createDoor();

        await settle();

        const otherChoicesBtn = door.getReference('other-choices-toggle');

        otherChoicesBtn.callHandler({component: otherChoicesBtn});

        const
            chooseBtn = door.getReference('presets').items[0].items[4],
            spied     = [],
            original  = controller.onPresetClick.bind(controller);

        controller.onPresetClick = data => {
            spied.push(data?.component?.presetId);
            return original(data)
        };

        expect(chooseBtn.handler).toBe('up.onPresetClick');
        chooseBtn.callHandler({component: chooseBtn});
        await settle();

        expect(spied).toEqual(['hosted']);
        expect(calls.filter(([name]) => name === 'setupAnswer')).toEqual([['setupAnswer', {answer: 'hosted', stepId: 'preset', windowId: 7}]]);
        expect(door.store.get('preset').answer).toBe('hosted');

        host.destroy()
    });

    test('direct-call shims on CreateContainer forward identically to CreateController methods', () => {
        stubShell();

        const {host, door, controller} = createDoor();

        const forwarded = [];

        const shims = [
            ['onChangeClick',       [{component: {askId: 'token'}}]],
            ['onCredentialClick',   ['provider-key']],
            ['onDockerActionClick', []],
            ['onFreshRunClick',     []],
            ['onOtherChoicesClick', []],
            ['onPresetClick',       [{component: {presetId: 'hosted'}}]],
            ['onProjectPastedClick', []],
            ['onReadAgainClick',    []],
            ['onStartClick',        []],
            ['onStepClick',         [{action: 're-read', record: {id: 'placement'}}]],
            ['onWakeDeclineClick',  []],
            ['onWakeEnableClick',   []],
            ['reevaluate',          ['lead']],
            ['runEffect',           ['write-secrets', true]]
        ];

        for (const [name, args] of shims) {
            const sentinel = Symbol(name);

            controller[name] = (...received) => {
                forwarded.push([name, received]);
                return sentinel
            };

            expect(door[name](...args), `${name} returns controller result`).toBe(sentinel)
        }

        expect(forwarded).toEqual(shims);

        host.destroy()
    });

    test('teardown destroys CreateController and invalidates in-flight shell replies without mutating destroyed state', async () => {
        const releases = [];

        stubShell({
            setupEvaluate: () => new Promise(resolve => releases.push(() => resolve({ok: true, evaluation: coldEvaluation()}))),
            setupProbe   : {ok: true, probe: PROBE},
            setupPresets : {ok: true, presets: PRESETS}
        });

        const {host, door, controller} = createDoor();

        expect(controller.ticketSeq).toBe(1);
        expect(controller.isCurrent(1)).toBe(true);

        host.destroy();

        expect(door.isDestroyed).toBe(true);
        expect(controller.isDestroyed).toBe(true);
        expect(controller.isCurrent(1)).toBe(false);
        expect(controller.isCurrent(Number.MAX_SAFE_INTEGER)).toBe(false);

        // Resolving the pending evaluation after teardown must be a clean no-op
        releases.forEach(release => release());
        await settle();

        expect(door.evaluation).toBe(null)
    });

    test('Docker gate polling starts only while gated, avoids overlapping polls, clears automatically when Docker answers, and cleans up on teardown', async () => {
        const
            missingHost = await pinnedSetupHost({machine: MACHINES.laptop, dockerState: 'missing'}),
            missingEval = (await missingHost.broker.evaluate(TRUSTED, {})).evaluation,
            missingProbe = (await missingHost.broker.probe(TRUSTED, {})).probe;

        let dockerReady = false,
            holdSecond  = false,
            releasePoll = null,
            evalCount   = 0;

        stubShell({
            setupEvaluate: () => {
                evalCount += 1;

                if (holdSecond && evalCount === 2) {
                    return new Promise(resolve => {
                        releasePoll = () => resolve({ok: true, evaluation: structuredClone(missingEval)})
                    })
                }

                return {ok: true, evaluation: structuredClone(dockerReady ? COLD : missingEval)}
            },
            setupProbe  : () => ({ok: true, probe: structuredClone(dockerReady ? PROBE : missingProbe)}),
            setupPresets: {ok: true, presets: PRESETS}
        });

        const {host, door, controller} = createDoor();

        // Default poll interval stays well inside AC-2's 10-second recovery window.
        expect(controller.dockerPollIntervalMs).toBeLessThanOrEqual(5000);
        controller.dockerPollIntervalMs = 25;
        holdSecond = true;

        await settle();

        expect(door.dockerGateActive).toBe(true);
        expect(controller.dockerPollTimer).not.toBe(null);

        // Wait past multiple interval ticks while the second poll is held: in-flight guard blocks overlap.
        await new Promise(resolve => setTimeout(resolve, 90));
        expect(evalCount).toBe(2);
        expect(controller.dockerPollInFlight).toBe(true);

        // Release the in-flight poll and flip Docker to running: the next tick clears the gate and stops polling.
        dockerReady = true;
        releasePoll();

        await expect.poll(() => door.dockerGateActive, {timeout: 2000}).toBe(false);
        expect(controller.dockerPollTimer).toBe(null);
        expect(door.getReference('docker-gate').hidden).toBe(true);
        expect(door.getReference('questions').hidden).toBe(false);

        const settledCount = evalCount;

        await new Promise(resolve => setTimeout(resolve, 80));
        expect(evalCount, 'polling stops once Docker answers').toBe(settledCount);

        host.destroy();

        // Teardown while actively gated clears the interval timer immediately.
        dockerReady = false;
        holdSecond  = false;

        const second = createDoor();

        second.controller.dockerPollIntervalMs = 25;
        await settle();
        expect(second.controller.dockerPollTimer).not.toBe(null);

        second.host.destroy();
        const countAtDestroy = evalCount;

        expect(second.controller.dockerPollTimer == null).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 80));
        expect(evalCount, 'destroyed controller triggers zero further polls').toBe(countAtDestroy)
    })
});
