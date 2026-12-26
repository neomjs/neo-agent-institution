import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'MailboxSnapshotTest'
    }
});

import {test, expect}  from '@playwright/test';
import Neo             from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core       from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import MailboxSnapshot from '../../../../../../apps/agentos/util/MailboxSnapshot.mjs';
import ViewerTime      from '../../../../../../apps/agentos/util/ViewerTime.mjs';

const CAPTURED_AT = '2026-10-09T04:00:00.000Z',
      NOW         = Date.parse('2026-10-09T04:00:30.000Z'),
      SINCE       = '2026-10-02T04:00:00.000Z',
      RECORD      = {agentId: 'vega', githubUsername: 'neo-opus-vega'};

function wiredSnapshot(rows = [], page = {limit: 50, offset: 0, count: rows.length}) {
    return {
        capability: {source: 'memory-core:mailbox', state: 'wired', confidence: 'observed', capturedAt: CAPTURED_AT, reason: null},
        admission : {state: 'granted', viewerIdentity: '@tobiu', subjectAgentId: '@neo-opus-vega', checkedAt: CAPTURED_AT, reason: null},
        rows,
        page
    }
}

function questionAnswer(rows = [], overrides = {}) {
    return {
        state     : 'ok',
        reason    : null,
        count     : rows.length,
        rows,
        page      : {limit: 50, offset: 0, count: rows.length, hasMore: false},
        capturedAt: CAPTURED_AT,
        ...overrides
    }
}

function row(overrides = {}) {
    return {
        messageId     : 'MESSAGE:1',
        subject       : 'subject',
        from          : '@neo-gpt',
        recipientClass: 'agent',
        priority      : 'normal',
        status        : 'unread',
        taskState     : null,
        partOfThread  : 'THREAD:a',
        relatedTickets: ['#1338'],
        wakeSuppressed: false,
        sentAt        : '2026-10-08T22:00:00.000Z',
        readAt        : null,
        ...overrides
    }
}

/**
 * @summary Pure envelope recognition, subject-ownership validation, honest-state classification,
 * window row projection, and state-line copy formatting on `AgentOS.util.MailboxSnapshot`.
 */
test.describe('AgentOS.util.MailboxSnapshot', () => {
    test('exposes deeply frozen QUESTION_LINES lookup on the singleton', () => {
        expect(Object.isFrozen(MailboxSnapshot.QUESTION_LINES)).toBe(true);
        expect(Object.isFrozen(MailboxSnapshot.QUESTION_LINES.open)).toBe(true);
        expect(Object.isFrozen(MailboxSnapshot.QUESTION_LINES.expired)).toBe(true);
        expect(MailboxSnapshot.QUESTION_LINES).toEqual({
            expired: {
                degraded  : 'expired asks could not be read',
                empty     : 'no ask expired',
                noun      : 'expired',
                unobserved: 'your expired asks have not been read'
            },
            open: {
                degraded  : 'your questions could not be read',
                empty     : 'nothing waits for your word',
                noun      : 'open',
                unobserved: 'your open questions have not been read'
            }
        })
    });

    test('isRecognizedMirrorEnvelope requires all four producer members', () => {
        expect(MailboxSnapshot.isRecognizedMirrorEnvelope(wiredSnapshot())).toBe(true);

        for (const bad of [
            null,
            undefined,
            {},
            {rows: []},
            {capability: null, admission: {}, page: {}, rows: []},
            {capability: {}, admission: null, page: {}, rows: []},
            {capability: {}, admission: {}, page: null, rows: []},
            {capability: {}, admission: {}, page: {}, rows: 'not-array'},
            {capability: {}, admission: {}, rows: []},
            {admission: {}, page: {}, rows: []},
            {capability: {}, page: {}, rows: []}
        ]) {
            expect(MailboxSnapshot.isRecognizedMirrorEnvelope(bad), JSON.stringify(bad)).toBe(false)
        }
    });

    test('isRecognizedQuestionsAnswer and isRecognizedExpiredAnswer enforce closed read shapes', () => {
        const openOk      = questionAnswer([row()]),
              openUnavail = questionAnswer([], {state: 'unavailable', reason: 'down', count: null}),
              expOk       = {...openOk, since: SINCE},
              expUnavail  = {...openUnavail, since: null};

        expect(MailboxSnapshot.isRecognizedQuestionsAnswer(openOk)).toBe(true);
        expect(MailboxSnapshot.isRecognizedQuestionsAnswer(openUnavail)).toBe(true);
        expect(MailboxSnapshot.isRecognizedExpiredAnswer(expOk)).toBe(true);
        expect(MailboxSnapshot.isRecognizedExpiredAnswer(expUnavail)).toBe(true);

        // Open answers lacking `since` must never pass as expired answers
        expect(MailboxSnapshot.isRecognizedExpiredAnswer(openOk)).toBe(false);
        expect(MailboxSnapshot.isRecognizedExpiredAnswer(openUnavail)).toBe(false);
        // Expired `ok` requires string `since`; `unavailable` requires `null` `since`
        expect(MailboxSnapshot.isRecognizedExpiredAnswer({...openOk, since: null})).toBe(false);
        expect(MailboxSnapshot.isRecognizedExpiredAnswer({...openOk, since: 12345})).toBe(false);
        expect(MailboxSnapshot.isRecognizedExpiredAnswer({...openUnavail, since: SINCE})).toBe(false);

        for (const bad of [
            null,
            undefined,
            {},
            {state: 'pending', count: 0, rows: [], page: {}},
            {state: 'ok', count: 1.5, rows: [], page: {}},
            {state: 'ok', count: '1', rows: [], page: {}},
            {state: 'ok', count: 0, rows: null, page: {}},
            {state: 'ok', count: 0, rows: [], page: null}
        ]) {
            expect(MailboxSnapshot.isRecognizedQuestionsAnswer(bad), JSON.stringify(bad)).toBe(false);
            expect(MailboxSnapshot.isRecognizedExpiredAnswer(bad), JSON.stringify(bad)).toBe(false)
        }
    });

    test('isRecognizedPage enforces safe-integer bounds with positive limit', () => {
        expect(MailboxSnapshot.isRecognizedPage({limit: 50, offset: 0, count: 0})).toBe(true);
        expect(MailboxSnapshot.isRecognizedPage({limit: 1, offset: 100, count: 1})).toBe(true);

        for (const bad of [
            null,
            undefined,
            {},
            {limit: 0, offset: 0, count: 0},
            {limit: -1, offset: 0, count: 0},
            {limit: 50, offset: -1, count: 0},
            {limit: 50, offset: 0, count: -1},
            {limit: '50', offset: 0, count: 0},
            {limit: 50, offset: 1.5, count: 0},
            {limit: 50, offset: 0, count: NaN}
        ]) {
            expect(MailboxSnapshot.isRecognizedPage(bad), JSON.stringify(bad)).toBe(false)
        }
    });

    test('isSnapshotForSubject canonicalizes @githubUsername and fails closed on unknowns or mismatches', () => {
        expect(MailboxSnapshot.isSnapshotForSubject(wiredSnapshot(), {githubUsername: 'neo-opus-vega'})).toBe(true);
        expect(MailboxSnapshot.isSnapshotForSubject(wiredSnapshot(), {githubUsername: '@neo-opus-vega'})).toBe(true);
        expect(MailboxSnapshot.isSnapshotForSubject(wiredSnapshot(), {githubUsername: '  @neo-opus-vega  '})).toBe(true);

        const spacedSnap = wiredSnapshot();
        spacedSnap.admission.subjectAgentId = '  @neo-opus-vega ';
        expect(MailboxSnapshot.isSnapshotForSubject(spacedSnap, RECORD)).toBe(true);

        // Mismatch or missing identity authority fails closed
        expect(MailboxSnapshot.isSnapshotForSubject(wiredSnapshot(), {githubUsername: 'neo-opus-ada'})).toBe(false);
        expect(MailboxSnapshot.isSnapshotForSubject(wiredSnapshot(), {agentId: 'vega', githubUsername: null})).toBe(false);
        expect(MailboxSnapshot.isSnapshotForSubject(wiredSnapshot(), {githubUsername: '   '})).toBe(false);
        expect(MailboxSnapshot.isSnapshotForSubject(wiredSnapshot(), null)).toBe(false);
        expect(MailboxSnapshot.isSnapshotForSubject(null, RECORD)).toBe(false);

        const blankSubject = wiredSnapshot();
        blankSubject.admission.subjectAgentId = '   ';
        expect(MailboxSnapshot.isSnapshotForSubject(blankSubject, RECORD)).toBe(false)
    });

    test('classifyQuestionsState distinguishes unobserved, degraded, empty, and rows for open and expired', () => {
        expect(MailboxSnapshot.classifyQuestionsState(null, 'open')).toBe('unobserved');
        expect(MailboxSnapshot.classifyQuestionsState(questionAnswer([], {state: 'unavailable', reason: 'down', count: null}), 'open')).toBe('degraded');
        expect(MailboxSnapshot.classifyQuestionsState(questionAnswer([], {page: {}}), 'open')).toBe('unobserved');
        expect(MailboxSnapshot.classifyQuestionsState(questionAnswer([], {count: null}), 'open')).toBe('unobserved');
        expect(MailboxSnapshot.classifyQuestionsState(questionAnswer([]), 'open')).toBe('empty');
        // Positive count with empty page still classifies as 'rows' so continuation logic can run
        expect(MailboxSnapshot.classifyQuestionsState(questionAnswer([], {count: 3}), 'open')).toBe('rows');
        expect(MailboxSnapshot.classifyQuestionsState(questionAnswer([row()]), 'open')).toBe('rows');

        // Expired view requires `since`
        expect(MailboxSnapshot.classifyQuestionsState(questionAnswer([]), 'expired')).toBe('unobserved');
        expect(MailboxSnapshot.classifyQuestionsState({...questionAnswer([]), since: SINCE}, 'expired')).toBe('empty');
        expect(MailboxSnapshot.classifyQuestionsState({...questionAnswer([row()]), since: SINCE}, 'expired')).toBe('rows');
        expect(MailboxSnapshot.classifyQuestionsState({
            ...questionAnswer([], {state: 'unavailable', reason: 'expired failed', count: null}),
            since: null
        }, 'expired')).toBe('degraded')
    });

    test('classifyPaneState handles all-mail, open, and expired views while failing closed on invalid mail claims', () => {
        expect(MailboxSnapshot.classifyPaneState({record: RECORD, snapshot: null, view: 'all'})).toBe('unobserved');
        expect(MailboxSnapshot.classifyPaneState({record: RECORD, snapshot: {rows: []}, view: 'all'})).toBe('unobserved');
        expect(MailboxSnapshot.classifyPaneState({record: RECORD, snapshot: wiredSnapshot([]), view: 'all'})).toBe('empty');
        expect(MailboxSnapshot.classifyPaneState({record: RECORD, snapshot: wiredSnapshot([row()]), view: 'all'})).toBe('rows');

        // Foreign subject fails closed even when granted or denied
        expect(MailboxSnapshot.classifyPaneState({
            record  : {agentId: 'ada', githubUsername: 'neo-opus-ada'},
            snapshot: wiredSnapshot([row()]),
            view    : 'all'
        })).toBe('unobserved');

        // Named denial vs unattributed denial
        const denied = {
            capability: {state: 'degraded', reason: 'no grant'},
            admission : {state: 'denied', viewerIdentity: '@obs', subjectAgentId: '@neo-opus-vega'},
            rows      : [],
            page      : {limit: 50, offset: 0, count: 0}
        };
        expect(MailboxSnapshot.classifyPaneState({record: RECORD, snapshot: denied, view: 'all'})).toBe('denied');
        expect(MailboxSnapshot.classifyPaneState({
            record  : RECORD,
            snapshot: {...denied, admission: {state: 'denied', viewerIdentity: '@obs', subjectAgentId: null}},
            view    : 'all'
        })).toBe('unobserved');

        // Adapter refusal degrade may speak without an admitted subject
        expect(MailboxSnapshot.classifyPaneState({
            record  : RECORD,
            snapshot: {
                capability: {state: 'degraded', reason: 'unbound viewer'},
                admission : {state: 'unavailable', viewerIdentity: null, subjectAgentId: null},
                rows      : [],
                page      : {limit: 50, offset: 0, count: 0}
            },
            view: 'all'
        })).toBe('degraded');

        // Wired capability without granted admission or valid page fails closed
        expect(MailboxSnapshot.classifyPaneState({
            record  : RECORD,
            snapshot: {
                capability: {state: 'wired'},
                admission : {state: 'unavailable', subjectAgentId: '@neo-opus-vega'},
                rows      : [],
                page      : {limit: 50, offset: 0, count: 0}
            },
            view: 'all'
        })).toBe('unobserved');
        expect(MailboxSnapshot.classifyPaneState({
            record  : RECORD,
            snapshot: wiredSnapshot([], {}),
            view    : 'all'
        })).toBe('unobserved');

        // Delegates to questions / expired reads based on view
        expect(MailboxSnapshot.classifyPaneState({
            questions: questionAnswer([row()]),
            view     : 'open'
        })).toBe('rows');
        expect(MailboxSnapshot.classifyPaneState({
            expired: {...questionAnswer([]), since: SINCE},
            view   : 'expired'
        })).toBe('empty')
    });

    test('rowOf extracts only the detail-facing fields from a store record', () => {
        const record = {
            ...row({taskState: 'InputRequired'}),
            extraInternalField: 'ignored',
            threadFacts       : {isHead: true}
        };

        expect(MailboxSnapshot.rowOf(record)).toEqual({
            from          : '@neo-gpt',
            messageId     : 'MESSAGE:1',
            priority      : 'normal',
            relatedTickets: ['#1338'],
            sentAt        : '2026-10-08T22:00:00.000Z',
            status        : 'unread',
            subject       : 'subject',
            taskState     : 'InputRequired'
        })
    });

    test('buildFingerprint and projectWindowRows preserve identity gating and threading rules', () => {
        const sample = [row({messageId: 'MESSAGE:a', partOfThread: 'THREAD:1'})];

        expect(MailboxSnapshot.buildFingerprint({isRows: false, source: wiredSnapshot(sample), view: 'all'})).toBeNull();
        expect(MailboxSnapshot.buildFingerprint({isRows: true, source: wiredSnapshot(sample), view: 'all'}))
            .toBe(JSON.stringify(['all', 0, sample]));
        expect(MailboxSnapshot.buildFingerprint({isRows: true, source: {page: {offset: 50}, rows: sample}, view: 'open'}))
            .toBe(JSON.stringify(['open', 50, sample]));
        expect(MailboxSnapshot.buildFingerprint({isRows: true, source: {rows: sample}, view: 'expired'}))
            .toBe(JSON.stringify(['expired', 0, sample]));

        // All-mail rows arrive collapsed keeping thread membership
        expect(MailboxSnapshot.projectWindowRows(sample, false)).toEqual([
            {...sample[0], threadCollapsed: true}
        ]);
        // Question-list rows flatten threads and stay uncollapsed
        expect(MailboxSnapshot.projectWindowRows(sample, true)).toEqual([
            {...sample[0], partOfThread: null, threadCollapsed: false}
        ]);
        expect(MailboxSnapshot.projectWindowRows(null, false)).toEqual([])
    });

    test('resolveStateLine covers shown, non-rows, in-flight, unshown, stopped, and more branches', () => {
        const moreEmpty = {rows: [], page: {hasMore: true}},
              doneEmpty = {rows: [], page: {hasMore: false}},
              nonEmpty  = {rows: [row()], page: {hasMore: true}};

        expect(MailboxSnapshot.resolveStateLine({pendingOffset: null, questionsView: false, rows: false, shown: false, source: null, state: 'denied'}))
            .toEqual({line: 'denied', stopped: false});
        expect(MailboxSnapshot.resolveStateLine({pendingOffset: null, questionsView: false, rows: true, shown: true, source: nonEmpty, state: 'rows'}))
            .toEqual({line: null, stopped: false});
        expect(MailboxSnapshot.resolveStateLine({pendingOffset: 50, questionsView: true, rows: true, shown: false, source: moreEmpty, state: 'rows'}))
            .toEqual({line: 'unobserved', stopped: false});
        expect(MailboxSnapshot.resolveStateLine({pendingOffset: null, questionsView: true, rows: true, shown: false, source: moreEmpty, state: 'rows'}))
            .toEqual({line: 'stopped', stopped: true});
        expect(MailboxSnapshot.resolveStateLine({pendingOffset: null, questionsView: true, rows: true, shown: true, source: moreEmpty, state: 'rows'}))
            .toEqual({line: 'more', stopped: true});
        expect(MailboxSnapshot.resolveStateLine({pendingOffset: null, questionsView: true, rows: true, shown: false, source: doneEmpty, state: 'rows'}))
            .toEqual({line: 'unshown', stopped: false})
    });

    test('formatStateText renders honest copy across all-mail, open, and expired views', () => {
        const deniedSnap = {
            capability: {state: 'degraded', reason: 'denied'},
            admission : {state: 'denied', viewerIdentity: '@neo-observer', subjectAgentId: '@neo-opus-vega'}
        };

        // All-mail states
        expect(MailboxSnapshot.formatStateText({record: RECORD, snapshot: deniedSnap, state: 'denied', view: 'all'}))
            .toBe("Access denied: @neo-observer holds no read grant for @neo-opus-vega's inbox");
        expect(MailboxSnapshot.formatStateText({record: null, snapshot: {admission: {}}, state: 'denied', view: 'all'}))
            .toBe("Access denied: the viewer holds no read grant for this agent's inbox");
        expect(MailboxSnapshot.formatStateText({record: RECORD, snapshot: {capability: {reason: 'db down'}}, state: 'degraded', view: 'all'}))
            .toBe('Mailbox unavailable: db down');
        expect(MailboxSnapshot.formatStateText({record: RECORD, snapshot: {}, state: 'degraded', view: 'all'}))
            .toBe('Mailbox unavailable: source unavailable');
        expect(MailboxSnapshot.formatStateText({record: RECORD, snapshot: wiredSnapshot([]), state: 'empty', view: 'all'}))
            .toBe('No active messages for @neo-opus-vega');
        expect(MailboxSnapshot.formatStateText({record: RECORD, snapshot: null, state: 'empty', view: 'all'}))
            .toBe('No active messages for vega');
        expect(MailboxSnapshot.formatStateText({record: RECORD, snapshot: null, state: 'unobserved', view: 'all'}))
            .toBe('Mailbox feed not wired');

        // Open questions states
        expect(MailboxSnapshot.formatStateText({source: {reason: 'timeout'}, state: 'degraded', view: 'open'}))
            .toBe('your questions could not be read · timeout');
        expect(MailboxSnapshot.formatStateText({source: {}, state: 'degraded', view: 'open'}))
            .toBe('your questions could not be read · source unavailable');
        expect(MailboxSnapshot.formatStateText({source: {count: 0}, state: 'empty', view: 'open'}))
            .toBe('nothing waits for your word');
        expect(MailboxSnapshot.formatStateText({source: {count: 1200}, state: 'unshown', view: 'open'}))
            .toBe('1,200 open · none can be shown here');
        expect(MailboxSnapshot.formatStateText({source: {count: 5}, state: 'stopped', view: 'open'}))
            .toBe('5 open · the ones read so far cannot be shown');
        expect(MailboxSnapshot.formatStateText({source: {count: 9}, state: 'more', view: 'open'}))
            .toBe('9 open · more follow');
        expect(MailboxSnapshot.formatStateText({source: null, state: 'unobserved', view: 'open'}))
            .toBe('your open questions have not been read');

        // Expired asks states (including viewer-time window formatting and absent-since fallback)
        const expectedSince = ViewerTime.formatViewerTime(SINCE, {now: NOW}).text;
        expect(MailboxSnapshot.formatStateText({now: NOW, source: {count: 0, since: SINCE}, state: 'empty', view: 'expired'}))
            .toBe(`no ask expired since ${expectedSince}`);
        expect(MailboxSnapshot.formatStateText({now: NOW, source: {count: 0}, state: 'empty', view: 'expired'}))
            .toBe('no ask expired');
        expect(MailboxSnapshot.formatStateText({source: {reason: 'read failed'}, state: 'degraded', view: 'expired'}))
            .toBe('expired asks could not be read · read failed');
        expect(MailboxSnapshot.formatStateText({source: {count: 141}, state: 'more', view: 'expired'}))
            .toBe('141 expired · more follow');
        expect(MailboxSnapshot.formatStateText({source: null, state: 'unobserved', view: 'expired'}))
            .toBe('your expired asks have not been read')
    })
});
