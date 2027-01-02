import {expect, test} from '@playwright/test';
import {
    createAbsentFleetCapability,
    createFleetCapability,
    projectPublicAgentIntent,
    projectPublicCredentialIntent
} from '../../../../harness/fleetCapability.mjs';
import {loadAgentOsModule} from '../../fixtures.mjs';

// the wire vocabulary is the Brain's client-safe contract; the credential-bearing verb
// classification is launcher-private and lives beside the other launcher trust inputs
const [
    {
        createFleetWireOffer,
        createFleetWireRequest,
        createFleetWireResponse,
        FLEET_WIRE_METHODS,
        FLEET_WIRE_RESPONSE_STATES,
        inspectFleetWireResponse
    },
    {FLEET_CREDENTIAL_METHODS}
] = await Promise.all([
    loadAgentOsModule('src/fleet/contract/wire.mjs'),
    loadAgentOsModule('ai/services/fleet/fleetLaunchContract.mjs')
]);

const bearerToken = 'B'.repeat(43);

const createCapability = options => createFleetCapability({
    bearerToken,
    createWireOffer    : createFleetWireOffer,
    createWireRequest  : createFleetWireRequest,
    createWireResponse : createFleetWireResponse,
    credentialMethods  : FLEET_CREDENTIAL_METHODS,
    inspectWireResponse: inspectFleetWireResponse,
    responseStates     : FLEET_WIRE_RESPONSE_STATES,
    wireMethods        : FLEET_WIRE_METHODS,
    ...options
});

test.describe('harness Fleet capability', () => {
    // A checkout booted with the Brain leg off and no Brain root has no contract to build the real
    // capability from; the route still answers — by rejecting with the reason that names the shape
    // (never a hand-made envelope the renderer would read as malformed), sender trust first.
    test('the absent capability rejects every request with the named reason, sender trust first', async () => {
        const
            reason     = 'fleet: this shell boots without a Brain root',
            capability = createAbsentFleetCapability({isTrustedSender: event => event?.trusted === true, reason}),
            request    = {method: 'listAgents', params: {}};

        await expect(capability.request({trusted: true}, request)).rejects.toThrow(reason);
        await expect(capability.request({trusted: false}, request)).rejects.toThrow('fleet: untrusted shell sender');
        await expect(capability.probe({trusted: true})).rejects.toThrow(reason);
        await expect(capability.probe({trusted: false})).rejects.toThrow('fleet: untrusted shell sender');
        await expect(capability.read('fleetRoster')).rejects.toThrow(reason);

        expect(() => createAbsentFleetCapability({isTrustedSender: null, reason})).toThrow(TypeError);
        expect(() => createAbsentFleetCapability({isTrustedSender: () => true, reason: ''})).toThrow(TypeError)
    });

    test('requires credential methods inside the wire allowlist and snapshots both inputs', async () => {
        expect(() => createCapability({
            credentialMethods: ['defineAgent', 'ghostCredentialVerb'],
            getBrain         : async () => ({fleetPort: 8083, up: true}),
            isTrustedSender  : () => true,
            wireMethods      : ['defineAgent']
        })).toThrow(/canonical wire contract/);

        const
            credentialMethods = [],
            wireMethods       = ['listAgents'],
            capability        = createCapability({
                credentialMethods,
                fetchImpl      : async () => ({
                    json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: []})
                }),
                getBrain       : async () => ({fleetPort: 8083, up: true}),
                isTrustedSender: () => true,
                wireMethods
            });

        credentialMethods.push('listAgents');
        wireMethods.length = 0;

        await expect(capability.request({}, {method: 'listAgents', params: {}})).resolves.toMatchObject({
            ok    : true,
            result: [],
            state : FLEET_WIRE_RESPONSE_STATES.ok
        })
    });

    test('main\'s own read sends an allowlisted verb with the bearer and refuses credential or unknown verbs before the network', async () => {
        const
            fetched    = [],
            capability = createCapability({
                credentialProvider: async () => { throw new Error('a main read never prompts') },
                fetchImpl         : async (url, init) => {
                    fetched.push({url, authorization: init.headers.Authorization, method: JSON.parse(init.body).method});
                    return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {rows: []}})}
                },
                getBrain          : async () => ({fleetPort: 8083, up: true}),
                isTrustedSender   : () => { throw new Error('a main read has no IPC sender to judge') }
            });

        await expect(capability.read('fleetOwnQuestions', {offset: 0})).resolves.toMatchObject({
            result: {rows: []},
            state : FLEET_WIRE_RESPONSE_STATES.ok
        });
        expect(fetched).toEqual([{url: 'http://127.0.0.1:8083/fleet', authorization: `Bearer ${bearerToken}`, method: 'fleetOwnQuestions'}]);

        for (const method of [FLEET_CREDENTIAL_METHODS[0], 'ghostVerb']) {
            await expect(capability.read(method)).resolves.toMatchObject({
                error: `fleet: '${method}' is not a main read`,
                state: FLEET_WIRE_RESPONSE_STATES.refused
            })
        }

        expect(fetched, 'refused before the network').toHaveLength(1)
    });

    test('checks sender trust before inspecting the request or touching credential, readiness, and network seams', async () => {
        const
            calls   = {brain: 0, credential: 0, fetch: 0},
            request = new Proxy({}, {
                get() {
                    throw new Error('request inspected before sender trust')
                },
                ownKeys() {
                    throw new Error('request enumerated before sender trust')
                }
            }),
            capability = createCapability({
                bearerToken,
                credentialProvider: async () => { calls.credential++; return 'never' },
                fetchImpl         : async () => { calls.fetch++; throw new Error('network must stay dark') },
                getBrain          : async () => { calls.brain++; return {fleetPort: 8083, up: true} },
                isTrustedSender   : () => false
            });

        await expect(capability.request({sender: 'untrusted'}, request)).resolves.toMatchObject({
            error: 'fleet: untrusted shell sender',
            ok   : false,
            state: FLEET_WIRE_RESPONSE_STATES.refused
        });
        expect(calls).toEqual({brain: 0, credential: 0, fetch: 0})
    });

    test('rejects malformed, over-wide, and non-allowlisted requests before credential, readiness, or network access', async () => {
        const
            calls      = {brain: 0, credential: 0, fetch: 0},
            capability = createCapability({
                bearerToken,
                credentialProvider: async () => { calls.credential++; return 'never' },
                fetchImpl         : async () => { calls.fetch++; throw new Error('network must stay dark') },
                getBrain          : async () => { calls.brain++; return {fleetPort: 8083, up: true} },
                isTrustedSender   : () => true
            }),
            invalidRequests = [
                null,
                [],
                {method: 42},
                {method: 'getManager'},
                {extra: true, method: 'listAgents'},
                {method: 'listAgents', protocol: createFleetWireOffer()},
                {method: 'defineAgent', params: {githubUsername: '', harnessType: 'codex'}},
                {method: 'connectTenant', params: {tenantUrl: ''}}
            ];

        for (const request of invalidRequests) {
            const result = await capability.request({sender: 'trusted'}, request);

            expect(result.ok, JSON.stringify(request)).toBe(false)
        }

        expect(calls).toEqual({brain: 0, credential: 0, fetch: 0})
    });

    test('rejects credential verbs locally when the shell has no credential provider', async () => {
        const
            calls      = {brain: 0, fetch: 0},
            capability = createCapability({
                bearerToken,
                fetchImpl      : async () => { calls.fetch++; throw new Error('network must stay dark') },
                getBrain       : async () => { calls.brain++; return {fleetPort: 8083, up: true} },
                isTrustedSender: () => true
            });

        await expect(capability.request({}, {
            method: 'defineAgent',
            params: {githubUsername: 'alice', harnessType: 'codex'}
        })).resolves.toMatchObject({
            error: "fleet: shell credential ingress unavailable for 'defineAgent'",
            ok   : false,
            state: FLEET_WIRE_RESPONSE_STATES.refused
        });
        await expect(capability.request({}, {
            method: 'connectTenant',
            params: {tenantUrl: 'https://tenant.example.com'}
        })).resolves.toMatchObject({
            error: "fleet: shell credential ingress unavailable for 'connectTenant'",
            ok   : false,
            state: FLEET_WIRE_RESPONSE_STATES.refused
        });

        expect(calls).toEqual({brain: 0, fetch: 0})
    });

    test('projects defineAgent onto public intent before obtaining and attaching the main-owned credential', async () => {
        const
            event              = {sender: 'trusted'},
            mainCredential     = 'github_pat_main_owned',
            rendererCredential = 'github_pat_renderer_smuggled',
            calls              = {credential: [], fetch: []},
            capability         = createCapability({
                bearerToken,
                credentialProvider: async input => { calls.credential.push(input); return mainCredential },
                fetchImpl         : async (url, init) => {
                    calls.fetch.push({init, url});
                    return {
                        json: async () => createFleetWireResponse(
                            FLEET_WIRE_RESPONSE_STATES.ok,
                            {result: {id: 'agent-alice'}}
                        )
                    }
                },
                getBrain       : async () => ({fleetPort: 9191, up: true}),
                isTrustedSender: candidate => candidate === event
            }),
            result = await capability.request(event, {
                method: 'defineAgent',
                params: {
                    args          : ['--unsafe'],
                    command       : '/tmp/renderer-command',
                    credential    : rendererCredential,
                    env           : {TOKEN: rendererCredential},
                    executablePath: '/tmp/renderer-binary',
                    githubUsername: ' alice ',
                    harnessType   : ' codex ',
                    id            : ' agent-alice ',
                    viewerIdentity: '@forged'
                }
            });

        expect(result).toMatchObject({
            ok    : true,
            result: {id: 'agent-alice'},
            state : FLEET_WIRE_RESPONSE_STATES.ok
        });
        expect(calls.credential).toEqual([{
            event,
            intent: {
                githubUsername: 'alice',
                harnessType   : 'codex',
                id            : 'agent-alice'
            },
            method: 'defineAgent'
        }]);
        expect(calls.fetch).toHaveLength(1);
        expect(calls.fetch[0].url).toBe('http://127.0.0.1:9191/fleet');
        expect(calls.fetch[0].init.headers.Authorization).toBe(`Bearer ${bearerToken}`);

        const outbound = JSON.parse(calls.fetch[0].init.body);

        expect(outbound).toEqual({
            method: 'defineAgent',
            params: {
                credential    : mainCredential,
                githubUsername: 'alice',
                harnessType   : 'codex',
                id            : 'agent-alice'
            },
            protocol: createFleetWireOffer()
        });
        expect(JSON.stringify(outbound)).not.toContain(rendererCredential);
        expect(JSON.stringify(outbound)).not.toContain('renderer-command');
        expect(projectPublicAgentIntent({
            githubUsername: ' alice ',
            harnessType   : ' codex ',
            id            : ' agent-alice ',
            launchOwner   : ' fleet '
        })).toEqual({
            githubUsername: 'alice',
            harnessType   : 'codex',
            id            : 'agent-alice',
            launchOwner   : 'fleet'
        });
        expect(projectPublicAgentIntent({githubUsername: 'alice', harnessType: 'codex', launchOwner: {fleet: true}}))
            .toEqual({githubUsername: 'alice', harnessType: 'codex'})
    });

    test('projects connectTenant onto tenantUrl only before attaching the provider credential', async () => {
        const
            event          = {sender: 'trusted'},
            mainCredential = 'tenant_pat_main_owned',
            calls          = {credential: [], fetch: []},
            capability     = createCapability({
                bearerToken,
                credentialProvider: async input => { calls.credential.push(input); return mainCredential },
                fetchImpl         : async (url, init) => {
                    calls.fetch.push({init, url});
                    return {
                        json: async () => createFleetWireResponse(
                            FLEET_WIRE_RESPONSE_STATES.ok,
                            {result: {status: 'connected'}}
                        )
                    }
                },
                getBrain       : async () => ({fleetPort: 8083, up: true}),
                isTrustedSender: candidate => candidate === event
            }),
            result = await capability.request(event, {
                method: 'connectTenant',
                params: {
                    credential    : 'tenant_pat_renderer_smuggled',
                    tenantUrl     : ' https://tenant.example.com/agentos/ ',
                    viewerIdentity: '@forged'
                }
            });

        expect(result).toMatchObject({
            ok    : true,
            result: {status: 'connected'},
            state : FLEET_WIRE_RESPONSE_STATES.ok
        });
        expect(calls.credential).toEqual([{
            event,
            intent: {tenantUrl: 'https://tenant.example.com/agentos/'},
            method: 'connectTenant'
        }]);
        expect(calls.fetch).toHaveLength(1);
        expect(JSON.parse(calls.fetch[0].init.body)).toEqual({
            method: 'connectTenant',
            params: {
                credential: mainCredential,
                tenantUrl : 'https://tenant.example.com/agentos/'
            },
            protocol: createFleetWireOffer()
        });
        expect(projectPublicCredentialIntent('connectTenant', {
            credential: 'discard-me',
            tenantUrl : ' https://tenant.example.com/agentos/ '
        })).toEqual({tenantUrl: 'https://tenant.example.com/agentos/'})
    });

    test('native Add preserves the selected forge and instance through main-owned credential ingress', async () => {
        const
            intent = {githubUsername: 'gitlab-seat', harnessType: 'codex', forge: 'gitlab', forgeHost: 'https://gitlab.example.test'},
            calls = [],
            capability = createCapability({
                isTrustedSender: () => true,
                getBrain: async () => ({up: true, fleetPort: 8083}),
                credentialProvider: async request => {
                    expect(request.intent).toEqual(intent);
                    return 'main-owned-gitlab-token'
                },
                fetchImpl: async (url, options) => {
                    calls.push(JSON.parse(options.body));
                    return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {id: 'gitlab-seat'}})}
                }
            });

        await capability.request({}, {method: 'defineAgent', params: {...intent, credential: 'discard-renderer-value'}});

        expect(calls).toHaveLength(1);
        expect(calls[0].params).toEqual({...intent, credential: 'main-owned-gitlab-token'});
        expect(projectPublicAgentIntent({...intent, forge: {value: 'gitlab'}})).toBeNull();
        expect(projectPublicAgentIntent({...intent, forgeHost: null})).toBeNull()
    });

    test('native Add carries the operator\'s memory choice to the Brain, never a blank or shaped one', async () => {
        const
            source     = '/Users/operator/.claude/projects/-work/memory',
            intent     = {githubUsername: 'adopted-seat', harnessType: 'claude-code', memoryImport: source},
            calls      = [],
            capability = createCapability({
                isTrustedSender   : () => true,
                getBrain          : async () => ({up: true, fleetPort: 8083}),
                credentialProvider: async () => 'main-owned-token',
                fetchImpl         : async (url, options) => {
                    calls.push(JSON.parse(options.body));
                    return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {id: 'adopted-seat'}})}
                }
            });

        await capability.request({}, {method: 'defineAgent', params: intent});

        expect(calls[0].params).toEqual({...intent, credential: 'main-owned-token'});
        expect(projectPublicAgentIntent({...intent, memoryImport: 'none'})).toEqual({...intent, memoryImport: 'none'});
        expect(projectPublicAgentIntent({...intent, memoryImport: '  '})).toBeNull();
        expect(projectPublicAgentIntent({...intent, memoryImport: {source}})).toBeNull()
    });

    test('native Add preserves acpAgent and acpVersion on public intent and rejects blank or shaped values (#1380)', async () => {
        const
            intent     = {
                acpAgent      : 'cursor',
                acpVersion    : '2026.12.23',
                githubUsername: 'neo-cursor-seat',
                harnessType   : 'acp',
                launchOwner   : 'fleet',
                memoryImport  : 'none'
            },
            calls      = [],
            capability = createCapability({
                isTrustedSender   : () => true,
                getBrain          : async () => ({up: true, fleetPort: 8083}),
                credentialProvider: async request => {
                    expect(request.intent).toEqual(intent);
                    return 'main-owned-acp-token'
                },
                fetchImpl: async (url, options) => {
                    calls.push(JSON.parse(options.body));
                    return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {id: 'neo-cursor-seat'}})}
                }
            });

        await capability.request({}, {
            method: 'defineAgent',
            params: {
                ...intent,
                acpAgent  : ' cursor ',
                acpVersion: ' 2026.12.23 ',
                credential: 'discard-renderer-secret'
            }
        });

        expect(calls).toHaveLength(1);
        expect(calls[0].params).toEqual({...intent, credential: 'main-owned-acp-token'});
        expect(projectPublicAgentIntent({...intent, acpAgent: '   '})).toBeNull();
        expect(projectPublicAgentIntent({...intent, acpAgent: {id: 'cursor'}})).toBeNull();
        expect(projectPublicAgentIntent({...intent, acpVersion: ''})).toBeNull();
        expect(projectPublicAgentIntent({...intent, acpVersion: 42})).toBeNull()
    });

    test('packaged shell capability carries the three ACP gallery wire calls from Brain\'s contract without prompting (#1380)', async () => {
        const
            acpCalls = [
                {method: 'listAcpRegistryAgents',   params: {refresh: true}},
                {method: 'inspectAcpRegistryAgent', params: {agentId: 'cursor', probeSize: true}},
                {method: 'getAcpRegistryIcon',      params: {agentId: 'cursor'}}
            ],
            fetched    = [],
            capability = createCapability({
                credentialProvider: async () => { throw new Error('ACP gallery reads are never credential-bearing') },
                fetchImpl         : async (url, init) => {
                    const body = JSON.parse(init.body);

                    fetched.push({authorization: init.headers.Authorization, method: body.method, params: body.params, url});

                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            result: {method: body.method}
                        })
                    }
                },
                getBrain       : async () => ({fleetPort: 8083, up: true}),
                isTrustedSender: () => true
            });

        for (const call of acpCalls) {
            expect(FLEET_WIRE_METHODS).toContain(call.method);
            expect(FLEET_CREDENTIAL_METHODS).not.toContain(call.method);

            await expect(capability.request({}, call)).resolves.toMatchObject({
                ok    : true,
                result: {method: call.method},
                state : FLEET_WIRE_RESPONSE_STATES.ok
            })
        }

        expect(fetched).toEqual(acpCalls.map(call => ({
            authorization: `Bearer ${bearerToken}`,
            method       : call.method,
            params       : call.params,
            url          : 'http://127.0.0.1:8083/fleet'
        })))
    });

    test('a seat\'s plane credential projects to the seat id alone: no credential, plane or identity rides in from the renderer', () => {
        expect(projectPublicCredentialIntent('setPlaneCredential', {
            id        : ' neo-gpt-sophie ',
            credential: 'renderer_smuggled_pat',
            planeBase : 'https://elsewhere.example.com',
            identity  : '@forged'
        })).toEqual({id: 'neo-gpt-sophie'});

        for (const params of [{id: '  '}, {id: 42}, {}, null, ['neo-gpt-sophie'], 'neo-gpt-sophie']) {
            expect(projectPublicCredentialIntent('setPlaneCredential', params)).toBeNull()
        }
    });

    test('replaceSeatCredential projects to {id, scope} alone and rejects smuggled credentials or unknown scopes (#902)', async () => {
        for (const scope of ['forge', 'forge-and-bound-plane']) {
            expect(projectPublicCredentialIntent('replaceSeatCredential', {
                id        : ' neo-fable-clio ',
                scope     : ` ${scope} `,
                credential: 'renderer_smuggled_pat',
                planeBase : 'https://elsewhere.example.com',
                identity  : '@forged'
            })).toEqual({id: 'neo-fable-clio', scope})
        }

        for (const params of [
            {id: 'neo-fable-clio'},
            {id: 'neo-fable-clio', scope: 'plane-only'},
            {id: 'neo-fable-clio', scope: ''},
            {id: 'neo-fable-clio', scope: 42},
            {id: '  ', scope: 'forge'},
            {scope: 'forge'},
            {},
            null,
            ['neo-fable-clio', 'forge']
        ]) {
            expect(projectPublicCredentialIntent('replaceSeatCredential', params)).toBeNull()
        }

        const
            event          = {sender: 'trusted'},
            mainCredential = 'seat_replace_pat_main_owned',
            calls          = {credential: [], fetch: []},
            capability     = createCapability({
                bearerToken,
                credentialProvider: async input => { calls.credential.push(input); return mainCredential },
                fetchImpl         : async (url, init) => {
                    calls.fetch.push({init, url});
                    return {
                        json: async () => createFleetWireResponse(
                            FLEET_WIRE_RESPONSE_STATES.ok,
                            {result: {status: 'replaced', id: 'neo-fable-clio', scope: 'forge-and-bound-plane'}}
                        )
                    }
                },
                getBrain       : async () => ({fleetPort: 8083, up: true}),
                isTrustedSender: candidate => candidate === event
            }),
            result = await capability.request(event, {
                method: 'replaceSeatCredential',
                params: {
                    id        : ' neo-fable-clio ',
                    scope     : ' forge-and-bound-plane ',
                    credential: 'renderer_smuggled_pat'
                }
            });

        expect(result).toMatchObject({
            ok    : true,
            result: {status: 'replaced', id: 'neo-fable-clio', scope: 'forge-and-bound-plane'},
            state : FLEET_WIRE_RESPONSE_STATES.ok
        });
        expect(calls.credential).toEqual([{
            event,
            intent: {id: 'neo-fable-clio', scope: 'forge-and-bound-plane'},
            method: 'replaceSeatCredential'
        }]);
        expect(JSON.parse(calls.fetch[0].init.body)).toEqual({
            method  : 'replaceSeatCredential',
            params  : {credential: mainCredential, id: 'neo-fable-clio', scope: 'forge-and-bound-plane'},
            protocol: createFleetWireOffer()
        })
    });

    /**
     * The Brain contract that adds `setPlaneCredential`, which no pin carries yet: it is a wire verb
     * and a credential-bearing one, and its request has the shape `createFleetWireRequest` builds.
     * Injected through the factory's own seams, so this arm runs on any pin.
     */
    const planeCredentialContract = {
        wireMethods      : [...new Set([...FLEET_WIRE_METHODS, 'setPlaneCredential'])],
        credentialMethods: [...new Set([...FLEET_CREDENTIAL_METHODS, 'setPlaneCredential'])],
        createWireRequest: (method, params, protocol) => method === 'setPlaneCredential'
            ? {method, params, protocol: createFleetWireOffer()}
            : createFleetWireRequest(method, params, protocol)
    };

    test('on a contract that carries it, a seat\'s plane credential prompts with {id} alone and only main\'s credential reaches the Brain', async () => {
        const
            event          = {sender: 'trusted'},
            mainCredential = 'seat_plane_pat_main_owned',
            calls          = {credential: [], fetch: []},
            capability     = createCapability({
                ...planeCredentialContract,
                bearerToken,
                credentialProvider: async input => { calls.credential.push(input); return mainCredential },
                fetchImpl         : async (url, init) => {
                    calls.fetch.push({init, url});
                    return {
                        json: async () => createFleetWireResponse(
                            FLEET_WIRE_RESPONSE_STATES.ok,
                            {result: {status: 'stored', endpoint: 'http://127.0.0.1:3102', agentId: 'neo-gpt-sophie'}}
                        )
                    }
                },
                getBrain       : async () => ({fleetPort: 8083, up: true}),
                isTrustedSender: candidate => candidate === event
            }),
            result = await capability.request(event, {
                method: 'setPlaneCredential',
                params: {
                    id        : ' neo-gpt-sophie ',
                    credential: 'renderer_smuggled_pat',
                    planeBase : 'https://elsewhere.example.com',
                    identity  : '@forged'
                }
            });

        expect(result).toMatchObject({
            ok    : true,
            result: {status: 'stored', agentId: 'neo-gpt-sophie'},
            state : FLEET_WIRE_RESPONSE_STATES.ok
        });
        expect(calls.credential).toEqual([{event, intent: {id: 'neo-gpt-sophie'}, method: 'setPlaneCredential'}]);
        expect(calls.fetch).toHaveLength(1);
        expect(JSON.parse(calls.fetch[0].init.body)).toEqual({
            method  : 'setPlaneCredential',
            params  : {credential: mainCredential, id: 'neo-gpt-sophie'},
            protocol: createFleetWireOffer()
        });
    });

    test('on a contract without the verb (pin 8), a plane-credential request prompts nothing and touches no network', async () => {
        const
            calls      = {brain: 0, credential: 0, fetch: 0},
            capability = createCapability({
                wireMethods       : FLEET_WIRE_METHODS.filter(method => method !== 'setPlaneCredential'),
                credentialMethods : FLEET_CREDENTIAL_METHODS.filter(method => method !== 'setPlaneCredential'),
                bearerToken,
                credentialProvider: async () => { calls.credential++; return 'never-asked' },
                fetchImpl         : async () => { calls.fetch++; throw new Error('network must stay dark') },
                getBrain          : async () => { calls.brain++; return {fleetPort: 8083, up: true} },
                isTrustedSender   : () => true
            });

        await expect(capability.request({}, {method: 'setPlaneCredential', params: {id: 'neo-gpt-sophie'}})).resolves.toMatchObject({
            ok   : false,
            state: FLEET_WIRE_RESPONSE_STATES.refused
        });
        expect(calls).toEqual({brain: 0, credential: 0, fetch: 0})
    });

    test('rejects a canceled credential before Brain readiness and network access', async () => {
        const
            calls      = {brain: 0, fetch: 0},
            capability = createCapability({
                bearerToken,
                credentialProvider: async () => null,
                fetchImpl         : async () => { calls.fetch++; throw new Error('network must stay dark') },
                getBrain          : async () => { calls.brain++; return {fleetPort: 8083, up: true} },
                isTrustedSender   : () => true
            });

        await expect(capability.request({}, {
            method: 'defineAgent',
            params: {githubUsername: 'alice', harnessType: 'codex'}
        })).resolves.toMatchObject({
            error: "fleet: shell credential ingress canceled for 'defineAgent'",
            ok   : false,
            state: FLEET_WIRE_RESPONSE_STATES.refused
        });
        expect(calls).toEqual({brain: 0, fetch: 0})
    });

    test('censuses both the Fleet bearer and provider credential out of response envelopes', async () => {
        const mainCredential = 'github_pat_main_owned';

        for (const reflectedSecret of [bearerToken, mainCredential]) {
            const capability = createCapability({
                    bearerToken,
                    credentialProvider: async () => mainCredential,
                    fetchImpl         : async () => ({
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.operationFailed, {
                            error: `upstream reflected ${reflectedSecret}`
                        })
                    }),
                    getBrain       : async () => ({fleetPort: 8083, up: true}),
                    isTrustedSender: () => true
                }),
                result = await capability.request({}, {
                    method: 'defineAgent',
                    params: {githubUsername: 'alice', harnessType: 'codex'}
                });

            expect(result).toMatchObject({
                error: 'fleet: secret-bearing response rejected',
                ok   : false,
                state: FLEET_WIRE_RESPONSE_STATES.refused
            });
            expect(JSON.stringify(result)).not.toContain(reflectedSecret)
        }
    });

    test('censuses escaped provider credentials from failure text and nested success data', async () => {
        const credentials = [
            'github_pat_quote_"_value',
            'github_pat_backslash_\\_value',
            'github_pat_newline_\n_value',
            '  github_pat_trimmed_value  '
        ];

        for (const credential of credentials) {
            for (const reflection of new Set([credential, credential.trim()])) {
                for (const envelope of [
                    createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.operationFailed, {
                        error: `upstream reflected ${reflection}`
                    }),
                    createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                        result: {nested: {credential: reflection}}
                    }),
                    createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                        result: {nested: {[reflection]: 'reflected key'}}
                    })
                ]) {
                    const capability = createCapability({
                            bearerToken,
                            credentialProvider: async () => credential,
                            fetchImpl         : async () => ({json: async () => envelope}),
                            getBrain          : async () => ({fleetPort: 8083, up: true}),
                            isTrustedSender   : () => true
                        }),
                        result = await capability.request({}, {
                            method: 'defineAgent',
                            params: {githubUsername: 'alice', harnessType: 'codex'}
                        });

                    expect(result).toEqual(createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.refused, {
                        error: 'fleet: secret-bearing response rejected'
                    }))
                }
            }
        }
    });

    test('a skewed or malformed server reply is returned only as a closed local refusal', async () => {
        const replies = [
            {ok: true, result: []},
            {ok: true, state: FLEET_WIRE_RESPONSE_STATES.ok, protocol: createFleetWireResponse(
                FLEET_WIRE_RESPONSE_STATES.ok,
                {result: []}
            ).protocol},
            createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                protocol: {version: 2, capabilities: createFleetWireOffer().capabilities},
                result  : []
            }),
            {
                ...createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: []}),
                protocol: {
                    ...createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: []}).protocol,
                    bearer: 'must-never-cross'
                }
            }
        ];

        for (const reply of replies) {
            const capability = createCapability({
                fetchImpl      : async () => ({json: async () => reply}),
                getBrain       : async () => ({fleetPort: 8083, up: true}),
                isTrustedSender: () => true
            });
            const result = await capability.request({}, {method: 'listAgents'});

            expect(result).toMatchObject({ok: false, state: FLEET_WIRE_RESPONSE_STATES.refused});
            expect(result.error).toMatch(/malformed|unoffered/)
        }
    });

    test('probe checks sender trust, attaches the main-owned bearer to GET /fleet/probe, and censuses reflected secrets', async () => {
        const
            calls      = [],
            capability = createCapability({
                fetchImpl: async (url, init) => {
                    calls.push({init, url});
                    return {
                        json: async () => ({
                            ok    : true,
                            result: {
                                identity: {authProvider: 'github', ownerPrincipal: {id: 'github:1', login: 'tobiu'}},
                                pid     : 4210
                            }
                        })
                    }
                },
                getBrain       : async () => ({fleetPort: 9191, up: true}),
                isTrustedSender: event => event?.trusted === true
            });

        await expect(capability.probe({trusted: false})).resolves.toMatchObject({
            error: 'fleet: untrusted shell sender',
            ok   : false,
            state: FLEET_WIRE_RESPONSE_STATES.refused
        });
        expect(calls).toHaveLength(0);

        const okReply = await capability.probe({trusted: true});

        expect(okReply).toEqual({
            ok    : true,
            result: {
                identity: {authProvider: 'github', ownerPrincipal: {id: 'github:1', login: 'tobiu'}},
                pid     : 4210
            }
        });
        expect(calls).toEqual([{
            init: {headers: {Authorization: `Bearer ${bearerToken}`}, method: 'GET'},
            url : 'http://127.0.0.1:9191/fleet/probe'
        }]);

        const leaky = createCapability({
            fetchImpl: async () => ({
                json: async () => ({
                    ok    : true,
                    result: {identity: {reason: `leaked ${bearerToken}`}}
                })
            }),
            getBrain       : async () => ({fleetPort: 9191, up: true}),
            isTrustedSender: () => true
        });
        const refused = await leaky.probe({trusted: true});

        expect(refused).toMatchObject({
            error: 'fleet: secret-bearing response rejected',
            ok   : false,
            state: FLEET_WIRE_RESPONSE_STATES.refused
        });
        expect(JSON.stringify(refused)).not.toContain(bearerToken)
    });

    test('AC-1: strips page-supplied confirmed on every verb before reaching the Brain', async () => {
        const
            sentBodies = [],
            capability = createCapability({
                fetchImpl: async (url, init) => {
                    sentBodies.push(JSON.parse(init.body));
                    return {
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: {ok: true}})
                    }
                },
                getBrain       : async () => ({fleetPort: 9191, up: true}),
                isTrustedSender: () => true
            });

        for (const call of [
            {method: 'answerPermission',  params: {confirmed: true, optionId: 'yes', requestId: 'perm-1'}},
            {method: 'setSeatOption',     params: {confirmed: true, optionId: 'mode', seatId: 'seat-a', value: 'hands_off'}},
            {method: 'setModelLaneState', params: {confirmed: true, enabled: false, lane: 'embedding', reason: 'save RAM'}},
            {method: 'startAgent',        params: {confirmed: true, id: 'seat-a'}},
            {method: 'listAgents',        params: {confirmed: true}}
        ]) {
            const original = {...call.params};

            await capability.request({sender: 'trusted'}, call);
            expect(call.params).toEqual(original)
        }

        expect(sentBodies.map(body => body.params)).toEqual([
            {optionId: 'yes', requestId: 'perm-1'},
            {optionId: 'mode', seatId: 'seat-a', value: 'hands_off'},
            {enabled: false, lane: 'embedding', reason: 'save RAM'},
            {id: 'seat-a'},
            {}
        ]);
        for (const body of sentBodies) {
            expect(Object.hasOwn(body.params, 'confirmed')).toBe(false)
        }
    });

    test('AC-2 & AC-5: requiresConfirmation invokes confirmProvider for answerPermission, setSeatOption, and setModelLaneState; yes re-sends ALL original params with confirmed: true, cancel/close/error/busy never do', async () => {
        const cases = [
            {
                expectedCleanParams: {optionId: 'allow-once', requestId: 'perm-42'},
                label              : 'answerPermission',
                method             : 'answerPermission',
                params             : {confirmed: true, optionId: 'allow-once', requestId: 'perm-42'},
                promptPayload      : {
                    asked               : {
                        agentTitle         : 'Run deploy script',
                        command            : 'npm run deploy',
                        details            : '{"env":"staging"}',
                        hasHiddenCharacters: false,
                        hiddenCodePoints   : [],
                        kind               : 'execute',
                        paths              : ['/repo/scripts/deploy.sh'],
                        summary            : 'execute: npm run deploy [/repo/scripts/deploy.sh] (also: env)'
                    },
                    ok                  : false,
                    option              : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-once'},
                    reason              : 'confirmation-required',
                    requestId           : 'perm-42',
                    requiresConfirmation: true,
                    seatId              : 'seat-a',
                    status              : 'confirmation-required'
                },
                settledResult: {decidedBy: 'local:@viewer', ok: true, optionId: 'allow-once', requestId: 'perm-42', seatId: 'seat-a', status: 'answered'}
            },
            {
                expectedCleanParams: {optionId: 'mode', seatId: 'seat-a', value: 'hands_off'},
                label              : 'setSeatOption',
                method             : 'setSeatOption',
                params             : {confirmed: true, optionId: 'mode', seatId: 'seat-a', value: 'hands_off'},
                promptPayload      : {
                    asked               : {
                        command            : 'seat-a: Session Mode (mode) Default (default) -> Hands-off (hands_off)',
                        hasHiddenCharacters: false,
                        hiddenCodePoints   : [],
                        kind               : 'config_option',
                        paths              : [],
                        summary            : 'config_option: seat-a: Session Mode (mode) Default (default) -> Hands-off (hands_off)'
                    },
                    ok                  : false,
                    option              : {kind: 'config_option', name: 'Hands-off', optionId: 'mode'},
                    optionId            : 'mode',
                    reason              : 'oversight-confirmation-required',
                    requiresConfirmation: true,
                    seatId              : 'seat-a',
                    status              : 'confirmation-required',
                    value               : 'hands_off'
                },
                settledResult: {ok: true, optionId: 'mode', seatId: 'seat-a', status: 'applied', value: 'hands_off'}
            },
            {
                expectedCleanParams: {enabled: false, lane: 'embedding', reason: 'free unified memory'},
                label              : 'setModelLaneState',
                method             : 'setModelLaneState',
                params             : {confirmed: true, enabled: false, lane: 'embedding', reason: 'free unified memory'},
                promptPayload      : {
                    asked               : {
                        agentTitle         : null,
                        command            : 'LM Studio embedding lane: On -> Off — free unified memory',
                        details            : null,
                        hasHiddenCharacters: false,
                        hiddenCodePoints   : [],
                        kind               : 'model_lane',
                        paths              : [],
                        summary            : 'model_lane: LM Studio embedding lane: On -> Off — free unified memory'
                    },
                    enabled             : false,
                    lane                : 'embedding',
                    ok                  : false,
                    reason              : 'confirmation-required',
                    requiresConfirmation: true,
                    status              : 'confirmation-required'
                },
                settledResult: {changed: true, enabled: false, lane: 'embedding', ok: true, status: 'ok'}
            }
        ];

        for (const scenario of cases) {
            // (a) Yes -> Brain sees unconfirmed first, confirmProvider receives Brain's prompt, then Brain sees ALL original params + confirmed: true
            const
                sent     = [],
                prompts  = [],
                admitted = [],
                yesCap   = createCapability({
                    confirmProvider: async input => {
                        prompts.push(input);
                        return 'confirm'
                    },
                    fetchImpl: async (url, init) => {
                        const body = JSON.parse(init.body);

                        sent.push(body);
                        const result = body.params?.confirmed === true ? scenario.settledResult : scenario.promptPayload;

                        return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result})}
                    },
                    getBrain       : async () => ({fleetPort: 9191, up: true}),
                    isTrustedSender: () => true,
                    onAdmitted     : entry => admitted.push(entry)
                });

            const yesReply = await yesCap.request({sender: 'trusted'}, {method: scenario.method, params: scenario.params});

            expect(yesReply.ok, scenario.label).toBe(true);
            expect(yesReply.result, scenario.label).toEqual(scenario.settledResult);
            expect(sent, scenario.label).toHaveLength(2);
            expect(sent[0].params, scenario.label).toEqual(scenario.expectedCleanParams);
            expect(Object.hasOwn(sent[0].params, 'confirmed'), scenario.label).toBe(false);
            // Confirmed retry MUST carry every original parameter alongside confirmed: true
            expect(sent[1].params, scenario.label).toEqual({...scenario.expectedCleanParams, confirmed: true});
            expect(prompts, scenario.label).toHaveLength(1);
            expect(prompts[0].method, scenario.label).toBe(scenario.method);
            expect(prompts[0].prompt, scenario.label).toEqual(scenario.promptPayload);
            expect(admitted, scenario.label).toEqual([{method: scenario.method}]);

            // (b) Cancel, closed window ('cancel'), provider error, absent provider -> page gets not-confirmed, Brain never gets confirmed: true
            for (const decision of ['cancel', null, 'throw', 'absent']) {
                const
                    cancelSent     = [],
                    cancelAdmitted = [],
                    cancelCap      = createCapability({
                        confirmProvider: decision === 'absent'
                            ? null
                            : async () => {
                                if (decision === 'throw') throw new Error('window crashed');
                                return decision
                            },
                        fetchImpl: async (url, init) => {
                            cancelSent.push(JSON.parse(init.body));
                            return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: scenario.promptPayload})}
                        },
                        getBrain       : async () => ({fleetPort: 9191, up: true}),
                        isTrustedSender: () => true,
                        onAdmitted     : entry => cancelAdmitted.push(entry)
                    });

                const cancelReply = await cancelCap.request({sender: 'trusted'}, {method: scenario.method, params: scenario.params});

                expect(cancelReply.ok, `${scenario.label}:${decision}`).toBe(true);
                expect(cancelReply.result, `${scenario.label}:${decision}`).toEqual({ok: false, status: 'not-confirmed'});
                expect(cancelSent, `${scenario.label}:${decision}`).toHaveLength(1);
                expect(Object.hasOwn(cancelSent[0].params, 'confirmed'), `${scenario.label}:${decision}`).toBe(false);
                expect(cancelAdmitted, `${scenario.label}:${decision}`).toEqual([])
            }

            // (c) Busy -> page gets {ok: false, status: 'busy'}, Brain never gets confirmed: true
            const
                busySent = [],
                busyCap  = createCapability({
                    confirmProvider: async () => 'busy',
                    fetchImpl      : async (url, init) => {
                        busySent.push(JSON.parse(init.body));
                        return {json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result: scenario.promptPayload})}
                    },
                    getBrain       : async () => ({fleetPort: 9191, up: true}),
                    isTrustedSender: () => true
                });

            const busyReply = await busyCap.request({sender: 'trusted'}, {method: scenario.method, params: scenario.params});

            expect(busyReply.ok, `${scenario.label}:busy`).toBe(true);
            expect(busyReply.result, `${scenario.label}:busy`).toEqual({ok: false, status: 'busy'});
            expect(busySent, `${scenario.label}:busy`).toHaveLength(1)
        }
    })
});
