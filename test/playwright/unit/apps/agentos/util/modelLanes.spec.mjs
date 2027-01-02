import {setup} from '../../../../setup.mjs';

setup({
    neoConfig: {unitTestMode: true},
    appConfig: {name: 'ModelLanesUtilTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import ModelLanes     from '../../../../../../apps/agentos/util/ModelLanes.mjs';

const fixedNow = Date.parse('2027-01-02T16:00:00Z');

test.describe('AgentOS.util.ModelLanes — normalization, hung-model detection, and plain-word outcomes', () => {
    test('formatSince delegates to ViewerTime for today, yesterday, and older dates while keeping ISO UTC title', () => {
        const opts = {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'};

        expect(ModelLanes.formatSince('2027-01-02T11:15:00Z', opts)).toEqual({
            text : 'today, 11:15',
            title: '2027-01-02T11:15:00.000Z'
        });

        expect(ModelLanes.formatSince('2027-01-01T14:30:00Z', opts)).toEqual({
            text : 'yesterday, 14:30',
            title: '2027-01-01T14:30:00.000Z'
        });

        const older = ModelLanes.formatSince('2026-12-28T09:05:00Z', opts);
        expect(older.text).toContain('09:05');
        expect(older.text).not.toContain('today');
        expect(older.text).not.toContain('yesterday');
        expect(older.title).toBe('2026-12-28T09:05:00.000Z');

        expect(ModelLanes.formatSince('2027-01-01T14:30:00Z', {locale: 'en-GB', now: fixedNow, timeZone: 'Mars/Olympus'})?.title)
            .toBe('2027-01-01T14:30:00.000Z');
        expect(ModelLanes.formatSince('not-a-date', opts)).toBeNull()
    });

    test('normalizeState validates applicable, not-applicable, broken records, and rejects malformed payloads', () => {
        expect(ModelLanes.normalizeState(null)).toBeNull();
        expect(ModelLanes.normalizeState([])).toBeNull();
        expect(ModelLanes.normalizeState({applicable: 'yes'})).toBeNull();

        expect(ModelLanes.normalizeState({applicable: false, reason: 'remote-plane'})).toEqual({
            applicable  : false,
            brokenRecord: false,
            lanes       : null,
            lmsReachable: null
        });

        const normalized = ModelLanes.normalizeState({
            applicable  : true,
            brokenRecord: true,
            lmsReachable: true,
            recordHealth: {status: 'broken', error: 'invalid JSON'},
            lanes       : {
                embedding: {enabled: true, loaded: true, memoryBytes: Math.round(1.2 * 1024 ** 3), model: 'qwen3-embed'},
                chat     : {enabled: false, since: '2027-01-01T14:30:00Z', loaded: false, memoryBytes: 0, model: 'gemma-4-26b'}
            }
        });

        expect(normalized.applicable).toBe(true);
        expect(normalized.brokenRecord).toBe(true);
        expect(normalized.lanes.embedding).toMatchObject({enabled: true, loaded: true, model: 'qwen3-embed'});
        expect(normalized.lanes.chat).toMatchObject({enabled: false, loaded: false, since: '2027-01-01T14:30:00Z'})
    });

    test('describeLane formats GiB via SetupAsks, uses accurate Chat/reload copy, and renders hung models in trouble tone', () => {
        const
            opts     = {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'},
            snapshot = ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, memoryBytes: Math.round(1.2 * 1024 ** 3), model: 'qwen3-embed', status: 'idle', queued: 0, lastUsedTime: fixedNow - 60_000},
                    chat     : {enabled: false, since: '2027-01-01T14:30:00Z', loaded: false, memoryBytes: 0, model: 'gemma-4-26b'}
                }
            });

        // Accurate Chat & Embedding copy
        expect(ModelLanes.laneDefinitions.chat.title).toBe('Chat: writes the summaries and answers questions');
        expect(ModelLanes.laneDefinitions.chat.costLine).toBe('When off: questions fail, summaries wait. Catches up by itself once it is on again.');
        expect(ModelLanes.laneDefinitions.embedding.title).toBe('Embedding: finds memories and documents by meaning');

        // Healthy idle loaded model stays green with GiB
        const loadedDesc = ModelLanes.describeLane({lane: 'embedding', options: opts, snapshot});
        expect(loadedDesc).toMatchObject({
            actionAriaLabel: 'Turn off Embedding model',
            actionLabel    : 'Turn off',
            actionVisible  : true,
            disabled       : false,
            statusKind     : 'loaded',
            statusText     : 'Loaded · 1.2 GiB',
            targetEnabled  : false,
            tone           : 'is-loaded'
        });

        // Hung loaded model with stale lastUsedTime (e.g. stuck since 28 Dec) renders in danger tone (NEVER green!)
        const hungSinceDate = ModelLanes.describeLane({
            lane    : 'chat',
            options : opts,
            snapshot: ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, memoryBytes: Math.round(1.2 * 1024 ** 3), status: 'idle'},
                    chat     : {
                        enabled     : true,
                        loaded      : true,
                        memoryBytes : Math.round(15.7 * 1024 ** 3),
                        model       : 'google/gemma-4-26b-a4b',
                        status      : 'processingPrompt',
                        queued      : 1,
                        lastUsedTime: Date.parse('2026-12-28T14:30:00Z')
                    }
                }
            })
        });
        expect(hungSinceDate).toMatchObject({
            actionLabel  : 'Turn off',
            actionVisible: true,
            disabled     : false,
            statusKind   : 'hung',
            statusTitle  : '2026-12-28T14:30:00.000Z',
            targetEnabled: false,
            tone         : 'is-bad'
        });
        expect(hungSinceDate.statusText).toContain('Loaded, no answer since 28 Dec 14:30');
        expect(hungSinceDate.statusText).toContain('1 queued');
        expect(hungSinceDate.statusText).toContain('15.7 GiB');

        // Hung loaded model with null lastUsedTime renders in danger tone with live Turn off
        const hungNeverAnswered = ModelLanes.describeLane({
            lane    : 'chat',
            options : opts,
            snapshot: ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, status: 'idle'},
                    chat     : {
                        enabled     : true,
                        loaded      : true,
                        memoryBytes : Math.round(15.7 * 1024 ** 3),
                        status      : 'processingPrompt',
                        queued      : 1,
                        lastUsedTime: null
                    }
                }
            })
        });
        expect(hungNeverAnswered).toMatchObject({
            actionLabel  : 'Turn off',
            actionVisible: true,
            disabled     : false,
            statusKind   : 'hung',
            statusText   : 'Loaded, not answering (1 queued) · 15.7 GiB',
            tone         : 'is-bad'
        });

        // Quiet idle model with old lastUsedTime stays green (idle is NOT hung!)
        const quietIdle = ModelLanes.describeLane({
            lane    : 'chat',
            options : opts,
            snapshot: ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, status: 'idle'},
                    chat     : {enabled: true, loaded: true, memoryBytes: Math.round(15.7 * 1024 ** 3), status: 'idle', queued: 0, lastUsedTime: Date.parse('2026-12-28T14:30:00Z')}
                }
            })
        });
        expect(quietIdle).toMatchObject({statusKind: 'loaded', statusText: 'Loaded · 15.7 GiB', tone: 'is-loaded'});

        // Off since yesterday
        const offDesc = ModelLanes.describeLane({lane: 'chat', options: opts, snapshot});
        expect(offDesc).toMatchObject({
            actionLabel: 'Turn on',
            statusKind : 'off',
            statusText : 'Off since yesterday, 14:30',
            statusTitle: '2027-01-01T14:30:00.000Z',
            tone       : 'is-off'
        });

        // On but not loaded yet: loads by itself on the next pass (never "loads when needed")
        const onNotLoaded = ModelLanes.describeLane({
            lane    : 'chat',
            options : opts,
            snapshot: ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, memoryBytes: 1024 ** 3},
                    chat     : {enabled: true, loaded: false, memoryBytes: 0}
                }
            })
        });
        expect(onNotLoaded).toMatchObject({
            actionLabel: 'Turn off',
            statusKind : 'on-idle',
            statusText : 'On · not loaded, loads by itself on the next pass',
            tone       : 'is-idle'
        });

        // Pending request & unloading host
        expect(ModelLanes.describeLane({lane: 'embedding', options: opts, pending: {phase: 'requesting', targetEnabled: false}, snapshot})).toMatchObject({
            actionLabel: 'Turning off…',
            busy       : true,
            disabled   : true,
            statusKind : 'unloading',
            tone       : 'is-pending'
        });

        const unloadingHost = ModelLanes.describeLane({
            lane    : 'chat',
            options : opts,
            snapshot: ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, memoryBytes: 1024 ** 3},
                    chat     : {enabled: false, loaded: true, memoryBytes: Math.round(15.8 * 1024 ** 3), pendingUnload: true}
                }
            })
        });
        expect(unloadingHost).toMatchObject({
            actionLabel: 'Unloading…',
            busy       : true,
            disabled   : true,
            statusKind : 'unloading',
            statusText : 'Unloading… · 15.8 GiB',
            tone       : 'is-pending'
        });

        // Unknown variants
        expect(ModelLanes.describeLane({lane: 'embedding', options: opts, snapshot: null})).toMatchObject({
            actionVisible: false,
            disabled     : true,
            statusText   : 'Unknown · the host has not answered; asked again with the next snapshot',
            tone         : 'is-unknown'
        });
        expect(ModelLanes.describeLane({lane: 'embedding', options: opts, readStatus: 'no-bridge', snapshot: null}).statusText)
            .toBe('Unknown · no host connection available to read local models');
        expect(ModelLanes.describeLane({lane: 'embedding', options: opts, readStatus: 'unsupported', snapshot: null}).statusText)
            .toBe('Unknown · this Fleet server does not report local model state');
    });

    test('describeWriteOutcome distinguishes desktop shell vs browser confirmation-required and never leaks raw errors', () => {
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'not-confirmed'}})).toEqual({
            kind: 'not-confirmed',
            text: 'Not confirmed — nothing changed.',
            tone: 'is-info'
        });
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'busy'}})).toEqual({
            kind: 'busy',
            text: 'Another confirmation window is already open — finish that one first.',
            tone: 'is-info'
        });
        // Desktop shell never tells the user to open the desktop app
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'confirmation-required'}, shellMode: true}).text)
            .toBe('Confirmation did not open — nothing changed.');
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'confirmation-required'}, shellMode: false}).text)
            .toContain('Open this view in the desktop app');
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'refused', code: 'broken-record'}}).text).toContain('lms-model-lanes.json');
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'refused', code: 'seat-credential-refused'}}).text).toContain('operator');
        expect(ModelLanes.describeWriteOutcome({error: {fleetWireState: 'unsupported-method'}}).text).toContain('does not support');
        expect(ModelLanes.describeWriteOutcome({error: {fleetConnectionState: 'unreachable'}}).text).toContain('unreachable');
        expect(ModelLanes.describeWriteOutcome({timedOut: true}).text).toBe('No answer from the host yet — nothing changed here. Asked again with the next snapshot.');
        expect(ModelLanes.describeWriteOutcome({laneData: {enabled: true}, settleExpired: true, targetEnabled: true}).text)
            .toBe('Turn-on was saved. The model loads by itself on the next pass.');

        const generic = ModelLanes.describeWriteOutcome({error: new Error('internal stack /tmp/secret.key'), targetEnabled: false});
        expect(generic.text).not.toContain('/tmp/secret.key')
    });

    test('laneStateKey changes whenever observed lane state transitions', () => {
        const
            loaded = ModelLanes.normalizeState({applicable: true, lanes: {chat: {enabled: true, loaded: true, status: 'idle'}, embedding: {enabled: true, loaded: true}}}),
            hung   = ModelLanes.normalizeState({applicable: true, lanes: {chat: {enabled: true, loaded: true, status: 'processingPrompt', lastUsedTime: null}, embedding: {enabled: true, loaded: true}}}),
            off    = ModelLanes.normalizeState({applicable: true, lanes: {chat: {enabled: false, loaded: false, since: '2027-01-02T10:00:00Z'}, embedding: {enabled: true, loaded: true}}});

        expect(ModelLanes.laneStateKey('chat', loaded)).not.toBe(ModelLanes.laneStateKey('chat', hung));
        expect(ModelLanes.laneStateKey('chat', loaded)).not.toBe(ModelLanes.laneStateKey('chat', off));
        expect(ModelLanes.laneStateKey('chat', null)).toBe('unknown')
    })
});
