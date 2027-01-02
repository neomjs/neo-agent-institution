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

    test('describeLane formats GiB via SetupAsks, distinguishes busy vs stalled across reads, and leaves in-flight switches enabled', () => {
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

        // Rested model (lastUsedTime 10 min ago) receiving a new question -> busy in hint tone, NOT trouble
        const
            restedLastUsed = fixedNow - 10 * 60_000,
            restedBusySnap = ModelLanes.normalizeState({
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
                        lastUsedTime: restedLastUsed
                    }
                }
            }),
            observedFirst = ModelLanes.observeBusy({}, restedBusySnap, fixedNow),
            restedFirst   = ModelLanes.describeLane({
                busyObserved: observedFirst.chat,
                lane        : 'chat',
                options     : opts,
                snapshot    : restedBusySnap
            });

        expect(restedFirst).toMatchObject({
            actionLabel  : 'Turn off',
            actionVisible: true,
            disabled     : false,
            statusKind   : 'busy',
            statusText   : 'Loaded, busy · last answer 15:50 · 1 queued · 15.7 GiB',
            statusTitle  : '2027-01-02T15:50:00.000Z',
            targetEnabled: false,
            tone         : 'is-warn'
        });

        // Same rested model with 0 queued omits queued segment cleanly
        const restedBusyNoQueue = ModelLanes.describeLane({
            busyObserved: observedFirst.chat,
            lane        : 'chat',
            options     : opts,
            snapshot    : ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, status: 'idle'},
                    chat     : {enabled: true, loaded: true, memoryBytes: Math.round(15.7 * 1024 ** 3), status: 'processingPrompt', queued: 0, lastUsedTime: restedLastUsed}
                }
            })
        });
        expect(restedBusyNoQueue).toMatchObject({
            statusKind: 'busy',
            statusText: 'Loaded, busy · last answer 15:50 · 15.7 GiB',
            tone      : 'is-warn'
        });

        // Freshly loaded model with no lastUsedTime on first question -> busy in hint tone, omitting last answer
        const
            freshBusySnap = ModelLanes.normalizeState({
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
            }),
            observedFresh = ModelLanes.observeBusy({}, freshBusySnap, fixedNow),
            freshBusy     = ModelLanes.describeLane({
                busyObserved: observedFresh.chat,
                lane        : 'chat',
                options     : opts,
                snapshot    : freshBusySnap
            });

        expect(freshBusy).toMatchObject({
            actionLabel  : 'Turn off',
            actionVisible: true,
            disabled     : false,
            statusKind   : 'busy',
            statusText   : 'Loaded, busy · 1 queued · 15.7 GiB',
            tone         : 'is-warn'
        });
        expect(freshBusy.statusText).not.toContain('last answer');

        // Unchanged lastUsedTime remaining processingPrompt just under 15 min stays busy; at >= 15 min becomes trouble keeping last answer
        const
            underFifteenMin  = fixedNow + ModelLanes.stalledPromptMs - 1,
            atFifteenMin     = fixedNow + ModelLanes.stalledPromptMs,
            observedUnder    = ModelLanes.observeBusy(observedFirst, restedBusySnap, underFifteenMin),
            stillBusy        = ModelLanes.describeLane({
                busyObserved: observedUnder.chat,
                lane        : 'chat',
                options     : {...opts, now: underFifteenMin},
                snapshot    : restedBusySnap
            }),
            // A failed read (snapshot === null) preserves the elapsed processingPrompt observation instead of resetting the clock
            preservedOnFail  = ModelLanes.observeBusy(observedUnder, null, underFifteenMin + 500),
            observedStalled  = ModelLanes.observeBusy(preservedOnFail, restedBusySnap, atFifteenMin),
            stalledDesc      = ModelLanes.describeLane({
                busyObserved: observedStalled.chat,
                lane        : 'chat',
                options     : {...opts, now: atFifteenMin},
                snapshot    : restedBusySnap
            }),
            observedNullHung = ModelLanes.observeBusy(observedFresh, freshBusySnap, atFifteenMin),
            nullHungDesc     = ModelLanes.describeLane({
                busyObserved: observedNullHung.chat,
                lane        : 'chat',
                options     : {...opts, now: atFifteenMin},
                snapshot    : freshBusySnap
            }),
            // Generating (not processingPrompt) stays amber busy even after >= 15 min
            generatingSnap   = ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, status: 'idle'},
                    chat     : {
                        enabled     : true,
                        loaded      : true,
                        memoryBytes : Math.round(15.7 * 1024 ** 3),
                        status      : 'generating',
                        queued      : 1,
                        lastUsedTime: restedLastUsed
                    }
                }
            }),
            observedGenStart = ModelLanes.observeBusy({}, generatingSnap, fixedNow),
            observedGenLate  = ModelLanes.observeBusy(observedGenStart, generatingSnap, atFifteenMin + 60_000),
            generatingDesc   = ModelLanes.describeLane({
                busyObserved: observedGenLate.chat,
                lane        : 'chat',
                options     : {...opts, now: atFifteenMin + 60_000},
                snapshot    : generatingSnap
            });

        expect(ModelLanes.stalledPromptMs).toBe(900_000);
        expect(preservedOnFail).toEqual(observedUnder);
        expect(stillBusy).toMatchObject({statusKind: 'busy', tone: 'is-warn'});
        expect(stalledDesc).toMatchObject({
            actionLabel  : 'Turn off',
            actionVisible: true,
            disabled     : false,
            statusKind   : 'hung',
            statusText   : 'Loaded, no answer for 15 min · last answer 15:50 · 1 queued · 15.7 GiB',
            statusTitle  : '2027-01-02T15:50:00.000Z',
            targetEnabled: false,
            tone         : 'is-bad'
        });
        expect(nullHungDesc).toMatchObject({
            statusKind: 'hung',
            statusText: 'Loaded, no answer for 15 min · 1 queued · 15.7 GiB',
            tone      : 'is-bad'
        });
        expect(nullHungDesc.statusText).not.toContain('last answer');
        expect(observedGenStart.chat).toBeUndefined();
        expect(observedGenLate.chat).toBeUndefined();
        expect(generatingDesc).toMatchObject({
            statusKind: 'busy',
            statusText: 'Loaded, busy · last answer 15:50 · 1 queued · 15.7 GiB',
            tone      : 'is-warn'
        });

        // Advancing lastUsedTime while still processingPrompt resets the 15-min clock back to busy in hint tone
        const
            afterAdvance     = atFifteenMin + 10_000,
            advancedLastUsed = atFifteenMin + 9_000,
            advancedBusySnap = ModelLanes.normalizeState({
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
                        lastUsedTime: advancedLastUsed
                    }
                }
            }),
            observedReset = ModelLanes.observeBusy(observedStalled, advancedBusySnap, afterAdvance),
            resetDesc     = ModelLanes.describeLane({
                busyObserved: observedReset.chat,
                lane        : 'chat',
                options     : {...opts, now: afterAdvance},
                snapshot    : advancedBusySnap
            });

        expect(observedReset.chat).toEqual({lastUsedTime: advancedLastUsed, observedAt: afterAdvance, seenAt: afterAdvance});
        expect(resetDesc).toMatchObject({
            statusKind: 'busy',
            statusText: 'Loaded, busy · last answer 16:15 · 1 queued · 15.7 GiB',
            tone      : 'is-warn'
        });

        // Returning to idle clears the busy observation so the next question starts fresh
        const
            idleSnap     = ModelLanes.normalizeState({
                applicable  : true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, status: 'idle'},
                    chat     : {enabled: true, loaded: true, memoryBytes: Math.round(15.7 * 1024 ** 3), status: 'idle', queued: 0, lastUsedTime: Date.parse('2026-12-28T14:30:00Z')}
                }
            }),
            clearedObs   = ModelLanes.observeBusy(observedReset, idleSnap, afterAdvance + 1_000),
            quietIdle    = ModelLanes.describeLane({lane: 'chat', options: opts, snapshot: idleSnap});

        expect(clearedObs.chat).toBeUndefined();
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

        // Pending request & unloading host stay busy without setting native disabled (brokenRecord alone disables)
        expect(ModelLanes.describeLane({lane: 'embedding', options: opts, pending: {phase: 'requesting', targetEnabled: false}, snapshot})).toMatchObject({
            actionLabel: 'Turning off…',
            busy       : true,
            disabled   : false,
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
            disabled   : false,
            statusKind : 'unloading',
            statusText : 'Unloading… · 15.8 GiB',
            tone       : 'is-pending'
        });

        // Broken record disables the button
        const brokenDesc = ModelLanes.describeLane({
            lane    : 'embedding',
            options : opts,
            snapshot: ModelLanes.normalizeState({
                applicable  : true,
                brokenRecord: true,
                lmsReachable: true,
                lanes       : {
                    embedding: {enabled: true, loaded: true, memoryBytes: 1024 ** 3, status: 'idle'},
                    chat     : {enabled: true, loaded: true, memoryBytes: 1024 ** 3, status: 'idle'}
                }
            })
        });
        expect(brokenDesc).toMatchObject({actionVisible: true, busy: false, disabled: true});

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
        expect(ModelLanes.describeWriteOutcome({timedOut: true}).text).toBe('No answer yet. The question may still be open.');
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
