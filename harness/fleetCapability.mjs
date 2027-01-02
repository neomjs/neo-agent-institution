const MAX_CREDENTIAL_LENGTH = 1024;

function isRecord(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @summary Removes any page-supplied `confirmed` flag before a renderer request reaches the Brain
 * so only Electron main can attach `confirmed: true` after a person answers the confirmation sheet.
 * @param {*} params
 * @returns {*}
 */
export function stripConfirmedParam(params) {
    if (!isRecord(params) || !Object.hasOwn(params, 'confirmed')) return params;

    const clean = {...params};

    delete clean.confirmed;
    return clean
}

/**
 * @summary Finds a sensitive string in any JSON-shaped key or value without relying on serialized
 * spelling. Direct value comparison remains correct when quotes, slashes, or control characters are
 * escaped by JSON serialization.
 * @param {*} value Candidate response subtree.
 * @param {String[]} sensitiveValues Non-empty secrets that must not cross into the renderer.
 * @param {WeakSet<Object>} [visited=new WeakSet()] Cycle guard for injected/custom transports.
 * @returns {Boolean}
 */
export function containsSensitiveValue(value, sensitiveValues, visited=new WeakSet()) {
    if (typeof value === 'string') {
        return sensitiveValues.some(sensitive => value.includes(sensitive))
    }

    if (!value || typeof value !== 'object') return false;
    if (visited.has(value)) return false;

    visited.add(value);

    return Object.entries(value).some(([key, child]) =>
        sensitiveValues.some(sensitive => key.includes(sensitive)) ||
        containsSensitiveValue(child, sensitiveValues, visited)
    )
}

/**
 * @summary Projects the Body-authored Add-Peer intent onto the shell's explicit public field set.
 * Unknown fields are dropped by construction: command, args, env, executable paths, viewer claims,
 * and credential-shaped extras therefore have no route into the Brain request. `launchOwner` is a
 * public declaration; the Brain owns its vocabulary and refuses any other value before a write.
 * Forge and instance remain part of that declaration; dropping them would turn a GitLab add into
 * the default GitHub account while the operator supplies a GitLab token. So does the operator's
 * `memoryImport` choice; dropping it would start an adopted seat empty. The Brain validates it.
 * @param {*} intent
 * @returns {Object|null}
 */
export function projectPublicAgentIntent(intent) {
    if (!isRecord(intent)) return null;

    const
        githubUsername = typeof intent.githubUsername === 'string' ? intent.githubUsername.trim() : '',
        harnessType    = typeof intent.harnessType === 'string' ? intent.harnessType.trim() : '',
        id             = typeof intent.id === 'string' ? intent.id.trim() : '',
        launchOwner    = typeof intent.launchOwner === 'string' ? intent.launchOwner.trim() : '';

    if (!githubUsername || !harnessType) return null;

    const declared = {};

    for (const key of ['acpAgent', 'acpVersion', 'forge', 'forgeHost', 'memoryImport']) {
        if (Object.hasOwn(intent, key)) {
            if (typeof intent[key] !== 'string' || !intent[key].trim()) return null;

            declared[key] = intent[key].trim()
        }
    }

    return {
        ...(id ? {id} : {}),
        githubUsername,
        harnessType,
        ...declared,
        ...(launchOwner ? {launchOwner} : {})
    }
}

const SEAT_CREDENTIAL_SCOPES = new Set(['forge', 'forge-and-bound-plane']);

/**
 * @summary Projects a credential-bearing Fleet verb onto the public intent fields the Body may
 * author. Credential bytes are never read from this object; Electron main obtains them through its
 * injected shell-owned provider only after sender, method, and public-shape validation.
 * @param {String} method
 * @param {*} params
 * @returns {Object|null}
 */
export function projectPublicCredentialIntent(method, params) {
    if (method === 'defineAgent') {
        return projectPublicAgentIntent(params)
    }

    if (method === 'connectTenant' && isRecord(params)) {
        const tenantUrl = typeof params.tenantUrl === 'string' ? params.tenantUrl.trim() : '';

        return tenantUrl ? {tenantUrl} : null
    }

    // the seat names itself; the plane and the identity to prove are the Fleet's own
    if (method === 'setPlaneCredential' && isRecord(params)) {
        const id = typeof params.id === 'string' ? params.id.trim() : '';

        return id ? {id} : null
    }

    // the seat and the operator-chosen replacement scope; credential bytes never enter here
    if (method === 'replaceSeatCredential' && isRecord(params)) {
        const
            id    = typeof params.id === 'string' ? params.id.trim() : '',
            scope = typeof params.scope === 'string' ? params.scope.trim() : '';

        return id && SEAT_CREDENTIAL_SCOPES.has(scope) ? {id, scope} : null
    }

    return null
}

/**
 * @summary The capability a shell WITHOUT a Brain root exposes (a checkout with the Brain leg off and
 * no `NEO_AGENTOS_RUNTIME_ROOT`): the IPC route stays registered and every request REJECTS with the
 * reason that names the shape. No envelope is minted — the wire contract that would shape one is
 * exactly what this boot does not load, and a hand-made envelope would fail the renderer's inspection
 * as "malformed" (a lie: it is absent). A rejection reaches the bridge as its closed transport failure,
 * which is the truth — there is no transport — while the reason stays readable on the IPC error and
 * in the shell log. Sender trust is checked first, exactly like the real capability's.
 * @param {Object} options
 * @param {Function} options.isTrustedSender Validates a real Electron IPC event.
 * @param {String} options.reason Names the boot shape that has no transport.
 * @returns {{probe: Function, read: Function, request: Function}} `read`, main's own call, rejects with the reason.
 */
export function createAbsentFleetCapability({isTrustedSender, reason}) {
    if (typeof isTrustedSender !== 'function' || typeof reason !== 'string' || !reason) {
        throw new TypeError('createAbsentFleetCapability requires isTrustedSender and the reason that names the shell shape')
    }

    const refuse = async event => {
        throw new Error(isTrustedSender(event) ? reason : 'fleet: untrusted shell sender')
    };

    return {
        probe  : refuse,
        read   : async () => { throw new Error(reason) },
        request: refuse
    }
}

/**
 * @summary Creates the Electron-main owner for Fleet IPC. Sender trust and request shape are checked
 * before Brain readiness or network access; the bearer is attached only here, and every reply is
 * positively censused against both the bearer and (for Add-Peer) the submitted credential.
 * @param {Object} options
 * @param {String} options.bearerToken Main-owned per-boot Fleet bearer.
 * @param {Function} options.createWireOffer Creates the main-owned version/capability offer.
 * @param {Function} options.createWireRequest Creates the outbound versioned request.
 * @param {Function} options.createWireResponse Creates closed local refusal envelopes.
 * @param {String[]} options.credentialMethods Canonical credential-bearing Fleet methods.
 * @param {Function} options.getBrain Resolves the main-owned Brain boot receipt.
 * @param {Function} options.inspectWireResponse Validates the selected server contract.
 * @param {Function} options.isTrustedSender Validates a real Electron IPC event.
 * @param {Object} options.responseStates Canonical finite response-state vocabulary.
 * @param {String[]} options.wireMethods Canonical app↔Fleet method allowlist.
 * @param {Function|null} [options.confirmProvider=null] Main-owned async confirmation sheet provider
 * invoked whenever the Brain returns `requiresConfirmation: true`. Receives `{event, method, params,
 * prompt}` (where `prompt` is the Brain's reply for this call) and resolves to `'confirm'`, `'cancel'`,
 * or `'busy'`.
 * @param {Function|null} [options.credentialProvider=null] Main-owned async credential ingress. It
 * receives only `{event, intent, method}` after all public validation; Body-supplied secret fields
 * are projected away before invocation.
 * @param {Function} [options.fetchImpl=globalThis.fetch] Injectable transport for unit tests.
 * @param {Function|null} [options.onAdmitted=null] Non-secret post-success receipt hook. Receives
 * only `{method}` and cannot alter the response.
 * @returns {{probe: Function, read: Function, request: Function}}
 */
export function createFleetCapability({
    bearerToken,
    confirmProvider = null,
    createWireOffer,
    createWireRequest,
    createWireResponse,
    credentialMethods,
    credentialProvider = null,
    fetchImpl = globalThis.fetch,
    getBrain,
    inspectWireResponse,
    isTrustedSender,
    onAdmitted = null,
    responseStates,
    wireMethods
} = {}) {
    const
        validCredentialMethods = Array.isArray(credentialMethods) && credentialMethods.every(method => typeof method === 'string'),
        validWireMethods       = Array.isArray(wireMethods) && wireMethods.every(method => typeof method === 'string');

    if (typeof bearerToken !== 'string' ||
        typeof createWireOffer !== 'function' ||
        typeof createWireRequest !== 'function' ||
        typeof createWireResponse !== 'function' ||
        typeof getBrain !== 'function' ||
        typeof inspectWireResponse !== 'function' ||
        typeof isTrustedSender !== 'function' || typeof fetchImpl !== 'function' ||
        !validCredentialMethods || !validWireMethods ||
        credentialMethods.some(method => !wireMethods.includes(method)) ||
        !isRecord(responseStates) ||
        typeof responseStates.ok !== 'string' ||
        typeof responseStates.refused !== 'string' ||
        !(confirmProvider === null || typeof confirmProvider === 'function') ||
        !(credentialProvider === null || typeof credentialProvider === 'function') ||
        !(onAdmitted === null || typeof onAdmitted === 'function')) {
        throw new TypeError('createFleetCapability requires the canonical wire contract, bearerToken, method allowlists, getBrain, isTrustedSender, fetchImpl, and optional confirmProvider/credentialProvider/onAdmitted hooks')
    }

    const
        credentialMethodSet = new Set(credentialMethods),
        wireMethodSet       = new Set(wireMethods),
        reject              = error => createWireResponse(responseStates.refused, {error});

    const send = async (method, params, sensitiveValues = []) => {
        let boot, envelope, offer, request;

        try {
            offer   = createWireOffer();
            request = createWireRequest(method, params, offer)
        } catch {
            return reject('fleet: client wire contract failed')
        }

        try {
            boot = await getBrain()
        } catch {
            return reject('fleet: Brain readiness failed')
        }

        if (boot?.up !== true || !Number.isInteger(boot.fleetPort) || boot.fleetPort < 1 || boot.fleetPort > 65535) {
            return reject('fleet: Brain is not ready')
        }

        try {
            const response = await fetchImpl(`http://127.0.0.1:${boot.fleetPort}/fleet`, {
                body   : JSON.stringify(request),
                headers: {
                    Authorization : `Bearer ${bearerToken}`,
                    'content-type': 'application/json'
                },
                method: 'POST'
            });

            envelope = await response.json()
        } catch {
            return reject('fleet: request transport failed')
        }

        const protectedValues = [...new Set([bearerToken, ...sensitiveValues]
            .flatMap(value => typeof value === 'string' ? [value, value.trim()] : [])
            .filter(Boolean))];

        let containsSecret;

        try {
            JSON.stringify(envelope);
            containsSecret = containsSensitiveValue(envelope, protectedValues)
        } catch {
            return reject('fleet: invalid response')
        }

        if (containsSecret) {
            return reject('fleet: secret-bearing response rejected')
        }

        const inspection = inspectWireResponse(envelope, offer);

        if (!inspection?.ok) {
            return reject(inspection?.error || 'fleet: malformed wire response')
        }

        if (envelope.state !== responseStates.ok) {
            return envelope
        }

        if (envelope.result?.requiresConfirmation !== true) {
            try {
                onAdmitted?.({method: request.method})
            } catch {/* receipt instrumentation never owns the product response */}
        }

        return envelope
    };

    return {
        async probe(event) {
            if (!isTrustedSender(event)) return reject('fleet: untrusted shell sender');

            let boot, envelope;

            try {
                boot = await getBrain()
            } catch {
                return reject('fleet: Brain readiness failed')
            }

            if (boot?.up !== true || !Number.isInteger(boot.fleetPort) || boot.fleetPort < 1 || boot.fleetPort > 65535) {
                return reject('fleet: Brain is not ready')
            }

            try {
                const response = await fetchImpl(`http://127.0.0.1:${boot.fleetPort}/fleet/probe`, {
                    headers: {
                        Authorization: `Bearer ${bearerToken}`
                    },
                    method: 'GET'
                });

                envelope = await response.json()
            } catch {
                return reject('fleet: request transport failed')
            }

            const protectedValues = [...new Set([bearerToken, bearerToken.trim()].filter(Boolean))];

            let containsSecret;

            try {
                JSON.stringify(envelope);
                containsSecret = containsSensitiveValue(envelope, protectedValues)
            } catch {
                return reject('fleet: invalid response')
            }

            if (containsSecret) {
                return reject('fleet: secret-bearing response rejected')
            }

            if (!isRecord(envelope) || envelope.ok !== true || !isRecord(envelope.result)) {
                return reject('fleet: malformed probe response')
            }

            return {ok: true, result: envelope.result}
        },

        /**
         * @summary Main's own Fleet call, for a reader that lives in main (the operator notifier). No IPC
         * sender exists to trust here; the method must be on the wire allowlist and never a credential verb,
         * and the reply passes the same secret census as a renderer's.
         * @param {String} method
         * @param {*} [params]
         * @returns {Promise<Object>} The wire envelope.
         */
        async read(method, params) {
            if (!wireMethodSet.has(method) || credentialMethodSet.has(method)) {
                return reject(`fleet: '${method}' is not a main read`)
            }

            return send(method, params)
        },

        async request(event, request) {
            if (!isTrustedSender(event)) return reject('fleet: untrusted shell sender');

            if (!isRecord(request) ||
                Object.keys(request).some(key => !['method', 'params'].includes(key)) ||
                typeof request.method !== 'string' ||
                !wireMethodSet.has(request.method)) {
                return reject('fleet: malformed or disallowed request')
            }

            if (credentialMethodSet.has(request.method)) {
                const intent = projectPublicCredentialIntent(request.method, request.params);

                if (!intent) {
                    return reject(`fleet: malformed public intent for '${request.method}'`)
                }

                if (!credentialProvider) {
                    return reject(`fleet: shell credential ingress unavailable for '${request.method}'`)
                }

                let credential;

                try {
                    credential = await credentialProvider({event, intent, method: request.method})
                } catch {
                    return reject(`fleet: shell credential ingress failed for '${request.method}'`)
                }

                if (typeof credential !== 'string' || !credential.trim() || credential.length > MAX_CREDENTIAL_LENGTH) {
                    return reject(`fleet: shell credential ingress canceled for '${request.method}'`)
                }

                return send(request.method, {...intent, credential}, [credential])
            }

            const
                cleanParams = stripConfirmedParam(request.params),
                envelope    = await send(request.method, cleanParams);

            if (envelope?.state !== responseStates.ok || envelope.result?.requiresConfirmation !== true) {
                return envelope
            }

            if (!confirmProvider) {
                return createWireResponse(responseStates.ok, {
                    protocol: envelope.protocol,
                    result  : {ok: false, status: 'not-confirmed'}
                })
            }

            let decision = 'cancel';

            try {
                decision = await confirmProvider({
                    event,
                    method: request.method,
                    params: cleanParams,
                    prompt: envelope.result
                })
            } catch {
                decision = 'cancel'
            }

            if (decision === 'busy') {
                return createWireResponse(responseStates.ok, {
                    protocol: envelope.protocol,
                    result  : {ok: false, status: 'busy'}
                })
            }

            if (decision !== 'confirm') {
                return createWireResponse(responseStates.ok, {
                    protocol: envelope.protocol,
                    result  : {ok: false, status: 'not-confirmed'}
                })
            }

            return send(request.method, {
                ...(isRecord(cleanParams) ? cleanParams : {}),
                confirmed: true
            })
        }
    }
}
