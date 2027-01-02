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
import ConversationContainer   from '../../../../../../../../apps/agentos/view/fleet/conversation/Container.mjs';
import ConversationMessageView from '../../../../../../../../apps/agentos/view/fleet/conversation/MessageView.mjs';
import InterruptPartComponent  from '../../../../../../../../apps/agentos/view/fleet/conversation/InterruptPartComponent.mjs';
import PlanPartComponent       from '../../../../../../../../apps/agentos/view/fleet/conversation/PlanPartComponent.mjs';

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

    test('PlanPartComponent and InterruptPartComponent render clean VDOM without raw JSON', () => {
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
            interruptCmp = Neo.create(InterruptPartComponent, {
                part: {
                    id        : 'perm-1',
                    message   : 'execute: npm run test-unit',
                    resolution: {
                        decidedAt: '2027-01-01T12:00:05.000Z',
                        decidedBy: '@tobiu',
                        option   : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
                        outcome  : 'selected'
                    },
                    type: 'interrupt'
                }
            });

        try {
            const
                planVdom = planCmp.getVdomRoot(),
                intVdom  = interruptCmp.getVdomRoot();

            expect(planVdom.cn[0].cn[2].text).toBe('1/2 done');
            expect(planVdom.cn[1].cn[0].cn).toHaveLength(2);
            expect(planVdom.cn[1].cn[0].cn[0].cn[1].text).toBe('Inspect translator');

            expect(intVdom.cn[0].cn[1].text).toBe('Allowed');
            expect(intVdom.cn[1].text).toBe('execute: npm run test-unit');
            expect(intVdom.cn[2].text).toContain('Allow once');
            expect(intVdom.cn[2].text).toContain('@tobiu')
        } finally {
            planCmp.destroy();
            interruptCmp.destroy()
        }
    });

    test('ConversationMessageView distinguishes cockpit/operator/authored turns from wake turns across record swaps', () => {
        const view = Neo.create(ConversationMessageView, {
            record: {
                createdAt: '2027-01-01T12:00:00.000Z',
                id       : 'm-cockpit',
                metadata : {source: 'cockpit'},
                parts    : [{id: 'p1', text: 'Run checks', type: 'text'}],
                role     : 'user',
                status   : 'complete'
            }
        });

        try {
            const roleCmp = view.getReference('role');

            expect(roleCmp.text).toBe('Cockpit');
            expect(view.cls).toContain('fm-conversation-origin-cockpit');
            expect(view.vdom['data-origin']).toBe('cockpit');
            expect(view.partModules.plan.module).toBe(PlanPartComponent);
            expect(view.partModules.interrupt.module).toBe(InterruptPartComponent);
            expect(view.partModules.text).toBeTruthy();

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

            // Unstamped legacy user turn clears origin and falls back to default 'You'
            view.record = {
                createdAt: '2027-01-01T12:03:00.000Z',
                id       : 'm-plain',
                metadata : {},
                parts    : [{id: 'p4', text: 'Plain turn', type: 'text'}],
                role     : 'user',
                status   : 'complete'
            };
            expect(roleCmp.text).toBe('You');
            expect(view.cls).not.toContain('fm-conversation-origin-wake');
            expect(view.vdom['data-origin']).toBeUndefined()
        } finally {
            view.destroy()
        }
    })
});
