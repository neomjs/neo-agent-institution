import {setup} from '../../../../../../setup.mjs';

setup({
    appConfig: {
        name: 'SeatConversationInteractiveTest'
    }
});

import {test, expect}        from '@playwright/test';
import Neo                   from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core             from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import AgentCard             from '../../../../../../../../apps/agentos/view/fleet/roster/card/Container.mjs';
import ConversationComposer  from '../../../../../../../../apps/agentos/view/fleet/conversation/Composer.mjs';
import ConversationContainer from '../../../../../../../../apps/agentos/view/fleet/conversation/Container.mjs';
import ConversationInterrupt from '../../../../../../../../apps/agentos/view/fleet/conversation/Interrupt.mjs';
import EngineComposer        from '../../../../../../../../node_modules/neo.mjs/src/chat/Composer.mjs';
import EngineInterruptPart   from '../../../../../../../../node_modules/neo.mjs/src/chat/part/Interrupt.mjs';
import SeatTranscriptFormat  from '../../../../../../../../apps/agentos/util/SeatTranscriptFormat.mjs';

const settle = (ms=20) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * @summary Extracts all rendered text strings recursively from a Neo VDOM tree.
 * @param {Object|null} node
 * @returns {String}
 */
function flattenVdomText(node) {
    if (!node || typeof node !== 'object') return '';

    let parts = [];

    if (typeof node.text === 'string') parts.push(node.text);
    if (Array.isArray(node.cn)) {
        for (const child of node.cn) parts.push(flattenVdomText(child))
    }

    return parts.filter(Boolean).join(' ')
}

/**
 * @summary Builds a controllable interactive Fleet bridge mock for unit tests.
 * @param {Object} [config={}]
 * @returns {Object}
 */
function createInteractiveBridge({
    answerHandler      = null,
    cancelHandler      = null,
    entriesBySession   = {},
    pendingBySeat      = {},
    promptHandler      = null,
    runtimeRows        = [],
    sessionsBySeat     = {}
} = {}) {
    const
        answerCalls = [],
        cancelCalls = [],
        promptCalls = [],
        streams     = new Map();

    const bridge = {
        async answerPermission(params) {
            answerCalls.push(params);

            if (answerHandler) return answerHandler(params);

            return {
                decidedAt: '2027-01-02T09:00:00.000Z',
                decidedBy: '@operator',
                ok       : true,
                option   : {kind: 'allow_once', name: 'Allow', optionId: params.optionId},
                optionId : params.optionId,
                requestId: params.requestId,
                status   : 'answered'
            }
        },
        async cancelSeatTurn(params) {
            cancelCalls.push(params);

            if (cancelHandler) return cancelHandler(params);

            return {agentId: params.agentId, ok: true, status: 'cancelling'}
        },
        async fleetRuntimeStatus() {
            return structuredClone(runtimeRows)
        },
        async listPermissionRequests({seatId}={}) {
            const list = seatId
                ? (pendingBySeat[seatId] ?? [])
                : Object.values(pendingBySeat).flat();

            return {count: list.length, ok: true, requests: structuredClone(list)}
        },
        async listTranscripts({agentId}) {
            return {agentId, sessions: structuredClone(sessionsBySeat[agentId] ?? [])}
        },
        openSeatStream(seatId, {after = 0, onEvent, sessionId = null} = {}) {
            const entry = {after, closed: false, onEvent, seatId, sessionId};

            streams.set(seatId, entry);
            return {
                close() {
                    entry.closed = true
                }
            }
        },
        async promptSeat(params) {
            promptCalls.push(params);

            if (promptHandler) return promptHandler(params);

            return {agentId: params.agentId, ok: true, status: 'started'}
        },
        async readTranscript({agentId, sessionId}) {
            const entries = structuredClone(entriesBySession[sessionId] ?? []);

            return {
                agentId,
                entries,
                firstSeq: entries[0]?.seq ?? null,
                hasMore : false,
                lastSeq : entries.at(-1)?.seq ?? null,
                sessionId
            }
        }
    };

    return {
        answerCalls,
        bridge,
        cancelCalls,
        emit(seatId, frame) {
            streams.get(seatId)?.onEvent?.({kind: 'seat-stream', seatId, ...frame})
        },
        pendingBySeat,
        promptCalls
    }
}

test.describe('Interactive conversation composer, turn stop, drafts, and permission cards', () => {
    test('composer extends Neo.chat.Composer, sends without duplicating user bubble, supports queuing, and stops turns via cancelSeatTurn', async () => {
        let promptSeq = 0;

        const
            mock = createInteractiveBridge({
                promptHandler: ({agentId, text}) => {
                    promptSeq++;
                    return promptSeq === 1
                        ? {agentId, ok: true, status: 'started'}
                        : {agentId, ahead: 1, ok: true, status: 'queued'}
                },
                sessionsBySeat: {'acp-a': []}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride      : mock.bridge,
                permissionPollFastMs: 60000,
                permissionPollIdleMs: 60000
            });

        try {
            const
                composer = pane.getReference('composer'),
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages');

            expect(composer instanceof ConversationComposer).toBe(true);
            expect(composer instanceof EngineComposer).toBe(true);
            expect(composer.files).toBe(false);

            pane.record = {agentId: 'acp-a', displayName: 'Alpha', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(provider.getData('showComposer')).toBe(true);
            expect(provider.getData('canSubmitComposer')).toBe(true);

            // Submit first prompt: must call promptSeat and NOT insert a local duplicate user bubble
            composer.draft = {files: [], text: 'First prompt'};
            expect(composer.submit()).toBe(true);
            await settle();

            expect(mock.promptCalls).toEqual([{agentId: 'acp-a', text: 'First prompt'}]);
            expect(store.count).toBe(0);
            expect(provider.getData('turnRunning')).toBe(true);
            expect(composer.getStopButton().hidden).toBe(false);
            expect(composer.getSendButton().text).toBe('Queue');

            // User prompt returns ONCE from the live SSE stream
            mock.emit('acp-a', {
                data : {
                    entries  : [{agentId: 'acp-a', author: '@operator', kind: 'message', role: 'user', seq: 1, sessionId: 's1', source: 'cockpit', text: 'First prompt', ts: '2027-01-02T08:00:00.000Z', turn: 1}],
                    fromSeq  : 1,
                    seatId   : 'acp-a',
                    sessionId: 's1',
                    toSeq    : 1
                },
                event: 'entries'
            });
            expect(store.count).toBe(1);

            // Queue a second prompt while turn 1 is still running
            composer.draft = {files: [], text: 'Queued follow-up'};
            expect(composer.submit()).toBe(true);
            await settle();

            expect(mock.promptCalls).toHaveLength(2);
            expect(provider.getData('queuedCount')).toBe(1);
            expect(provider.getData('composerStatusKind')).toBe('queued');
            expect(provider.getData('composerStatusText')).toContain('1 prompt queued');

            // Press Stop -> calls cancelSeatTurn without stopping seat
            composer.onStopButtonClick();
            await settle();

            expect(mock.cancelCalls).toEqual([{agentId: 'acp-a'}]);
            expect(provider.getData('cancellingTurn')).toBe(true);

            // Turn 1 ends cancelled -> cancellingTurn clears, queued turn runs next
            mock.emit('acp-a', {
                data : {
                    entries  : [{agentId: 'acp-a', cancelledBy: '@operator', interrupted: true, kind: 'turn_end', seq: 2, sessionId: 's1', stopReason: 'cancelled', ts: '2027-01-02T08:00:02.000Z', turn: 1}],
                    fromSeq  : 2,
                    seatId   : 'acp-a',
                    sessionId: 's1',
                    toSeq    : 2
                },
                event: 'entries'
            });
            expect(provider.getData('cancellingTurn')).toBe(false);
            expect(provider.getData('queuedCount')).toBe(0);
            expect(provider.getData('turnRunning')).toBe(false);
            expect(composer.getStopButton().hidden).toBe(true)
        } finally {
            pane.destroy()
        }
    });

    test('preserves per-seat drafts in StateProvider across seat switches, stopped/login seats, refused sends, and undelivered entries', async () => {
        const
            mock = createInteractiveBridge({
                promptHandler : ({agentId}) => ({agentId, ok: false, reason: 'login', seatState: 'login', status: 'refused'}),
                runtimeRows   : [{agentId: 'acp-login', authRequired: true, running: true, state: 'running'}],
                sessionsBySeat: {'acp-a': [], 'acp-login': []}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride      : mock.bridge,
                permissionPollFastMs: 60000,
                permissionPollIdleMs: 60000
            });

        try {
            const
                composer = pane.getReference('composer'),
                provider = pane.getStateProvider();

            // Stopped seat: draft stays editable & saved, clear guidance shown, submit blocked cleanly
            pane.record = {agentId: 'acp-stopped', displayName: 'Delta', harnessType: 'acp', state: 'off'};
            await settle();

            expect(provider.getData('showComposer')).toBe(true);
            expect(provider.getData('canSubmitComposer')).toBe(false);
            expect(provider.getData('composerStatusText')).toContain('Delta is stopped');
            expect(provider.getData('composerStatusText')).toContain('draft is saved');

            composer.draft = {files: [], text: 'Keep this stopped draft'};
            expect(provider.getDraft('acp-stopped')).toBe('Keep this stopped draft');
            expect(composer.submit()).toBe(false);
            expect(composer.getText()).toBe('Keep this stopped draft');
            expect(mock.promptCalls).toHaveLength(0);

            // Switch to login-waiting seat: detected via fleetRuntimeStatus authRequired=true
            pane.record = {agentId: 'acp-login', displayName: 'Echo', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(provider.getData('needsLogin')).toBe(true);
            expect(provider.getData('canSubmitComposer')).toBe(false);
            expect(provider.getData('composerStatusText')).toContain('waiting for sign-in');
            composer.draft = {files: [], text: 'Keep this login draft'};
            expect(provider.getDraft('acp-login')).toBe('Keep this login draft');

            // Switch back to stopped seat: exact draft restored from StateProvider
            pane.record = {agentId: 'acp-stopped', displayName: 'Delta', harnessType: 'acp', state: 'off'};
            await settle();
            expect(composer.getText()).toBe('Keep this stopped draft');

            // Switch to running seat where promptSeat refuses with reason='login': draft must be restored!
            pane.record = {agentId: 'acp-a', displayName: 'Alpha', harnessType: 'acp', state: 'ok'};
            await settle();
            composer.draft = {files: [], text: 'Prompt that hits login race'};
            composer.submit();
            await settle();

            expect(composer.getText()).toBe('Prompt that hits login race');
            expect(provider.getDraft('acp-a')).toBe('Prompt that hits login race');
            expect(provider.getData('needsLogin')).toBe(true);

            // Live undelivered entry restores queued prompt back into the draft
            provider.clearDraft('acp-a');
            composer.clear();
            mock.emit('acp-a', {
                data : {
                    entries  : [{agentId: 'acp-a', author: '@operator', kind: 'undelivered', reason: 'stopped', role: 'user', seq: 5, sessionId: 's1', source: 'cockpit', text: 'Queued before stop', ts: '2027-01-02T08:10:00.000Z'}],
                    fromSeq  : 5,
                    seatId   : 'acp-a',
                    sessionId: 's1',
                    toSeq    : 5
                },
                event: 'entries'
            });
            expect(provider.getDraft('acp-a')).toBe('Queued before stop');
            expect(composer.getText()).toBe('Queued before stop');
            expect(provider.getData('composerStatusText')).toContain('restored to the draft')
        } finally {
            pane.destroy()
        }
    });

    test('ConversationInterrupt renders structured kind/command/paths without agent title, reveals invisible chars without double-escaping, expands long content, and renders verbatim safe-ordered options', async () => {
        const
            longCommand = `echo "[U+202E]already-marked" && echo "\u202Eraw-bidi" && ${'segment-'.repeat(45)}END_MARKER`,
            longPaths   = Array.from({length: 6}, (_, idx) => `/workspace/module-${idx + 1}/file-${idx + 1}.mjs`),
            part        = SeatTranscriptFormat.buildLivePermissionInterrupt({
                asked: {
                    agentTitle         : 'INNOCENT_AGENT_TITLE_MUST_NOT_SHOW',
                    command            : `echo "[U+202E]already-marked" && echo "\u202Eraw-bidi" && ${'segment-'.repeat(45)}END_MARKER`,
                    hasHiddenCharacters: true,
                    hiddenCodePoints   : ['U+202E'],
                    kind               : 'execute',
                    paths              : longPaths,
                    summary            : `execute: ${longCommand}`
                },
                options: [
                    {kind: 'allow_always',  name: 'Allow always',  optionId: 'opt-allow-always'},
                    {kind: 'allow_once',    name: 'Allow once',    optionId: 'opt-allow-once'},
                    {kind: 'reject_always', name: 'Reject always', optionId: 'opt-reject-always'},
                    {kind: 'reject_once',   name: 'Reject once',   optionId: 'opt-reject-once'}
                ],
                requestId: 'perm-100',
                seatId   : 'acp-a',
                sessionId: 's1',
                since    : '2027-01-02T08:15:00.000Z',
                toolCall : {title: 'SPOOFED_TOOL_TITLE_MUST_NOT_SHOW', toolCallId: 'tc-1'}
            }, {interruptId: 's1:t1:permission:perm-100'}),
            card        = Neo.create(ConversationInterrupt, {part});

        try {
            expect(card instanceof EngineInterruptPart).toBe(true);

            const
                detailsCmp  = card.getReference('details').items[0],
                detailsText = flattenVdomText(detailsCmp.vdom),
                actionBtns  = card.getReference('actions').items;

            // Never displays agent title; displays structured kind, full command, full paths, and [U+202E] without double-escaping
            expect(detailsText).not.toContain('INNOCENT_AGENT_TITLE_MUST_NOT_SHOW');
            expect(detailsText).not.toContain('SPOOFED_TOOL_TITLE_MUST_NOT_SHOW');
            expect(detailsText).toContain('execute');
            expect(detailsText).toContain('Waiting since');
            expect(detailsText).toContain('[U+202E]already-marked');
            expect(detailsText).toContain('[U+202E]raw-bidi');
            expect(detailsText).not.toContain('[[U+202E]]');
            expect(detailsText).not.toContain('\\u{202e}');
            expect(detailsText).toContain('END_MARKER');
            expect(detailsText).toContain('/workspace/module-6/file-6.mjs');
            expect(detailsText).toContain('Show full command');
            expect(detailsText).toContain('Show all 6 paths');

            // Expanding long command toggles aria-expanded and button label
            card.onExpandToggleClick({target: {data: {section: 'command'}}});
            expect(flattenVdomText(card.getReference('details').items[0].vdom)).toContain('Collapse command');

            // Options render verbatim in safe order: reject_once, reject_always, allow_once, allow_always LAST
            expect(actionBtns.map(btn => ({
                id  : btn.vdom['data-option-id'],
                kind: btn.vdom['data-option-kind'],
                text: btn.text
            }))).toEqual([
                {id: 'opt-reject-once',   kind: 'reject_once',   text: 'Reject once'},
                {id: 'opt-reject-always', kind: 'reject_always', text: 'Reject always'},
                {id: 'opt-allow-once',    kind: 'allow_once',    text: 'Allow once'},
                {id: 'opt-allow-always',  kind: 'allow_always',  text: 'Allow always'}
            ]);

            // Emitting a choice preserves verbatim optionId (never {approved, scope})
            let resolvedEvent = null;

            card.on('resolve', data => {resolvedEvent = data});
            card.onPermissionOptionClick({component: actionBtns[0]});

            expect(resolvedEvent).not.toBeNull();
            expect(resolvedEvent.payload).toEqual({
                kind     : 'reject_once',
                name     : 'Reject once',
                optionId : 'opt-reject-once',
                requestId: 'perm-100'
            });
            expect(resolvedEvent.payload.approved).toBeUndefined();
            expect(resolvedEvent.payload.scope).toBeUndefined()
        } finally {
            card.destroy()
        }
    });

    test('permission answers handle reject_once vs confirmed allow, cross-window already-answered attribution, and zero duplicate cards on SSE commit', async () => {
        const
            pendingReq = {
                asked: {
                    command            : 'rm -rf tmp-build',
                    hasHiddenCharacters: false,
                    hiddenCodePoints   : [],
                    kind               : 'execute',
                    paths              : ['/tmp/build'],
                    summary            : 'execute: rm -rf tmp-build [/tmp/build]'
                },
                options: [
                    {kind: 'allow_once',  name: 'Allow',  optionId: 'yes'},
                    {kind: 'reject_once', name: 'Refuse', optionId: 'no'}
                ],
                requestId: 'perm-race-1',
                seatId   : 'acp-a',
                sessionId: 's1',
                since    : '2027-01-02T09:00:00.000Z',
                toolCallId: 'call-1'
            },
            mock = createInteractiveBridge({
                answerHandler: params => ({
                    decidedAt: '2027-01-02T09:00:05.000Z',
                    decidedBy: '@peer-window',
                    ok       : false,
                    option   : {kind: 'reject_once', name: 'Refuse', optionId: 'no'},
                    optionId : 'no',
                    reason   : 'viewer-answered',
                    requestId: params.requestId,
                    seatId   : 'acp-a',
                    status   : 'already-answered'
                }),
                pendingBySeat : {'acp-a': [pendingReq]},
                sessionsBySeat: {'acp-a': []}
            }),
            pane = Neo.create(ConversationContainer, {
                bridgeOverride      : mock.bridge,
                permissionPollFastMs: 60000,
                permissionPollIdleMs: 60000
            });

        try {
            const
                controller = pane.getController(),
                provider   = pane.getStateProvider(),
                store      = provider.getStore('messages');

            pane.record = {agentId: 'acp-a', displayName: 'Alpha', harnessType: 'acp', state: 'ok'};
            await settle();

            expect(provider.getData('pendingPermissionCount')).toBe(1);
            expect(provider.getData('headerBadgeLabel')).toBe('Asking');
            expect(store.count).toBe(1);

            const interruptPart = store.getAt(0).parts.find(p => p.type === 'interrupt');

            expect(interruptPart.metadata.requestId).toBe('perm-race-1');
            expect(interruptPart.resolution).toBeNull();

            // Simulate clicking Allow after another window already answered Refuse
            mock.pendingBySeat['acp-a'] = [];
            await controller.onPermissionResolve({
                component  : null,
                interruptId: interruptPart.id,
                payload    : {kind: 'allow_once', name: 'Allow', optionId: 'yes', requestId: 'perm-race-1'},
                status     : 'resolved'
            });

            // Must have passed confirmed: true for allow_once
            expect(mock.answerCalls).toEqual([{confirmed: true, optionId: 'yes', requestId: 'perm-race-1'}]);

            const updatedPart = store.getAt(0).parts.find(p => p.type === 'interrupt');

            expect(updatedPart.resolution.decidedBy).toBe('@peer-window');
            expect(updatedPart.resolution.option.name).toBe('Refuse');
            expect(provider.getData('pendingPermissionCount')).toBe(0);

            // Durable SSE permission entry arrives -> reconciles IN PLACE with zero duplicate interrupt parts
            mock.emit('acp-a', {
                data : {
                    entries: [{
                        agentId  : 'acp-a',
                        asked    : pendingReq.asked,
                        decidedAt: '2027-01-02T09:00:05.000Z',
                        decidedBy: '@peer-window',
                        kind     : 'permission',
                        option   : {kind: 'reject_once', name: 'Refuse', optionId: 'no'},
                        optionId : 'no',
                        options  : pendingReq.options,
                        outcome  : 'selected',
                        reason   : 'viewer-answered',
                        requestId: 'perm-race-1',
                        seq      : 2,
                        sessionId: 's1',
                        toolCall : {kind: 'execute', toolCallId: 'call-1'},
                        ts       : '2027-01-02T09:00:05.000Z',
                        turn     : 1
                    }],
                    fromSeq  : 2,
                    seatId   : 'acp-a',
                    sessionId: 's1',
                    toSeq    : 2
                },
                event: 'entries'
            });

            const allInterrupts = store.items.flatMap(rec => rec.parts.filter(p => p.type === 'interrupt'));

            expect(allInterrupts).toHaveLength(1);
            expect(allInterrupts[0].resolution.decidedBy).toBe('@peer-window')
        } finally {
            pane.destroy()
        }
    });

    test('Fleet card shows clickable Asking indicator only when pendingPermissionCount > 0 and emits openConversation', () => {
        const card = Neo.create(AgentCard, {
            record: {
                agentId               : 'acp-alpha',
                displayName           : 'Alpha',
                harnessType           : 'acp',
                pendingPermissionCount: 0,
                sources               : {roster: {confidence: 'observed', source: 'fleet:listAgents', state: 'wired'}, runtime: {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'wired'}},
                state                 : 'ok'
            }
        });

        try {
            const chip = card.getReference('card-asking');

            expect(chip.hidden).toBe(true);

            card.record = {...card.record, pendingPermissionCount: 2};
            expect(chip.hidden).toBe(false);
            expect(chip.text).toBe('Asking (2)');

            let opened = null;

            card.on('openConversation', data => {opened = data});
            card.getController().onAskingClick();
            expect(opened).toMatchObject({agentId: 'acp-alpha'})
        } finally {
            card.destroy()
        }
    });

    test('composes cleanly with #1438 stopped-seat history: settles open permissions, blocks submit while keeping draft, suppresses polls while stopped, and resumes on Start', async () => {
        let listPermCalls = 0,
            openStreamCalls = 0;

        const
            pendingReq = {
                asked: {
                    command            : 'npm run build',
                    hasHiddenCharacters: false,
                    hiddenCodePoints   : [],
                    kind               : 'execute',
                    paths              : ['/workspace/app.mjs'],
                    summary            : 'execute: npm run build'
                },
                options: [
                    {kind: 'allow_once',  name: 'Allow once',  optionId: 'allow'},
                    {kind: 'reject_once', name: 'Reject once', optionId: 'reject'}
                ],
                requestId : 'perm-stop-1',
                seatId    : 'acp-a',
                sessionId : 's1',
                since     : '2027-01-02T10:00:00.000Z',
                toolCallId: 'tc-stop-1'
            },
            mock = createInteractiveBridge({
                entriesBySession: {
                    s1: [
                        {agentId: 'acp-a', kind: 'message', role: 'user',  seq: 1, sessionId: 's1', source: 'cockpit', text: 'Run build check.', ts: '2027-01-02T09:59:00.000Z', turn: 1},
                        {agentId: 'acp-a', kind: 'message', role: 'agent', seq: 2, sessionId: 's1', text: 'Running build check…', ts: '2027-01-02T09:59:10.000Z', turn: 1}
                    ],
                    s2: [
                        {agentId: 'acp-cold', kind: 'message', role: 'user',  seq: 1, sessionId: 's2', text: 'Cold prompt', ts: '2027-01-02T08:00:00.000Z', turn: 1},
                        {agentId: 'acp-cold', kind: 'message', role: 'agent', seq: 2, sessionId: 's2', text: 'Cold reply',  ts: '2027-01-02T08:00:05.000Z', turn: 1},
                        {agentId: 'acp-cold', kind: 'turn_end', seq: 3, sessionId: 's2', stopReason: 'end_turn', ts: '2027-01-02T08:00:06.000Z', turn: 1}
                    ]
                },
                pendingBySeat : {'acp-a': [pendingReq]},
                sessionsBySeat: {
                    'acp-a'   : [{end: '2027-01-02T09:59:10.000Z', sessionId: 's1', title: 'Build check'}],
                    'acp-cold': [{end: '2027-01-02T08:00:06.000Z', sessionId: 's2', title: 'Cold history'}]
                }
            }),
            origListPerms  = mock.bridge.listPermissionRequests,
            origOpenStream = mock.bridge.openSeatStream;

        mock.bridge.listPermissionRequests = async params => {
            listPermCalls++;
            return origListPerms(params)
        };
        mock.bridge.openSeatStream = (seatId, opts) => {
            openStreamCalls++;
            return origOpenStream(seatId, opts)
        };

        const pane = Neo.create(ConversationContainer, {
            bridgeOverride      : mock.bridge,
            permissionPollFastMs: 60000,
            permissionPollIdleMs: 60000
        });

        try {
            const
                composer = pane.getReference('composer'),
                provider = pane.getStateProvider(),
                store    = provider.getStore('messages'),
                record   = {agentId: 'acp-a', displayName: 'Alpha', harnessType: 'acp', state: 'ok'};

            // 1. Live running seat with history + active permission card + typed draft
            pane.record = record;
            await settle();

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('pendingPermissionCount')).toBe(1);
            expect(provider.getData('headerBadgeLabel')).toBe('Asking');
            expect(provider.getData('turnRunning')).toBe(true);
            expect(provider.getData('canSubmitComposer')).toBe(true);
            expect(composer.getStopButton().hidden).toBe(false);

            composer.draft = {files: [], text: 'Follow-up waiting for restart'};

            // 2. Stop seat live -> messages stay, stopped bar shows, open permission settles cancelled,
            //    composer blocks submit while keeping draft and hiding Stop button
            pane.record.state = 'off';
            mock.pendingBySeat['acp-a'] = [];
            pane.onSelectedRecordUpdate();

            const settledInterrupt = store.items
                .flatMap(rec => rec.parts || [])
                .find(part => part?.type === 'interrupt' && part.metadata?.requestId === 'perm-stop-1');

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(provider.getData('headerBadgeLabel')).toBe('Stopped');
            expect(provider.getData('pendingPermissionCount')).toBe(0);
            expect(provider.getData('turnRunning')).toBe(false);
            expect(provider.getData('cancellingTurn')).toBe(false);
            expect(provider.getData('showJumpToQuestion')).toBe(false);
            expect(provider.getData('showComposer')).toBe(true);
            expect(provider.getData('canSubmitComposer')).toBe(false);
            expect(provider.getData('composerStatusKind')).toBe('warning');
            expect(provider.getData('composerStatusText')).toContain('start Alpha above');
            expect(provider.getData('composerStatusText')).toContain('draft is saved');
            expect(composer.getStopButton().hidden).toBe(true);
            expect(composer.submit()).toBe(false);
            expect(composer.getText()).toBe('Follow-up waiting for restart');
            expect(settledInterrupt?.resolution).toMatchObject({
                outcome: 'cancelled',
                reason : 'seat stopped',
                status : 'cancelled'
            });

            // 3. Resume running seat -> stopped bar hides, composer re-enables, saved draft submits cleanly
            pane.record.state = 'ok';
            pane.onSelectedRecordUpdate();
            await settle();

            expect(provider.getData('isStopped')).toBe(false);
            expect(provider.getData('showStoppedBar')).toBe(false);
            expect(provider.getData('canSubmitComposer')).toBe(true);
            expect(composer.getText()).toBe('Follow-up waiting for restart');
            expect(composer.submit()).toBe(true);
            await settle();
            expect(mock.promptCalls).toEqual([{agentId: 'acp-a', text: 'Follow-up waiting for restart'}]);

            // 4. Cold-load already-stopped seat WITH history -> readable + blocked composer + zero stream/permission polls
            const
                permsBeforeCold   = listPermCalls,
                streamsBeforeCold = openStreamCalls;

            pane.record = {agentId: 'acp-cold', displayName: 'Cold', harnessType: 'acp', state: 'stopped'};
            await settle();

            expect(provider.getData('viewState')).toBe('active');
            expect(provider.getData('isStopped')).toBe(true);
            expect(provider.getData('showStoppedBar')).toBe(true);
            expect(provider.getData('showComposer')).toBe(true);
            expect(provider.getData('canSubmitComposer')).toBe(false);
            expect(listPermCalls).toBe(permsBeforeCold);
            expect(openStreamCalls).toBe(streamsBeforeCold)
        } finally {
            pane.destroy()
        }
    })
});
