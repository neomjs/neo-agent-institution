import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'SeatTranscriptTranslatorTest'
    }
});

import {test, expect}           from '@playwright/test';
import {performance}            from 'node:perf_hooks';
import Neo                      from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core                from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import '../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import MessagesStore            from '../../../../../../node_modules/neo.mjs/src/chat/store/Messages.mjs';
import {installFleetBridge}     from '../../../../../../apps/agentos/fleet/installFleetBridge.mjs';
import SeatEventReducer         from '../../../../../../apps/agentos/fleet/SeatEventReducer.mjs';
import SeatTranscriptFormat     from '../../../../../../apps/agentos/util/SeatTranscriptFormat.mjs';
import SeatTranscriptTranslator from '../../../../../../apps/agentos/util/SeatTranscriptTranslator.mjs';

const
    sampleBearer = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_',
    seatId       = 'ada',
    sessionId    = 'sess-recorded-1';

/**
 * @summary Builds a realistic multi-turn recorded ACP session containing chunked text, a thought,
 * a plan, a tool call with permission question + answer and result, a failed tool call, and a
 * cancelled turn with an interrupted tool call.
 * @returns {{entries: Object[], liveEvents: Array<{data: Object, event: String, id?: String}>}}
 */
function buildRecordedSession() {
    const entries = [
        {
            agentId: seatId, kind: 'session_info', seq: 1, sessionId,
            title  : 'Verify unit tests and clean up', ts: '2027-01-01T12:00:00.000Z', turn: 1
        },
        {
            agentId: seatId, kind: 'message', role: 'user', seq: 2, sessionId,
            text   : 'Run the test suite and inspect the output.', ts: '2027-01-01T12:00:01.000Z', turn: 1
        },
        {
            agentId: seatId, kind: 'thought', seq: 3, sessionId,
            text   : 'First I should outline a short plan, ask permission to execute the tests, and report the findings.',
            ts     : '2027-01-01T12:00:02.000Z', turn: 1
        },
        {
            agentId: seatId,
            entries: [
                {content: 'Run unit test suite', priority: 'high', status: 'completed'},
                {content: 'Inspect failing spec if any', priority: 'medium', status: 'in_progress'},
                {content: 'Summarize results', priority: 'low', status: 'pending'}
            ],
            kind: 'plan', seq: 4, sessionId, ts: '2027-01-01T12:00:03.000Z', turn: 1
        },
        {
            agentId  : seatId,
            asked    : {
                command            : 'npm run test-unit',
                hasHiddenCharacters: false,
                hiddenCodePoints   : [],
                kind               : 'execute',
                paths              : [],
                summary            : 'execute: npm run test-unit'
            },
            decidedAt: '2027-01-01T12:00:05.000Z',
            decidedBy: '@tobiu',
            kind     : 'permission',
            option   : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
            optionId : 'allow-1',
            options  : [
                {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
                {kind: 'reject_once', name: 'Deny', optionId: 'deny-1'}
            ],
            outcome  : 'selected',
            reason   : null,
            requestId: 'perm-1',
            seq      : 5,
            sessionId,
            toolCall : {
                kind      : 'execute',
                rawInput  : {command: 'npm run test-unit'},
                title     : 'Run unit tests',
                toolCallId: 'tc-1'
            },
            ts       : '2027-01-01T12:00:05.000Z',
            turn     : 1
        },
        {
            agentId   : seatId,
            kind      : 'tool_call',
            rawInput  : {command: 'npm run test-unit'},
            rawOutput : {exitCode: 0, passed: 42},
            seq       : 6,
            sessionId,
            status    : 'completed',
            title     : 'Run unit tests',
            toolCallId: 'tc-1',
            toolKind  : 'execute',
            ts        : '2027-01-01T12:00:08.000Z',
            turn      : 1
        },
        {
            agentId   : seatId,
            kind      : 'tool_call',
            rawInput  : {path: 'missing.txt'},
            rawOutput : {error: 'ENOENT: no such file'},
            seq       : 7,
            sessionId,
            status    : 'failed',
            title     : 'Read missing file',
            toolCallId: 'tc-2',
            toolKind  : 'read',
            ts        : '2027-01-01T12:00:09.000Z',
            turn      : 1
        },
        {
            agentId: seatId, kind: 'message', role: 'agent', seq: 8, sessionId,
            text   : 'All 42 unit tests passed cleanly. The optional file missing.txt was absent.',
            ts     : '2027-01-01T12:00:10.000Z', turn: 1
        },
        {
            agentId: seatId, kind: 'usage', seq: 9, sessionId,
            ts     : '2027-01-01T12:00:10.500Z', turn: 1,
            usage  : {inputTokens: 1200, outputTokens: 310}
        },
        {
            agentId: seatId, kind: 'turn_end', seq: 10, sessionId,
            stopReason: 'end_turn', ts: '2027-01-01T12:00:11.000Z', turn: 1
        },
        {
            agentId: seatId, kind: 'message', role: 'user', seq: 11, sessionId,
            text   : 'Now run the full benchmark.', ts: '2027-01-01T12:01:00.000Z', turn: 2
        },
        {
            agentId    : seatId,
            interrupted: true,
            kind       : 'message',
            role       : 'agent',
            seq        : 12,
            sessionId,
            text       : 'Starting the full benchmark suite now…',
            ts         : '2027-01-01T12:01:02.000Z',
            turn       : 2
        },
        {
            agentId    : seatId,
            interrupted: true,
            kind       : 'tool_call',
            rawInput   : {command: 'npm run bench'},
            seq        : 13,
            sessionId,
            status     : 'cancelled',
            title      : 'Run benchmark',
            toolCallId : 'tc-3',
            toolKind   : 'execute',
            ts         : '2027-01-01T12:01:02.500Z',
            turn       : 2
        },
        {
            agentId    : seatId,
            interrupted: true,
            kind       : 'turn_end',
            seq        : 14,
            sessionId,
            stopReason : 'cancelled',
            ts         : '2027-01-01T12:01:03.000Z',
            turn       : 2
        }
    ];

    const liveEvents = [
        {event: 'ready', data: {after: 0, seatId, sessionId}},
        {event: 'entries', id: `${sessionId}:2`, data: {entries: [entries[0], entries[1]], fromSeq: 1, seatId, sessionId, toSeq: 2}},
        // Thought streamed in 3 chunks before committing
        {event: 'chunk', data: {baseSeq: 2, kind: 'thought', offset: 0, role: null, seatId, sessionId, text: 'First I should outline a short plan, ', totalLen: 37, turn: 1}},
        {event: 'chunk', data: {baseSeq: 2, kind: 'thought', offset: 37, role: null, seatId, sessionId, text: 'ask permission to execute the tests, ', totalLen: 74, turn: 1}},
        {event: 'chunk', data: {baseSeq: 2, kind: 'thought', offset: 74, role: null, seatId, sessionId, text: 'and report the findings.', totalLen: 98, turn: 1}},
        {event: 'entries', id: `${sessionId}:3`, data: {entries: [entries[2]], fromSeq: 3, seatId, sessionId, toSeq: 3}},
        // Plan updated live twice before committing
        {event: 'plan', data: {baseSeq: 3, entries: [{content: 'Run unit test suite', priority: 'high', status: 'in_progress'}], seatId, sessionId, turn: 1}},
        {event: 'plan', data: {baseSeq: 3, entries: entries[3].entries, seatId, sessionId, turn: 1}},
        {event: 'entries', id: `${sessionId}:4`, data: {entries: [entries[3]], fromSeq: 4, seatId, sessionId, toSeq: 4}},
        // Tool progress before permission and result
        {event: 'tool', data: {baseSeq: 4, seatId, sessionId, tool: {rawInput: {command: 'npm run test-unit'}, status: 'pending', title: 'Run unit tests', toolCallId: 'tc-1', toolKind: 'execute'}, turn: 1}},
        {event: 'entries', id: `${sessionId}:5`, data: {entries: [entries[4]], fromSeq: 5, seatId, sessionId, toSeq: 5}},
        {event: 'tool', data: {baseSeq: 5, seatId, sessionId, tool: {rawInput: {command: 'npm run test-unit'}, status: 'in_progress', title: 'Run unit tests', toolCallId: 'tc-1', toolKind: 'execute'}, turn: 1}},
        {event: 'entries', id: `${sessionId}:7`, data: {entries: [entries[5], entries[6]], fromSeq: 6, seatId, sessionId, toSeq: 7}},
        // Assistant text streamed in 4 chunks before committing
        {event: 'chunk', data: {baseSeq: 7, kind: 'message', offset: 0, role: 'agent', seatId, sessionId, text: 'All 42 unit ', totalLen: 12, turn: 1}},
        {event: 'chunk', data: {baseSeq: 7, kind: 'message', offset: 12, role: 'agent', seatId, sessionId, text: 'tests passed cleanly. ', totalLen: 34, turn: 1}},
        {event: 'chunk', data: {baseSeq: 7, kind: 'message', offset: 34, role: 'agent', seatId, sessionId, text: 'The optional file missing.txt ', totalLen: 64, turn: 1}},
        {event: 'chunk', data: {baseSeq: 7, kind: 'message', offset: 64, role: 'agent', seatId, sessionId, text: 'was absent.', totalLen: 75, turn: 1}},
        {event: 'entries', id: `${sessionId}:10`, data: {entries: [entries[7], entries[8], entries[9]], fromSeq: 8, seatId, sessionId, toSeq: 10}},
        // Turn 2: streamed text + running tool interrupted by cancel
        {event: 'entries', id: `${sessionId}:11`, data: {entries: [entries[10]], fromSeq: 11, seatId, sessionId, toSeq: 11}},
        {event: 'chunk', data: {baseSeq: 11, kind: 'message', offset: 0, role: 'agent', seatId, sessionId, text: 'Starting the full ', totalLen: 18, turn: 2}},
        {event: 'chunk', data: {baseSeq: 11, kind: 'message', offset: 18, role: 'agent', seatId, sessionId, text: 'benchmark suite now…', totalLen: 38, turn: 2}},
        {event: 'tool', data: {baseSeq: 11, seatId, sessionId, tool: {rawInput: {command: 'npm run bench'}, status: 'in_progress', title: 'Run benchmark', toolCallId: 'tc-3', toolKind: 'execute'}, turn: 2}},
        {event: 'entries', id: `${sessionId}:14`, data: {entries: [entries[11], entries[12], entries[13]], fromSeq: 12, seatId, sessionId, toSeq: 14}}
    ];

    return {entries, liveEvents}
}

/**
 * @summary Serializes all records in a `Neo.chat.store.Messages` store to plain comparable objects.
 * @param {Neo.chat.store.Messages} store
 * @returns {Object[]}
 */
function snapshotStore(store) {
    return store.items.map(record => ({
        createdAt: record.createdAt,
        id       : record.id,
        metadata : structuredClone(record.metadata),
        parentId : record.parentId,
        parts    : structuredClone(record.parts),
        role     : record.role,
        status   : record.status
    }))
}

/**
 * @summary Encodes an array of `{event, id?, data}` frames into wire SSE text chunks.
 * @param {Array<{data: Object, event: String, id?: String}>} frames
 * @returns {String}
 */
function encodeSseWire(frames) {
    return frames.map(frame => {
        const lines = [];

        if (frame.id) lines.push(`id: ${frame.id}`);
        lines.push(`event: ${frame.event}`);
        lines.push(`data: ${JSON.stringify(frame.data)}`);

        return `${lines.join('\n')}\n\n`
    }).join('')
}

test.describe('AgentOS.util.SeatTranscriptTranslator + AgentOS.fleet.SeatEventReducer', () => {
    test('AC-1: recorded session yields identical store records across history, shell-transport live, and HTTP SSE live paths', async () => {
        const {entries, liveEvents} = buildRecordedSession();

        // 1. History path (readTranscript)
        const
            historyTranslator = Neo.create(SeatTranscriptTranslator, {seatId}),
            historyStore      = Neo.create(MessagesStore, {}),
            historyReducer    = Neo.create(SeatEventReducer, {store: historyStore});

        historyReducer.apply(historyTranslator.translateHistory(entries));
        const historySnapshot = snapshotStore(historyStore);

        // Verify semantic structure of every part type in the recorded session
        expect(historySnapshot).toHaveLength(4);
        expect(historySnapshot.map(rec => [rec.role, rec.status])).toEqual([
            ['user',      'complete'],
            ['assistant', 'complete'],
            ['user',      'complete'],
            ['assistant', 'stopped']
        ]);

        const turn1Assistant = historySnapshot[1];

        expect(turn1Assistant.parts.map(part => part.type)).toEqual([
            'reasoning',
            'plan',
            'toolCall',
            'interrupt',
            'toolCall',
            'text'
        ]);
        expect(turn1Assistant.parts[0].text).toContain('outline a short plan');
        expect(turn1Assistant.parts[1].entries).toHaveLength(3);
        expect(turn1Assistant.parts[2]).toMatchObject({
            id        : 'tc-1',
            name      : 'Run unit tests',
            parsedArgs: {command: 'npm run test-unit'},
            result    : {exitCode: 0, passed: 42},
            startedAt : null,
            status    : 'done',
            type      : 'toolCall'
        });
        expect(turn1Assistant.parts[3]).toMatchObject({
            message   : 'execute: npm run test-unit',
            toolCallId: 'tc-1',
            type      : 'interrupt'
        });
        expect(turn1Assistant.parts[3].resolution).toMatchObject({
            decidedBy : '@tobiu',
            option    : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
            optionId  : 'allow-1',
            outcome   : 'selected',
            resolvedAt: '2027-01-01T12:00:05.000Z'
        });
        expect(turn1Assistant.parts[4]).toMatchObject({
            id    : 'tc-2',
            status: 'failed',
            type  : 'toolCall'
        });
        expect(turn1Assistant.parts[5]).toMatchObject({
            text: 'All 42 unit tests passed cleanly. The optional file missing.txt was absent.',
            type: 'text'
        });

        // Cancelled turn verification
        const turn2Assistant = historySnapshot[3];

        expect(turn2Assistant.status).toBe('stopped');
        expect(turn2Assistant.metadata.stopReason).toBe('cancelled');
        expect(turn2Assistant.metadata.interrupted).toBe(true);
        expect(turn2Assistant.parts.map(part => [part.type, part.status ?? null])).toEqual([
            ['text',     null],
            ['toolCall', 'stopped']
        ]);
        expect(turn2Assistant.parts[0].text).toBe('Starting the full benchmark suite now…');
        expect(historyTranslator.sessionTitle).toBe('Verify unit tests and clean up');

        // 2. Live Electron shell-transport path through real installFleetBridge
        let shellListener = null;

        const
            shellTarget     = {},
            shellBridge     = installFleetBridge({
                credentialIngress: 'shell',
                send             : async () => ({ok: true}),
                subscribeEvents  : listener => {
                    shellListener = listener;
                    return () => { shellListener = null }
                },
                target: shellTarget
            }),
            shellTranslator = Neo.create(SeatTranscriptTranslator, {seatId}),
            shellStore      = Neo.create(MessagesStore, {}),
            shellReducer    = Neo.create(SeatEventReducer, {store: shellStore}),
            shellHandle     = shellBridge.openSeatStream(seatId, {
                after  : 0,
                onEvent: frame => {
                    const {events} = shellTranslator.translateStreamFrame(frame);

                    shellReducer.apply(events)
                }
            });

        // Also send a non-seat-stream frame to verify installFleetBridge filters strictly
        shellListener({kind: 'topic', topic: 'roster'});

        for (const ev of liveEvents) {
            shellListener({
                data          : ev.data,
                event         : ev.event,
                id            : ev.id ?? null,
                kind          : 'seat-stream',
                receivedAt    : Date.now(),
                seatId,
                subscriptionId: 'sub-shell-1'
            })
        }

        shellHandle.close();
        expect(snapshotStore(shellStore)).toEqual(historySnapshot);

        // 3. Live browser HTTP SSE path through real installFleetBridge + ReadableStream
        const
            encoder        = new TextEncoder(),
            sseWireText    = `:hb\n\n${encodeSseWire(liveEvents)}`,
            sseChunks      = [sseWireText.slice(0, 220), sseWireText.slice(220, 900), sseWireText.slice(900)],
            httpTarget     = {},
            httpBridge     = installFleetBridge({
                bearerToken: sampleBearer,
                fetchImpl  : async () => ({
                    body: new ReadableStream({
                        start(controller) {
                            for (const piece of sseChunks) {
                                controller.enqueue(encoder.encode(piece))
                            }
                            controller.close()
                        }
                    }),
                    ok    : true,
                    status: 200
                }),
                target: httpTarget,
                url   : 'http://127.0.0.1:8083/fleet'
            }),
            httpTranslator = Neo.create(SeatTranscriptTranslator, {seatId}),
            httpStore      = Neo.create(MessagesStore, {}),
            httpReducer    = Neo.create(SeatEventReducer, {store: httpStore});

        let receivedAll = false,
            httpHandle  = null;
        const donePromise = new Promise(resolve => {
            httpHandle = httpBridge.openSeatStream(seatId, {
                after  : 0,
                onEvent: frame => {
                    const {events} = httpTranslator.translateStreamFrame(frame);

                    httpReducer.apply(events);

                    if (httpTranslator.getCursor().lastSeq === 14 && !receivedAll) {
                        receivedAll = true;
                        resolve()
                    }
                }
            })
        });

        await donePromise;
        httpHandle?.close();
        expect(snapshotStore(httpStore)).toEqual(historySnapshot);

        for (const inst of [
            historyReducer, historyStore, historyTranslator,
            shellReducer, shellStore, shellTranslator,
            httpReducer, httpStore, httpTranslator
        ]) {
            inst.destroy()
        }
    });

    test('AC-2: duplicate chunks (same/overlapping offset), repeated entries, reset snapshots, and gap reconnects change nothing', () => {
        const
            {entries, liveEvents} = buildRecordedSession(),
            baseTranslator        = Neo.create(SeatTranscriptTranslator, {seatId}),
            baseStore             = Neo.create(MessagesStore, {}),
            baseReducer           = Neo.create(SeatEventReducer, {store: baseStore}),
            noisyTranslator       = Neo.create(SeatTranscriptTranslator, {seatId}),
            noisyStore            = Neo.create(MessagesStore, {}),
            noisyReducer          = Neo.create(SeatEventReducer, {store: noisyStore});

        baseReducer.apply(baseTranslator.translateHistory(entries));
        const baseline = snapshotStore(baseStore);

        const pushFrame = (event, data, id = null) => {
            const {control, events} = noisyTranslator.translateStreamFrame({
                data,
                event,
                id,
                kind: 'seat-stream',
                seatId
            });

            noisyReducer.apply(events);
            return control
        };

        // Feed first part of session, duplicating chunks and entries aggressively
        for (const ev of liveEvents.slice(0, 15)) {
            pushFrame(ev.event, ev.data, ev.id);

            // Duplicate EVERY chunk and EVERY entry frame immediately!
            if (ev.event === 'chunk' || ev.event === 'entries' || ev.event === 'plan' || ev.event === 'tool') {
                pushFrame(ev.event, ev.data, ev.id)
            }
        }

        // Inject an overlapping partial chunk on the open assistant message stream
        pushFrame('chunk', {
            baseSeq : 7,
            kind    : 'message',
            offset  : 4,
            role    : 'agent',
            seatId,
            sessionId,
            text    : '42 unit tests passed cleanly. ',
            totalLen: 34,
            turn    : 1
        });

        // Simulate a backpressure GAP mid-stream
        const gapControl = pushFrame('gap', {from: 8, gap: true});

        expect(gapControl).toEqual({from: 8, gap: true, type: 'gap'});

        const cursorAfterGap = noisyTranslator.getCursor();

        expect(cursorAfterGap.lastSeq).toBe(7);

        // Reconnect from cursor: server sends ready, re-sends an overlapping committed entry (seq 7),
        // sends an openSnapshot reset chunk containing text already received plus a tiny suffix,
        // and then delivers the rest of the stream (with another duplicate at the end).
        pushFrame('ready', {after: cursorAfterGap.lastSeq, seatId, sessionId});
        pushFrame('entries', {entries: [entries[5], entries[6]], fromSeq: 6, seatId, sessionId, toSeq: 7});
        pushFrame('chunk', {
            baseSeq : 7,
            kind    : 'message',
            offset  : 0,
            reset   : true,
            role    : 'agent',
            seatId,
            sessionId,
            text    : 'All 42 unit tests passed cleanly. The optional file ',
            totalLen: 52,
            turn    : 1
        });

        for (const ev of liveEvents.slice(15)) {
            pushFrame(ev.event, ev.data, ev.id);
            pushFrame(ev.event, ev.data, ev.id)
        }

        // Re-deliver entire committed history once more after completion
        noisyReducer.apply(noisyTranslator.translateHistory(entries));

        expect(snapshotStore(noisyStore)).toEqual(baseline);

        for (const inst of [baseReducer, baseStore, baseTranslator, noisyReducer, noisyStore, noisyTranslator]) {
            inst.destroy()
        }
    });

    test('supports markdown plans and plan_removed updates via ACTIVITY_SNAPSHOT', () => {
        const
            translator = Neo.create(SeatTranscriptTranslator, {seatId}),
            store      = Neo.create(MessagesStore, {}),
            reducer    = Neo.create(SeatEventReducer, {store});

        reducer.apply(translator.translateHistory([
            {
                agentId : seatId,
                content : '# Release Checklist\n- Build\n- Verify',
                kind    : 'plan',
                path    : 'PLAN.md',
                planId  : 'rel-1',
                planType: 'markdown',
                seq     : 1,
                sessionId,
                ts      : '2027-01-01T12:00:00.000Z',
                turn    : 1
            },
            {
                agentId: seatId,
                kind   : 'turn_end',
                seq    : 2,
                sessionId,
                stopReason: 'end_turn',
                ts     : '2027-01-01T12:00:01.000Z',
                turn   : 1
            }
        ]));

        expect(store.count).toBe(1);
        expect(store.getAt(0).parts).toEqual([expect.objectContaining({
            content : '# Release Checklist\n- Build\n- Verify',
            path    : 'PLAN.md',
            planId  : 'rel-1',
            planType: 'markdown',
            removed : false,
            type    : 'plan'
        })]);

        reducer.apply(translator.translateHistory([
            {
                agentId: seatId,
                kind   : 'plan_removed',
                planId : 'rel-1',
                seq    : 3,
                sessionId,
                ts     : '2027-01-01T12:00:02.000Z',
                turn   : 1
            }
        ]));

        expect(store.getAt(0).parts[0].removed).toBe(true);

        reducer.destroy();
        store.destroy();
        translator.destroy()
    });

    test('AC-5: 2,000 transcript entries translate and reduce into Neo.chat.store.Messages in under 1,000 ms', () => {
        const entries = [];
        let seq = 0;

        // 400 turns × 5 entries/turn = 2,000 entries (user, thought, tool_call, assistant text, turn_end)
        for (let turn = 1; turn <= 400; turn++) {
            const baseTs = Date.UTC(2027, 0, 1, 12, 0, turn);

            entries.push(
                {
                    agentId: seatId, kind: 'message', role: 'user', seq: ++seq, sessionId,
                    text   : `Turn ${turn}: check module ${turn}`, ts: new Date(baseTs).toISOString(), turn
                },
                {
                    agentId: seatId, kind: 'thought', seq: ++seq, sessionId,
                    text   : `Inspecting module ${turn} before running checks.`, ts: new Date(baseTs + 100).toISOString(), turn
                },
                {
                    agentId   : seatId, kind: 'tool_call', rawInput: {module: `mod-${turn}`},
                    rawOutput : {ok: true}, seq: ++seq, sessionId, status: 'completed',
                    title     : `Check mod-${turn}`, toolCallId: `tc-${turn}`, toolKind: 'execute',
                    ts        : new Date(baseTs + 200).toISOString(), turn
                },
                {
                    agentId: seatId, kind: 'message', role: 'agent', seq: ++seq, sessionId,
                    text   : `Module ${turn} verified with zero issues.`, ts: new Date(baseTs + 300).toISOString(), turn
                },
                {
                    agentId: seatId, kind: 'turn_end', seq: ++seq, sessionId, stopReason: 'end_turn',
                    ts     : new Date(baseTs + 400).toISOString(), turn
                }
            )
        }

        expect(entries).toHaveLength(2000);

        const
            translator = Neo.create(SeatTranscriptTranslator, {seatId}),
            store      = Neo.create(MessagesStore, {}),
            reducer    = Neo.create(SeatEventReducer, {store}),
            startMs    = performance.now(),
            events     = translator.translateHistory(entries);

        reducer.apply(events);

        const elapsedMs = performance.now() - startMs;

        console.log(`[AC-5] 2,000 entries -> ${events.length} AG-UI events -> ${store.count} messages in ${elapsedMs.toFixed(1)} ms`);

        expect(store.count).toBe(800);
        expect(elapsedMs).toBeLessThan(1000);

        reducer.destroy();
        store.destroy();
        translator.destroy()
    });

    test('structured turn-origin classification treats cockpit, operator, and authored non-wake turns distinctly from wake turns', () => {
        expect(SeatTranscriptFormat.classifyTurnOrigin({
            metadata: {source: 'cockpit'},
            role    : 'user'
        })).toEqual({author: null, label: 'Cockpit', origin: 'cockpit', source: 'cockpit'});

        expect(SeatTranscriptFormat.classifyTurnOrigin({
            metadata: {author: '@tobiu', source: 'cockpit'},
            role    : 'user'
        })).toEqual({author: '@tobiu', label: 'Cockpit · @tobiu', origin: 'cockpit', source: 'cockpit'});

        expect(SeatTranscriptFormat.classifyTurnOrigin({
            metadata: {source: 'operator'},
            role    : 'user'
        })).toEqual({author: null, label: 'Cockpit', origin: 'cockpit', source: 'operator'});

        expect(SeatTranscriptFormat.classifyTurnOrigin({
            metadata: {author: '@tobiu'},
            role    : 'user'
        })).toEqual({author: '@tobiu', label: 'Cockpit · @tobiu', origin: 'cockpit', source: null});

        expect(SeatTranscriptFormat.classifyTurnOrigin({
            metadata: {author: '@tobiu', source: 'cli'},
            role    : 'user'
        })).toEqual({author: '@tobiu', label: 'Cockpit · @tobiu', origin: 'cockpit', source: 'cli'});

        expect(SeatTranscriptFormat.classifyTurnOrigin({
            metadata: {source: 'wake'},
            role    : 'user'
        })).toEqual({author: null, label: 'Wake', origin: 'wake', source: 'wake'});

        expect(SeatTranscriptFormat.classifyTurnOrigin({
            metadata: {author: '@neo-opus-ada', source: 'wake'},
            role    : 'user'
        })).toEqual({author: '@neo-opus-ada', label: 'Wake · @neo-opus-ada', origin: 'wake', source: 'wake'});

        // Unstamped user turns and assistant messages do not fabricate a source origin
        expect(SeatTranscriptFormat.classifyTurnOrigin({metadata: null, role: 'user'}))
            .toEqual({author: null, label: null, origin: null, source: null});
        expect(SeatTranscriptFormat.classifyTurnOrigin({metadata: {source: 'wake'}, role: 'assistant'}))
            .toEqual({author: null, label: null, origin: null, source: null});

        // Round-trip through translator + reducer preserves source and author verbatim
        const
            translator = Neo.create(SeatTranscriptTranslator, {seatId}),
            store      = Neo.create(MessagesStore, {}),
            reducer    = Neo.create(SeatEventReducer, {store});

        reducer.apply(translator.translateHistory([
            {agentId: seatId, author: '@tobiu', kind: 'message', role: 'user', seq: 1, sessionId, source: 'cockpit', text: 'Check CI', ts: '2027-01-01T12:00:00.000Z', turn: 1},
            {agentId: seatId, author: '@neo-opus-ada', kind: 'message', role: 'user', seq: 2, sessionId, source: 'wake', text: 'Mailbox wake', ts: '2027-01-01T12:01:00.000Z', turn: 2}
        ]));

        expect(store.getAt(0).metadata).toEqual({author: '@tobiu', source: 'cockpit'});
        expect(store.getAt(1).metadata).toEqual({author: '@neo-opus-ada', source: 'wake'});

        reducer.destroy();
        store.destroy();
        translator.destroy()
    });

    test('long answer stays intact live when commit spills to a truncated object, and shows preview + size from history', () => {
        const
            longAnswer  = 'A'.repeat(10000) + 'B'.repeat(10018),
            preview     = longAnswer.slice(0, 1024),
            spilledText = {artifact: '0002-text.txt', bytes: 20018, preview, truncated: true},
            longThought = 'T'.repeat(18500),
            thoughtObj  = {artifact: '0001-thought.txt', bytes: 18500, preview: longThought.slice(0, 512), truncated: true};

        // 1. Live path: stream 20,018 chars in chunks, then receive truncated commit descriptor
        const
            liveTranslator = Neo.create(SeatTranscriptTranslator, {seatId}),
            liveStore      = Neo.create(MessagesStore, {}),
            liveReducer    = Neo.create(SeatEventReducer, {store: liveStore});

        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {baseSeq: 0, kind: 'thought', offset: 0, role: null, seatId, sessionId, text: longThought, totalLen: longThought.length, turn: 1},
            event: 'chunk', kind: 'seat-stream', seatId
        }).events);
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {entries: [{agentId: seatId, kind: 'thought', seq: 1, sessionId, text: thoughtObj, ts: '2027-01-01T12:00:01.000Z', turn: 1}], fromSeq: 1, seatId, sessionId, toSeq: 1},
            event: 'entries', kind: 'seat-stream', seatId
        }).events);
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {baseSeq: 1, kind: 'message', offset: 0, role: 'agent', seatId, sessionId, text: longAnswer.slice(0, 10000), totalLen: 10000, turn: 1},
            event: 'chunk', kind: 'seat-stream', seatId
        }).events);
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {baseSeq: 1, kind: 'message', offset: 10000, role: 'agent', seatId, sessionId, text: longAnswer.slice(10000), totalLen: 20018, turn: 1},
            event: 'chunk', kind: 'seat-stream', seatId
        }).events);
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {
                entries  : [
                    {agentId: seatId, kind: 'message', role: 'agent', seq: 2, sessionId, text: spilledText, ts: '2027-01-01T12:00:02.000Z', turn: 1},
                    {agentId: seatId, kind: 'turn_end', seq: 3, sessionId, stopReason: 'end_turn', ts: '2027-01-01T12:00:03.000Z', turn: 1}
                ],
                fromSeq  : 2,
                seatId,
                sessionId,
                toSeq    : 3
            },
            event: 'entries', kind: 'seat-stream', seatId
        }).events);

        expect(liveStore.count).toBe(1);
        expect(liveStore.getAt(0).parts[0].text).toBe(longThought);
        expect(liveStore.getAt(0).parts[1].text).toBe(longAnswer);
        expect(liveStore.getAt(0).parts[1].text.length).toBe(20018);

        // 2. History path: no live buffer — renders preview + plain-word truncation notice with full size
        const
            histTranslator = Neo.create(SeatTranscriptTranslator, {seatId}),
            histStore      = Neo.create(MessagesStore, {}),
            histReducer    = Neo.create(SeatEventReducer, {store: histStore});

        histReducer.apply(histTranslator.translateHistory([
            {agentId: seatId, kind: 'thought', seq: 1, sessionId, text: thoughtObj, ts: '2027-01-01T12:00:01.000Z', turn: 1},
            {agentId: seatId, kind: 'message', role: 'agent', seq: 2, sessionId, text: spilledText, ts: '2027-01-01T12:00:02.000Z', turn: 1},
            {agentId: seatId, kind: 'message', role: 'user', seq: 3, sessionId, text: {artifact: '0003.txt', bytes: 25000, preview: '', truncated: true}, ts: '2027-01-01T12:00:03.000Z', turn: 2},
            {agentId: seatId, kind: 'turn_end', seq: 4, sessionId, stopReason: 'end_turn', ts: '2027-01-01T12:00:04.000Z', turn: 2}
        ]));

        const
            histThought = histStore.getAt(0).parts[0].text,
            histAnswer  = histStore.getAt(0).parts[1].text,
            emptyPrev   = histStore.getAt(1).parts[0].text;

        expect(histThought).toContain(longThought.slice(0, 512));
        expect(histThought).toContain('18,500 bytes');
        expect(histAnswer).toContain(preview);
        expect(histAnswer).toContain('Truncated in transcript history');
        expect(histAnswer).toContain('20,018 bytes (19.5 KB)');
        expect(emptyPrev).toContain('Truncated in transcript history');
        expect(emptyPrev).toContain('25,000 bytes');

        for (const inst of [liveReducer, liveStore, liveTranslator, histReducer, histStore, histTranslator]) inst.destroy()
    });

    test('partial live stream reconciled with a truncated commit keeps the longer text and appends the truncation notice', () => {
        const
            fullAnswer  = 'A'.repeat(10009) + 'B'.repeat(10009),
            halfAnswer  = fullAnswer.slice(0, 10009),
            preview     = fullAnswer.slice(0, 1024),
            spilledText = {artifact: '0002-text.txt', bytes: 20018, preview, truncated: true},
            fullThought = 'T'.repeat(18500),
            tinyThought = fullThought.slice(0, 120),
            thoughtPrev = fullThought.slice(0, 512),
            thoughtObj  = {artifact: '0001-thought.txt', bytes: 18500, preview: thoughtPrev, truncated: true},
            translator  = Neo.create(SeatTranscriptTranslator, {seatId}),
            store       = Neo.create(MessagesStore, {}),
            reducer     = Neo.create(SeatEventReducer, {store});

        // 1. Thought receives only 120 chars (< 512 stored preview) before truncated commit arrives
        reducer.apply(translator.translateStreamFrame({
            data : {baseSeq: 0, kind: 'thought', offset: 0, role: null, seatId, sessionId, text: tinyThought, totalLen: tinyThought.length, turn: 1},
            event: 'chunk', kind: 'seat-stream', seatId
        }).events);
        reducer.apply(translator.translateStreamFrame({
            data : {entries: [{agentId: seatId, kind: 'thought', seq: 1, sessionId, text: thoughtObj, ts: '2027-01-01T12:00:01.000Z', turn: 1}], fromSeq: 1, seatId, sessionId, toSeq: 1},
            event: 'entries', kind: 'seat-stream', seatId
        }).events);

        // 2. Answer receives half the chunks (10,009 of 20,018 bytes), stream drops, then truncated commit arrives
        reducer.apply(translator.translateStreamFrame({
            data : {baseSeq: 1, kind: 'message', offset: 0, role: 'agent', seatId, sessionId, text: halfAnswer, totalLen: halfAnswer.length, turn: 1},
            event: 'chunk', kind: 'seat-stream', seatId
        }).events);
        reducer.apply(translator.translateStreamFrame({
            data : {
                entries  : [
                    {agentId: seatId, kind: 'message', role: 'agent', seq: 2, sessionId, text: spilledText, ts: '2027-01-01T12:00:02.000Z', turn: 1},
                    {agentId: seatId, kind: 'turn_end', seq: 3, sessionId, stopReason: 'end_turn', ts: '2027-01-01T12:00:03.000Z', turn: 1}
                ],
                fromSeq  : 2,
                seatId,
                sessionId,
                toSeq    : 3
            },
            event: 'entries', kind: 'seat-stream', seatId
        }).events);

        const
            reconciledThought = store.getAt(0).parts[0].text,
            reconciledAnswer  = store.getAt(0).parts[1].text;

        // Thought kept longer stored preview (512 > 120) + truncation notice
        expect(reconciledThought.startsWith(thoughtPrev)).toBe(true);
        expect(reconciledThought).toContain('Truncated in transcript history');
        expect(reconciledThought).toContain('18,500 bytes');

        // Answer kept longer live prefix (10,009 > 1,024) + truncation notice
        expect(reconciledAnswer.startsWith(halfAnswer)).toBe(true);
        expect(reconciledAnswer).toContain('Truncated in transcript history');
        expect(reconciledAnswer).toContain('20,018 bytes (19.5 KB)');

        for (const inst of [reducer, store, translator]) inst.destroy()
    });

    test('failed turns always record failed status and concrete reason whether or not the agent already spoke', () => {
        const
            translator = Neo.create(SeatTranscriptTranslator, {seatId}),
            store      = Neo.create(MessagesStore, {}),
            reducer    = Neo.create(SeatEventReducer, {store});

        reducer.apply(translator.translateHistory([
            // Turn 1: agent already finished a text message, then turn_end reports an error
            {agentId: seatId, kind: 'message', role: 'user', seq: 1, sessionId, text: 'Run checks', ts: '2027-01-01T12:00:00.000Z', turn: 1},
            {agentId: seatId, kind: 'message', role: 'agent', seq: 2, sessionId, text: 'Starting the checks now.', ts: '2027-01-01T12:00:01.000Z', turn: 1},
            {agentId: seatId, error: 'Model provider returned HTTP 429 rate limit', kind: 'turn_end', seq: 3, sessionId, stopReason: 'error', ts: '2027-01-01T12:00:02.000Z', turn: 1},
            // Turn 2: agent fails before emitting any text or parts
            {agentId: seatId, kind: 'message', role: 'user', seq: 4, sessionId, text: 'Try again', ts: '2027-01-01T12:01:00.000Z', turn: 2},
            {agentId: seatId, error: {message: 'Upstream connection timed out after 30s'}, kind: 'turn_end', seq: 5, sessionId, stopReason: 'error', ts: '2027-01-01T12:01:30.000Z', turn: 2}
        ]));

        expect(store.count).toBe(4);

        const
            failedAfterText = store.getAt(1),
            failedSilent    = store.getAt(3);

        expect(failedAfterText.status).toBe('failed');
        expect(failedAfterText.parts[0].text).toBe('Starting the checks now.');
        expect(failedAfterText.metadata.error).toEqual({
            code   : 'error',
            message: 'Model provider returned HTTP 429 rate limit'
        });

        expect(failedSilent.status).toBe('failed');
        expect(failedSilent.parts).toEqual([]);
        expect(failedSilent.metadata.error).toEqual({
            code   : 'error',
            message: 'Upstream connection timed out after 30s'
        });

        reducer.destroy();
        store.destroy();
        translator.destroy()
    });

    test('live turn starting with a plan or tool call before the prompt flushes yields identical record order to reloaded history', () => {
        const
            entries = [
                {agentId: seatId, kind: 'message', role: 'user', seq: 1, sessionId, text: 'Plan and inspect the repo.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                {agentId: seatId, entries: [{content: 'Inspect repo', status: 'completed'}], kind: 'plan', seq: 2, sessionId, ts: '2027-01-01T12:00:01.000Z', turn: 1},
                {agentId: seatId, kind: 'tool_call', rawInput: {path: 'README.md'}, rawOutput: {ok: true}, seq: 3, sessionId, status: 'completed', title: 'Read README', toolCallId: 'tc-early', toolKind: 'read', ts: '2027-01-01T12:00:02.000Z', turn: 1},
                {agentId: seatId, kind: 'message', role: 'agent', seq: 4, sessionId, text: 'Done inspecting.', ts: '2027-01-01T12:00:03.000Z', turn: 1},
                {agentId: seatId, kind: 'turn_end', seq: 5, sessionId, stopReason: 'end_turn', ts: '2027-01-01T12:00:04.000Z', turn: 1}
            ],
            histTranslator = Neo.create(SeatTranscriptTranslator, {seatId}),
            histStore      = Neo.create(MessagesStore, {}),
            histReducer    = Neo.create(SeatEventReducer, {store: histStore}),
            liveTranslator = Neo.create(SeatTranscriptTranslator, {seatId}),
            liveStore      = Neo.create(MessagesStore, {}),
            liveReducer    = Neo.create(SeatEventReducer, {store: liveStore});

        histReducer.apply(histTranslator.translateHistory(entries));

        // Live order emitted by Brain when a turn starts with plan + tool before the buffered turnPrompt flushes:
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {baseSeq: 0, entries: [{content: 'Inspect repo', status: 'in_progress'}], seatId, sessionId, turn: 1},
            event: 'plan', kind: 'seat-stream', seatId
        }).events);
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {baseSeq: 0, seatId, sessionId, tool: {rawInput: {path: 'README.md'}, status: 'in_progress', title: 'Read README', toolCallId: 'tc-early', toolKind: 'read'}, turn: 1},
            event: 'tool', kind: 'seat-stream', seatId
        }).events);
        // Prompt flushes AFTER live plan & tool already opened the assistant card
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {entries: [entries[0], entries[1], entries[2]], fromSeq: 1, seatId, sessionId, toSeq: 3},
            event: 'entries', kind: 'seat-stream', seatId
        }).events);
        liveReducer.apply(liveTranslator.translateStreamFrame({
            data : {entries: [entries[3], entries[4]], fromSeq: 4, seatId, sessionId, toSeq: 5},
            event: 'entries', kind: 'seat-stream', seatId
        }).events);

        expect(liveStore.items.map(rec => rec.role)).toEqual(['user', 'assistant']);
        expect(snapshotStore(liveStore)).toEqual(snapshotStore(histStore));

        for (const inst of [histReducer, histStore, histTranslator, liveReducer, liveStore, liveTranslator]) inst.destroy()
    });

    test('history tool calls and thoughts omit startedAt when none was recorded and preserve explicit startedAt when present', () => {
        const
            translator = Neo.create(SeatTranscriptTranslator, {seatId}),
            store      = Neo.create(MessagesStore, {}),
            reducer    = Neo.create(SeatEventReducer, {store});

        reducer.apply(translator.translateHistory([
            {agentId: seatId, kind: 'thought', seq: 1, sessionId, text: 'Checking tests.', ts: '2027-01-01T12:00:05.000Z', turn: 1},
            {agentId: seatId, kind: 'tool_call', rawInput: {cmd: 'npm test'}, rawOutput: {ok: true}, seq: 2, sessionId, status: 'completed', title: 'Run suite', toolCallId: 'tc-no-start', toolKind: 'execute', ts: '2027-01-01T12:00:15.000Z', turn: 1},
            {agentId: seatId, kind: 'tool_call', rawInput: {cmd: 'npm run lint'}, rawOutput: {ok: true}, seq: 3, sessionId, startedAt: '2027-01-01T12:00:16.000Z', status: 'completed', title: 'Run lint', toolCallId: 'tc-with-start', toolKind: 'execute', ts: '2027-01-01T12:00:20.000Z', turn: 1},
            {agentId: seatId, kind: 'turn_end', seq: 4, sessionId, stopReason: 'end_turn', ts: '2027-01-01T12:00:21.000Z', turn: 1}
        ]));

        const parts = store.getAt(0).parts;

        expect(parts[0]).toMatchObject({endedAt: '2027-01-01T12:00:05.000Z', startedAt: null, type: 'reasoning'});
        expect(parts[1]).toMatchObject({endedAt: '2027-01-01T12:00:15.000Z', id: 'tc-no-start', startedAt: null, type: 'toolCall'});
        expect(parts[2]).toMatchObject({endedAt: '2027-01-01T12:00:20.000Z', id: 'tc-with-start', startedAt: '2027-01-01T12:00:16.000Z', type: 'toolCall'});

        reducer.destroy();
        store.destroy();
        translator.destroy()
    });

    test('HTTP SSE openSeatStream emits closed on unexpected EOF or fetch drop and forwards terminal replaced without closed', async () => {
        const encoder = new TextEncoder();

        // 1. Unexpected EOF emits closed
        const eofFrames = [];
        const eofBridge = installFleetBridge({
            bearerToken: sampleBearer,
            fetchImpl  : async () => ({
                body  : new ReadableStream({
                    start(controller) {
                        controller.enqueue(encoder.encode('event: ready\ndata: {"after":0,"seatId":"ada","sessionId":"s1"}\n\n'));
                        controller.close()
                    }
                }),
                ok    : true,
                status: 200
            }),
            target: {},
            url   : 'http://127.0.0.1:8083/fleet'
        });

        eofBridge.openSeatStream('ada', {after: 0, onEvent: frame => eofFrames.push(frame)});
        await expect.poll(() => eofFrames.map(f => f.event)).toEqual(['ready', 'closed']);

        // 2. Terminal replaced event does NOT emit a trailing closed event
        const replacedFrames = [];
        const replacedBridge = installFleetBridge({
            bearerToken: sampleBearer,
            fetchImpl  : async () => ({
                body  : new ReadableStream({
                    start(controller) {
                        controller.enqueue(encoder.encode('event: ready\ndata: {"after":0,"seatId":"ada","sessionId":"s1"}\n\n'));
                        controller.enqueue(encoder.encode('event: replaced\ndata: {"reason":"opened elsewhere"}\n\n'));
                        controller.close()
                    }
                }),
                ok    : true,
                status: 200
            }),
            target: {},
            url   : 'http://127.0.0.1:8083/fleet'
        });

        replacedBridge.openSeatStream('ada', {after: 0, onEvent: frame => replacedFrames.push(frame)});
        await expect.poll(() => replacedFrames.map(f => f.event)).toEqual(['ready', 'replaced']);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(replacedFrames.map(f => f.event)).toEqual(['ready', 'replaced']);

        // 3. Network failure emits closed
        const dropFrames = [];
        const dropBridge = installFleetBridge({
            bearerToken: sampleBearer,
            fetchImpl  : async () => { throw new TypeError('Failed to fetch') },
            target     : {},
            url        : 'http://127.0.0.1:8083/fleet'
        });

        dropBridge.openSeatStream('ada', {after: 0, onEvent: frame => dropFrames.push(frame)});
        await expect.poll(() => dropFrames.map(f => f.event)).toEqual(['closed']);
        expect(dropFrames[0].data.reason).toContain('Failed to fetch')
    });

    test('SeatEventReducer finalizes waiting permission tool calls to stopped on cancelled turn_end and interruptOpenMessages', () => {
        const
            translator = Neo.create(SeatTranscriptTranslator, {seatId}),
            store      = Neo.create(MessagesStore, {}),
            reducer    = Neo.create(SeatEventReducer, {store});

        try {
            // 1. Cut permission prompt followed by cancelled/interrupted turn_end
            reducer.apply(translator.translateHistory([
                {agentId: seatId, kind: 'message', role: 'user', seq: 1, sessionId, text: 'Run cleanup.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                {
                    agentId  : seatId,
                    asked    : {command: 'rm -rf dist', kind: 'execute', summary: 'execute: rm -rf dist'},
                    decidedAt: '2027-01-01T12:00:02.000Z',
                    kind     : 'permission',
                    outcome  : 'cancelled',
                    reason   : 'seat stopped',
                    requestId: 'perm-cut-1',
                    seq      : 2,
                    sessionId,
                    toolCall : {kind: 'execute', rawInput: {command: 'rm -rf dist'}, title: 'Clean dist', toolCallId: 'tc-cut-1'},
                    ts       : '2027-01-01T12:00:02.000Z',
                    turn     : 1
                },
                {agentId: seatId, interrupted: true, kind: 'turn_end', seq: 3, sessionId, stopReason: 'interrupted', ts: '2027-01-01T12:00:03.000Z', turn: 1}
            ]));

            const cancelledRec = store.getAt(1);

            expect(cancelledRec.status).toBe('stopped');
            expect(cancelledRec.parts.find(p => p.type === 'toolCall')?.status).toBe('stopped');

            // 2. Open waiting permission prompt without turn_end finalized by interruptOpenMessages
            reducer.apply(translator.translateHistory([
                {agentId: seatId, kind: 'message', role: 'user', seq: 4, sessionId, text: 'Deploy build.', ts: '2027-01-01T12:01:00.000Z', turn: 2},
                {
                    agentId  : seatId,
                    asked    : {command: 'npm run deploy', kind: 'execute', summary: 'execute: npm run deploy'},
                    kind     : 'permission',
                    requestId: 'perm-cut-2',
                    seq      : 5,
                    sessionId,
                    toolCall : {kind: 'execute', rawInput: {command: 'npm run deploy'}, title: 'Deploy', toolCallId: 'tc-cut-2'},
                    ts       : '2027-01-01T12:01:01.000Z',
                    turn     : 2
                }
            ]));

            const waitingRec = store.getAt(3);

            expect(waitingRec.parts.find(p => p.type === 'toolCall')?.status).toBe('waiting');

            const updated = reducer.interruptOpenMessages({timestamp: '2027-01-01T12:01:05.000Z'});

            expect(updated).toBe(1);
            expect(waitingRec.status).toBe('stopped');
            expect(waitingRec.parts.find(p => p.type === 'toolCall')).toMatchObject({
                endedAt: '2027-01-01T12:01:05.000Z',
                status : 'stopped'
            })
        } finally {
            reducer.destroy();
            store.destroy();
            translator.destroy()
        }
    });

    test('permission entry arriving after its committed tool_call attaches the interrupt without doubling tool args', () => {
        const
            translator = Neo.create(SeatTranscriptTranslator, {seatId}),
            store      = Neo.create(MessagesStore, {}),
            reducer    = Neo.create(SeatEventReducer, {store});

        try {
            reducer.apply(translator.translateHistory([
                {agentId: seatId, kind: 'message', role: 'user', seq: 1, sessionId, text: 'Deploy build.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                {agentId: seatId, interrupted: true, kind: 'tool_call', rawInput: {command: 'npm run deploy'}, seq: 2, sessionId, status: 'pending', title: 'Deploy', toolCallId: 'tc-late-perm', toolKind: 'execute', ts: '2027-01-01T12:00:03.000Z', turn: 1},
                {agentId: seatId, interrupted: true, kind: 'turn_end', seq: 3, sessionId, stopReason: 'interrupted', ts: '2027-01-01T12:00:03.000Z', turn: 1},
                {
                    agentId  : seatId,
                    asked    : {command: 'npm run deploy', kind: 'execute', summary: 'execute: npm run deploy'},
                    decidedAt: '2027-01-01T12:00:03.000Z',
                    decidedBy: 'system:seat-exit',
                    kind     : 'permission',
                    outcome  : 'cancelled',
                    reason   : 'seat-exited',
                    requestId: 'perm-late-1',
                    seq      : 4,
                    sessionId,
                    toolCall : {kind: 'execute', rawInput: {command: 'npm run deploy'}, title: 'Deploy', toolCallId: 'tc-late-perm'},
                    ts       : '2027-01-01T12:00:03.000Z',
                    turn     : 1
                }
            ]));

            const
                assistantRec = store.getAt(1),
                toolParts    = assistantRec.parts.filter(p => p.type === 'toolCall'),
                interrupts   = assistantRec.parts.filter(p => p.type === 'interrupt');

            expect(assistantRec.status).toBe('stopped');
            expect(toolParts).toHaveLength(1);
            expect(toolParts[0].args).toBe('{"command":"npm run deploy"}');
            expect(toolParts[0].status).toBe('stopped');
            expect(interrupts).toHaveLength(1);
            expect(interrupts[0].message).toBe('execute: npm run deploy');
            expect(interrupts[0].resolution).toMatchObject({decidedBy: 'system:seat-exit', outcome: 'cancelled', reason: 'seat-exited'})
        } finally {
            reducer.destroy();
            store.destroy();
            translator.destroy()
        }
    })
});
