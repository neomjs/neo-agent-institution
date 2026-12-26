import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'LivenessFeedReadTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

import LivenessController from '../../../../../../apps/agentos/view/fleet/cockpit/LivenessController.mjs';
import LivenessFeedRead   from '../../../../../../apps/agentos/util/LivenessFeedRead.mjs';

/**
 * @summary Unit contract for {@link AgentOS.util.LivenessFeedRead}: credential redaction, bounded
 * degraded reasons, connection observation/publication, surface degradation, read bounding, initial
 * shell roster recovery, roster reconciliation, and owner-hook interception.
 */
test.describe('AgentOS.util.LivenessFeedRead', () => {
    const makeProvider = (initial = {}) => {
        const
            data   = {...initial},
            writes = [];

        return {
            data,
            writes,
            getData(key) {
                return data[key]
            },
            setData(key, value) {
                const batch = typeof key === 'object' ? key : {[key]: value};

                writes.push(batch);
                Object.assign(data, batch)
            }
        }
    };

    const ownerMethods = [
        'boundedRead',
        'connectionObservation',
        'degradeWiredSurface',
        'loadRoster',
        'publishConnection',
        'recoverInitialRoster',
        'toSafeDegradedReason'
    ];

    const makeOwner = (overrides = {}) => {
        const provider = overrides.provider ?? makeProvider();

        return {
            ...Object.fromEntries(ownerMethods.map(name => [name, LivenessController.prototype[name]])),
            activityProfileId    : null,
            activityWired        : false,
            bridge               : null,
            component            : {
                getStateProvider   : () => provider,
                livenessReadTimeout: 4000,
                maxReadsInFlight   : 2
            },
            gridReadGeneration   : 0,
            gridReadInFlight     : 0,
            isDestroyed          : false,
            livenessGeneration   : 1,
            livenessHidden       : false,
            livenessTimerId      : 1,
            provider,
            reconcilingRoster    : false,
            rosterProfileId      : null,
            rosterWired          : false,
            streamReadGeneration : 0,
            streamReadInFlight   : 0,
            getReference         : () => null,
            onRosterRetired()    {},
            reconcileSelection() {},
            ...overrides
        }
    };

    test('is registered as a Neo singleton utility with expected className', () => {
        expect(LivenessFeedRead.className).toBe('AgentOS.util.LivenessFeedRead');
        expect(LivenessFeedRead.isClass).toBeUndefined();
        expect(LivenessFeedRead.singleton).toBe(true);
        expect(Neo.ns('AgentOS.util.LivenessFeedRead')).toBe(LivenessFeedRead)
    });

    test.describe('toSafeDegradedReason', () => {
        test('returns null for blank or non-string inputs', () => {
            for (const input of [null, undefined, '', '   \n\t  ', 42, {}, {message: ''}, {message: '   '}]) {
                expect(LivenessFeedRead.toSafeDegradedReason(input)).toBeNull()
            }
        });

        test('redacts Authorization Bearer schemes before pair rules so secrets never survive whitespace', () => {
            const raw = new Error('HTTP 401 Authorization: Bearer super-secret-jwt-value; retrying');
            const out = LivenessFeedRead.toSafeDegradedReason(raw);

            expect(out).toBe('HTTP 401 authorization=[redacted]; retrying');
            expect(out).not.toContain('super-secret-jwt-value');

            expect(LivenessFeedRead.toSafeDegradedReason('bearer bare-secret-token, denied'))
                .toBe('authorization=[redacted], denied')
        });

        test('redacts credential key/value pairs, GitHub tokens, and GitLab tokens', () => {
            const pairs = LivenessFeedRead.toSafeDegradedReason(
                'token=abc123; password: my-pass, pat=secretPat, secret=top, credential: cred1'
            );

            expect(pairs).not.toContain('abc123');
            expect(pairs).not.toContain('my-pass');
            expect(pairs).not.toContain('secretPat');
            expect(pairs).not.toContain('cred1');
            expect(pairs).toContain('token=[redacted]');
            expect(pairs).toContain('password=[redacted]');
            expect(pairs).toContain('pat=[redacted]');
            expect(pairs).toContain('secret=[redacted]');
            expect(pairs).toContain('credential=[redacted]');

            const tokens = LivenessFeedRead.toSafeDegradedReason('failed with ghp_Alpha12345 and glpat-Beta_67-89');

            expect(tokens).toBe('failed with [redacted-token] and [redacted-token]');

            for (const prefix of ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_']) {
                expect(LivenessFeedRead.toSafeDegradedReason(`leaked ${prefix}TestToken_99`))
                    .toBe('leaked [redacted-token]')
            }
        });

        test('collapses whitespace, preserves markup verbatim as text data, and truncates to 120 chars', () => {
            expect(LivenessFeedRead.toSafeDegradedReason('  line1\n\t  line2  <img src=x>  '))
                .toBe('line1 line2 <img src=x>');

            const longReason = 'x'.repeat(200);
            const bounded    = LivenessFeedRead.toSafeDegradedReason(longReason);

            expect(bounded).toHaveLength(120);
            expect(bounded).toBe('x'.repeat(120))
        })
    });

    test.describe('connectionObservation & publishConnection', () => {
        test('accepts only finite producer connection states and sanitizes their reasons', () => {
            const owner = makeOwner();

            for (const state of ['refused', 'unreachable', 'timeout', 'failed-upstream']) {
                const error = Object.assign(new Error(`${state} token=secret99`), {fleetConnectionState: state});

                expect(LivenessFeedRead.connectionObservation(owner, error)).toEqual({
                    state,
                    reason: `${state} token=[redacted]`
                })
            }

            expect(LivenessFeedRead.connectionObservation(owner, new Error('connection refused timeout')))
                .toEqual({state: null, reason: null});
            expect(LivenessFeedRead.connectionObservation(owner, Object.assign(new Error('bad'), {fleetConnectionState: 'unknown'})))
                .toEqual({state: null, reason: null})
        });

        test('routes redaction through owner.toSafeDegradedReason', () => {
            const seen  = [];
            const owner = makeOwner({
                toSafeDegradedReason(error) {
                    seen.push(error);
                    return 'owner-sanitized'
                }
            });
            const error = Object.assign(new Error('raw'), {fleetConnectionState: 'refused'});

            expect(LivenessFeedRead.connectionObservation(owner, error)).toEqual({
                state : 'refused',
                reason: 'owner-sanitized'
            });
            expect(seen).toEqual([error])
        });

        test('publishConnection writes connecting, classified errors, and cleared observations in one batch', () => {
            const owner = makeOwner();

            LivenessFeedRead.publishConnection(owner, {data: {extra: 1}, pending: true, surface: 'grid'});
            expect(owner.provider.writes.at(-1)).toEqual({
                extra         : 1,
                gridConnection: {state: 'connecting', reason: null}
            });

            const error = Object.assign(new Error('Authorization: Bearer topsecret'), {fleetConnectionState: 'unreachable'});

            LivenessFeedRead.publishConnection(owner, {data: {gridAdapterState: 'stale'}, error, surface: 'grid'});
            expect(owner.provider.writes.at(-1)).toEqual({
                gridAdapterState: 'stale',
                gridConnection  : {state: 'unreachable', reason: 'authorization=[redacted]'}
            });

            LivenessFeedRead.publishConnection(owner, {surface: 'grid'});
            expect(owner.provider.writes.at(-1)).toEqual({
                gridConnection: {state: null, reason: null}
            })
        });

        test('publishConnection routes classification through owner.connectionObservation', () => {
            const owner = makeOwner({
                connectionObservation: () => ({state: 'timeout', reason: 'custom-hook'})
            });

            LivenessFeedRead.publishConnection(owner, {error: new Error('ignored'), surface: 'system'});
            expect(owner.provider.data.systemConnection).toEqual({state: 'timeout', reason: 'custom-hook'})
        })
    });

    test.describe('degradeWiredSurface', () => {
        test('keeps a cold surface cold and clears its retained degraded reason while keeping typed connection observation', () => {
            const consumer = {adapterState: 'cold', guidance: {head: 'stale'}};
            const owner    = makeOwner({
                provider: makeProvider({
                    streamAdapterState  : 'cold',
                    streamDegradedReason: 'previous answered cause'
                })
            });
            const error = Object.assign(new Error('connect refused'), {fleetConnectionState: 'refused'});

            LivenessFeedRead.degradeWiredSurface(owner, {consumer, error, surface: 'stream'});

            expect(owner.provider.data.streamAdapterState).toBe('cold');
            expect(owner.provider.data.streamDegradedReason).toBeNull();
            expect(owner.provider.data.streamConnection).toEqual({state: 'refused', reason: 'connect refused'});
            expect(owner.provider.data.activityGuidance.head).toBeNull();
            expect(consumer.adapterState).toBe('cold');
            expect(consumer.guidance.head).toBeNull()
        });

        test('transitions a live surface to stale, sanitizes reason, updates consumer, and opens an outage episode', () => {
            const consumer = {adapterState: 'live'};
            const owner    = makeOwner({
                bridge     : {profileId: 'plane-1'},
                provider   : makeProvider({gridAdapterState: 'live'}),
                rosterWired: true
            });
            const error = Object.assign(new Error('upstream failed pat=secret123'), {fleetConnectionState: 'failed-upstream'});

            LivenessFeedRead.degradeWiredSurface(owner, {consumer, error, surface: 'grid'});

            expect(owner.provider.data.gridAdapterState).toBe('stale');
            expect(owner.provider.data.gridDegradedReason).toBe('upstream failed pat=[redacted]');
            expect(owner.provider.data.gridConnection).toEqual({
                state : 'failed-upstream',
                reason: 'upstream failed pat=[redacted]'
            });
            expect(consumer.adapterState).toBe('stale');
            expect(owner.planeOutageEpisodes.grid).toMatchObject({
                profileId: 'plane-1',
                reason   : 'upstream failed pat=[redacted]'
            })
        });

        test('is a no-op when state provider is absent and respects owner hooks', () => {
            const emptyOwner = makeOwner({component: {getStateProvider: () => null}});

            expect(() => LivenessFeedRead.degradeWiredSurface(emptyOwner, {error: 'boom', surface: 'grid'})).not.toThrow();

            const published = [];
            const hooked    = makeOwner({
                provider            : makeProvider({gridAdapterState: 'live'}),
                publishConnection   : (surface, opts) => published.push({opts, surface}),
                toSafeDegradedReason: () => 'hooked-reason'
            });

            LivenessFeedRead.degradeWiredSurface(hooked, {error: 'raw', surface: 'grid'});
            expect(published).toEqual([{
                surface: 'grid',
                opts   : {
                    data : {gridAdapterState: 'stale', gridDegradedReason: 'hooked-reason'},
                    error: 'raw'
                }
            }])
        })
    });

    test.describe('boundedRead', () => {
        test('resolves fast reads and releases wire slot once on resolve or reject', async () => {
            const owner   = makeOwner();
            let   settled = 0;

            owner.component.livenessReadTimeout = 200;

            const value = await LivenessFeedRead.boundedRead(owner, {
                onWireSettled: () => { settled++ },
                read         : Promise.resolve({ok: true})
            });

            expect(value).toEqual({ok: true});
            await expect.poll(() => settled).toBe(1);

            await expect(LivenessFeedRead.boundedRead(owner, {
                onWireSettled: () => { settled++ },
                read         : Promise.reject(new Error('wire boom'))
            })).rejects.toThrow('wire boom');

            await expect.poll(() => settled).toBe(2)
        });

        test('times out with fleetConnectionState=timeout without releasing the slot until the underlying wire settles', async () => {
            const owner   = makeOwner();
            const wire    = Promise.withResolvers();
            let   settled = 0;

            owner.component.livenessReadTimeout = 15;

            let caught;

            try {
                await LivenessFeedRead.boundedRead(owner, {
                    onWireSettled: () => { settled++ },
                    read         : wire.promise
                })
            } catch (error) {
                caught = error
            }

            expect(caught).toBeInstanceOf(Error);
            expect(caught.message).toBe('fleet read exceeded 15ms');
            expect(caught.fleetConnectionState).toBe('timeout');
            expect(settled).toBe(0);

            wire.resolve({rows: []});
            await expect.poll(() => settled).toBe(1);

            const wireReject = Promise.withResolvers();
            let   settled2   = 0;

            await expect(LivenessFeedRead.boundedRead(owner, {
                onWireSettled: () => { settled2++ },
                read         : wireReject.promise
            })).rejects.toMatchObject({fleetConnectionState: 'timeout'});

            expect(settled2).toBe(0);
            wireReject.reject(new Error('late wire failure'));
            await expect.poll(() => settled2).toBe(1)
        })
    });

    test.describe('recoverInitialRoster', () => {
        test('wakes owner.loadRoster once when a late initial read resolves with valid rows under matching authority', async () => {
            const bridge = {credentialIngress: 'shell', profileId: 'p1'};
            const wire   = Promise.withResolvers();
            let   loads  = 0;
            const owner  = makeOwner({
                bridge,
                gridReadGeneration: 1,
                gridReadInFlight  : 0,
                livenessGeneration: 1,
                livenessTimerId   : 7,
                loadRoster        : () => { loads++ }
            });

            LivenessFeedRead.recoverInitialRoster(owner, {
                bridge,
                generation        : 1,
                livenessGeneration: 1,
                profileId         : 'p1',
                read              : wire.promise
            });

            wire.resolve({rows: [{id: 'seat-1'}]});
            await expect.poll(() => loads).toBe(1)
        });

        for (const fence of ['malformed', 'rejected', 'destroyed', 'wired', 'hidden', 'generation', 'bridge', 'profile', 'stopped', 'livenessGen', 'cap']) {
            test(`suppresses recovery on ${fence} fence`, async () => {
                const bridge = {credentialIngress: 'shell', profileId: 'p1'};
                const wire   = Promise.withResolvers();
                let   loads  = 0;
                const owner  = makeOwner({
                    bridge,
                    gridReadGeneration: 1,
                    gridReadInFlight  : 0,
                    livenessGeneration: 1,
                    livenessTimerId   : 7,
                    loadRoster        : () => { loads++ }
                });

                LivenessFeedRead.recoverInitialRoster(owner, {
                    bridge,
                    generation        : 1,
                    livenessGeneration: 1,
                    profileId         : 'p1',
                    read              : wire.promise
                });

                if (fence === 'destroyed')   owner.isDestroyed = true;
                if (fence === 'wired')       owner.rosterWired = true;
                if (fence === 'hidden')      owner.livenessHidden = true;
                if (fence === 'generation')  owner.gridReadGeneration = 2;
                if (fence === 'bridge')      owner.bridge = {profileId: 'p1'};
                if (fence === 'profile')     bridge.profileId = 'p2';
                if (fence === 'stopped')     owner.livenessTimerId = null;
                if (fence === 'livenessGen') owner.livenessGeneration = 2;
                if (fence === 'cap')         owner.gridReadInFlight = 2;

                if (fence === 'rejected') {
                    wire.reject(new Error('late reject'))
                } else if (fence === 'malformed') {
                    wire.resolve({rows: null})
                } else {
                    wire.resolve({rows: [{id: 'seat-1'}]})
                }

                await Promise.resolve();
                await Promise.resolve();
                expect(loads).toBe(0)
            })
        }
    });

    test.describe('reconcileRoster', () => {
        const makeRecord = (agentId, extra = {}) => {
            const rec = {
                agentId,
                controlReason: null,
                pendingAction: null,
                updates      : [],
                ...extra,
                set(patch) {
                    rec.updates.push({...patch});
                    Object.assign(rec, patch)
                }
            };

            return rec
        };

        const makeStore = ({visible = [], all = visible} = {}) => {
            const visibleMap = new Map(visible.map(r => [r.agentId, r]));
            const allMap     = new Map(all.map(r => [r.agentId, r]));
            const added      = [];
            const removed    = [];

            return {
                added,
                allItems: {
                    get  : id => allMap.get(id) ?? null,
                    items: [...all]
                },
                items  : [...visible],
                removed,
                add(rows)    { added.push(...rows) },
                get(id)      { return visibleMap.get(id) ?? null },
                remove(ids)  { removed.push(...ids) }
            }
        };

        test('updates visible and filtered-out records, batches joiners and departures, latches reconcilingRoster, and reconciles selection', () => {
            const
                visibleRec  = makeRecord('alpha', {controlReason: {action: 'stop', kind: 'cleanup', reason: 'stale'}}),
                filteredRec = makeRecord('beta',  {controlReason: {action: 'start', kind: 'rejected', reason: 'denied'}}),
                pendingRec  = makeRecord('gamma', {pendingAction: 'start'}),
                departedRec = makeRecord('ghost'),
                store       = makeStore({
                    visible: [visibleRec, pendingRec, departedRec],
                    all    : [visibleRec, filteredRec, pendingRec, departedRec]
                });

            let latchDuringAdd     = null,
                selectionReconciles = 0;

            const originalAdd = store.add.bind(store);
            const owner       = makeOwner({
                reconcileSelection: () => { selectionReconciles++ }
            });

            store.add = rows => {
                latchDuringAdd = owner.reconcilingRoster;
                originalAdd(rows)
            };

            LivenessFeedRead.reconcileRoster(owner, {
                store,
                rows: [
                    {agentId: 'alpha', state: 'ok'},
                    {agentId: 'beta',  state: 'off', controlReason: {action: 'start', kind: 'failed', reason: 'row failure'}},
                    {agentId: 'gamma', state: 'off', controlReason: {action: 'start', kind: 'exited', reason: 'row exited'}},
                    {agentId: 'delta', state: 'ok'}
                ]
            });

            expect(latchDuringAdd).toBe(true);
            expect(owner.reconcilingRoster).toBe(false);
            expect(selectionReconciles).toBe(1);

            // row-mapped cleanup reason cleared when absent from snapshot
            expect(visibleRec.controlReason).toBeNull();
            // round-trip rejected reason survives incoming row-mapped failed reason on filtered twin record
            expect(filteredRec.controlReason).toEqual({action: 'start', kind: 'rejected', reason: 'denied'});
            // in-flight pendingAction suppresses incoming row-mapped exited reason
            expect(pendingRec.controlReason).toBeNull();
            // joiner added and departed removed in single batches
            expect(store.added).toEqual([{agentId: 'delta', state: 'ok'}]);
            expect(store.removed).toEqual(['ghost'])
        });

        test('resets reconcilingRoster latch even if store mutation throws', () => {
            const owner = makeOwner();
            const store = {
                items : [],
                add()   { throw new Error('store add failed') },
                get()   { return null },
                remove() {}
            };

            expect(() => LivenessFeedRead.reconcileRoster(owner, {
                rows : [{agentId: 'a'}],
                store
            })).toThrow('store add failed');
            expect(owner.reconcilingRoster).toBe(false)
        })
    });

    test.describe('loadActivity & loadRoster owner interception and sync-throw safety', () => {
        test('loadActivity routes internal seams through owner hooks and releases slot on sync throw', async () => {
            const calls = [];
            const owner = makeOwner({
                admitActivity                : payload => calls.push(['admitActivity', payload]),
                boundedRead                  : (read, onWireSettled) => {
                    calls.push(['boundedRead']);
                    return LivenessFeedRead.boundedRead(owner, {onWireSettled, read})
                },
                bridge                       : {
                    profileId    : 'p1',
                    fleetActivity: () => { throw new Error('sync activity boom') }
                },
                degradeWiredSurface          : (surface, error) => calls.push(['degradeWiredSurface', surface, error.message]),
                publishConnection            : (surface, opts) => calls.push(['publishConnection', surface, opts]),
                resolveFleetActivityEventsStore: () => ({clear() {}, ingestSnapshot() {}})
            });

            await LivenessFeedRead.loadActivity(owner);

            expect(owner.streamReadInFlight).toBe(0);
            expect(calls).toEqual([
                ['publishConnection', 'stream', {pending: true}],
                ['boundedRead'],
                ['degradeWiredSurface', 'stream', 'sync activity boom']
            ])
        });

        test('loadRoster routes internal seams through owner hooks and triggers initial shell recovery on timeout', async () => {
            const calls = [];
            const wire  = Promise.withResolvers();
            const owner = makeOwner({
                bridge               : {
                    credentialIngress: 'shell',
                    profileId        : 'p1',
                    fleetRoster      : () => wire.promise
                },
                degradeWiredSurface  : (surface, error) => calls.push(['degradeWiredSurface', surface, error.fleetConnectionState]),
                publishConnection    : (surface, opts) => calls.push(['publishConnection', surface, opts]),
                recoverInitialRoster : (read, authority) => calls.push(['recoverInitialRoster', authority.generation, authority.profileId]),
                resolveFleetRosterStore: () => ({clear() {}, add() {}})
            });

            owner.component.livenessReadTimeout = 15;

            await LivenessFeedRead.loadRoster(owner);

            expect(owner.gridReadInFlight).toBe(1);
            expect(calls).toEqual([
                ['publishConnection', 'grid', {pending: true}],
                ['degradeWiredSurface', 'grid', 'timeout'],
                ['recoverInitialRoster', 1, 'p1']
            ]);

            wire.resolve({rows: []});
            await expect.poll(() => owner.gridReadInFlight).toBe(0)
        })
    })
});
