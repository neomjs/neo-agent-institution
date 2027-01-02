import {setup} from '../../../../setup.mjs';

setup({
    neoConfig: {unitTestMode: true},
    appConfig: {name: 'ModelLanesUtilTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import ModelLanes     from '../../../../../../apps/agentos/util/ModelLanes.mjs';

const fixedNow = Date.parse('2026-10-02T16:00:00Z');

test.describe('AgentOS.util.ModelLanes — normalization, formatting, and plain-word outcomes', () => {
    test('formatMemoryBytes formats GB, MB, KB, and B and rejects invalid values', () => {
        expect(ModelLanes.formatMemoryBytes(null)).toBeNull();
        expect(ModelLanes.formatMemoryBytes(undefined)).toBeNull();
        expect(ModelLanes.formatMemoryBytes(-1)).toBeNull();
        expect(ModelLanes.formatMemoryBytes(Number.NaN)).toBeNull();
        expect(ModelLanes.formatMemoryBytes(0)).toBe('0 B');
        expect(ModelLanes.formatMemoryBytes(512)).toBe('512 B');
        expect(ModelLanes.formatMemoryBytes(4096)).toBe('4 KB');
        expect(ModelLanes.formatMemoryBytes(5.5 * 1024 * 1024)).toBe('5.5 MB');
        expect(ModelLanes.formatMemoryBytes(640 * 1024 * 1024)).toBe('640 MB');
        expect(ModelLanes.formatMemoryBytes(Math.round(1.2 * 1024 ** 3))).toBe('1.2 GB');
        expect(ModelLanes.formatMemoryBytes(Math.round(15.8 * 1024 ** 3))).toBe('15.8 GB')
    });

    test('formatSince distinguishes today, yesterday, and older dates while keeping the ISO UTC title', () => {
        const opts = {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'};

        expect(ModelLanes.formatSince('2026-10-02T11:15:00Z', opts)).toEqual({
            text : 'today, 11:15',
            title: '2026-10-02T11:15:00.000Z'
        });

        expect(ModelLanes.formatSince('2026-10-01T14:30:00Z', opts)).toEqual({
            text : 'yesterday, 14:30',
            title: '2026-10-01T14:30:00.000Z'
        });

        const older = ModelLanes.formatSince('2026-09-25T09:05:00Z', opts);
        expect(older.text).toContain('09:05');
        expect(older.text).not.toContain('today');
        expect(older.text).not.toContain('yesterday');
        expect(older.title).toBe('2026-09-25T09:05:00.000Z');

        // Invalid timezone degrades cleanly without throwing
        expect(ModelLanes.formatSince('2026-10-01T14:30:00Z', {locale: 'en-GB', now: fixedNow, timeZone: 'Mars/Olympus'})?.title)
            .toBe('2026-10-01T14:30:00.000Z');
        expect(ModelLanes.formatSince('not-a-date', opts)).toBeNull()
    });

    test('normalizeState handles applicable, not-applicable, broken records, and rejects malformed payloads', () => {
        expect(ModelLanes.normalizeState(null)).toBeNull();
        expect(ModelLanes.normalizeState([])).toBeNull();
        expect(ModelLanes.normalizeState({applicable: 'yes'})).toBeNull();

        expect(ModelLanes.normalizeState({applicable: false, reason: 'remote-plane'})).toEqual({
            applicable  : false,
            brokenRecord: false,
            host        : null,
            lanes       : null,
            lmsReachable: null,
            observedAt  : null,
            reason      : 'remote-plane',
            recordHealth: {error: null, status: 'ok'}
        });

        const normalized = ModelLanes.normalizeState({
            applicable  : true,
            brokenRecord: true,
            lmsReachable: true,
            recordHealth: {status: 'broken', error: 'invalid JSON'},
            lanes       : {
                embedding: {enabled: true, loaded: true, memoryBytes: Math.round(1.2 * 1024 ** 3), model: 'qwen3-embed'},
                chat     : {enabled: false, since: '2026-10-01T14:30:00Z', loaded: false, memoryBytes: 0, model: 'qwen3-32b'}
            }
        });

        expect(normalized.applicable).toBe(true);
        expect(normalized.recordHealth).toEqual({status: 'broken', error: 'invalid JSON'});
        expect(normalized.lanes.embedding).toMatchObject({enabled: true, loaded: true, model: 'qwen3-embed'});
        expect(normalized.lanes.chat).toMatchObject({enabled: false, loaded: false, since: '2026-10-01T14:30:00Z'})
    });

    test('describeLane covers loaded, off since, unloading, loading, on-idle, off-still-loaded, and unknown', () => {
        const
            opts     = {locale: 'en-GB', now: fixedNow, timeZone: 'UTC'},
            snapshot = ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                recordHealth: {status: 'ok', error: null},
                lanes       : {
                    embedding: {enabled: true, loaded: true, memoryBytes: Math.round(1.2 * 1024 ** 3), model: 'qwen3-embed'},
                    chat     : {enabled: false, since: '2026-10-01T14:30:00Z', loaded: false, memoryBytes: 0, model: 'qwen3-32b'}
                }
            });

        const loadedDesc = ModelLanes.describeLane({lane: 'embedding', options: opts, snapshot});
        expect(loadedDesc).toMatchObject({
            actionAriaLabel: 'Turn off Embedding model',
            actionLabel    : 'Turn off',
            actionVisible  : true,
            disabled       : false,
            statusKind     : 'loaded',
            statusText     : 'Loaded · 1.2 GB',
            targetEnabled  : false,
            title          : 'Embedding: finds memories and documents by meaning',
            tone           : 'is-loaded'
        });
        expect(loadedDesc.costLine).toContain('searches by meaning fail');
        expect(loadedDesc.costLine).toContain('new memories wait');
        expect(loadedDesc.costLine).toContain('Catches up by itself once it is on again.');

        const offDesc = ModelLanes.describeLane({lane: 'chat', options: opts, snapshot});
        expect(offDesc).toMatchObject({
            actionAriaLabel: 'Turn on Chat model',
            actionLabel    : 'Turn on',
            actionVisible  : true,
            disabled       : false,
            statusKind     : 'off',
            statusText     : 'Off since yesterday, 14:30',
            statusTitle    : '2026-10-01T14:30:00.000Z',
            targetEnabled  : true,
            title          : 'Chat: writes the summaries',
            tone           : 'is-off'
        });
        expect(offDesc.costLine).toContain('summaries wait');
        expect(offDesc.costLine).toContain('Catches up by itself once it is on again.');

        const idleDesc = ModelLanes.describeLane({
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
        expect(idleDesc).toMatchObject({
            actionLabel: 'Turn off',
            statusKind : 'on-idle',
            statusText : 'On · not loaded, loads when needed',
            tone       : 'is-idle'
        });

        const pendingReq = ModelLanes.describeLane({
            lane   : 'embedding',
            options: opts,
            pending: {phase: 'requesting', targetEnabled: false},
            snapshot
        });
        expect(pendingReq).toMatchObject({
            actionLabel: 'Turning off…',
            busy       : true,
            disabled   : true,
            statusKind : 'unloading',
            statusText : 'Turning off…',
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
            statusText : 'Unloading… · 15.8 GB',
            tone       : 'is-pending'
        });

        const unknownDesc = ModelLanes.describeLane({lane: 'embedding', options: opts, snapshot: null});
        expect(unknownDesc).toMatchObject({
            actionVisible: false,
            disabled     : true,
            statusKind   : 'unknown',
            statusText   : 'Unknown · the host has not answered; asked again with the next snapshot',
            tone         : 'is-unknown'
        });

        expect(ModelLanes.describeLane({lane: 'embedding', options: opts, readStatus: 'no-bridge', snapshot: null}).statusText)
            .toBe('Unknown · no host connection available to read local models');
        expect(ModelLanes.describeLane({lane: 'embedding', options: opts, readStatus: 'unsupported', snapshot: null}).statusText)
            .toBe('Unknown · this Fleet server does not report local model state');

        const unreachableLms = ModelLanes.describeLane({
            lane    : 'embedding',
            options : opts,
            snapshot: ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: false,
                lanes       : {
                    embedding: {enabled: true, loaded: null, memoryBytes: null},
                    chat     : {enabled: true, loaded: null, memoryBytes: null}
                }
            })
        });
        expect(unreachableLms).toMatchObject({
            actionVisible: false,
            disabled     : true,
            statusKind   : 'unknown',
            statusText   : 'Unknown · local model host unreachable; asked again with the next snapshot',
            tone         : 'is-unknown'
        })
    });

    test('describeNotApplicable uses plain app voice and never leaks arbitrary raw server strings', () => {
        const expected = 'Local model switches do not apply to this connection. They appear when the plane and its local models run on this machine.';

        expect(ModelLanes.describeNotApplicable('not-applicable')).toBe(expected);
        expect(ModelLanes.describeNotApplicable('remote-plane')).toBe(expected);
        expect(ModelLanes.describeNotApplicable('EACCES: /secret/path stack trace')).toBe(expected)
    });

    test('describeWriteOutcome maps not-confirmed, busy, confirmation-required, refusals, wire errors, and timeout to plain words', () => {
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
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'confirmation-required'}}).kind).toBe('confirmation-required');
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'refused', code: 'broken-record'}}).text).toContain('lms-model-lanes.json');
        expect(ModelLanes.describeWriteOutcome({result: {ok: false, status: 'refused', code: 'seat-credential-refused'}}).text).toContain('operator');
        expect(ModelLanes.describeWriteOutcome({error: {fleetWireState: 'unsupported-method'}}).text).toContain('does not support');
        expect(ModelLanes.describeWriteOutcome({error: {fleetConnectionState: 'unreachable'}}).text).toContain('unreachable');
        expect(ModelLanes.describeWriteOutcome({timedOut: true}).text).toBe('No answer from the host yet — nothing changed here. Asked again with the next snapshot.');
        // Never leaks raw error messages
        const generic = ModelLanes.describeWriteOutcome({error: new Error('internal stack /tmp/secret.key'), targetEnabled: false});
        expect(generic.text).not.toContain('/tmp/secret.key')
    });
});
