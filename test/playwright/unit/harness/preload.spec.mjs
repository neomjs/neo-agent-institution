import {expect, test}                       from '@playwright/test';
import {readFile}                           from 'node:fs/promises';
import vm                                   from 'node:vm';
import {createFleetEventHub, FLEET_EVENT_CHANNELS} from '../../../../harness/fleetEventStream.mjs';

const preloadPath = new URL('../../../../harness/preload.cjs', import.meta.url);
const mainPath    = new URL('../../../../harness/main.mjs', import.meta.url);

/**
 * @summary Executes the CommonJS preload against capability-shaped Electron mocks without booting
 * Electron. Timers and DOM diagnostics are retained as inert seams; the test owns only the exposed
 * bridge contract.
 * @param {Object} [options={}] Mock clock, DOM, and timer-registration surfaces.
 * @param {Object} [options.clock]
 * @param {Object} [options.dom]
 * @param {Boolean} [options.precedeWithUnrelatedTimer=false]
 * @returns {Promise<Object>}
 */
async function loadPreload({clock={now: 0}, dom={}, invokeImpl=null, precedeWithUnrelatedTimer=false} = {}) {
    const
        intervals     = precedeWithUnrelatedTimer
            ? [{cleared: false, fn: function unrelatedTimer() {}}]
            : [],
        invokes       = [],
        ipcListeners  = new Map(),
        exposed       = {},
        sends         = [],
        source        = await readFile(preloadPath, 'utf8'),
        emptyNodeList = [];

    vm.runInNewContext(source, {
        clearInterval(id) {
            id.cleared = true
        },
        Date    : {now: () => clock.now},
        document: {
            querySelector(selector) { return dom.selectors?.[selector] ?? null },
            querySelectorAll(selector) { return dom.selectorLists?.[selector] ?? emptyNodeList }
        },
        process: {versions: {electron: '42.0.0'}},
        require(name) {
            if (name !== 'electron') throw new Error(`unexpected preload dependency: ${name}`);

            return {
                contextBridge: {
                    exposeInMainWorld(name, value) {
                        exposed.name  = name;
                        exposed.value = value
                    }
                },
                ipcRenderer: {
                    invoke(...args) {
                        invokes.push(args);
                        return invokeImpl ? invokeImpl(...args) : Promise.resolve({ok: true, result: []})
                    },
                    on(channel, fn) {
                        const set = ipcListeners.get(channel) ?? new Set();
                        set.add(fn);
                        ipcListeners.set(channel, set)
                    },
                    removeListener(channel, fn) {
                        ipcListeners.get(channel)?.delete(fn)
                    },
                    send(...args) {
                        sends.push(args)
                    }
                }
            }
        },
        setInterval(fn) {
            const interval = {cleared: false, fn};
            intervals.push(interval);
            return interval
        },
        window: {
            addEventListener() {},
            getComputedStyle: dom.getComputedStyle ?? (() => ({display: 'block', visibility: 'visible'}))
        }
    });

    const emitIpc = (channel, payload) => {
        [...(ipcListeners.get(channel) ?? [])].forEach(fn => fn({}, payload))
    };

    return {emitIpc, exposed, intervals, invokes, ipcListeners, sends}
}

/**
 * @summary Resolves the product first-paint reporter by its semantic callback name and fails loud
 * when the production preload exposes a missing or ambiguous timer seam.
 * @param {Object[]} intervals
 * @returns {Object}
 */
function getFirstPaintReporter(intervals) {
    const reporters = intervals.filter(({fn}) => fn.name === 'reportFirstPaint');

    expect(reporters, 'exactly one named first-paint reporter').toHaveLength(1);

    return reporters[0]
}

/**
 * @summary Builds a cockpit adapter-head element mock: an `is-<state>` class plus its label child.
 *
 * The preload no longer queries `.fm-fleet-head.is-cold …` — a selector pinned to one state could
 * only ever observe that state, so a promoted (live) cockpit reported `null` and the witness could not
 * distinguish "working" from "broken". These mocks therefore carry the state on the element, exactly
 * as `FleetGrid` renders `is-${adapterState}`.
 * @param {String} state
 * @param {String|null} labelText
 * @param {String} labelSelector
 * @returns {Object}
 */
function adapterHead(state, labelText, labelSelector) {
    // `state` may be an ARRAY, to express a head advertising several `is-*` classes at once. The old
    // single-string form hard-coded `name === \`is-${state}\``, so the mock could express exactly ONE
    // class — which made the ambiguity path structurally untestable and left "no control" looking like
    // "nothing to control".
    const states = Array.isArray(state) ? state : [state];

    return {
        classList    : {contains: name => states.some(entry => name === `is-${entry}`)},
        querySelector: selector => selector === labelSelector && labelText !== null ? {textContent: labelText} : null
    }
}

/**
 * @summary DOM mock for a cockpit rendering the given roster/stream adapter states.
 * @param {Object} options
 * @returns {Object}
 */
function cockpitDom({rosterState='cold', rosterLabel='not answered yet', streamState='cold', streamLabel='not answered yet', cards=[{getClientRects: () => [{}]}], emptyCta=false, tourControls=[], cockpit={getClientRects: () => [{}]}} = {}) {
    return {
        selectors: {
            '.fm-fleet-cockpit'                    : cockpit,
            '.fm-fleet-cockpit .fm-fleet-empty-cta': emptyCta ? {getClientRects: () => [{}]} : null,
            '.fm-fleet-cockpit .fm-fleet-head' : rosterState === null ? null : adapterHead(rosterState, rosterLabel, '.fm-fleet-stale'),
            '.fm-fleet-cockpit .fm-stream-head': streamState === null ? null : adapterHead(streamState, streamLabel, '.fm-stream-state')
        },
        selectorLists: {
            '.fm-fleet-cockpit .fm-agent-card'                                     : cards,
            '.fm-fleet-cockpit .fm-fusion-tour, .fm-fleet-cockpit .fm-tour-caption': tourControls
        }
    }
}

test.describe('Electron harness preload capability', () => {
    test('exposes exactly the named promise capabilities and no raw transport or secret facts', async () => {
        const
            {exposed, invokes} = await loadPreload(),
            request            = {method: 'listAgents', params: {}},
            expectedShellKeys  = ['attachPlane', 'brainHealth', 'externalPeers', 'fleetRequest', 'installedBuild', 'planeStatus', 'probePlane', 'retryPlane', 'seatRenameApply', 'seatRenamePlan', 'seatRootConsent', 'seatRootPlan', 'seatRootStatus', 'setupAnswer', 'setupCredential', 'setupEffect', 'setupEvaluate', 'setupOpenDocker', 'setupPresets', 'setupProbe', 'shellVersion', 'subscribeFleetEvents', 'verifyPlane'],
            mainSource         = await readFile(mainPath, 'utf8'),
            smokeKeys          = mainSource.match(/expectedShellKeys\s*=\s*\[([^\]]+)\]/);

        expect(exposed.name).toBe('neoShell');
        expect(Object.keys(exposed.value).sort()).toEqual(expectedShellKeys);
        expect(smokeKeys, 'packaged smoke declares its independent shell capability list').not.toBeNull();
        expect(smokeKeys[1].split(',').map(key => key.trim().replace(/^'|'$/g, ''))).toEqual(expectedShellKeys);
        expect(exposed.value.shellVersion).toBe('42.0.0');
        expect(exposed.value).not.toHaveProperty('bearerToken');
        expect(exposed.value).not.toHaveProperty('defineFleetAgent');
        expect(exposed.value).not.toHaveProperty('endpoint');
        expect(exposed.value).not.toHaveProperty('ipcRenderer');
        expect(exposed.value).not.toHaveProperty('node');

        await expect(exposed.value.fleetRequest(request)).resolves.toEqual({ok: true, result: []});

        // The health pull crosses its own named channel and carries no payload — the renderer can
        // ask, never influence.
        await expect(exposed.value.brainHealth()).resolves.toEqual({ok: true, result: []});

        // The plane broker: status, retry and verify carry no payload, and attach forwards only the plane
        // base — main prompts for the credential or probes the stored one, so no argument could carry it.
        await exposed.value.planeStatus();
        await exposed.value.probePlane();
        await exposed.value.attachPlane({planeBase: 'http://127.0.0.1:3102'});
        await exposed.value.retryPlane({bearer: 'must-not-cross'});
        await exposed.value.installedBuild({path: 'must-not-cross'});
        await exposed.value.externalPeers({alias: 'must-not-cross'});
        await exposed.value.verifyPlane();
        await exposed.value.seatRenamePlan({id: 'old-id', to: 'new-id'});
        await exposed.value.seatRenameApply({id: 'old-id', to: 'new-id', fingerprint: 'reviewed-rename'});
        await exposed.value.seatRootStatus();
        await exposed.value.seatRootPlan();
        await exposed.value.seatRootConsent({fingerprint: 'reviewed-plan'});

        // The setup seven: each crosses its own named channel with the named fields only; the
        // credential call carries the step id, never a value — main's window is the input surface.
        await exposed.value.setupEvaluate({target: null});
        await exposed.value.setupProbe();
        await exposed.value.setupPresets();
        await exposed.value.setupAnswer({stepId: 'preset', answer: 'hosted'});
        await exposed.value.setupEffect({effectId: 'write-env'});
        await exposed.value.setupCredential({stepId: 'plane-credential'});
        await exposed.value.setupOpenDocker({action: 'install', url: 'https://evil.example/'});

        expect(invokes).toEqual([
            ['fleet-request', request],
            ['brain-health'],
            ['shell-plane-status'],
            ['shell-plane-probe'],
            ['shell-plane-attach', {planeBase: 'http://127.0.0.1:3102'}],
            ['shell-plane-retry'],
            ['shell-installed-build'],
            ['shell-external-peers'],
            ['shell-plane-verify'],
            ['shell-seat-rename-plan', {id: 'old-id', to: 'new-id'}],
            ['shell-seat-rename-apply', {id: 'old-id', to: 'new-id', fingerprint: 'reviewed-rename'}],
            ['shell-seat-root-status'],
            ['shell-seat-root-plan'],
            ['shell-seat-root-consent', {fingerprint: 'reviewed-plan'}],
            ['shell-setup-evaluate', {target: null}],
            ['shell-setup-probe'],
            ['shell-setup-presets'],
            ['shell-setup-answer', {stepId: 'preset', answer: 'hosted'}],
            ['shell-setup-effect', {effectId: 'write-env'}],
            ['shell-setup-credential', {stepId: 'plane-credential'}],
            ['shell-setup-open-docker', {action: 'install'}]
        ])
    })

    test('subscribeFleetEvents registers once, relays initial state and push frames, and unsubscribes on final release', async () => {
        const
            received                                = [],
            second                                  = [],
            initialState                            = {kind: 'state', alive: true, connected: true, armedForViewer: true},
            {emitIpc, exposed, invokes, ipcListeners} = await loadPreload({
                invokeImpl: async channel => channel === 'shell-fleet-events-subscribe'
                    ? {ok: true, state: initialState}
                    : {ok: true}
            });

        expect(() => exposed.value.subscribeFleetEvents(null)).toThrow(/requires a listener function/);

        const unsub1 = exposed.value.subscribeFleetEvents(frame => received.push(frame));

        await Promise.resolve();
        await Promise.resolve();

        expect(invokes).toEqual([['shell-fleet-events-subscribe']]);
        expect(received).toEqual([initialState]);
        expect(ipcListeners.get('shell-fleet-event')?.size).toBe(1);

        const unsub2 = exposed.value.subscribeFleetEvents(frame => second.push(frame));

        await Promise.resolve();
        expect(invokes, 'second listener shares the single IPC subscription').toHaveLength(1);
        expect(second).toEqual([initialState]);

        emitIpc('shell-fleet-event', {kind: 'topic', topic: 'open-work', revision: 3});
        expect(received.at(-1)).toEqual({kind: 'topic', topic: 'open-work', revision: 3});
        expect(second.at(-1)).toEqual({kind: 'topic', topic: 'open-work', revision: 3});

        unsub1();
        expect(invokes, 'IPC stays active until final listener detaches').toHaveLength(1);

        unsub2();
        unsub2(); // idempotent
        expect(invokes).toEqual([
            ['shell-fleet-events-subscribe'],
            ['shell-fleet-events-unsubscribe']
        ]);
        expect(ipcListeners.get('shell-fleet-event')?.size).toBe(0)
    })

    test('subscribeFleetEvents carries scoped per-seat streams over the same bridge without leaking to global listeners', async () => {
        const
            globalFrames                              = [],
            seatFrames                                = [],
            {emitIpc, exposed, invokes, ipcListeners} = await loadPreload({
                invokeImpl: async (channel, payload) => channel === 'shell-fleet-events-subscribe'
                    ? (payload?.seatId ? {ok: true, seatId: payload.seatId, subscriptionId: payload.subscriptionId} : {ok: true, state: {kind: 'state', alive: true, connected: true}})
                    : {ok: true}
            });

        const unsubGlobal = exposed.value.subscribeFleetEvents(frame => globalFrames.push(frame));
        const unsubSeat   = exposed.value.subscribeFleetEvents(frame => seatFrames.push(frame), {after: 5, seatId: 'seat-alpha', sessionId: 'sess-9'});

        await Promise.resolve();
        await Promise.resolve();

        expect(ipcListeners.get('shell-fleet-event')?.size).toBe(1);
        expect(invokes[1]).toEqual(['shell-fleet-events-subscribe', {
            after         : 5,
            seatId        : 'seat-alpha',
            sessionId     : 'sess-9',
            subscriptionId: expect.stringMatching(/^seat-stream-\d+$/)
        }]);

        const subId = invokes[1][1].subscriptionId;

        emitIpc('shell-fleet-event', {
            data          : {entries: [{seq: 6, text: 'hi'}], fromSeq: 6, toSeq: 6},
            event         : 'entries',
            id            : '6',
            kind          : 'seat-stream',
            seatId        : 'seat-alpha',
            subscriptionId: subId
        });

        expect(seatFrames).toHaveLength(1);
        expect(seatFrames[0].data.fromSeq).toBe(6);
        expect(globalFrames.some(frame => frame.kind === 'seat-stream'), 'global listeners never receive seat-stream frames').toBe(false);

        unsubSeat();
        expect(invokes.at(-1)).toEqual(['shell-fleet-events-unsubscribe', {subscriptionId: subId}]);
        expect(ipcListeners.get('shell-fleet-event')?.size, 'global listener keeps IPC hook open').toBe(1);

        unsubGlobal();
        expect(ipcListeners.get('shell-fleet-event')?.size).toBe(0)
    })

    test('two independent preload instances share one hub without subscriptionId collision and release all readers on close or disposal', async () => {
        const
            encoder     = new TextEncoder(),
            controllers = [],
            signals     = [];

        const makeSender = emitIpc => {
            const listeners = new Map();

            return {
                isDestroyed: () => false,
                on(name, fn) {
                    const set = listeners.get(name) ?? new Set();
                    set.add(fn);
                    listeners.set(name, set)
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
                    emitIpc(channel, payload)
                }
            }
        };

        const hub = createFleetEventHub({
            fetchImpl: async (_url, init) => {
                signals.push(init.signal);

                return {
                    ok    : true,
                    status: 200,
                    body  : new ReadableStream({
                        start(controller) {
                            controllers.push(controller)
                        }
                    })
                }
            },
            getEndpoint    : async () => ({bearerToken: 'multi-win-token', fleetPort: 8899}),
            isTrustedSender: () => true,
            logger         : {warn() {}}
        });

        let senderA, senderB;

        const preloadA = await loadPreload({
            invokeImpl: async (channel, payload) => channel === FLEET_EVENT_CHANNELS.subscribe
                ? hub.subscribe({sender: senderA}, payload)
                : hub.unsubscribe({sender: senderA}, payload)
        });
        senderA = makeSender(preloadA.emitIpc);

        const preloadB = await loadPreload({
            invokeImpl: async (channel, payload) => channel === FLEET_EVENT_CHANNELS.subscribe
                ? hub.subscribe({sender: senderB}, payload)
                : hub.unsubscribe({sender: senderB}, payload)
        });
        senderB = makeSender(preloadB.emitIpc);

        const
            framesA = [],
            framesB = [];

        const unsubA = preloadA.exposed.value.subscribeFleetEvents(frame => framesA.push(frame), {seatId: 'seat-shared'});
        const unsubB = preloadB.exposed.value.subscribeFleetEvents(frame => framesB.push(frame), {seatId: 'seat-shared'});

        // Both preloads naturally mint local `seat-stream-1`, yet the hub scopes ownership per sender.
        expect(preloadA.invokes[0][1].subscriptionId).toBe('seat-stream-1');
        expect(preloadB.invokes[0][1].subscriptionId).toBe('seat-stream-1');
        await expect.poll(() => controllers.length).toBe(2);
        expect(hub.seatStreamCount).toBe(2);

        controllers[0].enqueue(encoder.encode('id: 1\nevent: entries\ndata: {"entries":[{"seq":1,"text":"win-a"}]}\n\n'));
        controllers[1].enqueue(encoder.encode('id: 1\nevent: entries\ndata: {"entries":[{"seq":1,"text":"win-b"}]}\n\n'));

        await expect.poll(() => framesA.length).toBe(1);
        await expect.poll(() => framesB.length).toBe(1);
        expect(framesA[0].id).toBe('1');
        expect(framesB[0].id).toBe('1');

        // Closing window B's subscription leaves window A's stream intact and receiving update 2.
        unsubB();
        expect(hub.seatStreamCount).toBe(1);
        expect(signals[1].aborted).toBe(true);
        expect(signals[0].aborted).toBe(false);

        controllers[0].enqueue(encoder.encode('id: 2\nevent: entries\ndata: {"entries":[{"seq":2,"text":"win-a-2"}]}\n\n'));
        await expect.poll(() => framesA.length).toBe(2);
        expect(framesA[1].id).toBe('2');
        expect(framesB).toHaveLength(1);

        // Opening a second stream in window B and disposing the hub aborts every remaining upstream reader.
        preloadB.exposed.value.subscribeFleetEvents(frame => framesB.push(frame), {seatId: 'seat-shared'});
        await expect.poll(() => controllers.length).toBe(3);
        expect(hub.seatStreamCount).toBe(2);

        hub.dispose();
        expect(hub.seatStreamCount).toBe(0);
        expect(signals.every(signal => signal.aborted)).toBe(true);

        unsubA()
    })

    test('keeps credential capture out of the cockpit: one fleet channel, and the credential window is the only input surface', async () => {
        const
            mainSource    = await readFile(mainPath, 'utf8'),
            preloadSource = await readFile(preloadPath, 'utf8');

        expect(preloadSource).not.toContain('window.prompt');
        expect(preloadSource).not.toContain('fleet-define-agent');
        expect(preloadSource).not.toContain('credential-prompt');
        expect(preloadSource).not.toContain('consent-prompt');
        expect(mainSource).not.toContain('<input');
        expect(mainSource).not.toContain("ipcMain.handle('fleet-define-agent'");
        expect(mainSource.match(/ipcMain\.handle\('fleet-request'/g)).toHaveLength(1);
        expect(mainSource.match(/createCredentialPrompt\(/g)).toHaveLength(1);
        expect(mainSource.match(/createConsentPrompt\(/g)).toHaveLength(1);
        expect(mainSource).toContain("'credentialPrompt.preload.cjs'");
        expect(mainSource).toContain("'consentPrompt.preload.cjs'")
    })

    test('reports the exact bounded cold-first-paint semantics over the private diagnostic channel', async () => {
        const
            clock              = {now: 1234},
            cockpit            = {getClientRects: () => [{}]},
            cards              = [{getClientRects: () => [{}]}, {getClientRects: () => [{}]}],
            {intervals, sends} = await loadPreload({
                clock,
                dom                      : cockpitDom({cards, cockpit, rosterLabel: ' not answered yet ', streamLabel: ' not answered yet '}),
                precedeWithUnrelatedTimer: true
            }),
            firstPaintReporter = getFirstPaintReporter(intervals);

        expect(intervals.findIndex(interval => interval === firstPaintReporter)).toBeGreaterThan(0);

        firstPaintReporter.fn();

        expect(sends).toContainEqual(['shell-first-paint-report', {
            activityLabel       : 'not answered yet',
            cardCount           : 2,
            cockpitVisible      : true,
            emptyCta            : false,
            rendererFirstPaintMs: 0,
            rosterLabel         : 'not answered yet',
            rosterState         : 'cold',
            streamState         : 'cold',
            timedOut            : false,
            tourControlCount    : 0
        }]);
        expect(firstPaintReporter.cleared).toBe(true)
    })

    for (const rosterLabel of ['', 'not answered yet']) {
        test(`waits for the cold empty-answer transition (${rosterLabel ? 'pending label' : 'cleared label'})`, async () => {
            const
                clock              = {now: 0},
                dom                = cockpitDom({cards: [], emptyCta: true, rosterState: 'cold', rosterLabel}),
                {intervals, sends} = await loadPreload({clock, dom}),
                reporter           = getFirstPaintReporter(intervals);

            reporter.fn();
            clock.now = 10000;
            reporter.fn();
            expect(sends.filter(([channel]) => channel === 'shell-first-paint-report')).toEqual([]);
            expect(reporter.cleared).toBe(false);

            dom.selectors['.fm-fleet-cockpit .fm-fleet-head'] = adapterHead('live', '', '.fm-fleet-stale');
            reporter.fn();

            expect(sends.filter(([channel]) => channel === 'shell-first-paint-report')).toHaveLength(1);
            expect(sends.find(([channel]) => channel === 'shell-first-paint-report')[1]).toMatchObject({
                emptyCta: true, rosterState: 'live', rosterLabel: '', timedOut: false
            });
            expect(reporter.cleared).toBe(true)
        })
    }

    test('a cold empty-answer transition that never settles produces a failed timeout receipt', async () => {
        const
            clock              = {now: 0},
            dom                = cockpitDom({cards: [], emptyCta: true, rosterState: 'cold', rosterLabel: ''}),
            {intervals, sends} = await loadPreload({clock, dom}),
            reporter           = getFirstPaintReporter(intervals);

        clock.now = 60001;
        reporter.fn();

        expect(sends.find(([channel]) => channel === 'shell-first-paint-report')[1]).toMatchObject({
            rosterState: 'cold', rosterLabel: '', rendererFirstPaintMs: null, timedOut: true
        });
        expect(reporter.cleared).toBe(true)
    })

    test('times out honestly when demo controls or missing cards prevent the product receipt', async () => {
        const
            clock              = {now: 0},
            cockpit            = {getClientRects: () => [{}]},
            card               = {getClientRects: () => [{}]},
            {intervals, sends} = await loadPreload({
                clock,
                dom: cockpitDom({cards: [card], cockpit, tourControls: [{}]})
            }),
            firstPaintReporter = getFirstPaintReporter(intervals);

        firstPaintReporter.fn();
        expect(sends.filter(([channel]) => channel === 'shell-first-paint-report')).toEqual([]);

        clock.now = 60001;
        firstPaintReporter.fn();

        expect(sends).toContainEqual(['shell-first-paint-report', {
            activityLabel       : 'not answered yet',
            cardCount           : 1,
            cockpitVisible      : true,
            emptyCta            : false,
            rendererFirstPaintMs: null,
            rosterLabel         : 'not answered yet',
            rosterState         : 'cold',
            streamState         : 'cold',
            timedOut            : true,
            tourControlCount    : 1
        }]);
        expect(firstPaintReporter.cleared).toBe(true)
    })

    // The defect these cover: the witness previously read `.fm-fleet-head.is-cold .fm-fleet-stale`,
    // so it could observe exactly ONE adapter state — the one we do not want to ship. A cockpit
    // promoted to `live` made that selector match nothing and the field reported `null`,
    // indistinguishable from a broken selector or an absent cockpit. An instrument that can only
    // report failure cannot witness a release gate, so `live` needs a POSITIVE control.
    test.describe('adapter-state observation (the witness must be able to report SUCCESS)', () => {
        /**
         * Reads the first-paint report. `viaTimeout` covers the states that are deliberately NOT
         * "ready" — an absent or unrecognised head must not satisfy the product receipt, so it is
         * observable only through the timeout receipt. That is the honest path, not a workaround.
         */
        const readFirstPaint = async (dom, {viaTimeout = false} = {}) => {
            const clock              = {now: 0},
                  {intervals, sends} = await loadPreload({clock, dom}),
                  reporter           = getFirstPaintReporter(intervals);

            reporter.fn();

            if (viaTimeout) {
                clock.now = 60001;
                reporter.fn();
            }

            return sends.find(([channel]) => channel === 'shell-first-paint-report')?.[1] ?? null;
        };

        test('⭐ AMBIGUOUS head — the CommonJS observer reports `unknown` and stays NOT READY', async () => {
            // The CJS resolution is a FORCED duplicate of `adapterWitness.resolveAdapterState` (Electron
            // cannot load an ESM preload in a sandboxed renderer), so asserting the two state LISTS match
            // is not enough — the resolution BEHAVIOUR must be pinned here too, or the copy could revert
            // to first-match and nothing would catch it.
            const report = await readFirstPaint(cockpitDom({
                rosterState: ['live', 'cold'],   // contradictory DOM
                rosterLabel: ''
            }), {viaTimeout: true});

            // Not `live` — which is what first-match returned, preferring whichever state was listed first.
            expect(report.rosterState).toBe('unknown');
            // And ambiguity must not satisfy the product receipt: it arrives via the timeout path.
            expect(report.timedOut).toBe(true);
        })

        test('a head advertising THREE known classes is also `unknown`', async () => {
            const report = await readFirstPaint(cockpitDom({
                rosterState: ['live', 'cold', 'stale'], rosterLabel: ''
            }), {viaTimeout: true});

            expect(report.rosterState).toBe('unknown');
        })

        test('partial activity is reported as partial, not an unknown or live state', async () => {
            const report = await readFirstPaint(cockpitDom({
                rosterState: 'live', rosterLabel: '',
                streamState: 'partial', streamLabel: 'partial — some sources unavailable'
            }), {viaTimeout: true});
            expect(report.streamState).toBe('partial');
            expect(report.activityLabel).toBe('partial — some sources unavailable');
        });

        test('the STREAM head obeys the same rule — both heads, not just the roster', async () => {
            const report = await readFirstPaint(cockpitDom({
                streamState: ['live', 'degraded'], streamLabel: '● streaming'
            }), {viaTimeout: true});

            expect(report.streamState).toBe('unknown');
        })

        test('POSITIVE CONTROL — a LIVE cockpit is observed as live, not as null', async () => {
            const report = await readFirstPaint(cockpitDom({
                rosterState: 'live', rosterLabel: '',
                streamState: 'live', streamLabel: '● streaming'
            }));

            // The assertion the previous instrument could not make.
            expect(report.rosterState).toBe('live');
            expect(report.streamState).toBe('live');
            expect(report.rosterLabel).toBe('');
            expect(report.activityLabel).toBe('● streaming');
        })

        test('stale and degraded are each observed as themselves', async () => {
            const stale = await readFirstPaint(cockpitDom({
                rosterState: 'stale', rosterLabel: 'stale — reconnecting',
                streamState: 'stale', streamLabel: 'stale — reconnecting'
            }));

            expect(stale.rosterState).toBe('stale');
            expect(stale.streamState).toBe('stale');

            const degraded = await readFirstPaint(cockpitDom({
                rosterState: 'degraded', rosterLabel: '',
                streamState: 'degraded', streamLabel: '● streaming'
            }));

            expect(degraded.rosterState).toBe('degraded');
            expect(degraded.streamState).toBe('degraded');
        })

        test('⭐ a COLD cockpit with no cards reports only once the settle window elapsed — a paint, not a timeout', async () => {
            const clock              = {now: 0},
                  {intervals, sends} = await loadPreload({clock, dom: cockpitDom({cards: []})}),
                  reporter           = getFirstPaintReporter(intervals);

            // cold and empty inside the window: a plane may still answer — not ready yet
            reporter.fn();
            expect(sends.filter(([channel]) => channel === 'shell-first-paint-report')).toEqual([]);

            // past the window the honest cold paint is reported as a paint, never as a timeout
            clock.now = 10000;
            reporter.fn();

            const report = sends.find(([channel]) => channel === 'shell-first-paint-report')?.[1];

            expect(report.rosterState).toBe('cold');
            expect(report.cardCount).toBe(0);
            expect(report.emptyCta).toBe(false);
            expect(report.timedOut).toBe(false);
            expect(report.rendererFirstPaintMs).toBe(10000);
        })

        test('⭐ a LIVE EMPTY cockpit reports through the CTA at once — the plane answered', async () => {
            const report = await readFirstPaint(cockpitDom({
                cards: [], emptyCta: true,
                rosterState: 'live', rosterLabel: '',
                streamState: 'live', streamLabel: '● streaming'
            }));

            expect(report.rosterState).toBe('live');
            expect(report.cardCount).toBe(0);
            expect(report.emptyCta).toBe(true);
            expect(report.timedOut).toBe(false);
        })

        test('NEGATIVE CONTROL — an ABSENT head is distinct from every rendered state', async () => {
            const report = await readFirstPaint(cockpitDom({rosterState: null, streamState: null}), {viaTimeout: true});

            // Absence must not masquerade as a state, and must not be confused with `live`'s empty label.
            expect(report.rosterState).toBeNull();
            expect(report.streamState).toBeNull();
            // And it must NOT count as a product receipt: absence is reported, never accepted.
            expect(report.timedOut).toBe(true);
            expect(report.rosterLabel).toBeNull();
            expect(report.activityLabel).toBeNull();
        })

        test('an UNMAPPED state reports `unknown` rather than falling back to a known one', async () => {
            // A state added upstream must surface as unverified. Defaulting to `cold` would let a new
            // render state pass a check that never examined it.
            const report = await readFirstPaint(cockpitDom({rosterState: 'reconciling', rosterLabel: 'anything'}), {viaTimeout: true});

            expect(report.rosterState).toBe('unknown');
            // Unverified, therefore not ready — it surfaces through the timeout receipt.
            expect(report.timedOut).toBe(true);
        })
    })
});
