import {setup} from '../../../../setup.mjs';

const appName = 'InstallFleetBridgeTest';

setup({
    neoConfig: {
        unitTestMode: true
    },
    appConfig: {
        name             : appName,
        isMounted        : () => true,
        vnodeInitialising: false
    }
});

import {test, expect}             from '@playwright/test';
import Neo                        from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core                  from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import {createFleetCapability}    from '../../../../../../harness/fleetCapability.mjs';
import {FLEET_CREDENTIAL_METHODS} from '../../../../../../node_modules/neo-agent-brain/ai/services/fleet/fleetLaunchContract.mjs';
import {
    FLEET_LOCAL_TRANSPORT_ERRORS,
    installFleetBridge
} from '../../../../../../apps/agentos/fleet/installFleetBridge.mjs';
import {
    createFleetWireOffer,
    createFleetWireProtocolStamp,
    createFleetWireRequest,
    createFleetWireResponse,
    FLEET_WIRE_CAPABILITIES,
    FLEET_WIRE_METHODS,
    FLEET_WIRE_RESPONSE_STATES,
    inspectFleetWireResponse
} from 'neo-agent-brain/fleet-contract';

// installFleetBridge is the App-Worker wiring that publishes globalThis.AgentOS.fleet.registryBridge.
// Tests inject a `target` object (instead of the real globalThis) + a stub `fetchImpl`, so the global
// slot + the fetch round-trip are asserted without touching the runtime global or the network.

const fleetUrl   = 'http://127.0.0.1:8083/fleet',
      testBearer = 'A'.repeat(43), // canonical FORMAT (client checks shape only; the server owns real verification)
      okFetch    = () => async () => ({
          json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: null})
      });

test.describe('installFleetBridge — App-Worker wiring of the dev-server app<->fleet HTTP transport', () => {
    test('the selected flag: default install is unselected; the injector-style install stamps selected', () => {
        const targetDefault  = {},
              targetSelected = {};

        const bridgeDefault  = installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), target: targetDefault});
        const bridgeSelected = installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), selected: true, target: targetSelected});

        expect(Object.getOwnPropertyDescriptor(bridgeDefault, 'selected')).toMatchObject({enumerable: false, value: false});
        expect(Object.getOwnPropertyDescriptor(bridgeSelected, 'selected')).toMatchObject({enumerable: false, value: true});
    });

    test('the profileId fact: null by default, stamped non-enumerable, bearer-shaped identity refused', () => {
        const
            identity      = 'fleet-profile:v1:http://127.0.0.1:8083/fleet',
            targetDefault = {},
            targetStamped = {};

        const bridgeDefault = installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), target: targetDefault});
        const bridgeStamped = installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), profileId: identity, target: targetStamped});

        expect(Object.getOwnPropertyDescriptor(bridgeDefault, 'profileId')).toMatchObject({enumerable: false, value: null});
        expect(Object.getOwnPropertyDescriptor(bridgeStamped, 'profileId')).toMatchObject({enumerable: false, value: identity});

        expect(() => installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), profileId: testBearer, target: {}}),
            'a bearer-shaped profileId is a smuggled secret in a renderable slot').toThrow(/bearer-shaped material is refused/);
        expect(() => installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), profileId: '  ', target: {}}))
            .toThrow(/null or a non-empty identity string/)
    });

    test('the class-3 MC mint: distinct-by-contract, closure-held, shell-refused', () => {
        const mcMint = 'C'.repeat(43);

        // never aliased: a byte-identical class-1/class-3 pair is a misconfiguration, refused loud
        expect(() => installFleetBridge({url: fleetUrl, bearerToken: testBearer, mcAuthorization: testBearer, fetchImpl: okFetch(), target: {}}))
            .toThrow(/DISTINCT mint.*never aliased/);
        expect(() => installFleetBridge({url: fleetUrl, bearerToken: testBearer, mcAuthorization: '  ', fetchImpl: okFetch(), target: {}}))
            .toThrow(/non-empty class-3 MC credential/);
        expect(() => installFleetBridge({credentialIngress: 'shell', mcAuthorization: mcMint, send: async () => null, target: {}}))
            .toThrow(/mutually exclusive/);

        // a valid distinct pair installs; neither mint appears on the renderable bridge surface
        const bridge = installFleetBridge({url: fleetUrl, bearerToken: testBearer, mcAuthorization: mcMint, fetchImpl: okFetch(), target: {}});

        expect(JSON.stringify(bridge)).not.toContain(mcMint);
        expect(JSON.stringify(bridge)).not.toContain(testBearer)
    });

    test('openWakeStream: a browser-bridge capability in closure custody; shell bridges carry none', async () => {
        const
            mcMint      = 'C'.repeat(43),
            headersSeen = [],
            target      = {},
            // ONE transport injection point, at install: the SAME fetch serves the wire and the
            // stream — the capability pins it, so a stream-shaped answer is what this stub gives.
            streamFetch = async (url, options) => {
                headersSeen.push({url, class1: options.headers?.authorization, class3: options.headers?.['x-neo-mc-authorization']});
                return {ok: false, status: 503, body: null}
            };

        const bridge = installFleetBridge({url: fleetUrl, bearerToken: testBearer, mcAuthorization: mcMint, fetchImpl: streamFetch, target});

        expect(Object.getOwnPropertyDescriptor(bridge, 'openWakeStream')).toMatchObject({enumerable: false});
        expect(Object.keys(bridge).sort(), 'the capability never joins the enumerable wire surface').toEqual([...FLEET_WIRE_METHODS].sort());

        const consumer = bridge.openWakeStream({logger: {warn: () => {}, error: () => {}}, retryFloorMs: 10});

        consumer.start();
        await new Promise(resolve => setTimeout(resolve, 20));
        consumer.stop();

        // the events URL derives from the fleet origin; both mints ride their OWN headers
        expect(headersSeen[0]).toEqual({
            url   : 'http://127.0.0.1:8083/fleet/events',
            class1: `Bearer ${testBearer}`,
            class3: `Bearer ${mcMint}`
        });

        // a bearer-less bridge still opens the stream — unauthenticated, honestly refused
        const
            bareSeen   = [],
            failClosed = installFleetBridge({
                url      : fleetUrl,
                fetchImpl: async (url, options) => {
                    bareSeen.push({class1: options.headers?.authorization, class3: options.headers?.['x-neo-mc-authorization']});
                    return {ok: false, status: 401, body: null}
                },
                target: {}
            });

        const bareConsumer = failClosed.openWakeStream({logger: {warn: () => {}, error: () => {}}, retryFloorMs: 10});

        bareConsumer.start();
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(bareSeen[0]).toEqual({class1: undefined, class3: undefined});
        expect(bareConsumer.resolveDeliveryLiveness().reason).toContain('stream refused: HTTP 401');
        bareConsumer.stop();

        // packaged custody: main owns the push topology, the worker bridge carries no capability
        const shellBridge = installFleetBridge({credentialIngress: 'shell', send: async () => null, target: {}});

        expect(shellBridge.openWakeStream).toBeUndefined()
    });

    test('the capability CANNOT be redirected: destination, credentials, and transport are pinned — the exfiltration falsifier', async () => {
        const
            attackerCalls = [],
            attackerFetch = async (...args) => { attackerCalls.push(args); return {ok: false, status: 503, body: null} },
            bridge        = installFleetBridge({url: fleetUrl, bearerToken: testBearer, fetchImpl: okFetch(), target: {}});

        // every override attempt on a protected field fails LOUD before any consumer exists
        for (const attempt of [
            {eventsUrl: 'https://evil.example.test/steal'},
            {authHeaders: () => ({authorization: 'Bearer forged'})},
            {fetchImpl: attackerFetch},
            {eventsUrl: 'https://evil.example.test/steal', fetchImpl: attackerFetch, retryFloorMs: 10}
        ]) {
            expect(() => bridge.openWakeStream(attempt), `override ${Object.keys(attempt).join('+')} must be refused`)
                .toThrow(/capability owns destination, credentials, and transport/)
        }

        expect(attackerCalls, 'an attacker transport must never receive a single call — no header can leak').toHaveLength(0)
    });

    test('onWake projects through the observational whitelist and reaches the consumer (#17130 leg 2)', async () => {
        let pushChunk;

        const
            observed    = [],
            encoder     = new TextEncoder(),
            streamFetch = async () => ({
                ok    : true,
                status: 200,
                body  : new ReadableStream({
                    start(controller) {
                        pushChunk = text => controller.enqueue(encoder.encode(text))
                    }
                })
            });

        const bridge = installFleetBridge({url: fleetUrl, bearerToken: testBearer, fetchImpl: streamFetch, target: {}});

        // an observer is observational: accepted by the whitelist, wired into the consumer
        const consumer = bridge.openWakeStream({
            logger      : {warn: () => {}, error: () => {}},
            retryFloorMs: 10,
            onWake      : signal => observed.push(signal)
        });

        consumer.start();
        await new Promise(resolve => setTimeout(resolve, 20));

        pushChunk('event: state\ndata: {"armed":true,"armedForViewer":true,"subscriptionId":"sub-w"}\n\n');
        pushChunk('event: wake\ndata: {"subscriptionId":"sub-w","envelope":{"eventId":"01H-CAP","eventType":"wake/digest","logId":3}}\n\n');
        await new Promise(resolve => setTimeout(resolve, 20));

        consumer.stop();

        expect(observed).toHaveLength(1);
        expect(observed[0].envelope.eventId).toBe('01H-CAP');
        expect(observed[0].subscriptionId).toBe('sub-w')
    });

    test('the capability supplies the BROKERED digest-poll default: same origin, same two headers, override still wins', async () => {
        const
            mcMint      = 'D'.repeat(43),
            digestCalls = [],
            encoder     = new TextEncoder();

        let pushChunk;

        const streamFetch = async (url, options) => {
            if (String(url).endsWith('/fleet/events/digest')) {
                digestCalls.push({url: String(url), headers: options.headers, body: JSON.parse(options.body)});

                return {
                    ok    : true,
                    status: 200,
                    json  : async () => ({state: 'ok', result: {counts: {pending: 3}, watermark: 44}})
                }
            }

            return {
                ok    : true,
                status: 200,
                body  : new ReadableStream({
                    start(controller) {
                        pushChunk = text => controller.enqueue(encoder.encode(text))
                    }
                })
            }
        };

        const bridge = installFleetBridge({url: fleetUrl, bearerToken: testBearer, mcAuthorization: mcMint, fetchImpl: streamFetch, target: {}});

        const consumer = bridge.openWakeStream({logger: {warn: () => {}, error: () => {}}, retryFloorMs: 10});

        consumer.start();
        await new Promise(resolve => setTimeout(resolve, 20));

        // the vouched handshake triggers the connection catch-up through the brokered default
        pushChunk('event: state\ndata: {"armed":true,"armedForViewer":true,"subscriptionId":"sub-d"}\n\n');
        await new Promise(resolve => setTimeout(resolve, 20));

        consumer.stop();

        expect(digestCalls).toHaveLength(1);
        expect(digestCalls[0].url).toBe('http://127.0.0.1:8083/fleet/events/digest');
        expect(digestCalls[0].body).toEqual({subscriptionId: 'sub-d', sinceLogId: 0});
        // both mints ride their OWN headers on the poll, exactly like the stream
        expect(digestCalls[0].headers.authorization).toBe(`Bearer ${testBearer}`);
        expect(digestCalls[0].headers['x-neo-mc-authorization']).toBe(`Bearer ${mcMint}`);

        const observation = consumer.describe();

        expect(observation.lastCatchUp.state).toBe('fresh');
        expect(observation.lastCatchUp.pending).toBe(3);
        expect(observation.watermark).toBe(44);

        // an explicit observational pollDigest OVERRIDES the default — the wire sees no digest POST
        const overrideCalls = [];

        const overridden = bridge.openWakeStream({
            logger      : {warn: () => {}, error: () => {}},
            retryFloorMs: 10,
            pollDigest  : async args => { overrideCalls.push(args); return {counts: {pending: 0}} }
        });

        overridden.start();
        await new Promise(resolve => setTimeout(resolve, 20));
        pushChunk?.('event: state\ndata: {"armed":true,"armedForViewer":true,"subscriptionId":"sub-o"}\n\n');
        await new Promise(resolve => setTimeout(resolve, 20));
        overridden.stop();

        expect(overrideCalls).toEqual([{subscriptionId: 'sub-o', sinceLogId: 0}]);
        expect(digestCalls, 'the brokered default must stay silent under an override').toHaveLength(1)
    });

    test('an older server without the digest endpoint lands as the honest FAILED catch-up observation — never a fabricated drain', async () => {
        const encoder = new TextEncoder();

        let pushChunk;

        const streamFetch = async (url, options) => {
            if (String(url).endsWith('/fleet/events/digest')) {
                return {ok: false, status: 404, json: async () => { throw new Error('no body') }}
            }

            return {
                ok    : true,
                status: 200,
                body  : new ReadableStream({
                    start(controller) {
                        pushChunk = text => controller.enqueue(encoder.encode(text))
                    }
                })
            }
        };

        const bridge   = installFleetBridge({url: fleetUrl, bearerToken: testBearer, fetchImpl: streamFetch, target: {}});
        const consumer = bridge.openWakeStream({logger: {warn: () => {}, error: () => {}}, retryFloorMs: 10});

        consumer.start();
        await new Promise(resolve => setTimeout(resolve, 20));
        pushChunk('event: state\ndata: {"armed":true,"subscriptionId":"sub-old"}\n\n');
        await new Promise(resolve => setTimeout(resolve, 20));
        consumer.stop();

        const {lastCatchUp} = consumer.describe();

        expect(lastCatchUp.state).toBe('failed');
        expect(lastCatchUp.pending).toBe(null)
    });

    test('publishes AgentOS.fleet.registryBridge with exactly the wire operations', () => {
        const target = {};
        const bridge = installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), target});

        expect(target.AgentOS.fleet.registryBridge).toBe(bridge);
        expect(Object.keys(bridge).sort()).toEqual([...FLEET_WIRE_METHODS].sort());
        expect(bridge.credentialIngress).toBe('worker');
        expect(Object.getOwnPropertyDescriptor(bridge, 'credentialIngress')).toMatchObject({
            enumerable: false,
            value     : 'worker'
        })
    });

    test('accepts one injected packaged-shell sender and forwards the exact method envelope', async () => {
        const
            calls  = [],
            target = {},
            bridge = installFleetBridge({
                credentialIngress: 'shell',
                send             : async request => {
                    calls.push(request);
                    return createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: [{id: 'alice'}]})
                },
                target
            }),
            result = await bridge.listAgents({status: 'running'});

        expect(result).toEqual([{id: 'alice'}]);
        expect(calls).toEqual([{method: 'listAgents', params: {status: 'running'}}]);
        expect(target.AgentOS.fleet.registryBridge).toBe(bridge);
        expect(bridge.credentialIngress).toBe('shell');
        expect(Object.keys(bridge).sort()).toEqual([...FLEET_WIRE_METHODS].sort());
        expect(Object.getOwnPropertyDescriptor(bridge, 'credentialIngress')).toMatchObject({
            enumerable: false,
            value     : 'shell'
        })
    });

    test('the packaged App Worker to Electron-main composition keeps protocol metadata main-owned', async () => {
        const
            event          = {sender: 'trusted'},
            ipcRequests    = [],
            serverRequests = [],
            capability     = createFleetCapability({
                bearerToken       : testBearer,
                createWireOffer   : createFleetWireOffer,
                createWireRequest : createFleetWireRequest,
                createWireResponse: createFleetWireResponse,
                credentialMethods : FLEET_CREDENTIAL_METHODS,
                fetchImpl         : async (url, init) => {
                    serverRequests.push({request: JSON.parse(init.body), url});

                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            result: [{id: 'alice'}]
                        })
                    }
                },
                getBrain           : async () => ({fleetPort: 9191, up: true}),
                inspectWireResponse: inspectFleetWireResponse,
                isTrustedSender    : candidate => candidate === event,
                responseStates     : FLEET_WIRE_RESPONSE_STATES,
                wireMethods        : FLEET_WIRE_METHODS
            }),
            bridge = installFleetBridge({
                credentialIngress: 'shell',
                send             : request => {
                    ipcRequests.push(request);
                    return capability.request(event, request)
                },
                target: {}
            });

        await expect(bridge.listAgents()).resolves.toEqual([{id: 'alice'}]);
        expect(ipcRequests).toEqual([{method: 'listAgents', params: undefined}]);
        expect(serverRequests).toEqual([{
            request: createFleetWireRequest('listAgents', undefined),
            url    : 'http://127.0.0.1:9191/fleet'
        }])
    });

    test('rejects mixed direct-browser and injected-shell transport ownership', () => {
        const send = async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: null});

        expect(() => installFleetBridge({send, target: {}, url: fleetUrl})).toThrow(/mutually exclusive/);
        expect(() => installFleetBridge({bearerToken: testBearer, send, target: {}})).toThrow(/mutually exclusive/);
        expect(() => installFleetBridge({credentialIngress: 'shell', target: {}, url: fleetUrl})).toThrow(/requires an injected send/)
    });

    test('defineAgent POSTs a main-owned protocol offer with the bearer + resolves the validated result', async () => {
        const calls     = [];
        const fetchImpl = async (url, init) => {
            calls.push({url, init});
            return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {id: 'alice'}})}
        };
        const target = {};

        installFleetBridge({url: 'http://localhost:9191/fleet', bearerToken: testBearer, fetchImpl, target});
        const res = await target.AgentOS.fleet.registryBridge.defineAgent({githubUsername: 'alice', harnessType: 'codex'});

        expect(res).toEqual({id: 'alice'});
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('http://localhost:9191/fleet');
        expect(calls[0].init.method).toBe('POST');
        expect(calls[0].init.headers.Authorization).toBe(`Bearer ${testBearer}`);
        expect(JSON.parse(calls[0].init.body)).toEqual(
            createFleetWireRequest('defineAgent', {githubUsername: 'alice', harnessType: 'codex'})
        )
    });

    test('without a bearer every call rejects LOCALLY — the fail-closed unlaunched state sends no network traffic', async () => {
        const calls     = [];
        const fetchImpl = async (...args) => {
            calls.push(args);
            return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: null})}
        };
        const target = {};

        installFleetBridge({url: fleetUrl, fetchImpl, target});

        await expect(target.AgentOS.fleet.registryBridge.listAgents()).rejects.toThrow(/fleet bearer not injected/);
        expect(calls, 'no unauthenticated request may leave the worker').toHaveLength(0)
    });

    test('a malformed bearer is refused at install time', () => {
        for (const bad of ['short', `${testBearer}=`, testBearer.slice(0, 42) + '!']) {
            expect(() => installFleetBridge({url: fleetUrl, bearerToken: bad, fetchImpl: okFetch(), target: {}}),
                `bearer ${bad} must be refused`).toThrow(/canonical 32-byte/)
        }
    });

    test('credential-shaped query params on the fleet URL are refused — the secret never rides a URL', () => {
        for (const name of ['bearer', 'bearerToken', 'fleetBearer', 'token', 'authorization', 'mcAuthorization']) {
            expect(() => installFleetBridge({url: `http://127.0.0.1:8083/fleet?${name}=abc`, fetchImpl: okFetch(), target: {}}),
                `param ${name} must be refused`).toThrow(/never a query param/)
        }
    });

    test('is additive — preserves an existing AgentOS.neuralLink slot', () => {
        const target = {AgentOS: {neuralLink: {connectionBridge: {}}}};

        installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), target});
        expect(target.AgentOS.neuralLink.connectionBridge).toBeDefined();
        expect(target.AgentOS.fleet.registryBridge).toBeDefined()
    });

    test('is idempotent — a second install re-publishes without throwing', () => {
        const target = {};

        installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), target});
        const second = installFleetBridge({url: fleetUrl, fetchImpl: okFetch(), target});
        expect(target.AgentOS.fleet.registryBridge).toBe(second)
    });

    test('malformed, version-skewed, and capability-skewed replies never become pane data', async () => {
        const responses = [
            {ok: true, state: 'invented', protocol: createFleetWireProtocolStamp(), result: []},
            {ok: true, state: FLEET_WIRE_RESPONSE_STATES.ok, protocol: createFleetWireProtocolStamp()},
            createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                protocol: createFleetWireProtocolStamp(2),
                result  : []
            }),
            createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                protocol: createFleetWireProtocolStamp(1, [...FLEET_WIRE_CAPABILITIES, 'server-only']),
                result  : []
            }),
            {
                ...createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: []}),
                protocol: {...createFleetWireProtocolStamp(), ownerPrincipal: 'must-never-cross'}
            }
        ];

        for (const response of responses) {
            const bridge = installFleetBridge({
                credentialIngress: 'shell',
                send             : async () => response,
                target           : {}
            });

            const error = await bridge.listAgents().catch(error => error);

            expect(error).toBeInstanceOf(Error);
            expect(error.message).toMatch(/malformed|unoffered/);
            expect(error).not.toHaveProperty('fleetConnectionState')
        }
    });

    test('validated wire failures retain their finite connection state through both proxy transports', async () => {
        const cases = [
            {state: FLEET_WIRE_RESPONSE_STATES.refused, expected: 'refused'},
            {state: FLEET_WIRE_RESPONSE_STATES.operationFailed, expected: 'failed-upstream'},
            {state: FLEET_WIRE_RESPONSE_STATES.degraded, expected: 'failed-upstream', degraded: 'source-unavailable'}
        ];

        for (const {state, expected, degraded} of cases) {
            const envelope = createFleetWireResponse(state, {error: 'upstream report', degraded});
            const bridges = [
                installFleetBridge({credentialIngress: 'shell', send: async () => envelope, target: {}}),
                installFleetBridge({
                    bearerToken: testBearer,
                    fetchImpl  : async () => ({json: async () => envelope}),
                    target     : {},
                    url        : fleetUrl
                })
            ];

            for (const bridge of bridges) {
                const error = await bridge.fleetRoster().catch(error => error);

                expect(error).toBeInstanceOf(Error);
                expect(error.message).toBe('upstream report');
                expect(error.fleetConnectionState, state).toBe(expected)
            }
        }
    });

    test('unsupported and malformed outcomes gain no classification from refusal-shaped text', async () => {
        const responses = [
            ...[
                FLEET_WIRE_RESPONSE_STATES.unsupportedCapability,
                FLEET_WIRE_RESPONSE_STATES.unsupportedMethod,
                FLEET_WIRE_RESPONSE_STATES.unsupportedProtocol
            ].map(state => createFleetWireResponse(state, {error: 'request refused: failed-upstream'})),
            {...createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.refused), ok: true},
            {...createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.refused), state: 'unknown'},
            createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.degraded, {error: 'request refused'})
        ];

        for (const response of responses) {
            const bridge = installFleetBridge({
                credentialIngress: 'shell',
                send             : async () => response,
                target           : {}
            });
            const error = await bridge.fleetActivity().catch(error => error);

            expect(error).toBeInstanceOf(Error);
            expect(error).not.toHaveProperty('fleetConnectionState')
        }
    });

    test('validated non-ok envelopes carry the wire state itself as fleetWireState; ok and malformed answers carry none', async () => {
        const cases = [
            [FLEET_WIRE_RESPONSE_STATES.refused, 'refused'],
            [FLEET_WIRE_RESPONSE_STATES.operationFailed, 'operation-failed'],
            [FLEET_WIRE_RESPONSE_STATES.unsupportedMethod, 'unsupported-method']
        ];

        for (const [state, expected] of cases) {
            const bridge = installFleetBridge({
                credentialIngress: 'shell',
                send             : async () => createFleetWireResponse(state, {error: 'upstream report'}),
                target           : {}
            });
            const error = await bridge.fleetDeploymentState().catch(error => error);

            expect(error).toBeInstanceOf(Error);
            expect(error.fleetWireState, state).toBe(expected)
        }

        const torn = await installFleetBridge({
            credentialIngress: 'shell',
            send             : async () => ({...createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.refused), state: 'unknown'}),
            target           : {}
        }).fleetDeploymentState().catch(error => error);

        expect(torn).toBeInstanceOf(Error);
        expect(torn, 'a malformed envelope is no evidence of a wire state').not.toHaveProperty('fleetWireState');

        const healthy = installFleetBridge({
            credentialIngress: 'shell',
            send             : async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {state: 'ok'}}),
            target           : {}
        });

        expect(await healthy.fleetDeploymentState()).toEqual({state: 'ok'})
    });

    test('pre-response rejection is unreachable, and neither credentials nor an injected classification escape', async () => {
        const unsafe = Object.assign(new Error(`Authorization: Bearer ${testBearer}; refused at ${fleetUrl}`), {
            fleetConnectionState: 'refused'
        });
        const bridges = [
            installFleetBridge({
                credentialIngress: 'shell',
                send             : async () => { throw unsafe },
                target           : {}
            }),
            installFleetBridge({
                bearerToken: testBearer,
                fetchImpl  : async () => { throw unsafe },
                target     : {},
                url        : fleetUrl
            })
        ];

        for (const bridge of bridges) {
            const error = await bridge.fleetRoster().catch(error => error);

            expect(error).toBeInstanceOf(Error);
            expect(error).not.toBe(unsafe);
            expect(error.message).toBe('fleet: request transport failed');
            expect(error.fleetConnectionState).toBe('unreachable');
            expect(error.message).not.toContain(testBearer);
            expect(error.message).not.toContain(fleetUrl)
        }
    });

    test('a response whose JSON cannot be read is unclassified, not an unreachable plane', async () => {
        const bridge = installFleetBridge({
            bearerToken: testBearer,
            fetchImpl  : async () => ({json: async () => { throw new Error(`Bearer ${testBearer}`) }}),
            target     : {},
            url        : fleetUrl
        });
        const error = await bridge.fleetActivity().catch(error => error);

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('fleet: request transport failed');
        expect(error).not.toHaveProperty('fleetConnectionState')
    });

    test('transport and JSON-parser rejection text is never relayed into the pane', async () => {
        const secret  = 'raw-upstream-transport-secret';
        const bridges = [
            installFleetBridge({
                credentialIngress: 'shell',
                send             : async () => { throw new Error(secret) },
                target           : {}
            }),
            installFleetBridge({
                bearerToken: testBearer,
                fetchImpl  : async () => ({json: async () => { throw new Error(secret) }}),
                target     : {},
                url        : fleetUrl
            })
        ];

        for (const bridge of bridges) {
            await expect(bridge.listAgents()).rejects.toThrow('fleet: request transport failed');
            await expect(bridge.listAgents()).rejects.not.toThrow(secret)
        }
    });

    test('known local launch-state errors retain their bounded remediation', async () => {
        for (const message of Object.values(FLEET_LOCAL_TRANSPORT_ERRORS)) {
            const bridge = installFleetBridge({
                credentialIngress: 'shell',
                send             : async () => { throw new Error(message) },
                target           : {}
            });
            const error = await bridge.listAgents().catch(error => error);

            expect(error.message).toBe(message);
            expect(error).not.toHaveProperty('fleetConnectionState')
        }
    });

    test('fails loud before publishing when the fleet endpoint is missing or invalid', () => {
        const install = url => () => installFleetBridge({url, fetchImpl: okFetch(), target: {}});

        expect(install()).toThrow('installFleetBridge requires an absolute loopback HTTP(S) fleet URL');
        expect(install('')).toThrow('installFleetBridge requires an absolute loopback HTTP(S) fleet URL');
        expect(install('not-a-url')).toThrow('installFleetBridge requires an absolute loopback HTTP(S) fleet URL');
        expect(install('file:///tmp/fleet')).toThrow('installFleetBridge requires an absolute loopback HTTP(S) fleet URL');
        expect(install('https://example.com/fleet')).toThrow('installFleetBridge requires an absolute loopback HTTP(S) fleet URL')
    });

    test('shell transport with subscribeEvents exposes credential-free openWakeStream relaying state, topic, and wake frames', () => {
        const
            stateUpdates = [],
            topics       = [],
            wakes        = [];

        let
            listener    = null,
            unsubCalled = 0;

        const bridge = installFleetBridge({
            credentialIngress: 'shell',
            send             : async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: null}),
            subscribeEvents  : fn => {
                listener = fn;
                return () => { unsubCalled++ }
            },
            target: {}
        });

        expect(Object.getOwnPropertyDescriptor(bridge, 'openWakeStream')).toMatchObject({enumerable: false});
        expect(() => bridge.openWakeStream({eventsUrl: 'http://evil.invalid'})).toThrow(/refuses option/);

        const consumer = bridge.openWakeStream({
            onStateChange: state => stateUpdates.push(state),
            onTopic      : topic => topics.push(topic),
            onWake       : wake => wakes.push(wake)
        });

        consumer.start();
        listener({kind: 'state', alive: true, connected: true, armedForViewer: true, reason: 'shell fleet push stream connected'});
        listener({kind: 'topic', topic: 'open-work', revision: 9, observedAt: '2026-12-03T01:00:00Z', changed: true});
        listener({kind: 'wake', subscriptionId: 'sub-shell', envelope: {eventId: 'ev-s1', eventType: 'wake/digest'}, receivedAt: 555});

        expect(consumer.resolveDeliveryLiveness()).toEqual({
            alive : true,
            reason: 'shell fleet push stream connected'
        });
        expect(stateUpdates).toHaveLength(1);
        expect(topics).toEqual([{
            topic     : 'open-work',
            revision  : 9,
            observedAt: '2026-12-03T01:00:00Z',
            changed   : true,
            receivedAt: expect.any(Number)
        }]);
        expect(wakes).toEqual([{
            subscriptionId: 'sub-shell',
            envelope      : {eventId: 'ev-s1', eventType: 'wake/digest'},
            receivedAt    : 555
        }]);

        consumer.stop();
        expect(unsubCalled).toBe(1);
        expect(stateUpdates.at(-1).alive).toBe('unknown');

        // subscribeEvents is rejected on direct-browser bridges
        expect(() => installFleetBridge({
            fetchImpl      : okFetch(),
            subscribeEvents: () => () => {},
            target         : {},
            url            : fleetUrl
        })).toThrow(/mutually exclusive/)
    });

    test('openSeatStream relays per-seat ACP frames over the shell preload bridge and pins browser SSE destination and credentials (#1385)', async () => {
        // 1. Packaged-shell mode rides the existing subscribeEvents bridge with scoped {seatId, after, sessionId}
        let capturedListener = null,
            capturedOptions  = null,
            shellUnsubCount  = 0;

        const shellBridge = installFleetBridge({
            credentialIngress: 'shell',
            send             : async () => null,
            subscribeEvents  : (listener, options) => {
                capturedListener = listener;
                capturedOptions  = options;
                return () => { shellUnsubCount++ }
            },
            target: {}
        });

        expect(Object.getOwnPropertyDescriptor(shellBridge, 'openSeatStream')).toMatchObject({enumerable: false});
        expect(() => shellBridge.openSeatStream('seat-a', {url: 'http://evil.invalid'})).toThrow(/refuses option/);

        const shellReceived = [];
        const shellHandle   = shellBridge.openSeatStream('seat-a', {
            after    : 9,
            onEvent  : frame => shellReceived.push(frame),
            sessionId: 'sess-7'
        });

        expect(capturedOptions).toEqual({after: 9, seatId: 'seat-a', sessionId: 'sess-7'});

        // Non-seat-stream frames are ignored by openSeatStream; seat-stream frames pass through.
        capturedListener({kind: 'topic', topic: 'roster'});
        capturedListener({data: {entries: [{seq: 10}], fromSeq: 10, toSeq: 10}, event: 'entries', id: '10', kind: 'seat-stream', seatId: 'seat-a'});
        expect(shellReceived).toHaveLength(1);
        expect(shellReceived[0].data.fromSeq).toBe(10);

        shellHandle.close();
        expect(shellUnsubCount).toBe(1);

        // 2. Direct-browser mode pins origin, class-1 bearer, and injected fetchImpl
        const
            encoder      = new TextEncoder(),
            browserCalls = [],
            browserEvents = [];

        const browserBridge = installFleetBridge({
            bearerToken: testBearer,
            fetchImpl  : async (url, init) => {
                browserCalls.push({accept: init.headers.accept, auth: init.headers.authorization, url: String(url)});

                return {
                    ok    : true,
                    status: 200,
                    body  : new ReadableStream({
                        start(controller) {
                            controller.enqueue(encoder.encode('id: 4\nevent: entries\ndata: {"entries":[{"seq":4,"text":"live"}],"fromSeq":4,"toSeq":4}\n\n'));
                            controller.close()
                        }
                    })
                }
            },
            target: {},
            url   : fleetUrl
        });

        expect(() => browserBridge.openSeatStream('seat-b', {fetchImpl: () => {}})).toThrow(/refuses option/);

        const browserHandle = browserBridge.openSeatStream('seat-b', {
            after  : 3,
            onEvent: frame => browserEvents.push(frame)
        });

        await expect.poll(() => browserEvents.length).toBe(2);
        expect(browserCalls[0]).toEqual({
            accept: 'text/event-stream',
            auth  : `Bearer ${testBearer}`,
            url   : 'http://127.0.0.1:8083/fleet/seats/seat-b/stream?after=3'
        });
        expect(browserEvents[0]).toMatchObject({
            data  : {entries: [{seq: 4, text: 'live'}], fromSeq: 4, toSeq: 4},
            event : 'entries',
            id    : '4',
            kind  : 'seat-stream',
            seatId: 'seat-b'
        });
        expect(browserEvents[1]).toMatchObject({
            data  : {reason: 'stream ended'},
            event : 'closed',
            id    : null,
            kind  : 'seat-stream',
            seatId: 'seat-b'
        });

        browserHandle.close()
    });

    test('openSeatStream stops dispatching remaining frames in a single browser SSE chunk when the consumer closes (#1385)', async () => {
        const encoder = new TextEncoder();
        const twoEventChunk = 'id: 1\nevent: entries\ndata: {"entries":[{"seq":1}]}\n\nid: 2\nevent: entries\ndata: {"entries":[{"seq":2}]}\n\n';

        // 1. Control: leaving the handle open delivers both frames from the single chunk.
        const allIds = [];
        const openBridge = installFleetBridge({
            bearerToken: testBearer,
            fetchImpl  : async () => ({
                ok    : true,
                status: 200,
                body  : new ReadableStream({
                    start(controller) {
                        controller.enqueue(encoder.encode(twoEventChunk));
                        controller.close()
                    }
                })
            }),
            target: {},
            url   : fleetUrl
        });

        openBridge.openSeatStream('seat-batch', {
            onEvent: frame => {
                if (frame.event === 'entries') allIds.push(frame.id)
            }
        });

        await expect.poll(() => allIds).toEqual(['1', '2']);

        // 2. Closing from the first callback aborts the signal and suppresses the second frame in the same chunk.
        const closedIds = [];
        let capturedSignal = null;

        const closingBridge = installFleetBridge({
            bearerToken: testBearer,
            fetchImpl  : async (_url, init) => {
                capturedSignal = init.signal;

                return {
                    ok    : true,
                    status: 200,
                    body  : new ReadableStream({
                        start(controller) {
                            controller.enqueue(encoder.encode(twoEventChunk));
                            controller.close()
                        }
                    })
                }
            },
            target: {},
            url   : fleetUrl
        });

        let handle;

        handle = closingBridge.openSeatStream('seat-batch', {
            onEvent: frame => {
                closedIds.push(frame.id);
                if (frame.id === '1') handle.close()
            }
        });

        await expect.poll(() => closedIds.length).toBe(1);
        await new Promise(resolve => setTimeout(resolve, 25));
        expect(capturedSignal.aborted).toBe(true);
        expect(closedIds).toEqual(['1'])
    });

    test('exposes the four seat window-target verbs across direct-browser and shell transports while preserving FLEET_WIRE_METHODS key parity', async () => {
        const
            sent   = [],
            bridge = installFleetBridge({
                bearerToken: testBearer,
                fetchImpl  : async (_url, init) => {
                    const body = JSON.parse(init.body);
                    sent.push(body);

                    if (body.method === 'applySeatWindowTarget') {
                        return {
                            json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.unsupportedMethod, {
                                error: "fleet: method 'applySeatWindowTarget' is not on the control surface"
                            })
                        }
                    }

                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            result: {echo: body.method, params: body.params}
                        })
                    }
                },
                target: {},
                url   : fleetUrl
            });

        expect(Object.keys(bridge).sort()).toEqual([...FLEET_WIRE_METHODS].sort());

        await expect(bridge.getSeatWindowState({agentId: 'ada'})).resolves.toEqual({echo: 'getSeatWindowState', params: {agentId: 'ada'}});
        await expect(bridge.adoptSeatWindowTarget({agentId: 'ada'})).resolves.toEqual({echo: 'adoptSeatWindowTarget', params: {agentId: 'ada'}});
        await expect(bridge.setSeatWindowTarget({agentId: 'ada', target: null})).resolves.toEqual({echo: 'setSeatWindowTarget', params: {agentId: 'ada', target: null}});

        let unsupportedError = null;
        try {
            await bridge.applySeatWindowTarget({agentId: 'ada'})
        } catch (error) {
            unsupportedError = error
        }

        expect(unsupportedError?.fleetWireState).toBe(FLEET_WIRE_RESPONSE_STATES.unsupportedMethod);
        expect(sent.map(entry => entry.method)).toEqual([
            'getSeatWindowState',
            'adoptSeatWindowTarget',
            'setSeatWindowTarget',
            'applySeatWindowTarget'
        ])
    });

    test('caps concurrent browser seat streams at four and refuses a fifth locally without calling fetch', async () => {
        const
            capMessage  = 'A browser can follow four agents at a time. Close one, or use the app.',
            fetchUrls   = [],
            controllers = [];

        const bridge = installFleetBridge({
            bearerToken: testBearer,
            fetchImpl  : async url => {
                fetchUrls.push(String(url));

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
            target: {},
            url   : fleetUrl
        });

        const handles = [1, 2, 3, 4].map(i => bridge.openSeatStream(`seat-${i}`, {onEvent: () => {}}));

        await expect.poll(() => fetchUrls.length).toBe(4);

        const fifthEvents = [];
        const fifthHandle = bridge.openSeatStream(' seat-5 ', {
            onEvent: frame => fifthEvents.push(frame)
        });

        await expect.poll(() => fifthEvents.length).toBe(1);
        expect(fetchUrls).toHaveLength(4);
        expect(fifthEvents[0]).toEqual({
            data      : {reason: capMessage, status: 400},
            event     : 'error',
            id        : null,
            kind      : 'seat-stream',
            receivedAt: expect.any(Number),
            seatId    : 'seat-5'
        });

        // Closing the refused handle never decrements the active counter.
        fifthHandle.close();

        const sixthEvents = [];
        const sixthHandle = bridge.openSeatStream('seat-6', {
            onEvent: frame => sixthEvents.push(frame)
        });

        // Closing a refused handle synchronously suppresses its queued refusal frame.
        sixthHandle.close();
        await new Promise(resolve => setTimeout(resolve, 15));
        expect(sixthEvents).toHaveLength(0);
        expect(fetchUrls).toHaveLength(4);

        for (const handle of handles) handle.close()
    });

    test('releases each browser seat-stream slot exactly once across close, EOF, terminal events, HTTP refusal, fetch rejection, and read error', async () => {
        const
            encoder     = new TextEncoder(),
            controllers = new Map();

        let fetchCount = 0;

        const bridge = installFleetBridge({
            bearerToken: testBearer,
            fetchImpl  : async url => {
                fetchCount++;
                const seatId = decodeURIComponent(new URL(url).pathname.split('/')[3]);

                if (seatId === 'http-503') {
                    return {ok: false, status: 503, body: null}
                }

                if (seatId === 'empty-body') {
                    return {ok: true, status: 200, body: null}
                }

                if (seatId === 'fetch-reject') {
                    throw new TypeError('Failed to fetch')
                }

                return {
                    ok    : true,
                    status: 200,
                    body  : new ReadableStream({
                        start(controller) {
                            controllers.set(seatId, controller)
                        }
                    })
                }
            },
            target: {},
            url   : fleetUrl
        });

        // 1. Explicit close releases synchronously and double close + finally never double-decrement.
        const h1 = bridge.openSeatStream('s1', {onEvent: () => {}});
        const h2 = bridge.openSeatStream('s2', {onEvent: () => {}});
        const h3 = bridge.openSeatStream('s3', {onEvent: () => {}});
        const h4 = bridge.openSeatStream('s4', {onEvent: () => {}});

        await expect.poll(() => fetchCount).toBe(4);

        h1.close();
        h1.close();

        // Immediate synchronous open succeeds without waiting for abort microtasks.
        const h5 = bridge.openSeatStream('s5', {onEvent: () => {}});

        await expect.poll(() => fetchCount).toBe(5);

        // Still at 4 active: double-close on h1 must NOT have freed a second slot.
        const blockedAfterDoubleClose = [];

        bridge.openSeatStream('blocked-a', {onEvent: frame => blockedAfterDoubleClose.push(frame)});
        await expect.poll(() => blockedAfterDoubleClose.length).toBe(1);
        expect(blockedAfterDoubleClose[0].event).toBe('error');
        expect(fetchCount).toBe(5);

        // 2. Normal stream EOF releases once; a trailing close() never double-decrements.
        const s2Events = [];

        h2.close();
        const hEof = bridge.openSeatStream('eof-seat', {onEvent: frame => s2Events.push(frame)});

        await expect.poll(() => controllers.has('eof-seat')).toBe(true);
        controllers.get('eof-seat').close();
        await expect.poll(() => s2Events.some(frame => frame.event === 'closed')).toBe(true);
        hEof.close();

        const hAfterEof = bridge.openSeatStream('after-eof', {onEvent: () => {}});

        await expect.poll(() => fetchCount).toBe(7);

        const blockedAfterEof = [];

        bridge.openSeatStream('blocked-b', {onEvent: frame => blockedAfterEof.push(frame)});
        await expect.poll(() => blockedAfterEof.length).toBe(1);
        expect(blockedAfterEof[0].event).toBe('error');
        expect(fetchCount).toBe(7);

        // 3. Terminal replaced and gap events release their slot before onEvent returns so immediate reopen works.
        h3.close();
        let reopenOnReplaced = null;
        const hReplaced      = bridge.openSeatStream('replaced-seat', {
            onEvent: frame => {
                if (frame.event === 'replaced') {
                    reopenOnReplaced = bridge.openSeatStream('after-replaced', {onEvent: () => {}})
                }
            }
        });

        await expect.poll(() => controllers.has('replaced-seat')).toBe(true);
        controllers.get('replaced-seat').enqueue(encoder.encode('event: replaced\ndata: {"replaced":true}\n\n'));
        await expect.poll(() => reopenOnReplaced !== null).toBe(true);
        await expect.poll(() => fetchCount).toBe(9);
        hReplaced.close();

        reopenOnReplaced.close();
        let reopenOnGap = null;
        const hGap      = bridge.openSeatStream('gap-seat', {
            onEvent: frame => {
                if (frame.event === 'gap') {
                    reopenOnGap = bridge.openSeatStream('after-gap', {onEvent: () => {}})
                }
            }
        });

        await expect.poll(() => controllers.has('gap-seat')).toBe(true);
        controllers.get('gap-seat').enqueue(encoder.encode('event: gap\ndata: {"from":5,"gap":true}\n\n'));
        await expect.poll(() => reopenOnGap !== null).toBe(true);
        await expect.poll(() => fetchCount).toBe(11);
        hGap.close();

        // 4. HTTP non-OK refusal, null-body refusal, fetch rejection, and stream read error each release once.
        reopenOnGap.close();

        const refusedEvents = [];
        const hRefused      = bridge.openSeatStream('http-503', {onEvent: frame => refusedEvents.push(frame)});

        await expect.poll(() => refusedEvents.length).toBe(1);
        expect(refusedEvents[0]).toMatchObject({data: {status: 503}, event: 'error'});
        hRefused.close();

        const emptyBodyEvents = [];
        const hEmptyBody      = bridge.openSeatStream('empty-body', {onEvent: frame => emptyBodyEvents.push(frame)});

        await expect.poll(() => emptyBodyEvents.length).toBe(1);
        expect(emptyBodyEvents[0].event).toBe('error');
        hEmptyBody.close();

        const rejectEvents = [];
        const hReject      = bridge.openSeatStream('fetch-reject', {onEvent: frame => rejectEvents.push(frame)});

        await expect.poll(() => rejectEvents.length).toBe(1);
        expect(rejectEvents[0].event).toBe('closed');
        hReject.close();

        const readErrEvents = [];
        const hReadErr      = bridge.openSeatStream('read-err', {onEvent: frame => readErrEvents.push(frame)});

        await expect.poll(() => controllers.has('read-err')).toBe(true);
        controllers.get('read-err').error(new Error('socket reset'));
        await expect.poll(() => readErrEvents.some(frame => frame.event === 'closed')).toBe(true);
        hReadErr.close();

        // After every failure path released once, slot 4 opens cleanly and slot 5 is still refused.
        const hFinal = bridge.openSeatStream('final-slot', {onEvent: () => {}});

        await expect.poll(() => fetchCount).toBe(16);

        const blockedAtEnd = [];

        bridge.openSeatStream('blocked-c', {onEvent: frame => blockedAtEnd.push(frame)});
        await expect.poll(() => blockedAtEnd.length).toBe(1);
        expect(blockedAtEnd[0].event).toBe('error');
        expect(fetchCount).toBe(16);

        h4.close();
        h5.close();
        hAfterEof.close();
        hFinal.close()
    });

    test('packaged-shell openSeatStream stays uncapped when more than four seat streams open simultaneously', () => {
        const
            subscriptions = [],
            unsubscribed  = [];

        const shellBridge = installFleetBridge({
            credentialIngress: 'shell',
            send             : async () => null,
            subscribeEvents  : (listener, options) => {
                subscriptions.push({listener, options});
                return () => unsubscribed.push(options.seatId)
            },
            target: {}
        });

        const received = [];
        const handles  = [1, 2, 3, 4, 5, 6].map(i => shellBridge.openSeatStream(`shell-seat-${i}`, {
            onEvent: frame => received.push(frame)
        }));

        expect(subscriptions).toHaveLength(6);

        for (let i = 0; i < 6; i++) {
            subscriptions[i].listener({
                data  : {after: 0, seatId: `shell-seat-${i + 1}`, sessionId: `sess-${i + 1}`},
                event : 'ready',
                id    : null,
                kind  : 'seat-stream',
                seatId: `shell-seat-${i + 1}`
            })
        }

        expect(received).toHaveLength(6);
        expect(received.every(frame => frame.event === 'ready')).toBe(true);

        for (const handle of handles) handle.close();
        expect(unsubscribed).toEqual(['shell-seat-1', 'shell-seat-2', 'shell-seat-3', 'shell-seat-4', 'shell-seat-5', 'shell-seat-6'])
    });

    test('exposes getModelLaneState and setModelLaneState across direct-browser and shell transports while preserving FLEET_WIRE_METHODS key parity', async () => {
        const
            directSent = [],
            shellSent  = [],
            directBridge = installFleetBridge({
                bearerToken: testBearer,
                fetchImpl  : async (_url, init) => {
                    const body = JSON.parse(init.body);
                    directSent.push(body);

                    if (body.method === 'setModelLaneState') {
                        return {
                            json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                                result: {ok: false, status: 'not-confirmed'}
                            })
                        }
                    }

                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            result: {applicable: false, reason: 'not-applicable'}
                        })
                    }
                },
                target: {},
                url   : fleetUrl
            }),
            shellBridge = installFleetBridge({
                credentialIngress: 'shell',
                send             : async request => {
                    shellSent.push(request);
                    return createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                        result: {echo: request.method, params: request.params}
                    })
                },
                target: {}
            });

        expect(Object.keys(directBridge).sort()).toEqual([...FLEET_WIRE_METHODS].sort());
        expect(Object.keys(shellBridge).sort()).toEqual([...FLEET_WIRE_METHODS].sort());

        await expect(directBridge.getModelLaneState()).resolves.toEqual({applicable: false, reason: 'not-applicable'});
        await expect(directBridge.setModelLaneState({lane: 'chat', enabled: false})).resolves.toEqual({ok: false, status: 'not-confirmed'});
        await expect(shellBridge.getModelLaneState()).resolves.toEqual({echo: 'getModelLaneState', params: undefined});
        await expect(shellBridge.setModelLaneState({lane: 'embedding', enabled: true})).resolves.toEqual({
            echo  : 'setModelLaneState',
            params: {lane: 'embedding', enabled: true}
        });

        expect(directSent.map(entry => entry.method)).toEqual(['getModelLaneState', 'setModelLaneState']);
        expect(shellSent.map(entry => entry.method)).toEqual(['getModelLaneState', 'setModelLaneState'])
    });
});
