import {setup} from '../../../../../../setup.mjs';

setup({
    appConfig: {
        name: 'SeatConversationContainerTest'
    }
});

import {test, expect}         from '@playwright/test';
import Neo                    from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core              from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import ConversationContainer       from '../../../../../../../../apps/agentos/view/fleet/conversation/Container.mjs';
import ConversationInterrupt       from '../../../../../../../../apps/agentos/view/fleet/conversation/Interrupt.mjs';
import ConversationMessageView     from '../../../../../../../../apps/agentos/view/fleet/conversation/MessageView.mjs';
import EngineInterruptPart         from '../../../../../../../../node_modules/neo.mjs/src/chat/part/Interrupt.mjs';
import FleetLifecycleIntentAdapter from '../../../../../../../../apps/agentos/util/FleetLifecycleIntentAdapter.mjs';
import PlanPartComponent           from '../../../../../../../../apps/agentos/view/fleet/conversation/PlanPartComponent.mjs';
import {installFleetBridge}    from '../../../../../../../../apps/agentos/fleet/installFleetBridge.mjs';
import {
    createFleetWireResponse,
    FLEET_WIRE_RESPONSE_STATES
} from 'neo-agent-brain/fleet-contract';

/**
 * @summary Builds a controllable in-memory Fleet bridge fake for `listTranscripts`,
 * `readTranscript`, and `openSeatStream` with explicit emit and close tracking per seat.
 * @param {Object} [config={}]
 * @returns {Object}
 */
function createMockConversationBridge({sessionsBySeat = {}, entriesBySession = {}} = {}) {
    const
        closedStreams = [],
        openCalls     = [],
        readCalls     = [],
        streams       = new Map();

    const bridge = {
        async listTranscripts({agentId}) {
            return {
                agentId,
                sessions: structuredClone(sessionsBySeat[agentId] ?? [])
            }
        },
        async readTranscript({agentId, before = null, limit = 100, sessionId}) {
            readCalls.push({agentId, before, limit, sessionId});

            const all = structuredClone(entriesBySession[sessionId] ?? []);
            let slice;

            if (Number.isInteger(before)) {
                const earlier = all.filter(entry => entry.seq < before);

                slice = earlier.slice(-limit);
                return {
                    agentId,
                    entries : slice,
                    firstSeq: slice[0]?.seq ?? null,
                    hasMore : earlier.length > slice.length,
                    lastSeq : slice.at(-1)?.seq ?? null,
                    sessionId
                }
            }

            slice = all.slice(-limit);

            return {
                agentId,
                entries : slice,
                firstSeq: slice[0]?.seq ?? null,
                hasMore : all.length > slice.length,
                lastSeq : slice.at(-1)?.seq ?? null,
                sessionId
            }
        },
        openSeatStream(seatId, {after = 0, onEvent, sessionId = null} = {}) {
            const entry = {after, closed: false, onEvent, seatId, sessionId};

            openCalls.push({after, seatId, sessionId});
            streams.set(seatId, entry);

            return {
                close() {
                    if (entry.closed) return;
                    entry.closed = true;
                    closedStreams.push({after, seatId, sessionId})
                }
            }
        }
    };

    return {
        bridge,
        closedStreams,
        emit(seatId, frame) {
            const target = streams.get(seatId);

            // Intentionally allow emitting even after close to verify controller fencing!
            target?.onEvent?.({
                kind: 'seat-stream',
                seatId,
                ...frame
            })
        },
        openCalls,
        readCalls,
        streams
    }
}

/**
 * @summary Waits for pending microtasks and a single macrotask turn so async controller loads settle.
 * @returns {Promise<void>}
 */
const settle = () => new Promise(resolve => setTimeout(resolve, 15));

test.describe('AgentOS.view.fleet.conversation.Container', () => {
    test('renders honest non-active states for no-selection, unsupported protocol, stopped seat, and running seat without a session', async () => {
        const
            mock = createMockConversationBridge({
                sessionsBySeat: {'acp-idle': []}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                provider = pane.getStateProvider(),
                list     = pane.getReference('message-list');

            // Single-store invariant: MessageList binds directly to StateProvider's one Messages store
            expect(list.store).toBe(provider.getStore('messages'));
            expect(provider.getData('viewState')).toBe('no-selection');
            expect(provider.getData('statusHeadline')).toContain('Select');

            // 1. Agent that doesn't speak the protocol
            pane.record = {
                agentId    : 'ada-desktop',
                displayName: 'Ada',
                harnessType: 'claude-desktop',
                state      : 'ok'
            };
            await settle();

            expect(provider.getData('viewState')).toBe('unsupported-protocol');
            expect(provider.getData('statusHeadline')).toContain('Ada');
            expect(provider.getData('statusDetail')).toContain('Claude');
            expect(provider.getData('statusNextStep')).toContain('Next step');
            expect(mock.openCalls).toHaveLength(0);

            // 2. Stopped ACP seat
            pane.record = {
                agentId    : 'phoebe-stopped',
                displayName: 'Phoebe',
                harnessType: 'acp',
                state      : 'off'
            };
            await settle();

            expect(provider.getData('viewState')).toBe('stopped');
            expect(provider.getData('statusHeadline')).toContain('Phoebe is stopped');
            expect(provider.getData('statusNextStep').toLowerCase()).toContain('start phoebe');
            expect(mock.openCalls).toHaveLength(0);

            // 3. Running ACP seat without a session yet (still subscribes live so first turn activates it)
            pane.record = {
                agentId    : 'acp-idle',
                displayName: 'Iris',
                harnessType: 'acp',
                state      : 'ok'
            };
            await settle();

            expect(provider.getData('viewState')).toBe('no-session');
            expect(provider.getData('statusHeadline')).toContain('Iris has no session yet');
            expect(provider.getData('statusNextStep')).toContain('Next step');
            expect(mock.openCalls).toEqual([{after: 0, seatId: 'acp-idle', sessionId: null}]);

            // Live arrival transitions the no-session seat directly into active conversation
            mock.emit('acp-idle', {
                data : {after: 0, seatId: 'acp-idle', sessionId: 'sess-new'},
                event: 'ready'
            });
            mock.emit('acp-idle', {
                data : {
                    baseSeq  : 0,
                    kind     : 'message',
                    offset   : 0,
                    role     : 'agent',
                    seatId   : 'acp-idle',
                    sessionId: 'sess-new',
                    text     : 'Session started live!',
                    totalLen : 21,
                    turn     : 1
                },
                event: 'chunk'
            });

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('liveStatus')).toBe('live');
            expect(provider.getStore('messages').count).toBe(1);
            expect(provider.getStore('messages').getAt(0).parts[0].text).toBe('Session started live!')
        } finally {
            pane.destroy()
        }
    });

    test('AC-4: switching selected agents closes the prior stream and ignores late frames from the previous seat', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-a': [
                        {agentId: 'seat-a', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-a', text: 'History from seat A.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                        {agentId: 'seat-a', kind: 'turn_end', seq: 2, sessionId: 'sess-a', stopReason: 'end_turn', ts: '2027-01-01T12:00:01.000Z', turn: 1}
                    ],
                    'sess-b': [
                        {agentId: 'seat-b', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-b', text: 'History from seat B.', ts: '2027-01-01T12:05:00.000Z', turn: 1},
                        {agentId: 'seat-b', kind: 'turn_end', seq: 2, sessionId: 'sess-b', stopReason: 'end_turn', ts: '2027-01-01T12:05:01.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    'seat-a': [{sessionId: 'sess-a', title: 'Seat A session'}],
                    'seat-b': [{sessionId: 'sess-b', title: 'Seat B session'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const store = pane.getStateProvider().getStore('messages');

            pane.record = {agentId: 'seat-a', displayName: 'Seat A', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(store.count).toBe(1);
            expect(store.getAt(0).parts[0].text).toBe('History from seat A.');

            // Switch to seat B while seat A keeps emitting live chunks and entries
            pane.record = {agentId: 'seat-b', displayName: 'Seat B', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(mock.closedStreams.some(call => call.seatId === 'seat-a')).toBe(true);

            // Seat A emits late frames after switch — every single one must be discarded!
            mock.emit('seat-a', {
                data : {baseSeq: 2, kind: 'message', offset: 0, role: 'agent', seatId: 'seat-a', sessionId: 'sess-a', text: 'STALE LEAK FROM SEAT A', totalLen: 22, turn: 2},
                event: 'chunk'
            });
            mock.emit('seat-a', {
                data : {
                    entries  : [{agentId: 'seat-a', kind: 'message', role: 'agent', seq: 3, sessionId: 'sess-a', text: 'STALE ENTRY FROM SEAT A', ts: '2027-01-01T12:06:00.000Z', turn: 2}],
                    fromSeq  : 3,
                    seatId   : 'seat-a',
                    sessionId: 'sess-a',
                    toSeq    : 3
                },
                event: 'entries'
            });

            // Seat B emits its own live chunk
            mock.emit('seat-b', {
                data : {baseSeq: 2, kind: 'message', offset: 0, role: 'agent', seatId: 'seat-b', sessionId: 'sess-b', text: 'Live from seat B.', totalLen: 17, turn: 2},
                event: 'chunk'
            });

            const allText = store.items.flatMap(rec => rec.parts.map(p => p.text ?? '')).join(' | ');

            expect(allText).toContain('History from seat B.');
            expect(allText).toContain('Live from seat B.');
            expect(allText).not.toContain('seat A');
            expect(allText).not.toContain('SEAT A')
        } finally {
            pane.destroy()
        }
    });

    test('reachStart prepends older history via a second reducer without duplicating records, and gap reconnects from cursor', async () => {
        // Build 12 turns so the newest page (pageLimit=24 -> 8 turns = 16 messages) overflows the
        // 400px viewport and keeps scrollTop below reachStartThreshold until the reader scrolls up.
        const entries = [];
        let seq = 0;

        for (let turn = 1; turn <= 12; turn++) {
            const baseTs = Date.UTC(2027, 0, 1, 11, turn, 0);

            entries.push(
                {agentId: 'ada', kind: 'message', role: 'user', seq: ++seq, sessionId: 'sess-paged', text: `Turn ${turn} prompt`, ts: new Date(baseTs).toISOString(), turn},
                {agentId: 'ada', kind: 'message', role: 'agent', seq: ++seq, sessionId: 'sess-paged', text: `Turn ${turn} reply`, ts: new Date(baseTs + 1000).toISOString(), turn},
                {agentId: 'ada', kind: 'turn_end', seq: ++seq, sessionId: 'sess-paged', stopReason: 'end_turn', ts: new Date(baseTs + 2000).toISOString(), turn}
            )
        }

        const
            mock = createMockConversationBridge({
                entriesBySession: {'sess-paged': entries},
                sessionsBySeat  : {ada: [{sessionId: 'sess-paged', title: 'Paged session'}]}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                pageLimit       : 24,
                reconnectDelayMs: 0
            });

        try {
            const
                controller = pane.getController(),
                store      = pane.getStateProvider().getStore('messages');

            pane.record = {agentId: 'ada', displayName: 'Ada', harnessType: 'acp', state: 'ok'};
            await settle();

            // Initial load read the newest 24 entries (turns 5..12 = 16 messages) and did NOT fetch earlier yet
            expect(store.count).toBe(16);
            expect(store.getAt(0).parts[0].text).toBe('Turn 5 prompt');
            expect(store.getAt(store.count - 1).parts[0].text).toBe('Turn 12 reply');
            expect(pane.getStateProvider().getData('hasMoreHistory')).toBe(true);

            // Simulate MessageList reachStart -> prepends turns 1..4 in front via second reducer + temp store
            const prepended = await controller.onReachStart();

            expect(prepended).toBe(true);
            expect(store.count).toBe(24);
            expect(store.getAt(0).parts[0].text).toBe('Turn 1 prompt');
            expect(store.getAt(1).parts[0].text).toBe('Turn 1 reply');
            expect(store.getAt(8).parts[0].text).toBe('Turn 5 prompt');
            expect(store.getAt(store.count - 1).parts[0].text).toBe('Turn 12 reply');
            expect(pane.getStateProvider().getData('hasMoreHistory')).toBe(false);

            // Trigger a gap frame on live stream -> closes and reopens from last committed seq (36)
            mock.emit('ada', {data: {from: 37, gap: true}, event: 'gap'});

            expect(mock.openCalls).toEqual([
                {after: 36, seatId: 'ada', sessionId: 'sess-paged'},
                {after: 36, seatId: 'ada', sessionId: 'sess-paged'}
            ]);

            // Deliver overlapping seq 36 + new seq 37 after reconnect -> zero duplicates
            mock.emit('ada', {data: {after: 36, seatId: 'ada', sessionId: 'sess-paged'}, event: 'ready'});
            mock.emit('ada', {
                data: {
                    entries: [
                        entries.at(-1),
                        {agentId: 'ada', kind: 'message', role: 'agent', seq: 37, sessionId: 'sess-paged', text: 'Post-gap message', ts: '2027-01-01T12:30:00.000Z', turn: 13}
                    ],
                    fromSeq  : 36,
                    seatId   : 'ada',
                    sessionId: 'sess-paged',
                    toSeq    : 37
                },
                event: 'entries'
            });

            expect(store.count).toBe(25);
            expect(store.getAt(store.count - 1).parts[0].text).toBe('Post-gap message')
        } finally {
            pane.destroy()
        }
    });

    test('PlanPartComponent and Engine-backed ConversationInterrupt render clean VDOM without raw JSON', () => {
        const
            planCmp = Neo.create(PlanPartComponent, {
                expanded: true,
                part    : {
                    entries : [
                        {content: 'Inspect translator', priority: 'high', status: 'completed'},
                        {content: 'Verify UI states', status: 'in_progress'}
                    ],
                    id      : 'plan-1',
                    planType: 'items',
                    type    : 'plan'
                }
            }),
            interruptCmp = Neo.create(ConversationInterrupt, {
                part: {
                    id        : 'perm-1',
                    message   : 'execute: npm run test-unit',
                    resolution: {
                        decidedAt : '2027-01-01T12:00:05.000Z',
                        decidedBy : '@tobiu',
                        option    : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
                        outcome   : 'selected',
                        resolvedAt: '2027-01-01T12:00:05.000Z'
                    },
                    type: 'interrupt'
                }
            });

        try {
            const
                planVdom      = planCmp.getVdomRoot(),
                detailsSlot   = interruptCmp.getReference('details'),
                resolutionCmp = detailsSlot?.items?.[0],
                resCn         = resolutionCmp?.vdom?.cn ?? [];

            expect(planVdom.cn[0].cn[2].text).toBe('1/2 done');
            expect(planVdom.cn[1].cn[0].cn).toHaveLength(2);
            expect(planVdom.cn[1].cn[0].cn[0].cn[1].text).toBe('Inspect translator');

            expect(interruptCmp instanceof EngineInterruptPart).toBe(true);
            expect(interruptCmp.getReference('prompt')?.vdom?.cn?.[1]?.text).toBe('execute: npm run test-unit');
            expect(resCn[0]?.text).toBe('Allow once · by @tobiu');
            expect(resCn[1]?.tag).toBe('time');
            expect(resCn[1]?.datetime).toBe('2027-01-01T12:00:05.000Z');
            expect(resCn[1]?.text).toBeTruthy();
            expect(interruptCmp.getReference('actions')?.hidden).toBe(true)
        } finally {
            planCmp.destroy();
            interruptCmp.destroy()
        }
    });

    test('ConversationMessageView uses Prompt for unstamped user turns, agent name for assistant cards, and renders failed turn reasons', () => {
        const view = Neo.create(ConversationMessageView, {
            agentName: 'Alpha',
            record   : {
                createdAt: '2027-01-01T12:00:00.000Z',
                id       : 'm-cockpit',
                metadata : {source: 'cockpit'},
                parts    : [{id: 'p1', text: 'Run checks', type: 'text'}],
                role     : 'user',
                status   : 'complete'
            }
        });

        try {
            const
                roleCmp  = view.getReference('role'),
                errorCmp = view.getReference('error');

            expect(roleCmp.text).toBe('Cockpit');
            expect(view.cls).toContain('fm-conversation-origin-cockpit');
            expect(view.vdom['data-origin']).toBe('cockpit');
            expect(view.partModules.plan.module).toBe(PlanPartComponent);
            expect(view.partModules.interrupt.module).toBe(ConversationInterrupt);
            expect(view.partModules.text).toBeTruthy();
            expect(errorCmp.hidden).toBe(true);

            // Legacy source: 'operator' stays in the cockpit bucket
            view.record = {
                createdAt: '2027-01-01T12:01:00.000Z',
                id       : 'm-operator',
                metadata : {author: '@tobiu', source: 'operator'},
                parts    : [{id: 'p2', text: 'Check PR', type: 'text'}],
                role     : 'user',
                status   : 'complete'
            };
            expect(roleCmp.text).toBe('Cockpit · @tobiu');
            expect(view.cls).toContain('fm-conversation-origin-cockpit');
            expect(view.vdom['data-origin']).toBe('cockpit');

            // Wake turn swaps styling & label distinctly
            view.record = {
                createdAt: '2027-01-01T12:02:00.000Z',
                id       : 'm-wake',
                metadata : {author: '@neo-opus-ada', source: 'wake'},
                parts    : [{id: 'p3', text: 'Review notice', type: 'text'}],
                role     : 'user',
                status   : 'complete'
            };
            expect(roleCmp.text).toBe('Wake · @neo-opus-ada');
            expect(view.cls).toContain('fm-conversation-origin-wake');
            expect(view.cls).not.toContain('fm-conversation-origin-cockpit');
            expect(view.vdom['data-origin']).toBe('wake');

            // Unstamped user turn uses neutral 'Prompt' instead of guessing 'You'
            view.record = {
                createdAt: '2027-01-01T12:03:00.000Z',
                id       : 'm-plain',
                metadata : {},
                parts    : [{id: 'p4', text: 'Plain turn', type: 'text'}],
                role     : 'user',
                status   : 'complete'
            };
            expect(roleCmp.text).toBe('Prompt');
            expect(view.cls).not.toContain('fm-conversation-origin-wake');
            expect(view.vdom['data-origin']).toBeUndefined();

            // Assistant card shows the agent's own name and surfaces failed turn reason even with zero parts
            view.record = {
                createdAt: '2027-01-01T12:04:00.000Z',
                id       : 'm-fail-empty',
                metadata : {error: {code: 'error', message: 'Upstream model timed out after 30s'}},
                parts    : [],
                role     : 'assistant',
                status   : 'failed'
            };
            expect(roleCmp.text).toBe('Alpha');
            expect(errorCmp.hidden).toBe(false);
            expect(errorCmp.text).toBe('Upstream model timed out after 30s');

            // Failed turn WITH prior text also shows its failure reason
            view.record = {
                createdAt: '2027-01-01T12:05:00.000Z',
                id       : 'm-fail-after-text',
                metadata : {error: {code: 'error', message: 'HTTP 429 rate limit exceeded'}},
                parts    : [{id: 'p5', text: 'Partial answer before error.', type: 'text'}],
                role     : 'assistant',
                status   : 'failed'
            };
            expect(roleCmp.text).toBe('Alpha');
            expect(errorCmp.hidden).toBe(false);
            expect(errorCmp.text).toBe('HTTP 429 rate limit exceeded');

            // Successful assistant card hides the error banner
            view.record = {
                createdAt: '2027-01-01T12:06:00.000Z',
                id       : 'm-ok',
                metadata : {},
                parts    : [{id: 'p6', text: 'Clean finish.', type: 'text'}],
                role     : 'assistant',
                status   : 'complete'
            };
            expect(errorCmp.hidden).toBe(true)
        } finally {
            view.destroy()
        }
    });

    test('older pages spanning the middle of a turn prepend all older parts in front without dropping any tool calls', async () => {
        // Build 1 earlier turn + 1 giant turn with 25 tool calls + 2 text blocks spanning 3 pages (pageLimit = 10)
        const entries = [
            {agentId: 'ada', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-split', text: 'Turn 1 prompt', ts: '2027-01-01T11:00:00.000Z', turn: 1},
            {agentId: 'ada', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-split', text: 'Turn 1 reply', ts: '2027-01-01T11:00:01.000Z', turn: 1},
            {agentId: 'ada', kind: 'turn_end', seq: 3, sessionId: 'sess-split', stopReason: 'end_turn', ts: '2027-01-01T11:00:02.000Z', turn: 1},
            {agentId: 'ada', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-split', text: 'Run all 25 checks', ts: '2027-01-01T11:01:00.000Z', turn: 2}
        ];

        let seq = 4;

        for (let i = 1; i <= 25; i++) {
            entries.push({
                agentId   : 'ada',
                kind      : 'tool_call',
                rawInput  : {step: i},
                rawOutput : {ok: true},
                seq       : ++seq,
                sessionId : 'sess-split',
                status    : 'completed',
                title     : `Check #${i}`,
                toolCallId: `tc-split-${i}`,
                toolKind  : 'execute',
                ts        : new Date(Date.UTC(2027, 0, 1, 11, 1, i)).toISOString(),
                turn      : 2
            });

            if (i === 12) {
                entries.push({
                    agentId: 'ada', kind: 'message', role: 'agent', seq: ++seq, sessionId: 'sess-split',
                    text   : 'Mid-turn progress update.', ts: '2027-01-01T11:01:12.500Z', turn: 2
                })
            }
        }

        entries.push(
            {agentId: 'ada', kind: 'message', role: 'agent', seq: ++seq, sessionId: 'sess-split', text: 'All 25 checks finished.', ts: '2027-01-01T11:02:00.000Z', turn: 2},
            {agentId: 'ada', kind: 'turn_end', seq: ++seq, sessionId: 'sess-split', stopReason: 'end_turn', ts: '2027-01-01T11:02:01.000Z', turn: 2}
        );

        const
            mock = createMockConversationBridge({
                entriesBySession: {'sess-split': entries},
                sessionsBySeat  : {ada: [{sessionId: 'sess-split', title: 'Split turn session'}]}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                pageLimit       : 10,
                reconnectDelayMs: 0
            });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider(),
                store      = provider.getStore('messages');

            pane.record = {agentId: 'ada', displayName: 'Ada', harnessType: 'acp', state: 'ok'};
            await settle();

            // Initial page only has tail of turn 2 (8 tool calls + final text)
            expect(store.count).toBe(1);
            expect(provider.getData('hasMoreHistory')).toBe(true);

            // Page backward until start of transcript
            let pagesLoaded = 0;

            while (provider.getData('hasMoreHistory') && pagesLoaded < 10) {
                const loaded = await controller.onReachStart();

                expect(loaded).toBe(true);
                pagesLoaded++
            }

            expect(provider.getData('hasMoreHistory')).toBe(false);
            expect(store.count).toBe(4);
            expect(store.getAt(0).parts[0].text).toBe('Turn 1 prompt');
            expect(store.getAt(1).parts[0].text).toBe('Turn 1 reply');
            expect(store.getAt(2).parts[0].text).toBe('Run all 25 checks');

            const
                turn2Asst = store.getAt(3),
                toolIds   = turn2Asst.parts.filter(p => p.type === 'toolCall').map(p => p.id),
                texts     = turn2Asst.parts.filter(p => p.type === 'text').map(p => p.text);

            expect(turn2Asst.status).toBe('complete');
            expect(toolIds).toEqual(Array.from({length: 25}, (_, i) => `tc-split-${i + 1}`));
            expect(texts).toEqual(['Mid-turn progress update.', 'All 25 checks finished.']);
            // Distinct part IDs across cross-page text blocks
            expect(new Set(turn2Asst.parts.map(p => p.id)).size).toBe(turn2Asst.parts.length)
        } finally {
            pane.destroy()
        }
    });

    test('unexpected stream close shows Reconnecting, reconnects from cursor with growing backoff, and replaced stops reconnecting', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-live': [
                        {agentId: 'ada', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-live', text: 'Initial history.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                        {agentId: 'ada', kind: 'turn_end', seq: 2, sessionId: 'sess-live', stopReason: 'end_turn', ts: '2027-01-01T12:00:01.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {ada: [{sessionId: 'sess-live', title: 'Live session'}]}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride       : mock.bridge,
                reconnectDelayMs     : 0,
                reconnectFloorMs     : 15,
                reconnectMaxBackoffMs: 60
            });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider(),
                store      = provider.getStore('messages');

            pane.record = {agentId: 'ada', displayName: 'Ada', harnessType: 'acp', state: 'ok'};
            await settle();

            mock.emit('ada', {data: {after: 2, seatId: 'ada', sessionId: 'sess-live'}, event: 'ready'});
            expect(provider.getData('liveStatus')).toBe('live');
            expect(provider.getData('headerBadgeLabel')).toBe('Live');

            // Verify growing exponential backoff calculation (15 -> 30 -> 60 -> 60)
            expect(controller.computeReconnectDelay(true)).toBe(15);
            expect(controller.computeReconnectDelay(true)).toBe(30);
            expect(controller.computeReconnectDelay(true)).toBe(60);
            expect(controller.computeReconnectDelay(true)).toBe(60);
            controller.reconnectAttempts = 0;

            // Server stops and drops the stream
            mock.emit('ada', {data: {reason: 'stream ended'}, event: 'closed'});
            expect(provider.getData('liveStatus')).toBe('reconnecting');
            expect(provider.getData('headerBadgeLabel')).toBe('Reconnecting');

            // Reconnect fires after floor delay from last committed cursor (after: 2)
            await expect.poll(() => mock.openCalls.length).toBe(2);
            expect(mock.openCalls[1]).toEqual({after: 2, seatId: 'ada', sessionId: 'sess-live'});

            // Server comes back, delivers ready + new words
            mock.emit('ada', {data: {after: 2, seatId: 'ada', sessionId: 'sess-live'}, event: 'ready'});
            mock.emit('ada', {
                data : {
                    entries  : [{agentId: 'ada', kind: 'message', role: 'agent', seq: 3, sessionId: 'sess-live', text: 'Back online!', ts: '2027-01-01T12:01:00.000Z', turn: 2}],
                    fromSeq  : 3,
                    seatId   : 'ada',
                    sessionId: 'sess-live',
                    toSeq    : 3
                },
                event: 'entries'
            });

            expect(provider.getData('liveStatus')).toBe('live');
            expect(controller.reconnectAttempts).toBe(0);
            expect(store.getAt(store.count - 1).parts[0].text).toBe('Back online!');

            // Terminal replaced event halts reconnects permanently
            mock.emit('ada', {data: {reason: 'Stream moved to another window'}, event: 'replaced'});
            expect(provider.getData('liveStatus')).toBe('replaced');
            expect(provider.getData('headerBadgeLabel')).toBe('Replaced');

            await new Promise(resolve => setTimeout(resolve, 80));
            expect(mock.openCalls.length).toBe(2)
        } finally {
            pane.destroy()
        }
    });

    test('error state exposes a working Try again button that reloads the selected seat', async () => {
        let failFirst = true;

        const
            bridge = {
                async listTranscripts({agentId}) {
                    if (failFirst) {
                        failFirst = false;
                        throw new Error('Fleet server unreachable')
                    }
                    return {agentId, sessions: [{sessionId: 'sess-ok', title: 'Recovered'}]}
                },
                async readTranscript({agentId, sessionId}) {
                    return {
                        agentId,
                        entries  : [
                            {agentId, kind: 'message', role: 'agent', seq: 1, sessionId, text: 'Loaded after retry!', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                            {agentId, kind: 'turn_end', seq: 2, sessionId, stopReason: 'end_turn', ts: '2027-01-01T12:00:01.000Z', turn: 1}
                        ],
                        firstSeq : 1,
                        hasMore  : false,
                        lastSeq  : 2,
                        sessionId
                    }
                },
                openSeatStream() {
                    return {close() {}}
                }
            },
            pane   = Neo.create(ConversationContainer, {
                bridgeOverride  : bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                provider = pane.getStateProvider(),
                retryBtn = pane.getReference('state-retry-button');

            pane.record = {agentId: 'ada', displayName: 'Ada', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(provider.getData('viewState')).toBe('error');
            expect(provider.getData('statusNextStep')).not.toContain('select the agent again');
            expect(retryBtn.hidden).toBe(false);
            expect(retryBtn.text).toBe('Try again');

            // Clicking Try again reloads the same seat without needing to switch agents
            pane.getController().onRetryClick();
            await settle();

            expect(provider.getData('viewState')).toBe('active');
            expect(retryBtn.hidden).toBe(true);
            expect(provider.getStore('messages').getAt(0).parts[0].text).toBe('Loaded after retry!')
        } finally {
            pane.destroy()
        }
    });

    test('fifth browser conversation stays paused on the permanent cap notice without retrying and recovers once a slot closes', async () => {
        const
            capNotice   = 'A browser can follow four agents at a time. Close one, or use the app.',
            encoder     = new TextEncoder(),
            streamUrls  = [],
            controllers = new Map(),
            bearer      = 'B'.repeat(43);

        const bridge = installFleetBridge({
            bearerToken: bearer,
            fetchImpl  : async (url, init) => {
                const href = String(url);

                if (href.includes('/fleet/seats/')) {
                    streamUrls.push(href);
                    const seatId = decodeURIComponent(new URL(href).pathname.split('/')[3]);

                    return {
                        ok    : true,
                        status: 200,
                        body  : new ReadableStream({
                            start(controller) {
                                controllers.set(seatId, controller);
                                controller.enqueue(encoder.encode(`event: ready\ndata: {"after":2,"seatId":"${seatId}","sessionId":"sess-${seatId}"}\n\n`))
                            }
                        })
                    }
                }

                const {method, params} = JSON.parse(init.body);

                if (method === 'listTranscripts') {
                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            result: {agentId: params.agentId, sessions: [{sessionId: `sess-${params.agentId}`, title: `Session ${params.agentId}`}]}
                        })
                    }
                }

                if (method === 'readTranscript') {
                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            result: {
                                agentId  : params.agentId,
                                entries  : [
                                    {agentId: params.agentId, kind: 'message', role: 'agent', seq: 1, sessionId: params.sessionId, text: `History for ${params.agentId}`, ts: '2027-01-01T12:00:00.000Z', turn: 1},
                                    {agentId: params.agentId, kind: 'turn_end', seq: 2, sessionId: params.sessionId, stopReason: 'end_turn', ts: '2027-01-01T12:00:01.000Z', turn: 1}
                                ],
                                firstSeq : 1,
                                hasMore  : false,
                                lastSeq  : 2,
                                sessionId: params.sessionId
                            }
                        })
                    }
                }

                return {
                    json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: []})
                }
            },
            target: {},
            url   : 'http://127.0.0.1:8083/fleet'
        });

        // Hold four live browser seat streams open on the shared bridge.
        const heldHandles = [1, 2, 3, 4].map(i => bridge.openSeatStream(`seat-${i}`, {onEvent: () => {}}));

        await expect.poll(() => streamUrls.length).toBe(4);

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride       : bridge,
            reconnectDelayMs     : 0,
            reconnectFloorMs     : 15,
            reconnectMaxBackoffMs: 30
        });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider();

            pane.record = {agentId: 'seat-5', displayName: 'Seat 5', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(streamUrls).toHaveLength(4);
            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('liveStatus')).toBe('error');
            expect(provider.getData('headerBadgeLabel')).toBe('Stream paused');
            expect(provider.getData('streamError')).toBe(capNotice);
            expect(provider.getData('headerSubtitle')).toContain(capNotice);
            expect(controller.streamHandle).toBeNull();
            expect(controller.reconnectTimer).toBeNull();

            // Wait past the reconnect floor to confirm no retry loop fires on the permanent refusal.
            await new Promise(resolve => setTimeout(resolve, 75));
            expect(streamUrls).toHaveLength(4);
            expect(provider.getData('streamError')).toBe(capNotice);

            // Releasing one slot allows the fifth pane to connect live immediately.
            heldHandles[0].close();
            controller.onRetryClick();
            await expect.poll(() => provider.getData('liveStatus')).toBe('live');

            expect(streamUrls).toHaveLength(5);
            expect(provider.getData('streamError')).toBeNull();

            // Switching seats while all four slots are occupied frees the old slot synchronously before opening the next.
            pane.record = {agentId: 'seat-6', displayName: 'Seat 6', harnessType: 'acp', state: 'ok'};
            await expect.poll(() => provider.getData('liveStatus')).toBe('live');

            expect(streamUrls).toHaveLength(6);
            expect(provider.getData('streamError')).toBeNull();
            expect(provider.getStore('messages').getAt(0).parts[0].text).toBe('History for seat-6')
        } finally {
            pane.destroy();
            for (const handle of heldHandles) handle.close()
        }
    });

    test('#1432 AC-1: stopping the selected running seat keeps every loaded message, closes the stream, and shows the stopped status line', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-alpha': [
                        {agentId: 'alpha', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-alpha', text: 'Check the diff.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                        {agentId: 'alpha', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-alpha', text: 'Diff looks clean.', ts: '2027-01-01T12:00:02.000Z', turn: 1},
                        {agentId: 'alpha', kind: 'turn_end', seq: 3, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T12:00:03.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    alpha: [{end: '2027-01-01T12:00:03.000Z', sessionId: 'sess-alpha', title: 'Alpha review'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages'),
                record   = {
                    agentId       : 'alpha',
                    displayName   : 'Alpha',
                    harnessType   : 'acp',
                    lastActivityAt: '2027-01-01T12:01:00.000Z',
                    state         : 'ok'
                };

            pane.record = record;
            await settle();

            mock.emit('alpha', {data: {after: 3, seatId: 'alpha', sessionId: 'sess-alpha'}, event: 'ready'});
            mock.emit('alpha', {
                data : {
                    entries  : [{agentId: 'alpha', kind: 'message', role: 'agent', seq: 4, sessionId: 'sess-alpha', text: 'Live note before stop.', ts: '2027-01-01T12:00:30.000Z', turn: 2}],
                    fromSeq  : 4,
                    seatId   : 'alpha',
                    sessionId: 'sess-alpha',
                    toSeq    : 4
                },
                event: 'entries'
            });

            expect(store.count).toBe(3);
            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('showStoppedBar')).toBe(false);
            expect(provider.getData('headerBadgeLabel')).toBe('Live');
            expect(mock.readCalls).toHaveLength(1);

            // Seat stops while its conversation is open
            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(mock.closedStreams.some(call => call.seatId === 'alpha')).toBe(true);
            expect(mock.readCalls).toHaveLength(2);
            expect(mock.readCalls[1]).toEqual({agentId: 'alpha', before: null, limit: 100, sessionId: 'sess-alpha'});
            expect(store.count).toBe(3);
            expect(store.getAt(0).parts[0].text).toBe('Check the diff.');
            expect(store.getAt(1).parts[0].text).toBe('Diff looks clean.');
            expect(store.getAt(2).parts[0].text).toBe('Live note before stop.');
            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('showEmptyState')).toBe(false);
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(provider.getData('headerBadgeLabel')).toBe('Stopped');
            expect(provider.getData('stoppedBadgeLabel')).toBe('Stopped');
            expect(provider.getData('stoppedSummaryText')).toContain('Alpha');
            expect(provider.getData('stoppedSince')).toBeTruthy();

            // Late frame after stop is rejected by the bumped generation fence
            mock.emit('alpha', {
                data : {baseSeq: 4, kind: 'message', offset: 0, role: 'agent', seatId: 'alpha', sessionId: 'sess-alpha', text: 'LATE AFTER STOP', totalLen: 15, turn: 3},
                event: 'chunk'
            });
            expect(store.count).toBe(3)
        } finally {
            pane.destroy()
        }
    });

    test('#1432 AC-2: cold-opened already-stopped ACP seat loads history via loadSeat, pages up to entry 1, and never opens a stream', async () => {
        const entries = [];
        let seq = 0;

        for (let turn = 1; turn <= 12; turn++) {
            const baseTs = Date.UTC(2027, 0, 1, 9, turn, 0);

            entries.push(
                {agentId: 'delta', kind: 'message', role: 'user', seq: ++seq, sessionId: 'sess-delta', text: `Cold prompt ${turn}`, ts: new Date(baseTs).toISOString(), turn},
                {agentId: 'delta', kind: 'message', role: 'agent', seq: ++seq, sessionId: 'sess-delta', text: `Cold reply ${turn}`, ts: new Date(baseTs + 1000).toISOString(), turn},
                {agentId: 'delta', kind: 'turn_end', seq: ++seq, sessionId: 'sess-delta', stopReason: 'end_turn', ts: new Date(baseTs + 2000).toISOString(), turn}
            )
        }

        const
            mock = createMockConversationBridge({
                entriesBySession: {'sess-delta': entries},
                sessionsBySeat  : {delta: [{end: '2027-01-01T09:12:02.000Z', sessionId: 'sess-delta', title: 'Prior Delta session'}]}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                pageLimit       : 24,
                reconnectDelayMs: 0
            });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider(),
                store      = provider.getStore('messages');

            pane.record = {
                agentId    : 'delta',
                displayName: 'Delta',
                harnessType: 'acp',
                state      : 'off'
            };
            await settle();

            expect(mock.openCalls).toHaveLength(0);
            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(provider.getData('headerBadgeLabel')).toBe('Stopped');
            // Cold-stopped seat without exitReason.exitedAt never fabricates a time from old transcript entries
            expect(provider.getData('stoppedSince')).toBeNull();
            expect(store.count).toBe(16);
            expect(store.getAt(0).parts[0].text).toBe('Cold prompt 5');
            expect(store.getAt(store.count - 1).parts[0].text).toBe('Cold reply 12');

            // Page backward all the way to seq === 1 while still stopped
            const prepended = await controller.onReachStart();

            expect(prepended).toBe(true);
            expect(store.count).toBe(24);
            expect(store.getAt(0).parts[0].text).toBe('Cold prompt 1');
            expect(store.getAt(1).parts[0].text).toBe('Cold reply 1');
            expect(provider.getData('hasMoreHistory')).toBe(false);
            expect(mock.openCalls).toHaveLength(0)
        } finally {
            pane.destroy()
        }
    });

    test('#1432 AC-3: Start handles refusals honestly, starts the seat, hides the stopped line, and appends live words without duplicates', async () => {
        const
            startCalls = [];
        let rejectNext = true;

        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-delta': [
                        {agentId: 'delta', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-delta', text: 'First prompt.', ts: '2027-01-01T10:00:00.000Z', turn: 1},
                        {agentId: 'delta', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-delta', text: 'Old reply before stop.', ts: '2027-01-01T10:00:02.000Z', turn: 1},
                        {agentId: 'delta', kind: 'turn_end', seq: 3, sessionId: 'sess-delta', stopReason: 'end_turn', ts: '2027-01-01T10:00:03.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    delta: [{end: '2027-01-01T10:00:03.000Z', sessionId: 'sess-delta', title: 'Delta session'}]
                }
            });

        const record = {
            agentId    : 'delta',
            displayName: 'Delta',
            harnessType: 'acp',
            state      : 'off'
        };

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride  : mock.bridge,
            reconnectDelayMs: 0
        });

        mock.bridge.startAgent = async agentId => {
            startCalls.push(agentId);

            if (rejectNext) {
                rejectNext = false;
                return {reason: 'no GitHub PAT stored', status: 'rejected'}
            }

            pane.record.state = 'ok';
            return {id: agentId, state: 'running'}
        };

        // Hosted cockpit lifecycle relay mirrors CockpitPaneCatalog -> Cockpit.Controller#onAgentLifecycleIntent
        pane.on('lifecycleIntent', async intent => {
            await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent(intent, pane.record, {bridge: mock.bridge});
            pane.onSelectedRecordUpdate()
        });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider(),
                store      = provider.getStore('messages');

            pane.record = record;
            await settle();

            expect(store.count).toBe(2);
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(mock.openCalls).toHaveLength(0);

            // 1. First Start is refused -> honest error feedback, still stopped, no stream opened
            controller.onStartClick();
            await settle();

            expect(startCalls).toEqual(['delta']);
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(provider.getData('showStartError')).toBe(true);
            expect(provider.getData('startError')).toBe('no GitHub PAT stored');
            expect(provider.getData('starting')).toBe(false);
            expect(mock.openCalls).toHaveLength(0);

            // 2. Second Start succeeds -> bar disappears, existing messages stay, stream attaches from seq 3
            controller.onStartClick();
            await settle();

            expect(startCalls).toEqual(['delta', 'delta']);
            expect(provider.getData('isStopped')).toBe(false);
            expect(provider.getData('showStoppedBar')).toBe(false);
            expect(provider.getData('showStartError')).toBe(false);
            expect(store.count).toBe(2);
            expect(mock.openCalls).toEqual([{after: 3, seatId: 'delta', sessionId: 'sess-delta'}]);

            // 3. Deliver ready + overlapping seq 2..3 + brand-new seq 4 -> ZERO duplicates, new words strictly below
            mock.emit('delta', {data: {after: 3, seatId: 'delta', sessionId: 'sess-delta'}, event: 'ready'});
            mock.emit('delta', {
                data : {
                    entries: [
                        {agentId: 'delta', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-delta', text: 'Old reply before stop.', ts: '2027-01-01T10:00:02.000Z', turn: 1},
                        {agentId: 'delta', kind: 'turn_end', seq: 3, sessionId: 'sess-delta', stopReason: 'end_turn', ts: '2027-01-01T10:00:03.000Z', turn: 1},
                        {agentId: 'delta', kind: 'message', role: 'agent', seq: 4, sessionId: 'sess-delta', text: 'Fresh words after restart!', ts: '2027-01-01T10:05:00.000Z', turn: 2},
                        {agentId: 'delta', kind: 'turn_end', seq: 5, sessionId: 'sess-delta', stopReason: 'end_turn', ts: '2027-01-01T10:05:01.000Z', turn: 2}
                    ],
                    fromSeq  : 2,
                    seatId   : 'delta',
                    sessionId: 'sess-delta',
                    toSeq    : 5
                },
                event: 'entries'
            });

            expect(provider.getData('headerBadgeLabel')).toBe('Live');
            expect(store.count).toBe(3);
            expect(store.items.map(item => item.parts[0].text)).toEqual([
                'First prompt.',
                'Old reply before stop.',
                'Fresh words after restart!'
            ])
        } finally {
            pane.destroy()
        }
    });

    test('#1432 AC-3 hosted lifecycleIntent + session rotation preserves prior messages and keeps reachStart working', async () => {
        const
            intents  = [],
            sessions = [{end: '2027-01-01T10:12:02.000Z', sessionId: 'sess-1', title: 'Old session'}],
            sess1    = [];

        let seq = 0;

        for (let turn = 1; turn <= 12; turn++) {
            const baseTs = Date.UTC(2027, 0, 1, 9, turn, 0);

            sess1.push(
                {agentId: 'delta', kind: 'message', role: 'user', seq: ++seq, sessionId: 'sess-1', text: `Old turn ${turn}`, ts: new Date(baseTs).toISOString(), turn},
                {agentId: 'delta', kind: 'message', role: 'agent', seq: ++seq, sessionId: 'sess-1', text: `Old reply ${turn}`, ts: new Date(baseTs + 1000).toISOString(), turn},
                {agentId: 'delta', kind: 'turn_end', seq: ++seq, sessionId: 'sess-1', stopReason: 'end_turn', ts: new Date(baseTs + 2000).toISOString(), turn}
            )
        }

        const
            entries  = {
                'sess-1': sess1,
                'sess-2': [
                    {agentId: 'delta', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-2', text: 'Rotated session booted.', ts: '2027-01-01T10:20:00.000Z', turn: 1}
                ]
            },
            mock     = createMockConversationBridge({
                entriesBySession: entries,
                sessionsBySeat  : {delta: sessions}
            });

        let directStartCalls = 0;

        mock.bridge.startAgent = async () => { directStartCalls++ };
        mock.bridge.listTranscripts = async ({agentId}) => ({agentId, sessions: structuredClone(sessions)});

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride  : mock.bridge,
            pageLimit       : 24,
            reconnectDelayMs: 0
        });

        pane.on('lifecycleIntent', payload => intents.push(payload));

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider(),
                store      = provider.getStore('messages');

            pane.record = {agentId: 'delta', displayName: 'Delta', harnessType: 'acp', state: 'off'};
            await settle();

            expect(store.count).toBe(16);
            expect(provider.getData('hasMoreHistory')).toBe(true);

            // Hosted listener receives lifecycleIntent; standalone fallback must NOT double-call startAgent
            await controller.onStartClick();
            expect(intents).toHaveLength(1);
            expect(intents[0]).toMatchObject({action: 'start', agentId: 'delta'});
            expect(directStartCalls).toBe(0);

            // Roster reports running with a rotated newer session
            sessions.unshift({end: '2027-01-01T10:20:00.000Z', sessionId: 'sess-2', title: 'New session'});
            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(provider.getData('showStoppedBar')).toBe(false);
            expect(mock.openCalls).toEqual([{after: 1, seatId: 'delta', sessionId: 'sess-2'}]);
            expect(store.count).toBe(17);
            expect(store.getAt(0).parts[0].text).toBe('Old turn 5');
            expect(store.getAt(store.count - 1).parts[0].text).toBe('Rotated session booted.');

            // reachStart STILL pages backward through original top session sess-1!
            const prepended = await controller.onReachStart();

            expect(prepended).toBe(true);
            expect(store.count).toBe(25);
            expect(store.getAt(0).parts[0].text).toBe('Old turn 1');
            expect(store.getAt(1).parts[0].text).toBe('Old reply 1');
            expect(store.getAt(store.count - 1).parts[0].text).toBe('Rotated session booted.')
        } finally {
            pane.destroy()
        }
    });

    test('#1432 AC-4 & AC-5: distinguishes Ended by itself with reason, benched reason, and no-history stopped card', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-crash': [
                        {agentId: 'crasher', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-crash', text: 'Running migration…', ts: '2027-01-01T11:00:00.000Z', turn: 1}
                    ],
                    'sess-benched': [
                        {agentId: 'benched', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-benched', text: 'Last bench message.', ts: '2027-01-01T10:00:00.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    benched    : [{end: '2027-01-01T10:00:00.000Z', sessionId: 'sess-benched', title: 'Bench run'}],
                    crasher    : [{end: '2027-01-01T11:00:00.000Z', sessionId: 'sess-crash', title: 'Migration'}],
                    'no-hist-1': [],
                    'no-hist-2': []
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const provider = pane.getStateProvider();

            // 1. Ended by itself with history + real Brain ACP exit controlReason
            pane.record = {
                agentId      : 'crasher',
                controlReason: {
                    action: 'start',
                    kind  : 'failed',
                    reason: 'the agent closed its output; it ended with code 3'
                },
                displayName  : 'Crasher',
                harnessType  : 'acp',
                state        : 'off'
            };
            await settle();

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(provider.getData('headerBadgeLabel')).toBe('Ended by itself');
            expect(provider.getData('stoppedBadgeLabel')).toBe('Ended by itself');
            expect(provider.getData('stoppedSummaryText')).toContain('Crasher');
            expect(provider.getData('stoppedSummaryText')).toContain('the agent closed its output; it ended with code 3');
            expect(provider.getData('stoppedSince')).toBeNull();
            expect(mock.openCalls).toHaveLength(0);

            // 2. Benched with history
            pane.record = {
                agentId            : 'benched',
                displayName        : 'Benched',
                harnessType        : 'acp',
                participationReason: 'Rotating token',
                participationSince : '2027-01-01',
                participationStatus: 'operator_benched',
                state              : 'off'
            };
            await settle();

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('headerBadgeLabel')).toBe('Stopped');
            expect(provider.getData('stoppedSummaryText')).toContain('benched since 2027-01-01');
            expect(provider.getData('stoppedSummaryText')).toContain('Benched: Rotating token');
            expect(mock.openCalls).toHaveLength(0);

            // 3. AC-5: Stopped without history keeps today's card
            pane.record = {
                agentId    : 'no-hist-1',
                displayName: 'Silent',
                harnessType: 'acp',
                state      : 'off'
            };
            await settle();

            expect(provider.getData('viewState')).toBe('stopped');
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showEmptyState')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(false);
            expect(provider.getData('headerBadgeLabel')).toBe('Stopped');
            expect(provider.getData('statusHeadline')).toBe('Silent is stopped');
            expect(mock.openCalls).toHaveLength(0);

            // 4. Ended by itself without history names it honestly on the card too
            pane.record = {
                agentId      : 'no-hist-2',
                controlReason: {
                    action: 'start',
                    kind  : 'failed',
                    reason: 'the agent closed its output; it ended with code 3'
                },
                displayName  : 'Ghost',
                harnessType  : 'acp',
                state        : 'off'
            };
            await settle();

            expect(provider.getData('viewState')).toBe('stopped');
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showEmptyState')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(false);
            expect(provider.getData('headerBadgeLabel')).toBe('Ended by itself');
            expect(provider.getData('statusHeadline')).toBe('Ghost ended by itself');
            expect(provider.getData('statusDetail')).toContain('the agent closed its output; it ended with code 3');
            expect(mock.openCalls).toHaveLength(0)
        } finally {
            pane.destroy()
        }
    });

    test('live Stop records the stop moment rather than an old message timestamp, and a failed Start after Stop reports start failure rather than Ended by itself', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-alpha': [
                        {agentId: 'alpha', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-alpha', text: 'Morning check.', ts: '2027-01-01T08:06:00.000Z', turn: 1},
                        {agentId: 'alpha', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-alpha', text: 'Morning check done.', ts: '2027-01-01T08:06:10.000Z', turn: 1},
                        {agentId: 'alpha', kind: 'turn_end', seq: 3, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T08:06:15.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    alpha: [{end: '2027-01-01T08:06:15.000Z', sessionId: 'sess-alpha', title: 'Morning run'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider();

            controller.now = () => Date.parse('2027-01-01T11:09:00.000Z');

            pane.record = {
                agentId       : 'alpha',
                displayName   : 'Alpha',
                harnessType   : 'acp',
                lastActivityAt: '2027-01-01T08:06:15.000Z',
                state         : 'ok'
            };
            await settle();

            // Stop at 11:09 -> captures the stop moment (never the 08:06 old message or lastActivityAt!)
            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            expect(provider.getData('stoppedSinceTitle')).toBe('2027-01-01T11:09:00.000Z');
            expect(provider.getData('stoppedSince')).not.toContain('08:06');
            expect(provider.getData('stoppedBadgeLabel')).toBe('Stopped');
            expect(provider.getData('stoppedEndedByItself')).toBe(false);

            // Press Start after Stop, then roster refresh reports lifecycle failed -> NOT "Ended by itself"
            pane.on('lifecycleIntent', () => {
                pane.record.pendingAction = 'start';
                pane.onSelectedRecordUpdate()
            });

            controller.onStartClick();
            expect(provider.getData('starting')).toBe(true);

            pane.record.pendingAction = null;
            pane.record.controlReason = {
                action: 'start',
                kind  : 'failed',
                reason: 'initialize: the agent closed its output; it ended with code 4'
            };
            pane.onSelectedRecordUpdate();

            expect(provider.getData('stoppedEndedByItself')).toBe(false);
            expect(provider.getData('stoppedBadgeLabel')).toBe('Stopped');
            expect(provider.getData('headerBadgeLabel')).toBe('Stopped');
            expect(provider.getData('showStartError')).toBe(true);
            expect(provider.getData('startError')).toBe('Start failed: initialize: the agent closed its output; it ended with code 4')
        } finally {
            pane.destroy()
        }
    });

    test('Stop or Start while older history pages are loading resets loadingOlder so subsequent reachStart loads earlier turns', async () => {
        const entries = [];
        let seq = 0;

        for (let turn = 1; turn <= 12; turn++) {
            const baseTs = Date.UTC(2027, 0, 1, 9, turn, 0);

            entries.push(
                {agentId: 'alpha', kind: 'message', role: 'user', seq: ++seq, sessionId: 'sess-paged', text: `Turn ${turn} prompt`, ts: new Date(baseTs).toISOString(), turn},
                {agentId: 'alpha', kind: 'message', role: 'agent', seq: ++seq, sessionId: 'sess-paged', text: `Turn ${turn} reply`, ts: new Date(baseTs + 1000).toISOString(), turn},
                {agentId: 'alpha', kind: 'turn_end', seq: ++seq, sessionId: 'sess-paged', stopReason: 'end_turn', ts: new Date(baseTs + 2000).toISOString(), turn}
            )
        }

        const
            mock             = createMockConversationBridge({
                entriesBySession: {'sess-paged': entries},
                sessionsBySeat  : {alpha: [{sessionId: 'sess-paged', title: 'Paged run'}]}
            }),
            baseRead         = mock.bridge.readTranscript,
            deferredByBefore = [];

        mock.bridge.readTranscript = async params => {
            if (Number.isInteger(params.before) && deferredByBefore.length < 2) {
                let deferred = Promise.withResolvers();

                deferredByBefore.push({deferred, params});
                return deferred.promise
            }

            return baseRead(params)
        };

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride  : mock.bridge,
            pageLimit       : 12,
            reconnectDelayMs: 0
        });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider(),
                store      = provider.getStore('messages');

            pane.record = {agentId: 'alpha', displayName: 'Alpha', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(store.count).toBe(8);
            expect(provider.getData('hasMoreHistory')).toBe(true);

            // 1. Trigger older-page load, then STOP while it is in flight
            const stopRaceLoad = controller.onReachStart();

            expect(controller.loadingOlder).toBe(true);
            expect(provider.getData('loadingOlder')).toBe(true);
            expect(provider.getData('showOlderIndicator')).toBe(true);

            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            expect(controller.loadingOlder).toBe(false);
            expect(provider.getData('loadingOlder')).toBe(false);
            expect(provider.getData('showOlderIndicator')).toBe(false);

            // Stale pre-stop older page resolves late and is discarded
            deferredByBefore[0].deferred.resolve(await baseRead(deferredByBefore[0].params));
            expect(await stopRaceLoad).toBe(false);

            // 2. Trigger another older-page load while stopped, then START while it is in flight
            const startRaceLoad = controller.onReachStart();

            expect(controller.loadingOlder).toBe(true);
            expect(provider.getData('loadingOlder')).toBe(true);

            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();

            expect(controller.loadingOlder).toBe(false);
            expect(provider.getData('loadingOlder')).toBe(false);
            expect(provider.getData('showOlderIndicator')).toBe(false);

            deferredByBefore[1].deferred.resolve(await baseRead(deferredByBefore[1].params));
            expect(await startRaceLoad).toBe(false);
            await settle();

            // 3. Subsequent reachStart immediately loads earlier pages all the way back to Turn 1
            expect(await controller.onReachStart()).toBe(true);
            expect(await controller.onReachStart()).toBe(true);
            expect(store.getAt(0).parts[0].text).toBe('Turn 1 prompt');
            expect(provider.getData('hasMoreHistory')).toBe(false);
            expect(provider.getData('loadingOlder')).toBe(false)
        } finally {
            pane.destroy()
        }
    });

    test('stopping mid-answer flips an in-flight streaming message and open tool call to stopped without duplicating on Start resume', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-stream': [
                        {agentId: 'alpha', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-stream', text: 'Analyze the logs.', ts: '2027-01-01T11:08:00.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    alpha: [{sessionId: 'sess-stream', title: 'Live stream'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages');

            pane.record = {agentId: 'alpha', displayName: 'Alpha', harnessType: 'acp', state: 'ok'};
            await settle();

            mock.emit('alpha', {data: {after: 1, seatId: 'alpha', sessionId: 'sess-stream'}, event: 'ready'});
            mock.emit('alpha', {
                data : {
                    baseSeq  : 1,
                    kind     : 'message',
                    offset   : 0,
                    role     : 'agent',
                    seatId   : 'alpha',
                    sessionId: 'sess-stream',
                    text     : 'Halfway through checking the logs…',
                    totalLen : 34,
                    turn     : 1
                },
                event: 'chunk'
            });
            mock.emit('alpha', {
                data : {
                    baseSeq  : 1,
                    seatId   : 'alpha',
                    sessionId: 'sess-stream',
                    tool     : {kind: 'execute', rawInput: {cmd: 'grep err'}, status: 'in_progress', title: 'Search logs', toolCallId: 'tc-live-1'},
                    turn     : 1
                },
                event: 'tool'
            });

            const assistantRec = store.getAt(1);

            expect(assistantRec.status).toBe('streaming');
            expect(assistantRec.parts.find(p => p.type === 'toolCall')?.status).toBe('running');

            // Stop mid-answer before any turn_end arrives over the stream
            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(assistantRec.status).toBe('stopped');
            expect(assistantRec.metadata?.interrupted).toBe(true);
            expect(assistantRec.parts.find(p => p.type === 'toolCall')?.status).toBe('stopped');

            // Resuming and receiving disk's committed interrupted message + turn_end keeps text once
            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            await settle();

            mock.emit('alpha', {
                data : {
                    entries: [
                        {agentId: 'alpha', interrupted: true, kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-stream', text: 'Halfway through checking the logs…', ts: '2027-01-01T11:09:00.000Z', turn: 1},
                        {agentId: 'alpha', interrupted: true, kind: 'turn_end', seq: 3, sessionId: 'sess-stream', stopReason: 'interrupted', ts: '2027-01-01T11:09:00.000Z', turn: 1}
                    ],
                    fromSeq  : 2,
                    seatId   : 'alpha',
                    sessionId: 'sess-stream',
                    toSeq    : 3
                },
                event: 'entries'
            });

            expect(assistantRec.status).toBe('stopped');
            expect(assistantRec.parts.filter(p => p.type === 'text').map(p => p.text)).toEqual(['Halfway through checking the logs…'])
        } finally {
            pane.destroy()
        }
    });

    test('activating Start from the stopped bar moves focus immediately on press and never steals focus later when the seat goes live', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-focus': [
                        {agentId: 'delta', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-focus', text: 'Earlier message.', ts: '2027-01-01T10:00:00.000Z', turn: 1},
                        {agentId: 'delta', kind: 'turn_end', seq: 2, sessionId: 'sess-focus', stopReason: 'end_turn', ts: '2027-01-01T10:00:01.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    delta: [{sessionId: 'sess-focus', title: 'Focus test'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const controller = pane.getController();
            let focusCalls   = 0;

            controller.focusMessageList = async () => {
                focusCalls++;
                return true
            };

            pane.record = {agentId: 'delta', displayName: 'Delta', harnessType: 'acp', state: 'off'};
            await settle();

            // External start (without pressing the stopped bar's Start button) must NOT steal focus
            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            await settle();
            expect(focusCalls).toBe(0);

            // Stop again, then press Start -> focus moves to the message list immediately before Start finishes
            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            pane.on('lifecycleIntent', () => {
                pane.record.pendingAction = 'start';
                pane.onSelectedRecordUpdate()
            });

            controller.onStartClick();
            expect(focusCalls).toBe(1);

            // Operator now focuses another pane/input while Start is still booting; going live must NOT steal focus back
            pane.record.pendingAction = null;
            pane.record.controlReason = null;
            pane.onSelectedRecordUpdate();
            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(focusCalls).toBe(1)
        } finally {
            pane.destroy()
        }
    });

    test('double-press Start guard emits only one lifecycleIntent while a Start attempt is in flight', async () => {
        const
            intents = [],
            mock    = createMockConversationBridge({
                entriesBySession: {
                    'sess-guard': [
                        {agentId: 'delta', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-guard', text: 'Stopped history.', ts: '2027-01-01T10:00:00.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    delta: [{sessionId: 'sess-guard', title: 'Guard test'}]
                }
            }),
            pane    = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        // Deliberately leave record.pendingAction unset synchronously to prove StateProvider.starting guards rapid double-presses
        pane.on('lifecycleIntent', payload => intents.push(payload));

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider();

            pane.record = {agentId: 'delta', displayName: 'Delta', harnessType: 'acp', state: 'off'};
            await settle();

            const first  = controller.onStartClick();
            const second = controller.onStartClick();

            expect(first).toMatchObject({action: 'start', agentId: 'delta'});
            expect(second).toBeNull();
            expect(intents).toHaveLength(1);
            expect(provider.getData('starting')).toBe(true);

            // Once the host settles a failed Start, a fresh press is allowed again
            pane.record.controlReason = {action: 'start', kind: 'rejected', reason: 'retryable error'};
            pane.onSelectedRecordUpdate();

            expect(provider.getData('starting')).toBe(false);
            expect(controller.onStartClick()).toMatchObject({action: 'start', agentId: 'delta'});
            expect(intents).toHaveLength(2)
        } finally {
            pane.destroy()
        }
    });

    test('switching selected seats while initial history is loading ignores the stale seat response and never opens its stream', async () => {
        const
            deferredReadA = Promise.withResolvers(),
            mock          = createMockConversationBridge({
                entriesBySession: {
                    'sess-a': [
                        {agentId: 'seat-a', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-a', text: 'STALE SEAT A HISTORY', ts: '2027-01-01T10:00:00.000Z', turn: 1}
                    ],
                    'sess-b': [
                        {agentId: 'seat-b', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-b', text: 'Fresh Seat B history.', ts: '2027-01-01T10:05:00.000Z', turn: 1},
                        {agentId: 'seat-b', kind: 'turn_end', seq: 2, sessionId: 'sess-b', stopReason: 'end_turn', ts: '2027-01-01T10:05:01.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    'seat-a': [{sessionId: 'sess-a', title: 'Seat A'}],
                    'seat-b': [{sessionId: 'sess-b', title: 'Seat B'}]
                }
            }),
            baseRead      = mock.bridge.readTranscript;

        mock.bridge.readTranscript = async params => {
            if (params.agentId === 'seat-a') return deferredReadA.promise;
            return baseRead(params)
        };

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride  : mock.bridge,
            reconnectDelayMs: 0
        });

        try {
            const
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages');

            // Start loading Seat A (readTranscript hangs)
            pane.record = {agentId: 'seat-a', displayName: 'Seat A', harnessType: 'acp', state: 'ok'};
            await settle();
            expect(provider.getData('loadingHistory')).toBe(true);

            // Switch to Seat B before Seat A resolves
            pane.record = {agentId: 'seat-b', displayName: 'Seat B', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(provider.getData('agentId')).toBe('seat-b');
            expect(store.items.map(r => r.parts[0].text)).toEqual(['Fresh Seat B history.']);

            // Now Seat A's delayed readTranscript finally settles -> must be completely ignored
            deferredReadA.resolve(await baseRead({agentId: 'seat-a', limit: 100, sessionId: 'sess-a'}));
            await settle();

            expect(provider.getData('agentId')).toBe('seat-b');
            expect(store.items.map(r => r.parts[0].text)).toEqual(['Fresh Seat B history.']);
            expect(mock.openCalls.some(call => call.seatId === 'seat-a')).toBe(false);
            expect(mock.openCalls.some(call => call.seatId === 'seat-b')).toBe(true)
        } finally {
            pane.destroy()
        }
    });

    test('switching away from a stopped or failed-Start seat clears pane-local stop state so background exit shows Ended by itself without stale timestamps or start errors', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-a': [
                        {agentId: 'seat-a', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-a', text: 'Seat A history.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                        {agentId: 'seat-a', kind: 'turn_end', seq: 2, sessionId: 'sess-a', stopReason: 'end_turn', ts: '2027-01-01T12:00:01.000Z', turn: 1}
                    ],
                    'sess-b': [
                        {agentId: 'seat-b', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-b', text: 'Seat B history.', ts: '2027-01-01T12:05:00.000Z', turn: 1},
                        {agentId: 'seat-b', kind: 'turn_end', seq: 2, sessionId: 'sess-b', stopReason: 'end_turn', ts: '2027-01-01T12:05:01.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    'seat-a': [{sessionId: 'sess-a', title: 'Seat A'}],
                    'seat-b': [{sessionId: 'sess-b', title: 'Seat B'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider();

            controller.now = () => Date.parse('2027-01-01T12:44:00.000Z');

            // 1. Stop Seat A while watching -> records 12:44 stop instant
            pane.record = {agentId: 'seat-a', displayName: 'Seat A', harnessType: 'acp', state: 'ok'};
            await settle();

            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();
            expect(provider.getData('stoppedSinceTitle')).toBe('2027-01-01T12:44:00.000Z');

            // Switch to Seat B; meanwhile Seat A restarts and exits on its own with code 3
            pane.record = {agentId: 'seat-b', displayName: 'Seat B', harnessType: 'acp', state: 'ok'};
            await settle();
            expect(controller.observedStoppedAt).toBeNull();

            pane.record = {
                agentId      : 'seat-a',
                controlReason: {
                    action: 'start',
                    kind  : 'failed',
                    reason: 'the agent closed its output; it ended with code 3'
                },
                displayName  : 'Seat A',
                harnessType  : 'acp',
                state        : 'off'
            };
            await settle();

            expect(provider.getData('headerBadgeLabel')).toBe('Ended by itself');
            expect(provider.getData('stoppedEndedByItself')).toBe(true);
            expect(provider.getData('stoppedSince')).toBeNull();
            expect(provider.getData('stoppedSinceTitle')).toBeNull();
            expect(provider.getData('stoppedSummaryText')).toContain('the agent closed its output; it ended with code 3');
            expect(provider.getData('stoppedSummaryText')).not.toContain('since');

            // 2. Failed Start on Seat A -> switch to Seat B -> Seat A later runs & exits with code 3 -> return to Seat A
            pane.record = {
                agentId      : 'seat-a',
                controlReason: null,
                displayName  : 'Seat A',
                harnessType  : 'acp',
                state        : 'off'
            };
            await settle();

            controller.onStartClick();
            pane.record.controlReason = {
                action: 'start',
                kind  : 'failed',
                reason: 'initialize: the agent closed its output; it ended with code 4'
            };
            pane.onSelectedRecordUpdate();

            expect(provider.getData('stoppedBadgeLabel')).toBe('Stopped');
            expect(provider.getData('stoppedEndedByItself')).toBe(false);
            expect(provider.getData('startError')).toBe('Start failed: initialize: the agent closed its output; it ended with code 4');

            // Switch to Seat B, then return to Seat A after an unplanned exit with code 3
            pane.record = {agentId: 'seat-b', displayName: 'Seat B', harnessType: 'acp', state: 'ok'};
            await settle();

            pane.record = {
                agentId      : 'seat-a',
                controlReason: {
                    action: 'start',
                    kind  : 'failed',
                    reason: 'the agent closed its output; it ended with code 3'
                },
                displayName  : 'Seat A',
                harnessType  : 'acp',
                state        : 'off'
            };
            await settle();

            expect(provider.getData('headerBadgeLabel')).toBe('Ended by itself');
            expect(provider.getData('stoppedBadgeLabel')).toBe('Ended by itself');
            expect(provider.getData('stoppedEndedByItself')).toBe(true);
            expect(provider.getData('startError')).toBeNull();
            expect(provider.getData('showStartError')).toBe(false);

            // 3. Reloading after a real failed Start keeps Stopped + Start failed without pane-local flags
            pane.record = {
                agentId      : 'seat-a',
                controlReason: {
                    action: 'start',
                    kind  : 'failed',
                    reason: 'initialize: the agent closed its output; it ended with code 4'
                },
                displayName  : 'Seat A',
                harnessType  : 'acp',
                state        : 'off'
            };
            await settle();

            expect(provider.getData('headerBadgeLabel')).toBe('Stopped');
            expect(provider.getData('stoppedEndedByItself')).toBe(false);
            expect(provider.getData('showStartError')).toBe(true);
            expect(provider.getData('startError')).toBe('Start failed: initialize: the agent closed its output; it ended with code 4')
        } finally {
            pane.destroy()
        }
    });

    test('stopping a live seat cuts a waiting permission tool call to stopped instead of leaving it Waiting', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-perm': [
                        {agentId: 'alpha', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-perm', text: 'Run deploy script.', ts: '2027-01-01T11:00:00.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    alpha: [{sessionId: 'sess-perm', title: 'Permission test'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const store = pane.getStateProvider().getStore('messages');

            pane.record = {agentId: 'alpha', displayName: 'Alpha', harnessType: 'acp', state: 'ok'};
            await settle();

            mock.emit('alpha', {data: {after: 1, seatId: 'alpha', sessionId: 'sess-perm'}, event: 'ready'});
            mock.emit('alpha', {
                data : {
                    entries  : [{
                        agentId  : 'alpha',
                        asked    : {command: 'npm run deploy', kind: 'execute', summary: 'execute: npm run deploy'},
                        kind     : 'permission',
                        options  : [{kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'}],
                        requestId: 'perm-live-1',
                        seq      : 2,
                        sessionId: 'sess-perm',
                        toolCall : {kind: 'execute', rawInput: {command: 'npm run deploy'}, title: 'Deploy', toolCallId: 'tc-perm-live'},
                        ts       : '2027-01-01T11:00:05.000Z',
                        turn     : 1
                    }],
                    fromSeq  : 2,
                    seatId   : 'alpha',
                    sessionId: 'sess-perm',
                    toSeq    : 2
                },
                event: 'entries'
            });

            const assistantRec = store.getAt(1);

            expect(assistantRec.parts.find(p => p.type === 'toolCall')?.status).toBe('waiting');

            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            expect(assistantRec.status).toBe('stopped');
            expect(assistantRec.parts.find(p => p.type === 'toolCall')?.status).toBe('stopped')
        } finally {
            pane.destroy()
        }
    });

    test('cold-loading a stopped seat interrupts unfinished streaming messages and waiting permission tool calls', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-cold-open': [
                        {agentId: 'delta', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-cold-open', text: 'Plan and run checks.', ts: '2027-01-01T09:00:00.000Z', turn: 1},
                        {
                            agentId  : 'delta',
                            entries  : [{content: 'Run tests', priority: 'high', status: 'in_progress'}],
                            kind     : 'plan',
                            seq      : 2,
                            sessionId: 'sess-cold-open',
                            ts       : '2027-01-01T09:00:01.000Z',
                            turn     : 1
                        },
                        {
                            agentId  : 'delta',
                            asked    : {command: 'npm test', kind: 'execute', summary: 'execute: npm test'},
                            decidedAt: '2027-01-01T09:00:02.000Z',
                            kind     : 'permission',
                            outcome  : 'cancelled',
                            reason   : 'seat stopped',
                            requestId: 'perm-cold-1',
                            seq      : 3,
                            sessionId: 'sess-cold-open',
                            toolCall : {kind: 'execute', rawInput: {command: 'npm test'}, title: 'Run tests', toolCallId: 'tc-cold-perm'},
                            ts       : '2027-01-01T09:00:02.000Z',
                            turn     : 1
                        },
                        {agentId: 'delta', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-cold-open', text: 'Start second check.', ts: '2027-01-01T09:01:00.000Z', turn: 2},
                        {
                            agentId  : 'delta',
                            entries  : [{content: 'Second check', priority: 'high', status: 'in_progress'}],
                            kind     : 'plan',
                            seq      : 5,
                            sessionId: 'sess-cold-open',
                            ts       : '2027-01-01T09:01:01.000Z',
                            turn     : 2
                        }
                    ]
                },
                sessionsBySeat: {
                    delta: [{sessionId: 'sess-cold-open', title: 'Interrupted session'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages');

            pane.record = {agentId: 'delta', displayName: 'Delta', harnessType: 'acp', state: 'off'};
            await settle();

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(mock.openCalls).toHaveLength(0);

            const
                turn1Asst = store.getAt(1),
                turn2Asst = store.getAt(3);

            expect(turn1Asst.status).toBe('stopped');
            expect(turn1Asst.parts.find(p => p.type === 'toolCall')?.status).toBe('stopped');
            expect(turn2Asst.status).toBe('stopped');
            expect(turn2Asst.metadata?.interrupted).toBe(true)
        } finally {
            pane.destroy()
        }
    });

    test('record state changes while initial history is loading preserve the in-flight load and apply the final state on settle', async () => {
        const
            deferredStopLoad  = Promise.withResolvers(),
            deferredStartLoad = Promise.withResolvers(),
            mock              = createMockConversationBridge({
                entriesBySession: {
                    'sess-a': [
                        {agentId: 'seat-a', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-a', text: 'Run audit.', ts: '2027-01-01T10:00:00.000Z', turn: 1},
                        {
                            agentId  : 'seat-a',
                            entries  : [{content: 'Audit workspace', status: 'in_progress'}],
                            kind     : 'plan',
                            seq      : 2,
                            sessionId: 'sess-a',
                            ts       : '2027-01-01T10:00:01.000Z',
                            turn     : 1
                        }
                    ],
                    'sess-b': [
                        {agentId: 'seat-b', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-b', text: 'Prior stopped history.', ts: '2027-01-01T10:05:00.000Z', turn: 1},
                        {agentId: 'seat-b', kind: 'turn_end', seq: 2, sessionId: 'sess-b', stopReason: 'end_turn', ts: '2027-01-01T10:05:01.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    'seat-a': [{sessionId: 'sess-a', title: 'Seat A'}],
                    'seat-b': [{sessionId: 'sess-b', title: 'Seat B'}]
                }
            }),
            baseRead          = mock.bridge.readTranscript;

        mock.bridge.readTranscript = async params => {
            if (params.agentId === 'seat-a') return deferredStopLoad.promise;
            if (params.agentId === 'seat-b') return deferredStartLoad.promise;
            return baseRead(params)
        };

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride  : mock.bridge,
            reconnectDelayMs: 0
        });

        try {
            const
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages');

            // 1. Running seat stops while initial readTranscript is still in flight
            pane.record = {agentId: 'seat-a', displayName: 'Seat A', harnessType: 'acp', state: 'ok'};
            await settle();
            expect(provider.getData('loadingHistory')).toBe(true);

            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            // In-flight load must stay alive (not cancelled into empty stopped card)
            expect(provider.getData('loadingHistory')).toBe(true);
            expect(provider.getData('isStopped')).toBe(true);

            deferredStopLoad.resolve(await baseRead({agentId: 'seat-a', limit: 100, sessionId: 'sess-a'}));
            await settle();

            expect(provider.getData('loadingHistory')).toBe(false);
            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(store.count).toBe(2);
            expect(store.getAt(1).status).toBe('stopped');
            expect(mock.openCalls).toHaveLength(0);

            // 2. Stopped seat starts running while initial readTranscript is still in flight
            pane.record = {agentId: 'seat-b', displayName: 'Seat B', harnessType: 'acp', state: 'off'};
            await settle();
            expect(provider.getData('loadingHistory')).toBe(true);
            expect(provider.getData('isStopped')).toBe(true);

            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            expect(provider.getData('loadingHistory')).toBe(true);
            expect(provider.getData('isStopped')).toBe(false);

            deferredStartLoad.resolve(await baseRead({agentId: 'seat-b', limit: 100, sessionId: 'sess-b'}));
            await settle();

            expect(provider.getData('loadingHistory')).toBe(false);
            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('showStoppedBar')).toBe(false);
            expect(store.items.map(r => r.parts[0].text)).toEqual(['Prior stopped history.']);
            expect(mock.openCalls).toEqual([{after: 2, seatId: 'seat-b', sessionId: 'sess-b'}])
        } finally {
            pane.destroy()
        }
    });

    test('focusMessageList focuses the list root with preventScroll when scrolled up and keeps focusLastMessage at the end', async () => {
        const
            mock = createMockConversationBridge({
                entriesBySession: {
                    'sess-focus-scroll': [
                        {agentId: 'delta', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-focus-scroll', text: 'First turn.', ts: '2027-01-01T10:00:00.000Z', turn: 1},
                        {agentId: 'delta', kind: 'turn_end', seq: 2, sessionId: 'sess-focus-scroll', stopReason: 'end_turn', ts: '2027-01-01T10:00:01.000Z', turn: 1}
                    ]
                },
                sessionsBySeat: {
                    delta: [{sessionId: 'sess-focus-scroll', title: 'Focus scroll test'}]
                }
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        const
            prevDomAccess = Neo.main?.DomAccess,
            domFocusCalls = [];

        Neo.ns('Neo.main.DomAccess', true);
        Neo.main.DomAccess.focus = opts => domFocusCalls.push(opts);

        try {
            const
                controller = pane.getController(),
                list       = pane.getReference('message-list').getList();

            let lastFocusCalls = 0,
                rowFocusCalls  = 0;

            pane.record = {agentId: 'delta', displayName: 'Delta', harnessType: 'acp', state: 'off'};
            await settle();

            list.mounted          = true;
            list.focusLastMessage = async () => { lastFocusCalls++; return true };
            list.focusMessage     = async () => { rowFocusCalls++;  return true };

            // Scrolled up (followEnd === false): focuses the list root with preventScroll without calling focusMessage
            list.followEnd = false;
            expect(await controller.focusMessageList()).toBe(true);
            expect(domFocusCalls).toEqual([{id: list.id, preventScroll: true, windowId: list.windowId}]);
            expect(lastFocusCalls).toBe(0);
            expect(rowFocusCalls).toBe(0);

            // At the end (followEnd === true): delegates to focusLastMessage as before
            list.followEnd = true;
            expect(await controller.focusMessageList()).toBe(true);
            expect(lastFocusCalls).toBe(1);
            expect(rowFocusCalls).toBe(0);
            expect(domFocusCalls).toHaveLength(1)
        } finally {
            if (prevDomAccess) Neo.main.DomAccess = prevDomAccess;
            pane.destroy()
        }
    });

    test('stopping while waiting on a permission appends the cancelled question with or without an announced tool call and without duplicates', async () => {
        const
            entriesBySession = {
                'sess-tool': [
                    {agentId: 'seat-tool', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-tool', text: 'Check repo.', ts: '2027-01-01T11:00:00.000Z', turn: 1},
                    {agentId: 'seat-tool', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-tool', text: 'Repo clean.', ts: '2027-01-01T11:00:01.000Z', turn: 1},
                    {agentId: 'seat-tool', kind: 'turn_end', seq: 3, sessionId: 'sess-tool', stopReason: 'end_turn', ts: '2027-01-01T11:00:02.000Z', turn: 1}
                ],
                'sess-bare': [
                    {agentId: 'seat-bare', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-bare', text: 'Check cache.', ts: '2027-01-01T11:05:00.000Z', turn: 1},
                    {agentId: 'seat-bare', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-bare', text: 'Cache ready.', ts: '2027-01-01T11:05:01.000Z', turn: 1},
                    {agentId: 'seat-bare', kind: 'turn_end', seq: 3, sessionId: 'sess-bare', stopReason: 'end_turn', ts: '2027-01-01T11:05:02.000Z', turn: 1}
                ],
                'sess-first': []
            },
            sessionsBySeat   = {
                'seat-bare' : [{sessionId: 'sess-bare', title: 'Bare permission'}],
                'seat-first': [],
                'seat-tool' : [{sessionId: 'sess-tool', title: 'Tool permission'}]
            },
            mock             = createMockConversationBridge({entriesBySession, sessionsBySeat}),
            pane             = Neo.create(ConversationContainer, {
                bridgeOverride  : mock.bridge,
                reconnectDelayMs: 0
            });

        try {
            const
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages');

            // 1. Announced tool call: live tool frame shown, Fleet writes tool_call + turn_end + cancelled permission on Stop
            pane.record = {agentId: 'seat-tool', displayName: 'Tool Seat', harnessType: 'acp', state: 'ok'};
            await settle();

            mock.emit('seat-tool', {data: {after: 3, seatId: 'seat-tool', sessionId: 'sess-tool'}, event: 'ready'});
            mock.emit('seat-tool', {
                data : {
                    entries  : [{agentId: 'seat-tool', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-tool', text: 'Run deploy.', ts: '2027-01-01T11:01:00.000Z', turn: 2}],
                    fromSeq  : 4,
                    seatId   : 'seat-tool',
                    sessionId: 'sess-tool',
                    toSeq    : 4
                },
                event: 'entries'
            });
            mock.emit('seat-tool', {
                data : {
                    baseSeq  : 4,
                    seatId   : 'seat-tool',
                    sessionId: 'sess-tool',
                    tool     : {kind: 'execute', rawInput: {command: 'npm run deploy'}, status: 'pending', title: 'Deploy build', toolCallId: 'tc-perm-1'},
                    turn     : 2
                },
                event: 'tool'
            });

            entriesBySession['sess-tool'].push(
                {agentId: 'seat-tool', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-tool', text: 'Run deploy.', ts: '2027-01-01T11:01:00.000Z', turn: 2},
                {agentId: 'seat-tool', interrupted: true, kind: 'tool_call', rawInput: {command: 'npm run deploy'}, seq: 5, sessionId: 'sess-tool', status: 'pending', title: 'Deploy build', toolCallId: 'tc-perm-1', toolKind: 'execute', ts: '2027-01-01T11:01:05.000Z', turn: 2},
                {agentId: 'seat-tool', interrupted: true, kind: 'turn_end', seq: 6, sessionId: 'sess-tool', stopReason: 'interrupted', ts: '2027-01-01T11:01:05.000Z', turn: 2},
                {
                    agentId  : 'seat-tool',
                    asked    : {command: 'npm run deploy', kind: 'execute', summary: 'execute: npm run deploy'},
                    decidedAt: '2027-01-01T11:01:05.000Z',
                    decidedBy: 'system:seat-exit',
                    kind     : 'permission',
                    outcome  : 'cancelled',
                    reason   : 'seat-exited',
                    requestId: 'perm-stop-1',
                    seq      : 7,
                    sessionId: 'sess-tool',
                    toolCall : {kind: 'execute', rawInput: {command: 'npm run deploy'}, title: 'Deploy build', toolCallId: 'tc-perm-1'},
                    ts       : '2027-01-01T11:01:05.000Z',
                    turn     : 2
                }
            );

            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(store.count).toBe(4);
            const toolAsst = store.getAt(3);

            expect(toolAsst.status).toBe('stopped');
            expect(toolAsst.parts.filter(p => p.type === 'toolCall')).toHaveLength(1);
            expect(toolAsst.parts.find(p => p.type === 'toolCall')).toMatchObject({
                args  : '{"command":"npm run deploy"}',
                id    : 'tc-perm-1',
                status: 'stopped'
            });
            expect(toolAsst.parts.filter(p => p.type === 'interrupt')).toHaveLength(1);
            expect(toolAsst.parts.find(p => p.type === 'interrupt')).toMatchObject({
                message   : 'execute: npm run deploy',
                resolution: {decidedBy: 'system:seat-exit', outcome: 'cancelled', reason: 'seat-exited'}
            });

            // Repeated roster refresh while already stopped does not re-read or duplicate anything
            pane.onSelectedRecordUpdate();
            await settle();
            expect(store.count).toBe(4);
            expect(toolAsst.parts.filter(p => p.type === 'interrupt')).toHaveLength(1);

            // Restarting afterwards opens the stream from the updated seq 7 and ignores replayed seq 7
            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            await settle();
            expect(mock.openCalls.at(-1)).toEqual({after: 7, seatId: 'seat-tool', sessionId: 'sess-tool'});

            mock.emit('seat-tool', {
                data : {entries: [entriesBySession['sess-tool'].at(-1)], fromSeq: 7, seatId: 'seat-tool', sessionId: 'sess-tool', toSeq: 7},
                event: 'entries'
            });
            expect(toolAsst.parts.filter(p => p.type === 'interrupt')).toHaveLength(1);

            // 2. Without an announced tool call (prior turns already loaded)
            pane.record = {agentId: 'seat-bare', displayName: 'Bare Seat', harnessType: 'acp', state: 'ok'};
            await settle();
            mock.emit('seat-bare', {data: {after: 3, seatId: 'seat-bare', sessionId: 'sess-bare'}, event: 'ready'});

            entriesBySession['sess-bare'].push(
                {agentId: 'seat-bare', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-bare', text: 'Wipe temporary cache.', ts: '2027-01-01T11:06:00.000Z', turn: 2},
                {
                    agentId  : 'seat-bare',
                    asked    : {command: 'rm -rf tmp', kind: 'execute', summary: 'execute: rm -rf tmp'},
                    decidedAt: '2027-01-01T11:06:04.000Z',
                    decidedBy: 'system:seat-exit',
                    kind     : 'permission',
                    outcome  : 'cancelled',
                    reason   : 'seat-exited',
                    requestId: 'perm-stop-bare',
                    seq      : 5,
                    sessionId: 'sess-bare',
                    toolCall : {kind: 'execute', rawInput: {command: 'rm -rf tmp'}, title: 'Wipe tmp', toolCallId: 'tc-bare-1'},
                    ts       : '2027-01-01T11:06:04.000Z',
                    turn     : 2
                },
                {agentId: 'seat-bare', interrupted: true, kind: 'turn_end', seq: 6, sessionId: 'sess-bare', stopReason: 'interrupted', ts: '2027-01-01T11:06:04.000Z', turn: 2}
            );

            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(store.count).toBe(4);
            expect(store.getAt(2).parts[0].text).toBe('Wipe temporary cache.');
            expect(store.getAt(3).status).toBe('stopped');
            expect(store.getAt(3).parts.find(p => p.type === 'toolCall')?.status).toBe('stopped');
            expect(store.getAt(3).parts.filter(p => p.type === 'interrupt')).toHaveLength(1);
            expect(store.getAt(3).parts.find(p => p.type === 'interrupt')?.message).toBe('execute: rm -rf tmp');

            // 3. Turn 1 without an announced tool call while still in no-session state (activeSessionId === null)
            pane.record = {agentId: 'seat-first', displayName: 'First Seat', harnessType: 'acp', state: 'ok'};
            await settle();
            expect(provider.getData('viewState')).toBe('no-session');

            sessionsBySeat['seat-first'].push({sessionId: 'sess-first', title: 'First turn session'});
            entriesBySession['sess-first'].push(
                {agentId: 'seat-first', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-first', text: 'Run first command.', ts: '2027-01-01T11:10:00.000Z', turn: 1},
                {
                    agentId  : 'seat-first',
                    asked    : {command: 'git status', kind: 'execute', summary: 'execute: git status'},
                    decidedAt: '2027-01-01T11:10:02.000Z',
                    decidedBy: 'system:seat-exit',
                    kind     : 'permission',
                    outcome  : 'cancelled',
                    reason   : 'seat-exited',
                    requestId: 'perm-first-1',
                    seq      : 2,
                    sessionId: 'sess-first',
                    toolCall : null,
                    ts       : '2027-01-01T11:10:02.000Z',
                    turn     : 1
                },
                {agentId: 'seat-first', interrupted: true, kind: 'turn_end', seq: 3, sessionId: 'sess-first', stopReason: 'interrupted', ts: '2027-01-01T11:10:02.000Z', turn: 1}
            );

            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(store.count).toBe(2);
            expect(store.getAt(0).parts[0].text).toBe('Run first command.');
            expect(store.getAt(1).parts.filter(p => p.type === 'interrupt')).toHaveLength(1);
            expect(store.getAt(1).parts.find(p => p.type === 'interrupt')?.message).toBe('execute: git status')
        } finally {
            pane.destroy()
        }
    });

    test('switching to another agent or restarting this agent while the post-Stop page read is in flight discards the stale response', async () => {
        const
            entriesBySession = {
                'sess-a': [
                    {agentId: 'seat-a', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-a', text: 'Seat A baseline.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                    {agentId: 'seat-a', kind: 'turn_end', seq: 2, sessionId: 'sess-a', stopReason: 'end_turn', ts: '2027-01-01T12:00:01.000Z', turn: 1}
                ],
                'sess-b': [
                    {agentId: 'seat-b', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-b', text: 'Seat B baseline.', ts: '2027-01-01T12:01:00.000Z', turn: 1},
                    {agentId: 'seat-b', kind: 'turn_end', seq: 2, sessionId: 'sess-b', stopReason: 'end_turn', ts: '2027-01-01T12:01:01.000Z', turn: 1}
                ],
                'sess-c': [
                    {agentId: 'seat-c', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-c', text: 'Seat C baseline.', ts: '2027-01-01T12:02:00.000Z', turn: 1},
                    {agentId: 'seat-c', kind: 'turn_end', seq: 2, sessionId: 'sess-c', stopReason: 'end_turn', ts: '2027-01-01T12:02:01.000Z', turn: 1}
                ],
                'sess-c-new': [
                    {agentId: 'seat-c', kind: 'message', role: 'agent', seq: 1, sessionId: 'sess-c-new', text: 'Seat C restarted session.', ts: '2027-01-01T12:05:00.000Z', turn: 1}
                ]
            },
            sessionsBySeat   = {
                'seat-a': [{sessionId: 'sess-a', title: 'Seat A'}],
                'seat-b': [{sessionId: 'sess-b', title: 'Seat B'}],
                'seat-c': [{sessionId: 'sess-c', title: 'Seat C'}]
            },
            mock             = createMockConversationBridge({entriesBySession, sessionsBySeat}),
            baseRead         = mock.bridge.readTranscript,
            deferredReads    = [];

        let deferNextReadFor = null;

        mock.bridge.readTranscript = async params => {
            if (deferNextReadFor && params.agentId === deferNextReadFor) {
                const deferred = Promise.withResolvers();

                deferNextReadFor = null;
                deferredReads.push({deferred, params});
                return deferred.promise
            }

            return baseRead(params)
        };

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride  : mock.bridge,
            reconnectDelayMs: 0
        });

        try {
            const
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages');

            // 1. Seat A stops -> post-Stop page read hangs -> user switches to Seat B -> Seat A stale read settles
            pane.record = {agentId: 'seat-a', displayName: 'Seat A', harnessType: 'acp', state: 'ok'};
            await settle();

            deferNextReadFor  = 'seat-a';
            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            expect(deferredReads).toHaveLength(1);

            pane.record = {agentId: 'seat-b', displayName: 'Seat B', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(provider.getData('agentId')).toBe('seat-b');
            expect(store.items.map(r => r.parts[0].text)).toEqual(['Seat B baseline.']);

            deferredReads[0].deferred.resolve({
                agentId  : 'seat-a',
                entries  : [
                    ...entriesBySession['sess-a'],
                    {agentId: 'seat-a', kind: 'message', role: 'user', seq: 3, sessionId: 'sess-a', text: 'STALE SEAT A STOP ENTRY', ts: '2027-01-01T12:00:10.000Z', turn: 2}
                ],
                firstSeq : 1,
                hasMore  : false,
                lastSeq  : 3,
                sessionId: 'sess-a'
            });
            await settle();

            expect(provider.getData('agentId')).toBe('seat-b');
            expect(store.items.map(r => r.parts[0].text)).toEqual(['Seat B baseline.']);
            expect(store.items.flatMap(r => r.parts.map(p => p.text ?? '')).join(' ')).not.toContain('STALE SEAT A');

            // 2. Seat C stops -> post-Stop page read hangs -> Seat C starts again (rotating to sess-c-new) -> stale stop read settles
            pane.record = {agentId: 'seat-c', displayName: 'Seat C', harnessType: 'acp', state: 'ok'};
            await settle();

            deferNextReadFor  = 'seat-c';
            pane.record.state = 'off';
            pane.onSelectedRecordUpdate();

            expect(deferredReads).toHaveLength(2);

            sessionsBySeat['seat-c'].unshift({sessionId: 'sess-c-new', title: 'Seat C new'});
            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(provider.getData('isStopped')).toBe(false);
            expect(provider.getData('sessionId')).toBe('sess-c-new');
            expect(store.items.map(r => r.parts[0].text)).toEqual(['Seat C baseline.', 'Seat C restarted session.']);

            deferredReads[1].deferred.resolve({
                agentId  : 'seat-c',
                entries  : [
                    ...entriesBySession['sess-c'],
                    {agentId: 'seat-c', kind: 'message', role: 'user', seq: 3, sessionId: 'sess-c', text: 'STALE PRE-RESTART STOP ENTRY', ts: '2027-01-01T12:02:10.000Z', turn: 2}
                ],
                firstSeq : 1,
                hasMore  : false,
                lastSeq  : 3,
                sessionId: 'sess-c'
            });
            await settle();

            expect(provider.getData('isStopped')).toBe(false);
            expect(provider.getData('sessionId')).toBe('sess-c-new');
            expect(store.items.map(r => r.parts[0].text)).toEqual(['Seat C baseline.', 'Seat C restarted session.']);
            expect(store.items.flatMap(r => r.parts.map(p => p.text ?? '')).join(' ')).not.toContain('STALE PRE-RESTART')
        } finally {
            pane.destroy()
        }
    })
});
