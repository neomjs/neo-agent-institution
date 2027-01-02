import {expect, test} from '@playwright/test';
import {
    FLEET_EVENT_CHANNELS,
    createFleetEventHub,
    createFleetEventStream,
    parseSseFrames,
    sanitizeFleetEventFrame,
    sanitizeSeatStreamFrame
} from '../../../../harness/fleetEventStream.mjs';
import {createOperatorNotifier} from '../../../../harness/operatorNotifications.mjs';

test.describe('harness Fleet event push stream and sanitized broadcast hub', () => {
    test('parseSseFrames splits chunked state, fleet-topic, wake, and retry frames', () => {
        const
            chunk1 = ': heartbeat\r\n\r\nretry: 3500\r\nevent: state\r\ndata: {"armedForViewer":true}\r\n\r\nevent: fleet-topic\r\ndata: {"topic":"open-',
            chunk2 = 'work","revision":4}\n\nevent: wake\ndata: {"subscriptionId":"sub-1"}\n\n',
            first  = parseSseFrames(chunk1),
            second = parseSseFrames(first.rest + chunk2);

        expect(first.frames).toEqual([
            {event: 'message', data: null, retry: null},
            {event: 'state', data: '{"armedForViewer":true}', retry: 3500}
        ]);
        expect(second.rest).toBe('');
        expect(second.frames).toEqual([
            {event: 'fleet-topic', data: '{"topic":"open-work","revision":4}', retry: null},
            {event: 'wake', data: '{"subscriptionId":"sub-1"}', retry: null}
        ])
    });

    test('sanitizeFleetEventFrame projects allowlisted fields only and drops secret-bearing frames fail-closed', () => {
        const secret = 'fleet-secret-bearer-value-1234567890';

        expect(sanitizeFleetEventFrame({
            kind      : 'topic',
            topic     : 'open-work',
            revision  : 7,
            observedAt: '2026-12-03T01:00:00Z',
            changed   : true,
            receivedAt: 1000,
            extra     : 'stripped'
        }, [secret])).toEqual({
            kind      : 'topic',
            topic     : 'open-work',
            revision  : 7,
            observedAt: '2026-12-03T01:00:00Z',
            changed   : true,
            receivedAt: 1000
        });

        expect(sanitizeFleetEventFrame({
            kind  : 'state',
            alive : true,
            reason: `leaked ${secret}`
        }, [secret])).toBeNull();

        expect(sanitizeFleetEventFrame({
            kind : 'topic',
            topic: `bad-${secret}`
        }, [secret])).toBeNull();

        expect(sanitizeFleetEventFrame({
            kind    : 'wake',
            envelope: {eventId: `ev-${secret}`, eventType: 'wake/digest'}
        }, [secret])).toBeNull();

        expect(sanitizeFleetEventFrame({
            kind      : 'heartbeat',
            observedAt: '2026-12-03T01:00:00Z',
            receivedAt: 1000,
            extra     : 'stripped'
        }, [secret])).toEqual({
            kind      : 'heartbeat',
            observedAt: '2026-12-03T01:00:00Z',
            receivedAt: 1000
        });

        expect(sanitizeFleetEventFrame({
            kind      : 'heartbeat',
            observedAt: `leaked-${secret}`
        }, [secret])).toBeNull();

        expect(sanitizeFleetEventFrame({kind: 'unknown'}, [])).toBeNull()
    });

    test('createFleetEventStream consumes GET /fleet/events with class-1 auth, emits state/topic/wake, and reconnects on drop', async () => {
        const
            encoder     = new TextEncoder(),
            events      = [],
            stateEvents = [],
            requests    = [],
            controllers = [];

        let attempt = 0;

        const fetchImpl = async (url, init) => {
            attempt++;
            requests.push({url: String(url), auth: init.headers.Authorization, accept: init.headers.accept});

            return {
                ok    : true,
                status: 200,
                body  : new ReadableStream({
                    start(controller) {
                        controllers.push(controller)
                    }
                })
            }
        };

        const stream = createFleetEventStream({
            fetchImpl,
            getEndpoint  : async () => ({fleetPort: 8899, bearerToken: 'class1-token'}),
            onEvent      : frame => events.push(frame),
            onStateChange: state => stateEvents.push(state),
            retryFloorMs : 20
        });

        stream.start();
        await expect.poll(() => controllers.length).toBe(1);

        expect(requests[0]).toEqual({
            url   : 'http://127.0.0.1:8899/fleet/events',
            auth  : 'Bearer class1-token',
            accept: 'text/event-stream'
        });

        controllers[0].enqueue(encoder.encode('event: state\ndata: {"armedForViewer":true}\n\n'));
        controllers[0].enqueue(encoder.encode('event: fleet-topic\ndata: {"topic":"open-work","revision":2,"observedAt":"2026-12-03T01:10:00Z","changed":true}\n\n'));
        controllers[0].enqueue(encoder.encode('event: wake\ndata: {"subscriptionId":"sub-9","envelope":{"eventId":"ev-1","eventType":"wake/digest","logId":3}}\n\n'));

        await expect.poll(() => events.filter(item => item.kind === 'wake').length).toBe(1);

        expect(stream.getState()).toMatchObject({alive: true, connected: true, armedForViewer: true});
        expect(events.find(item => item.kind === 'topic')).toMatchObject({
            kind      : 'topic',
            topic     : 'open-work',
            revision  : 2,
            observedAt: '2026-12-03T01:10:00Z',
            changed   : true
        });

        // closing stream transitions to disconnected and triggers reconnect
        controllers[0].close();

        await expect.poll(() => controllers.length, {timeout: 3000}).toBe(2);
        expect(stateEvents.some(state => state.connected === false && state.alive === 'unknown')).toBe(true);

        controllers[1].enqueue(encoder.encode('event: state\ndata: {"armedForViewer":true}\n\n'));
        await expect.poll(() => stream.getState().alive).toBe(true);

        stream.stop();
        expect(stream.getState()).toMatchObject({alive: 'unknown', connected: false})
    });

    test('createFleetEventStream keeps healthy keep-alive connections live and restores fallback + reconnects when silent', async () => {
        const
            encoder     = new TextEncoder(),
            events      = [],
            stateEvents = [],
            controllers = [];

        let
            clock = 1_000_000,
            reads = 0;

        const notifier = createOperatorNotifier({
            debounceMs: 15,
            intervalMs: 40,
            isFocused : () => false,
            read      : async method => {
                if (method === 'fleetRoster') {
                    reads++;
                    return {state: 'ok', result: {rows: [], operatorPresence: {mode: 'present'}}}
                }
                return {state: 'ok', result: {state: 'ok', awaitingMerge: [], rows: []}}
            },
            show: () => {}
        });

        const fetchImpl = async () => ({
            ok    : true,
            status: 200,
            body  : new ReadableStream({
                start(controller) {
                    controllers.push(controller)
                }
            })
        });

        const stream = createFleetEventStream({
            fetchImpl,
            getEndpoint  : async () => ({fleetPort: 8899, bearerToken: 'class1-token'}),
            now          : () => clock,
            onEvent      : frame => events.push(frame),
            onStateChange: state => {
                stateEvents.push(state);
                notifier.setPushConnected(state.alive === true)
            },
            retryFloorMs : 20,
            staleAfterMs : 80
        });

        notifier.start();
        stream.start();
        await expect.poll(() => controllers.length).toBe(1);

        controllers[0].enqueue(encoder.encode('event: state\ndata: {"armedForViewer":true}\n\n'));
        await expect.poll(() => stream.getState().alive).toBe(true);
        expect(notifier.pushConnected).toBe(true);

        // Healthy idle stream receiving SSE keep-alive comments stays alive across multiple windows
        for (let step = 0; step < 3; step++) {
            await new Promise(resolve => setTimeout(resolve, 35));
            clock += 35;
            controllers[0].enqueue(encoder.encode(': keep-alive\n\n'))
        }

        await expect.poll(() => events.filter(frame => frame.kind === 'heartbeat').length).toBeGreaterThanOrEqual(3);
        expect(stream.getState().alive, 'keep-alive comments keep healthy idle stream live').toBe(true);
        expect(notifier.pushConnected, 'notifier stays push-driven on healthy keep-alive stream').toBe(true);
        expect(controllers.length, 'healthy idle stream does not spuriously reconnect').toBe(1);

        const readsWhileHealthy = reads;

        // Jumping an injected clock 10 minutes ahead without bytes immediately reports unknown liveness
        clock += 600_000;
        expect(stream.getState()).toMatchObject({
            alive    : 'unknown',
            connected: false,
            reason   : expect.stringContaining('silent')
        });

        // Waiting past staleAfterMs without bytes triggers silence state transition, restores notifier fallback polling, and reconnects
        await expect.poll(() => controllers.length, {timeout: 3000}).toBeGreaterThanOrEqual(2);
        expect(stateEvents.some(state => state.alive === 'unknown' && state.connected === false && /silent/.test(state.reason))).toBe(true);
        expect(notifier.pushConnected, 'silence restores notifier fallback mode').toBe(false);
        await expect.poll(() => reads, {timeout: 2000}).toBeGreaterThan(readsWhileHealthy);

        notifier.stop();
        stream.stop()
    });

    test('createFleetEventHub enforces sender validation, drops sensitive payloads, and detaches crashed or reloaded windows', () => {
        const
            secret   = 'top-secret-pat-xyz',
            warnings = [];

        const makeSender = () => {
            const listeners = new Map();

            return {
                destroyed: false,
                sent     : [],
                isDestroyed() { return this.destroyed },
                on(name, fn) {
                    const list = listeners.get(name) ?? new Set();
                    list.add(fn);
                    listeners.set(name, list)
                },
                once(name, fn) {
                    const wrapper = (...args) => {
                        this.removeListener(name, wrapper);
                        fn(...args)
                    };
                    this.on(name, wrapper)
                },
                removeListener(name, fn) {
                    listeners.get(name)?.delete(fn)
                },
                emit(name, ...args) {
                    [...(listeners.get(name) ?? [])].forEach(fn => fn(...args))
                },
                send(channel, payload) {
                    this.sent.push({channel, payload})
                }
            }
        };

        const
            trustedSender   = makeSender(),
            reloadedSender  = makeSender(),
            untrustedSender = makeSender(),
            trustedEvent    = {sender: trustedSender, trusted: true},
            reloadedEvent   = {sender: reloadedSender, trusted: true},
            untrustedEvent  = {sender: untrustedSender, trusted: false};

        const hub = createFleetEventHub({
            getProtectedValues: () => [secret],
            getState          : () => ({kind: 'state', alive: true, connected: true, armedForViewer: true, reason: 'live'}),
            isTrustedSender   : event => event.trusted === true,
            logger            : {warn: msg => warnings.push(msg)}
        });

        expect(hub.subscribe(untrustedEvent)).toEqual({ok: false, reason: 'fleet-events: untrusted shell sender'});
        expect(hub.unsubscribe(untrustedEvent)).toEqual({ok: false, reason: 'fleet-events: untrusted shell sender'});
        expect(hub.subscriberCount).toBe(0);

        const reply = hub.subscribe(trustedEvent);

        expect(reply.ok).toBe(true);
        expect(reply.state).toMatchObject({kind: 'state', alive: true, connected: true});
        hub.subscribe(reloadedEvent);
        expect(hub.subscriberCount).toBe(2);

        expect(hub.broadcast({kind: 'topic', topic: 'open-work', revision: 1})).toEqual({delivered: 2, dropped: false});
        expect(trustedSender.sent).toEqual([{
            channel: FLEET_EVENT_CHANNELS.event,
            payload: {kind: 'topic', topic: 'open-work', revision: 1, observedAt: null, changed: true, receivedAt: null}
        }]);

        // sensitive payload rejected fail-closed
        expect(hub.broadcast({kind: 'state', alive: true, connected: true, reason: `contains ${secret}`})).toEqual({
            delivered: 0,
            dropped  : true
        });
        expect(warnings.length).toBeGreaterThan(0);

        // in-place hash navigation keeps subscriber; full main-frame reload detaches it
        reloadedSender.emit('did-start-navigation', {}, 'app://host/index.html#/fleet', true, true);
        expect(hub.subscriberCount).toBe(2);
        reloadedSender.emit('did-start-navigation', {}, 'app://host/index.html', false, true);
        expect(hub.subscriberCount).toBe(1);

        // renderer crash detaches automatically
        trustedSender.emit('render-process-gone');
        expect(hub.subscriberCount).toBe(0);

        hub.dispose()
    });

    test('createFleetEventHub bridges per-seat ACP SSE streams with class-1 auth, secret censorship, and crash/unsubscribe abort', async () => {
        const
            secret      = 'top-secret-seat-bearer-999',
            encoder     = new TextEncoder(),
            requests    = [],
            controllers = [],
            aborted     = [];

        const makeSender = () => {
            const listeners = new Map();

            return {
                destroyed: false,
                sent     : [],
                isDestroyed() { return this.destroyed },
                on(name, fn) {
                    const list = listeners.get(name) ?? new Set();
                    list.add(fn);
                    listeners.set(name, list)
                },
                once(name, fn) {
                    const wrapper = (...args) => {
                        this.removeListener(name, wrapper);
                        fn(...args)
                    };
                    this.on(name, wrapper)
                },
                removeListener(name, fn) {
                    listeners.get(name)?.delete(fn)
                },
                emit(name, ...args) {
                    [...(listeners.get(name) ?? [])].forEach(fn => fn(...args))
                },
                send(channel, payload) {
                    this.sent.push({channel, payload})
                }
            }
        };

        const fetchImpl = async (url, init) => {
            requests.push({accept: init.headers.accept, auth: init.headers.Authorization, url: String(url)});
            init.signal?.addEventListener('abort', () => aborted.push(String(url)));

            return {
                ok    : true,
                status: 200,
                body  : new ReadableStream({
                    start(controller) {
                        controllers.push(controller)
                    }
                })
            }
        };

        const
            sender1 = makeSender(),
            sender2 = makeSender(),
            hub     = createFleetEventHub({
                fetchImpl,
                getEndpoint       : async () => ({bearerToken: secret, fleetPort: 8899}),
                getProtectedValues: () => [secret],
                isTrustedSender   : event => event.trusted === true,
                logger            : {warn() {}}
            });

        // Untrusted sender and invalid seatId are refused fail-closed.
        expect(await hub.subscribe({sender: sender1, trusted: false}, {seatId: 'seat-a', subscriptionId: 's1'}))
            .toEqual({ok: false, reason: 'fleet-events: untrusted shell sender'});
        expect(await hub.subscribe({sender: sender1, trusted: true}, {seatId: '../evil', subscriptionId: 's1'}))
            .toEqual({ok: false, reason: 'seat-stream: invalid seatId'});

        // sender2 subscribes only to global fleet events — must never receive sender1's seat stream frames.
        hub.subscribe({sender: sender2, trusted: true});

        const sub = await hub.subscribe(
            {sender: sender1, trusted: true},
            {after: 12, seatId: 'seat-a', sessionId: 'sess-1', subscriptionId: 'seat-sub-1'}
        );

        expect(sub).toEqual({ok: true, seatId: 'seat-a', subscriptionId: 'seat-sub-1'});
        expect(hub.seatStreamCount).toBe(1);
        expect(requests[0]).toEqual({
            accept: 'text/event-stream',
            auth  : `Bearer ${secret}`,
            url   : 'http://127.0.0.1:8899/fleet/seats/seat-a/stream?after=12&sessionId=sess-1'
        });

        // Safe frame crosses; secret-bearing frame is dropped fail-closed.
        controllers[0].enqueue(encoder.encode('id: 13\nevent: entries\ndata: {"entries":[{"seq":13,"text":"hello"}],"fromSeq":13,"toSeq":13}\n\n'));
        controllers[0].enqueue(encoder.encode(`event: chunk\ndata: {"text":"leaked ${secret}"}\n\n`));
        controllers[0].enqueue(encoder.encode('event: gap\ndata: {"gap":true,"from":14}\n\n'));

        await expect.poll(() => sender1.sent.length).toBe(2);
        expect(sender1.sent[0]).toMatchObject({
            channel: FLEET_EVENT_CHANNELS.event,
            payload: {
                data          : {entries: [{seq: 13, text: 'hello'}], fromSeq: 13, toSeq: 13},
                event         : 'entries',
                id            : '13',
                kind          : 'seat-stream',
                seatId        : 'seat-a',
                subscriptionId: 'seat-sub-1'
            }
        });
        expect(sender1.sent[1].payload).toMatchObject({
            data          : {from: 14, gap: true},
            event         : 'gap',
            kind          : 'seat-stream',
            seatId        : 'seat-a',
            subscriptionId: 'seat-sub-1'
        });
        expect(sender2.sent).toEqual([]);
        expect(sanitizeSeatStreamFrame({data: {text: secret}, event: 'chunk', kind: 'seat-stream', seatId: 'seat-a', subscriptionId: 's'}, [secret])).toBeNull();

        // Unsubscribing aborts upstream SSE immediately.
        expect(hub.unsubscribe({sender: sender1, trusted: true}, {subscriptionId: 'seat-sub-1'})).toEqual({ok: true});
        expect(hub.seatStreamCount).toBe(0);
        expect(aborted).toHaveLength(1);

        // Renderer crash aborts active seat stream automatically.
        await hub.subscribe({sender: sender1, trusted: true}, {after: 0, seatId: 'seat-b', subscriptionId: 'seat-sub-2'});
        expect(hub.seatStreamCount).toBe(1);
        sender1.emit('render-process-gone');
        expect(hub.seatStreamCount).toBe(0);
        expect(aborted).toHaveLength(2);

        hub.dispose()
    });

    test('createFleetEventHub owns pending per-seat streams before the first await and rejects late completions after unsubscribe or disposal', async () => {
        const encoder = new TextEncoder();

        const makeSender = () => {
            const listeners = new Map();

            return {
                destroyed: false,
                sent     : [],
                isDestroyed() { return this.destroyed },
                on(name, fn) {
                    const list = listeners.get(name) ?? new Set();
                    list.add(fn);
                    listeners.set(name, list)
                },
                once(name, fn) {
                    const wrapper = (...args) => {
                        this.removeListener(name, wrapper);
                        fn(...args)
                    };
                    this.on(name, wrapper)
                },
                removeListener(name, fn) {
                    listeners.get(name)?.delete(fn)
                },
                send(channel, payload) {
                    this.sent.push({channel, payload})
                }
            }
        };

        const makeDeferred = () => {
            let resolve, reject;
            const promise = new Promise((res, rej) => {
                resolve = res;
                reject  = rej
            });
            return {promise, reject, resolve}
        };

        // 1. Unsubscribe during endpoint lookup: never calls fetch, never installs a reader, never delivers a frame.
        {
            const
                endpointDeferred = makeDeferred(),
                sender           = makeSender();
            let fetchCalls = 0;

            const hub = createFleetEventHub({
                fetchImpl      : async () => { fetchCalls++; return {ok: true, status: 200} },
                getEndpoint    : () => endpointDeferred.promise,
                isTrustedSender: () => true,
                logger         : {warn() {}}
            });

            const pendingSub = hub.subscribe({sender}, {seatId: 'seat-ep', subscriptionId: 'seat-stream-1'});

            expect(hub.seatStreamCount).toBe(1);
            expect(hub.unsubscribe({sender}, {subscriptionId: 'seat-stream-1'})).toEqual({ok: true});
            expect(hub.seatStreamCount).toBe(0);

            endpointDeferred.resolve({bearerToken: 'tok-ep', fleetPort: 8899});
            await expect(pendingSub).resolves.toEqual({ok: false, reason: 'seat-stream: cancelled'});
            expect(fetchCalls).toBe(0);
            expect(hub.seatStreamCount).toBe(0);
            expect(sender.sent).toEqual([]);
            hub.dispose()
        }

        // 2. Unsubscribe during fetch: aborts signal immediately; late 200 body does not install a reader or deliver frames.
        {
            const
                fetchDeferred = makeDeferred(),
                sender        = makeSender();
            let
                capturedSignal  = null,
                readerInstalled = false,
                bodyCancelled   = false;

            const hub = createFleetEventHub({
                fetchImpl: (_url, init) => {
                    capturedSignal = init.signal;
                    return fetchDeferred.promise
                },
                getEndpoint    : async () => ({bearerToken: 'tok-fetch', fleetPort: 8899}),
                isTrustedSender: () => true,
                logger         : {warn() {}}
            });

            const pendingSub = hub.subscribe({sender}, {seatId: 'seat-fetch', subscriptionId: 'seat-stream-1'});

            await expect.poll(() => capturedSignal !== null).toBe(true);
            expect(hub.seatStreamCount).toBe(1);

            expect(hub.unsubscribe({sender}, {subscriptionId: 'seat-stream-1'})).toEqual({ok: true});
            expect(hub.seatStreamCount).toBe(0);
            expect(capturedSignal.aborted).toBe(true);

            const lateBody = new ReadableStream({
                start(controller) {
                    controller.enqueue(encoder.encode('id: 1\nevent: entries\ndata: {"entries":[{"seq":1}]}\n\nid: 2\nevent: entries\ndata: {"entries":[{"seq":2}]}\n\n'));
                    controller.close()
                }
            });
            const origGetReader = lateBody.getReader.bind(lateBody);
            const origCancel    = lateBody.cancel.bind(lateBody);

            lateBody.getReader = () => { readerInstalled = true; return origGetReader() };
            lateBody.cancel    = () => { bodyCancelled = true; return origCancel() };

            fetchDeferred.resolve({body: lateBody, ok: true, status: 200});
            await expect(pendingSub).resolves.toEqual({ok: false, reason: 'seat-stream: cancelled'});
            expect(readerInstalled).toBe(false);
            expect(bodyCancelled).toBe(true);
            expect(hub.seatStreamCount).toBe(0);
            expect(sender.sent).toEqual([]);
            hub.dispose()
        }

        // 3. Disposal while connecting (both endpoint lookup and fetch): aborts, cancels, installs no reader, delivers nothing.
        {
            const
                epDeferred    = makeDeferred(),
                fetchDeferred = makeDeferred(),
                senderEp      = makeSender(),
                senderFetch   = makeSender();
            let
                fetchSignal     = null,
                readerInstalled = false;

            const hub = createFleetEventHub({
                fetchImpl: (_url, init) => {
                    fetchSignal = init.signal;
                    return fetchDeferred.promise
                },
                getEndpoint    : () => epDeferred.promise,
                isTrustedSender: () => true,
                logger         : {warn() {}}
            });

            const subDuringEp = hub.subscribe({sender: senderEp}, {seatId: 'seat-a', subscriptionId: 'seat-stream-1'});
            expect(hub.seatStreamCount).toBe(1);
            hub.dispose();
            expect(hub.seatStreamCount).toBe(0);
            epDeferred.resolve({bearerToken: 'tok-d', fleetPort: 8899});
            await expect(subDuringEp).resolves.toEqual({ok: false, reason: 'seat-stream: cancelled'});
            expect(senderEp.sent).toEqual([]);

            // Separate hub disposed while fetch is in-flight
            const hub2 = createFleetEventHub({
                fetchImpl: (_url, init) => {
                    fetchSignal = init.signal;
                    return fetchDeferred.promise
                },
                getEndpoint    : async () => ({bearerToken: 'tok-d2', fleetPort: 8899}),
                isTrustedSender: () => true,
                logger         : {warn() {}}
            });

            const subDuringFetch = hub2.subscribe({sender: senderFetch}, {seatId: 'seat-b', subscriptionId: 'seat-stream-1'});
            await expect.poll(() => fetchSignal !== null).toBe(true);
            expect(hub2.seatStreamCount).toBe(1);

            hub2.dispose();
            expect(hub2.seatStreamCount).toBe(0);
            expect(fetchSignal.aborted).toBe(true);

            const lateBody = new ReadableStream({
                start(controller) {
                    controller.enqueue(encoder.encode('id: 1\nevent: entries\ndata: {"entries":[{"seq":1}]}\n\n'));
                    controller.close()
                }
            });
            const origGetReader = lateBody.getReader.bind(lateBody);
            lateBody.getReader  = () => { readerInstalled = true; return origGetReader() };

            fetchDeferred.resolve({body: lateBody, ok: true, status: 200});
            await expect(subDuringFetch).resolves.toEqual({ok: false, reason: 'seat-stream: cancelled'});
            expect(readerInstalled).toBe(false);
            expect(hub2.seatStreamCount).toBe(0);
            expect(senderFetch.sent).toEqual([])
        }
    });

    test('createFleetEventHub emits closed when a per-seat SSE stream drops unexpectedly and forwards terminal replaced without closed', async () => {
        const
            encoder     = new TextEncoder(),
            controllers = [];

        const makeSender = () => {
            const listeners = new Map();

            return {
                destroyed: false,
                sent     : [],
                isDestroyed() { return this.destroyed },
                on(name, fn) {
                    const list = listeners.get(name) ?? new Set();
                    list.add(fn);
                    listeners.set(name, list)
                },
                once(name, fn) {
                    const wrapper = (...args) => {
                        this.removeListener(name, wrapper);
                        fn(...args)
                    };
                    this.on(name, wrapper)
                },
                removeListener(name, fn) {
                    listeners.get(name)?.delete(fn)
                },
                send(channel, payload) {
                    this.sent.push({channel, payload})
                }
            }
        };

        const hub = createFleetEventHub({
            fetchImpl: async () => ({
                body  : new ReadableStream({
                    start(controller) {
                        controllers.push(controller)
                    }
                }),
                ok    : true,
                status: 200
            }),
            getEndpoint    : async () => ({bearerToken: 'tok-eof', fleetPort: 8899}),
            isTrustedSender: () => true,
            logger         : {warn() {}}
        });

        // 1. Unexpected server EOF emits closed
        const sender1 = makeSender();

        await hub.subscribe({sender: sender1}, {after: 0, seatId: 'seat-eof', subscriptionId: 'sub-eof'});
        controllers[0].enqueue(encoder.encode('event: ready\ndata: {"after":0,"seatId":"seat-eof","sessionId":"s1"}\n\n'));
        controllers[0].close();

        await expect.poll(() => sender1.sent.map(m => m.payload.event)).toEqual(['ready', 'closed']);
        expect(sender1.sent[1].payload.data).toEqual({reason: 'stream ended'});

        // 2. Server-sent terminal replaced frame is forwarded cleanly without a trailing closed frame
        const sender2 = makeSender();

        await hub.subscribe({sender: sender2}, {after: 0, seatId: 'seat-rep', subscriptionId: 'sub-rep'});
        controllers[1].enqueue(encoder.encode('event: ready\ndata: {"after":0,"seatId":"seat-rep","sessionId":"s1"}\n\n'));
        controllers[1].enqueue(encoder.encode('event: replaced\ndata: {"reason":"stream moved to newer window"}\n\n'));
        controllers[1].close();

        await expect.poll(() => sender2.sent.map(m => m.payload.event)).toEqual(['ready', 'replaced']);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(sender2.sent.map(m => m.payload.event)).toEqual(['ready', 'replaced']);

        hub.dispose()
    })
});
