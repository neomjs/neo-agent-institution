import {setup} from '../../../../../setup.mjs';

setup({
    neoConfig: {allowVdomUpdatesInTests: true, useDomApiRenderer: true, unitTestMode: true},
    appConfig: {name: 'LocalModelsContainerTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect}               from '@playwright/test';
import Neo                          from '../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core                    from '../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                                   '../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import {
    describeConsentPrompt,
    renderConsentPromptDocument
} from '../../../../../../../harness/consentPrompt.mjs';
import {createFleetCapability}      from '../../../../../../../harness/fleetCapability.mjs';
import {installFleetBridge}         from '../../../../../../../apps/agentos/fleet/installFleetBridge.mjs';
import ModelLanes                   from '../../../../../../../apps/agentos/util/ModelLanes.mjs';
import LocalModelsContainer         from '../../../../../../../apps/agentos/view/system/LocalModelsContainer.mjs';
import {FLEET_CREDENTIAL_METHODS}   from '../../../../../../../node_modules/neo-agent-brain/ai/services/fleet/fleetLaunchContract.mjs';
import {
    createFleetWireOffer,
    createFleetWireRequest,
    createFleetWireResponse,
    FLEET_WIRE_METHODS,
    FLEET_WIRE_RESPONSE_STATES,
    inspectFleetWireResponse
} from 'neo-agent-brain/fleet-contract';

const
    embBytes  = Math.round(1.2 * 1024 ** 3),
    chatBytes = Math.round(15.7 * 1024 ** 3);

const setBridge = bridge => {
    globalThis.AgentOS                      = globalThis.AgentOS || {};
    globalThis.AgentOS.fleet                = globalThis.AgentOS.fleet || {};
    globalThis.AgentOS.fleet.registryBridge = bridge
};

const makeLoadedSnapshot = (overrides = {}) => ({
    applicable  : true,
    recordHealth: {status: 'ok', error: null},
    brokenRecord: false,
    lmsReachable: true,
    observedAt  : new Date().toISOString(),
    lanes       : {
        embedding: {
            enabled              : true,
            since                : null,
            model                : 'text-embedding-qwen3-embedding-8b',
            loaded               : true,
            memoryBytes          : embBytes,
            status               : 'idle',
            queued               : 0,
            lastUsedTime         : Date.now() - 10_000,
            pendingUnload        : false,
            loadedAgainstDecision: false
        },
        chat: {
            enabled              : true,
            since                : null,
            model                : 'google/gemma-4-26b-a4b',
            loaded               : true,
            memoryBytes          : chatBytes,
            status               : 'idle',
            queued               : 0,
            lastUsedTime         : Date.now() - 10_000,
            pendingUnload        : false,
            loadedAgainstDecision: false
        }
    },
    ...overrides
});

const createDeferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej });
    return {promise, reject, resolve}
};

const makeView = (config = {}) => Neo.create(LocalModelsContainer, {
    appName: 'LocalModelsContainerTest',
    ...config
});

test.describe('AgentOS.view.system.LocalModelsContainer — local embedding & chat model switches', () => {
    let origPollMs, origSettleMs, origWriteMs, origBridge;

    test.beforeEach(() => {
        origPollMs   = ModelLanes.pollMs;
        origSettleMs = ModelLanes.settleMs;
        origWriteMs  = ModelLanes.writeMs;
        origBridge   = globalThis.AgentOS?.fleet?.registryBridge ?? null;
        setBridge(null)
    });

    test.afterEach(() => {
        ModelLanes.pollMs   = origPollMs;
        ModelLanes.settleMs = origSettleMs;
        ModelLanes.writeMs  = origWriteMs;
        setBridge(origBridge)
    });

    test('renders live GiB state, accurate Chat copy, hung model in danger tone, and clears Loaded + buttons when Fleet stops answering', async () => {
        const view = makeView();

        try {
            // Without bridge: honest unknown with accurate copy and no live switches
            expect(view.getReference('lane-embedding-title').text).toBe('Embedding: finds memories and documents by meaning');
            expect(view.getReference('lane-chat-title').text).toBe('Chat: writes the summaries and answers questions');
            expect(view.getReference('lane-chat-cost').text).toBe('When off: questions fail, summaries wait. Catches up by itself once it is on again.');
            expect(view.getReference('lane-embedding-status').text).toBe('Unknown · no host connection available to read local models');
            expect(view.getReference('lane-embedding-switch').hidden).toBe(true);
            expect(view.getReference('lane-chat-switch').hidden).toBe(true);

            // Real data with healthy embedding + hung chat model
            let failRead = false;
            const snap   = makeLoadedSnapshot();
            snap.lanes.chat = {
                ...snap.lanes.chat,
                status      : 'processingPrompt',
                queued      : 1,
                lastUsedTime: Date.now() - 5 * 86_400_000
            };

            setBridge({
                getModelLaneState: async () => {
                    if (failRead) throw new Error('fleet down');
                    return structuredClone(snap)
                }
            });
            await view.refresh();

            expect(view.getReference('lane-embedding-status').text).toBe('Loaded · 1.2 GiB');
            expect(view.getReference('lane-embedding-row').cls).toContain('is-loaded');
            expect(view.getReference('lane-chat-status').text).toContain('Loaded, no answer since');
            expect(view.getReference('lane-chat-status').text).toContain('15.7 GiB');
            expect(view.getReference('lane-chat-row').cls).toContain('is-bad');
            expect(view.getReference('lane-chat-row').cls).not.toContain('is-loaded');
            expect(view.getReference('lane-chat-switch').hidden).toBe(false);
            expect(view.getReference('lane-chat-switch').disabled).toBe(false);
            expect(view.getReference('lane-chat-switch').text).toBe('Turn off');

            // When Fleet stops answering, Loaded clears immediately and live buttons disappear
            failRead = true;
            await view.refresh();

            expect(view.getReference('lane-embedding-status').text).toBe('Unknown · the host has not answered; asked again with the next snapshot');
            expect(view.getReference('lane-chat-status').text).toBe('Unknown · the host has not answered; asked again with the next snapshot');
            expect(view.getReference('lane-embedding-switch').hidden).toBe(true);
            expect(view.getReference('lane-chat-switch').hidden).toBe(true);

            // markUnanswered() (triggered by System Container on Fleet connection loss) also clears Loaded and buttons
            failRead = false;
            await view.refresh();
            expect(view.getReference('lane-embedding-switch').hidden).toBe(false);

            view.markUnanswered();
            expect(view.getReference('lane-embedding-status').text).toBe('Unknown · the host has not answered; asked again with the next snapshot');
            expect(view.getReference('lane-embedding-switch').hidden).toBe(true);
            expect(view.getReference('lane-chat-switch').hidden).toBe(true)
        } finally {
            view.destroy()
        }
    });

    test('RA-1: clicking Turn off sends no confirmed flag, lets fleetCapability render Brain impact prompt in consentPrompt, and replays confirmed: true on approval', async () => {
        const
            renderedSheets = [],
            wireRequests   = [],
            event          = {sender: 'trusted'};

        let hostState = makeLoadedSnapshot();

        const capability = createFleetCapability({
            bearerToken       : 'A'.repeat(43),
            confirmProvider   : async input => {
                renderedSheets.push(renderConsentPromptDocument(describeConsentPrompt({method: input.method, prompt: input.prompt})));
                return 'confirm'
            },
            createWireOffer   : createFleetWireOffer,
            createWireRequest : createFleetWireRequest,
            createWireResponse: createFleetWireResponse,
            credentialMethods : FLEET_CREDENTIAL_METHODS,
            fetchImpl         : async (_url, init) => {
                const req = JSON.parse(init.body);
                wireRequests.push(req);

                if (req.method === 'getModelLaneState') {
                    return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: structuredClone(hostState)})}
                }

                if (req.params?.confirmed !== true) {
                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            result: {
                                ok                  : false,
                                requiresConfirmation: true,
                                status              : 'confirmation-required',
                                reason              : 'confirmation-required',
                                lane                : req.params.lane,
                                enabled             : req.params.enabled,
                                asked               : {
                                    agentTitle         : null,
                                    command            : null,
                                    details            : 'Chat model (google/gemma-4-26b-a4b): On -> Off\nWhen off: Knowledge Base answers and session summaries using this LM Studio model wait or fail until it is on again.',
                                    hasHiddenCharacters: false,
                                    hiddenCodePoints   : [],
                                    kind               : 'model_lane',
                                    paths              : [],
                                    summary            : 'Chat model (google/gemma-4-26b-a4b): On -> Off — When off: Knowledge Base answers and session summaries using this LM Studio model wait or fail until it is on again.'
                                }
                            }
                        })
                    }
                }

                hostState.lanes[req.params.lane] = {
                    ...hostState.lanes[req.params.lane],
                    enabled      : req.params.enabled,
                    since        : new Date().toISOString(),
                    loaded       : false,
                    memoryBytes  : 0,
                    pendingUnload: false
                };

                return {
                    json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                        result: {ok: true, status: 'ok', changed: true, ...structuredClone(hostState)}
                    })
                }
            },
            getBrain           : async () => ({fleetPort: 9191, up: true}),
            inspectWireResponse: inspectFleetWireResponse,
            isTrustedSender    : candidate => candidate === event,
            responseStates     : FLEET_WIRE_RESPONSE_STATES,
            wireMethods        : FLEET_WIRE_METHODS
        });

        installFleetBridge({
            credentialIngress: 'shell',
            send             : request => capability.request(event, request)
        });

        const view = makeView();

        try {
            await expect.poll(() => view.getReference('lane-chat-status').text).toBe('Loaded · 15.7 GiB');

            await view.toggleLane('chat');

            // Renderer never supplied `confirmed`, sheet rendered Brain's model + off-impact prompt, main replayed with confirmed: true
            const setCalls = wireRequests.filter(req => req.method === 'setModelLaneState');
            expect(setCalls.map(req => req.params)).toEqual([
                {enabled: false, lane: 'chat'},
                {confirmed: true, enabled: false, lane: 'chat'}
            ]);
            expect(renderedSheets).toHaveLength(1);
            expect(renderedSheets[0]).toContain('Chat model (google/gemma-4-26b-a4b): On -&gt; Off');
            expect(renderedSheets[0]).toContain('Knowledge Base answers and session summaries using this LM Studio model wait or fail until it is on again.');

            expect(view.getReference('lane-chat-status').text).toContain('Off since today');
            expect(view.getReference('lane-chat-switch').text).toBe('Turn on');
            expect(view.getReference('lane-chat-notice').hidden).toBe(true)
        } finally {
            view.destroy()
        }
    });

    test('RA-4: transient notices expire automatically as soon as host state changes (unloading -> Off since, and timeout -> actual flip)', async () => {
        ModelLanes.pollMs   = 10;
        ModelLanes.settleMs = 30;
        ModelLanes.writeMs  = 30;

        // Case 1: "still unloading" notice vanishes when next poll reports "Off since today"
        const unloadingState = makeLoadedSnapshot();
        unloadingState.lanes.chat = {
            ...unloadingState.lanes.chat,
            enabled              : false,
            since                : new Date().toISOString(),
            loaded               : true,
            pendingUnload        : false,
            loadedAgainstDecision: true
        };

        let currentState = makeLoadedSnapshot();
        setBridge({
            getModelLaneState: async () => structuredClone(currentState),
            setModelLaneState: async () => {
                currentState = structuredClone(unloadingState);
                return {ok: true, status: 'ok', changed: true, ...structuredClone(currentState)}
            }
        });

        const view1 = makeView();

        try {
            await expect.poll(() => view1.getReference('lane-chat-status').text).toBe('Loaded · 15.7 GiB');
            await view1.toggleLane('chat');

            await expect.poll(() => view1.getReference('lane-chat-notice').text).toContain('still unloading the model');
            expect(view1.getReference('lane-chat-notice').hidden).toBe(false);

            // Host finishes unloading -> "Off since today" arrives -> stale "still unloading" notice MUST vanish!
            currentState.lanes.chat = {
                ...currentState.lanes.chat,
                loaded               : false,
                memoryBytes          : 0,
                loadedAgainstDecision: false
            };
            await view1.refresh();

            expect(view1.getReference('lane-chat-status').text).toContain('Off since today');
            expect(view1.getReference('lane-chat-notice').hidden).toBe(true);
            expect(view1.getReference('lane-chat-notice').text).toBe('')
        } finally {
            view1.destroy()
        }

        // Case 2: Write timeout ("nothing changed here") vanishes once host later reflects the change
        let pollState = makeLoadedSnapshot();
        setBridge({
            getModelLaneState: async () => structuredClone(pollState),
            setModelLaneState: () => new Promise(() => {})
        });

        const view2 = makeView();

        try {
            await expect.poll(() => view2.getReference('lane-chat-status').text).toBe('Loaded · 15.7 GiB');
            view2.toggleLane('chat');

            await expect.poll(() => view2.getReference('lane-chat-switch').disabled).toBe(false);
            expect(view2.getReference('lane-chat-notice').text).toBe('No answer from the host yet — nothing changed here. Asked again with the next snapshot.');

            // Confirmation happened right after the timeout -> next poll shows model is now Off -> stale notice vanishes!
            pollState.lanes.chat = {
                ...pollState.lanes.chat,
                enabled    : false,
                since      : new Date().toISOString(),
                loaded     : false,
                memoryBytes: 0
            };
            await view2.refresh();

            expect(view2.getReference('lane-chat-status').text).toContain('Off since today');
            expect(view2.getReference('lane-chat-notice').hidden).toBe(true);
            expect(view2.getReference('lane-chat-notice').text).toBe('')
        } finally {
            view2.destroy()
        }
    });

    test('RA-5: brokenRecord preserves disabled AND neo-disabled across repeated paints, and keyboard focus restores after switch finishes', async () => {
        const view = makeView({modelLaneState: makeLoadedSnapshot()});

        try {
            const
                embBtn  = view.getReference('lane-embedding-switch'),
                chatBtn = view.getReference('lane-chat-switch');

            // First paint with brokenRecord: true
            view.modelLaneState = makeLoadedSnapshot({brokenRecord: true, recordHealth: {status: 'broken', error: 'bad json'}});
            expect(view.getReference('record-warning').hidden).toBe(false);
            expect(embBtn.disabled).toBe(true);
            expect(chatBtn.disabled).toBe(true);
            expect(embBtn.cls).toContain('neo-disabled');
            expect(chatBtn.cls).toContain('neo-disabled');
            expect(embBtn.getVdomRoot().disabled).toBe(true);
            expect(chatBtn.getVdomRoot().disabled).toBe(true);

            // Second paint with brokenRecord STILL true (next poll): neo-disabled MUST NOT be stripped!
            view.modelLaneState = makeLoadedSnapshot({brokenRecord: true, recordHealth: {status: 'broken', error: 'bad json'}});
            expect(embBtn.disabled).toBe(true);
            expect(chatBtn.disabled).toBe(true);
            expect(embBtn.cls).toContain('neo-disabled');
            expect(chatBtn.cls).toContain('neo-disabled');
            expect(embBtn.getVdomRoot().cls).toContain('neo-disabled');
            expect(chatBtn.getVdomRoot().cls).toContain('neo-disabled');
            expect(embBtn.getVdomRoot().disabled).toBe(true);
            expect(chatBtn.getVdomRoot().disabled).toBe(true);

            // Focus restoration when switch re-enables after not-confirmed
            const
                gate       = createDeferred(),
                focusCalls = [];

            Neo.main = {DomAccess: {focus: () => {}}};
            embBtn.focus = opts => focusCalls.push(opts);
            setBridge({
                getModelLaneState: async () => makeLoadedSnapshot(),
                setModelLaneState: async () => gate.promise
            });

            await view.refresh();
            const togglePromise = view.toggleLane('embedding');
            expect(embBtn.disabled).toBe(true);
            expect(focusCalls).toHaveLength(0);

            gate.resolve({ok: false, status: 'not-confirmed'});
            await togglePromise;

            await expect.poll(() => focusCalls.length).toBe(1);
            expect(focusCalls[0]).toEqual({preventScroll: true});
            expect(view.getReference('lane-embedding-notice').text).toBe('Not confirmed — nothing changed.')
        } finally {
            delete Neo.main;
            view.destroy()
        }
    });

    test('handles applicable: false, non-optimistic pending->unloading->off transition, and unsupported servers', async () => {
        ModelLanes.pollMs = 15;

        let answer = {applicable: false, reason: 'not-applicable'};
        setBridge({getModelLaneState: async () => answer});

        const view = makeView();

        try {
            await expect.poll(() => view.getReference('not-applicable').hidden).toBe(false);
            expect(view.getReference('scope').text).toBe('this host');
            expect(view.getReference('rows').hidden).toBe(true);

            // Unsupported server reports update guidance
            const unsupportedErr = Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'});
            setBridge({getModelLaneState: async () => { throw unsupportedErr }});
            await view.refresh();
            expect(view.getReference('record-warning').hidden).toBe(false);
            expect(view.getReference('record-warning').text).toContain('Update the Fleet server');
            expect(view.getReference('lane-embedding-status').text).toBe('Unknown · this Fleet server does not report local model state');

            // Unreachable write immediately drops Loaded + live switches
            setBridge({
                getModelLaneState: async () => makeLoadedSnapshot(),
                setModelLaneState: async () => {
                    throw Object.assign(new Error('fleet: request transport failed'), {fleetConnectionState: 'unreachable'})
                }
            });
            await view.refresh();
            expect(view.getReference('lane-chat-switch').hidden).toBe(false);

            await view.toggleLane('chat');
            expect(view.getReference('lane-chat-switch').hidden).toBe(true);
            expect(view.getReference('lane-chat-status').text).toBe('Unknown · the host has not answered; asked again with the next snapshot');
            expect(view.getReference('lane-chat-notice').text).toContain('unreachable')
        } finally {
            view.destroy()
        }
    })
});
