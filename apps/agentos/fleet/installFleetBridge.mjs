import {FLEET_BEARER_PATTERN}                                         from './connectionProfiles.mjs';
import {createFleetWakeStreamConsumer, createShellFleetEventConsumer} from './fleetWakeStreamConsumer.mjs';
import {
    createFleetWireOffer,
    createFleetWireRequest,
    FLEET_WIRE_METHODS,
    FLEET_WIRE_RESPONSE_STATES,
    inspectFleetWireResponse
} from '../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';

/**
 * Query-param names that would smuggle credential material through a URL. The Fleet launch
 * contract forbids the secret in URLs entirely, so a fleet endpoint carrying one of these is
 * refused outright rather than "helpfully" consumed.
 * @type {String[]}
 */
const FORBIDDEN_URL_CREDENTIAL_PARAMS = ['bearer', 'bearerToken', 'fleetBearer', 'token', 'authorization', 'mcAuthorization'];

/**
 * Maximum concurrent direct-browser seat SSE streams per bridge, keeping connection headroom
 * under the browser HTTP/1.1 six-connections-per-origin limit for `/fleet/events` and `POST /fleet`.
 * @type {Number}
 */
const MAX_BROWSER_SEAT_STREAMS = 4;

/**
 * Plain-language error reason emitted when a browser bridge reaches {@link MAX_BROWSER_SEAT_STREAMS}.
 * @type {String}
 */
const BROWSER_SEAT_STREAM_LIMIT_REASON = 'A browser can follow four agents at a time. Close one, or use the app.';

/**
 * Bounded local launch-state errors that may cross the injected shell transport verbatim. Every
 * other rejection collapses to the generic transport failure before reaching the pane.
 * @type {Readonly<Object>}
 */
export const FLEET_LOCAL_TRANSPORT_ERRORS = Object.freeze({
    noBearer       : 'fleet bearer not injected — launch the cockpit through the authenticated Fleet boot path; the pane stays fail-closed until the launch contract supplies the process bearer in memory',
    noLiveWindow   : 'fleet: no live shell window',
    shellCapability: 'fleet: shell request capability unavailable'
});

/**
 * @summary Wire one topology-owned app↔fleet transport into the App Worker. Direct-browser mode
 * builds a `fetch`-backed `send` against the Fleet URL; the packaged Electron shell injects a named
 * preload/main `send` whose bearer never enters this realm. Both feed the proxy map generated here
 * over the installed public Fleet contract and publish it at
 * `globalThis.AgentOS.fleet.registryBridge` — the exact slot the AgentOS
 * pane resolves (`apps/agentos/view/accounts/Panel.mjs:260`). Once this has run, the pane's fail-closed
 * `submitToFleetRegistryBridge` path goes live instead of throwing "Fleet Registry bridge unavailable".
 * The Node-side dual (`ai/services/fleet/createFleetRegistryBridge.mjs`, consumed by CLI tools)
 * consumes the same public vocabulary while keeping its authorization policy private.
 * Every call creates a fresh version/capability offer and validates the server-selected contract
 * before returning operation data. Direct-browser mode emits that offer itself; shell mode keeps
 * the IPC message at `{method, params}` so Electron main can attach its independently loaded,
 * main-owned offer — the operable-cold contract's browser-client half.
 *
 * **The Fleet ingress trust boundary, client half.** Direct-browser requests carry
 * `Authorization: Bearer <token>` — the process-lifetime secret its launch path injects as an
 * in-memory argument. Shell mode instead delegates to main, which owns authorization internally.
 * Neither topology accepts a bearer from a URL. A direct-browser endpoint carrying a
 * credential-shaped query param is refused outright, and a missing bearer produces a bridge whose
 * every call rejects LOCALLY — no unauthenticated request leaves the worker. The client sends no
 * viewer-identity claim; the server resolves and stamps the viewer itself.
 *
 * Additive + idempotent: it preserves any existing `globalThis.AgentOS` (e.g. a `neuralLink`
 * connection bridge installed elsewhere) and only (re)writes the `fleet.registryBridge` slot. The
 * pane consumes the same contract in both topologies; a non-enumerable `credentialIngress` fact tells
 * the form whether credential input belongs to the App Worker (`worker`) or the shell (`shell`).
 *
 * @param {Object}   opts
 * @param {String}   [opts.url]                            Absolute loopback Fleet HTTP endpoint (direct-browser mode).
 * @param {String}   [opts.bearerToken=null]               The process bearer (canonical 32-byte unpadded
 *     base64url). `null` installs a fail-closed bridge that rejects every call locally with the
 *     launch-contract remediation — never a network call without credentials.
 * @param {Function} [opts.fetchImpl=globalThis.fetch]     Injectable fetch for tests.
 * @param {String}   [opts.mcAuthorization=null]           The viewer's class-3 MC mint arming the
 *     per-viewer wake subscription (`openWakeStream` sends it on `x-neo-mc-authorization`). A
 *     DISTINCT credential from the class-1 bearer by contract — byte-identical pairs are refused
 *     at install, before any wire. `null` is the honest not-armed state.
 * @param {Function} [opts.send=null]                      Packaged-shell intent transport; receives
 *     only `{method, params}` and is mutually exclusive with `url` / `bearerToken` /
 *     `mcAuthorization`.
 * @param {Function} [opts.probePlane=null]                Packaged-shell `/fleet/probe` transport;
 *     mutually exclusive with `url` / `bearerToken` / `mcAuthorization`.
 * @param {Function} [opts.subscribeEvents=null]           Packaged-shell read-only push subscription
 *     `(listener) => unsubscribe` bridged from `neoShell.subscribeFleetEvents`; mutually exclusive
 *     with `url` / `bearerToken` / `mcAuthorization`.
 * @param {'worker'|'shell'} [opts.credentialIngress='worker'] Public credential-custody fact.
 * @param {String}   [opts.profileId=null]                 The connection-profile identity this bridge
 *     serves (`./connectionProfiles.mjs` derivation) — a renderable capability fact like
 *     `credentialIngress`, never credential material; bearer-shaped values are refused outright.
 *     `null` for installs whose identity lives with the custodian (the packaged shell) or predates
 *     profile wiring.
 * @param {Boolean}  [opts.selected=false]                 Whether this install is an explicit source
 *     selection (the injector path) versus the boot default. Selected bridges render an empty
 *     registry's true zero state; the boot default remains unanswered until a source responds.
 * @param {Object}   [opts.target=globalThis]              Injectable global for tests.
 * @returns {Object} the installed registry bridge (also reachable at `target.AgentOS.fleet.registryBridge`).
 */
export function installFleetBridge({
    url,
    bearerToken = null,
    fetchImpl = globalThis.fetch,
    mcAuthorization = null,
    probePlane = null,
    send = null,
    subscribeEvents = null,
    credentialIngress = 'worker',
    profileId = null,
    selected = false,
    target = globalThis
} = {}) {
    const endpointError = 'installFleetBridge requires an absolute loopback HTTP(S) fleet URL';
    let fleetUrl, shellTransport, transportSend;

    if (!['shell', 'worker'].includes(credentialIngress)) {
        throw new TypeError("installFleetBridge: credentialIngress must be 'shell' or 'worker'")
    }

    if (profileId !== null && (typeof profileId !== 'string' || !profileId.trim() || FLEET_BEARER_PATTERN.test(profileId))) {
        throw new TypeError('installFleetBridge: profileId must be null or a non-empty identity string — bearer-shaped material is refused, the fact is pane-renderable')
    }

    if (mcAuthorization !== null) {
        if (typeof mcAuthorization !== 'string' || !mcAuthorization.trim()) {
            throw new TypeError('installFleetBridge: mcAuthorization must be null or a non-empty class-3 MC credential')
        }

        // The never-aliased rule fails loud BEFORE any wire: the class-1 Fleet admission bearer
        // must never double as the class-3 MC mint — the server refuses byte-identical pairs, and
        // a client that would send one is misconfigured, not degraded.
        if (mcAuthorization === bearerToken) {
            throw new TypeError('installFleetBridge: mcAuthorization must be a DISTINCT mint — a byte-identical class-1/class-3 pair is refused, never aliased')
        }
    }

    if (probePlane !== null && typeof probePlane !== 'function') {
        throw new TypeError('installFleetBridge: probePlane must be a function')
    }

    if (subscribeEvents !== null && typeof subscribeEvents !== 'function') {
        throw new TypeError('installFleetBridge: subscribeEvents must be a function')
    }

    if (send !== null) {
        if (typeof send !== 'function') {
            throw new TypeError('installFleetBridge: send must be a function')
        }

        if (url !== undefined || bearerToken !== null || mcAuthorization !== null) {
            throw new TypeError('installFleetBridge: injected send is mutually exclusive with url, bearerToken, and mcAuthorization')
        }

        shellTransport = true;
        transportSend  = send
    } else {
        shellTransport = false;

        if (subscribeEvents !== null) {
            throw new TypeError('installFleetBridge: subscribeEvents is mutually exclusive with direct-browser transport')
        }

        if (credentialIngress === 'shell') {
            throw new TypeError('installFleetBridge: shell credential ingress requires an injected send')
        }

        if (typeof url !== 'string' || !url.trim()) {
            throw new TypeError(endpointError)
        }

        try {
            fleetUrl = new URL(url)
        } catch {
            throw new TypeError(endpointError)
        }

        if (!['http:', 'https:'].includes(fleetUrl.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(fleetUrl.hostname)) {
            throw new TypeError(endpointError)
        }

        if (FORBIDDEN_URL_CREDENTIAL_PARAMS.some(name => fleetUrl.searchParams.has(name))) {
            throw new TypeError('installFleetBridge refuses credential material in the fleet URL — the bearer is an in-memory argument, never a query param')
        }

        if (bearerToken !== null && !FLEET_BEARER_PATTERN.test(bearerToken)) {
            throw new TypeError('installFleetBridge requires a canonical 32-byte unpadded-base64url bearerToken (or null for the fail-closed unlaunched state)')
        }

        transportSend = bearerToken === null
            ? async () => {
                throw new Error(FLEET_LOCAL_TRANSPORT_ERRORS.noBearer)
            }
            : async request => {
                return fetchImpl(fleetUrl.href, {
                    method : 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization : `Bearer ${bearerToken}`
                    },
                    body: JSON.stringify(request)
                })
            }
    }

    /**
     * @summary Unwrap one validated reply and preserve only evidence-backed connection failures.
     *
     * `Error.fleetConnectionState` is a finite client observation: `unreachable` means send/fetch
     * rejected before returning a response; validated `refused` and operation failure/degradation
     * mean `refused` and `failed-upstream`. Local launch failures, JSON decoding and protocol
     * validation failures remain unclassified. Neither error text nor a transport-supplied Error
     * property can assert a remote outcome. `Error.fleetWireState` carries the validated envelope
     * state on every non-`ok` answer: an older server's `unsupported-method` is an answer, not a
     * transport failure. Browser requests carry this realm's offer; shell requests rely on parity
     * with main's independently owned offer.
     * @param {String} method
     * @param {*} params
     * @returns {Promise<*>} The validated operation result.
     */
    const request = async (method, params) => {
        const
            offer       = createFleetWireOffer(),
            wireRequest = FLEET_WIRE_METHODS.includes(method)
                ? createFleetWireRequest(method, params, offer)
                : {method, params, protocol: {capabilities: [...offer.capabilities], versions: [...offer.versions]}};

        let envelope, inspection, response;

        try {
            response = await transportSend(shellTransport
                ? {method: wireRequest.method, params: wireRequest.params}
                : wireRequest)
        } catch (error) {
            const localFailure = Object.values(FLEET_LOCAL_TRANSPORT_ERRORS).includes(error?.message),
                  safeError    = new Error(localFailure ? error.message : 'fleet: request transport failed');

            if (!localFailure) {
                safeError.fleetConnectionState = 'unreachable'
            }

            throw safeError
        }

        try {
            envelope = shellTransport ? response : await response.json()
        } catch {
            // A response arrived, but its body is unusable. Keep the established safe message
            // without classifying that parsing failure as absence of a response.
            throw new Error('fleet: request transport failed')
        }

        try {
            inspection = inspectFleetWireResponse(envelope, offer)
        } catch {
            throw new Error('fleet: malformed wire response')
        }

        if (!inspection.ok) {
            throw new Error(inspection.error)
        }

        if (envelope.state !== FLEET_WIRE_RESPONSE_STATES.ok) {
            const error = new Error(envelope.error || `fleet: '${method}' failed`);

            error.fleetWireState = envelope.state;

            if (envelope.state === FLEET_WIRE_RESPONSE_STATES.refused) {
                error.fleetConnectionState = 'refused'
            } else if ([FLEET_WIRE_RESPONSE_STATES.operationFailed, FLEET_WIRE_RESPONSE_STATES.degraded].includes(envelope.state)) {
                error.fleetConnectionState = 'failed-upstream'
            }

            throw error
        }

        return envelope.result
    };

    const registryBridge = Object.fromEntries(
              FLEET_WIRE_METHODS.map(method => [method, params => request(method, params)])
          ),
          agentOS = target.AgentOS = target.AgentOS || {};

    for (const method of ['approvePublishRevision', 'editPublishRequest', 'getModelLaneState', 'publish', 'readPublishSwitches', 'setModelLaneState', 'setPublishSwitch', 'setSeatSleep']) {
        if (!(method in registryBridge)) {
            Object.defineProperty(registryBridge, method, {
                configurable: true,
                writable    : true,
                value       : params => request(method, params)
            })
        }
    }

    Object.defineProperty(registryBridge, 'credentialIngress', {
        configurable: true,
        value       : credentialIngress
    });

    // The identity twin of the custody fact above: WHICH connection profile this bridge serves,
    // renderable by the pane without exposing anything the closure protects.
    Object.defineProperty(registryBridge, 'profileId', {
        configurable: true,
        value       : profileId
    });

    if (shellTransport && typeof probePlane === 'function') {
        Object.defineProperty(registryBridge, 'probePlane', {
            configurable: true,
            value       : async () => {
                const reply = await probePlane();

                if (!reply || reply.ok === false) {
                    throw new Error(reply?.error || reply?.reason || 'fleet: probe failed')
                }

                return reply.result ?? reply
            }
        })
    } else if (!shellTransport && bearerToken !== null) {
        Object.defineProperty(registryBridge, 'probePlane', {
            configurable: true,
            value       : async () => {
                const
                    fetchFn  = fetchImpl !== globalThis.fetch ? fetchImpl : (target.fetch ?? fetchImpl),
                    response = await fetchFn(new URL('/fleet/probe', fleetUrl.origin).href, {
                        headers: {Authorization: `Bearer ${bearerToken}`}
                    });

                if (response?.ok === false) {
                    throw new Error('fleet: probe failed')
                }

                return response.json()
            }
        })
    }

    // The wake-push CAPABILITY, direct-browser bridges only: the pane opens the stream through
    // this closure and never touches a mint — class-1 rides `Authorization`, the class-3 MC
    // credential (when armed) rides `x-neo-mc-authorization`, both captured here. A bearer-less
    // bridge still exposes it: the unauthenticated stream is refused by the server and the
    // consumer carries that as an honest observation. Packaged-shell bridges carry NO such
    // capability — main owns the push topology on its side of the boundary.
    //
    // A closure is not custody if its capability lets the consumer replace the destination or
    // the transport: `eventsUrl`, `authHeaders`, and `fetchImpl` are PINNED here — the stream
    // rides the SAME injected fetch as the wire (one transport injection point, at install), and
    // only observational options project through. An override attempt is a misconfiguration or
    // an exfiltration attempt; both fail loud.
    const OPEN_WAKE_STREAM_OPTIONS = ['logger', 'now', 'onStateChange', 'onTopic', 'onWake', 'pollDigest', 'retryFloorMs'];

    if (shellTransport && typeof subscribeEvents === 'function') {
        Object.defineProperty(registryBridge, 'openWakeStream', {
            configurable: true,
            value       : (opts = {}) => {
                const offered = Object.keys(opts).filter(key => !OPEN_WAKE_STREAM_OPTIONS.includes(key));

                if (offered.length) {
                    throw new TypeError(`openWakeStream refuses option(s) '${offered.join("', '")}' — the capability owns destination, credentials, and transport; only observational options (${OPEN_WAKE_STREAM_OPTIONS.join(', ')}) project through`)
                }

                const {onWake, onTopic, onStateChange, logger, now} = opts;

                return createShellFleetEventConsumer({
                    subscribe: subscribeEvents,
                    ...(onWake        !== undefined ? {onWake} : {}),
                    ...(onTopic       !== undefined ? {onTopic} : {}),
                    ...(onStateChange !== undefined ? {onStateChange} : {}),
                    ...(logger        !== undefined ? {logger} : {}),
                    ...(now           !== undefined ? {now} : {})
                })
            }
        })
    } else if (!shellTransport) {
        Object.defineProperty(registryBridge, 'openWakeStream', {
            configurable: true,
            value       : (opts = {}) => {
                const offered = Object.keys(opts).filter(key => !OPEN_WAKE_STREAM_OPTIONS.includes(key));

                if (offered.length) {
                    throw new TypeError(`openWakeStream refuses option(s) '${offered.join("', '")}' — the capability owns destination, credentials, and transport; only observational options (${OPEN_WAKE_STREAM_OPTIONS.join(', ')}) project through`)
                }

                const {pollDigest, onWake, onTopic, onStateChange, logger, retryFloorMs, now} = opts;

                const authHeaders = () => ({
                    ...(bearerToken     ? {authorization: `Bearer ${bearerToken}`} : {}),
                    ...(mcAuthorization ? {'x-neo-mc-authorization': `Bearer ${mcAuthorization}`} : {})
                });

                // The catch-up truth lane's DEFAULT: the composed server's brokered digest poll on
                // the events origin, riding the SAME pinned fetch + header closure as the stream —
                // no mint crosses into the consumer or the pane. An explicit observational
                // `pollDigest` option (tests, alternate compositions) still overrides. A server
                // without the endpoint (or a refused poll) throws here and the consumer records the
                // honest `failed` catch-up observation with this reason — once per connection,
                // bounded, never a retry storm.
                const brokeredPollDigest = async ({subscriptionId, sinceLogId}) => {
                    const response = await fetchImpl(new URL('/fleet/events/digest', fleetUrl.origin).href, {
                        method : 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...authHeaders()
                        },
                        body: JSON.stringify({subscriptionId, sinceLogId})
                    });

                    let envelope = null;

                    try {
                        envelope = await response.json()
                    } catch {/* a body-less refusal (older server's 404 page) falls through to the status throw */}

                    if (!response.ok) {
                        throw new Error(envelope?.error || `digest poll unavailable: HTTP ${response.status}`)
                    }

                    if (envelope?.state !== FLEET_WIRE_RESPONSE_STATES.ok) {
                        throw new Error(envelope?.error || 'digest poll failed')
                    }

                    return envelope.result
                };

                return createFleetWakeStreamConsumer({
                    eventsUrl : new URL('/fleet/events', fleetUrl.origin).href,
                    fetchImpl,
                    authHeaders,
                    pollDigest: pollDigest !== undefined ? pollDigest : brokeredPollDigest,
                    ...(onWake        !== undefined ? {onWake} : {}),
                    ...(onTopic       !== undefined ? {onTopic} : {}),
                    ...(onStateChange !== undefined ? {onStateChange} : {}),
                    ...(logger        !== undefined ? {logger} : {}),
                    ...(retryFloorMs  !== undefined ? {retryFloorMs} : {}),
                    ...(now           !== undefined ? {now} : {})
                })
            }
        })
    }

    const openSeatStreamOptions = ['after', 'onEvent', 'sessionId'];

    if (shellTransport && typeof subscribeEvents === 'function') {
        Object.defineProperty(registryBridge, 'openSeatStream', {
            configurable: true,
            value       : (seatId, opts = {}) => {
                if (typeof seatId !== 'string' || !seatId.trim()) {
                    throw new TypeError('openSeatStream requires a non-empty seatId')
                }

                const offered = Object.keys(opts).filter(key => !openSeatStreamOptions.includes(key));

                if (offered.length) {
                    throw new TypeError(`openSeatStream refuses option(s) '${offered.join("', '")}' — the capability owns destination, credentials, and transport; only observational options (${openSeatStreamOptions.join(', ')}) project through`)
                }

                let closed = false;

                const
                    {after = 0, onEvent, sessionId = null} = opts,
                    unsubscribe                            = subscribeEvents(frame => {
                        if (!closed && frame?.kind === 'seat-stream' && typeof onEvent === 'function') {
                            onEvent(frame)
                        }
                    }, {after, seatId: seatId.trim(), ...(sessionId ? {sessionId} : {})});

                return {
                    close() {
                        if (closed) return;
                        closed = true;
                        unsubscribe?.()
                    }
                }
            }
        })
    } else if (!shellTransport) {
        let openBrowserSeatStreams = 0;

        Object.defineProperty(registryBridge, 'openSeatStream', {
            configurable: true,
            value       : (seatId, opts = {}) => {
                if (typeof seatId !== 'string' || !seatId.trim()) {
                    throw new TypeError('openSeatStream requires a non-empty seatId')
                }

                const offered = Object.keys(opts).filter(key => !openSeatStreamOptions.includes(key));

                if (offered.length) {
                    throw new TypeError(`openSeatStream refuses option(s) '${offered.join("', '")}' — the capability owns destination, credentials, and transport; only observational options (${openSeatStreamOptions.join(', ')}) project through`)
                }

                const
                    {after = 0, onEvent, sessionId = null} = opts,
                    trimmedSeatId                          = seatId.trim();

                if (openBrowserSeatStreams >= MAX_BROWSER_SEAT_STREAMS) {
                    let closed = false;

                    queueMicrotask(() => {
                        if (closed) return;

                        onEvent?.({
                            data      : {reason: BROWSER_SEAT_STREAM_LIMIT_REASON, status: 400},
                            event     : 'error',
                            id        : null,
                            kind      : 'seat-stream',
                            receivedAt: Date.now(),
                            seatId    : trimmedSeatId
                        })
                    });

                    return {
                        close() {
                            closed = true
                        }
                    }
                }

                openBrowserSeatStreams++;

                let released = false;

                const
                    release         = () => {
                        if (released) return;
                        released = true;
                        openBrowserSeatStreams--
                    },
                    abortController = new AbortController(),
                    query           = new URLSearchParams({after: String(after)});

                if (sessionId) query.set('sessionId', sessionId);

                const
                    streamUrl = new URL(`/fleet/seats/${encodeURIComponent(trimmedSeatId)}/stream?${query.toString()}`, fleetUrl.origin).href,
                    headers   = {
                        accept: 'text/event-stream',
                        ...(bearerToken ? {authorization: `Bearer ${bearerToken}`} : {})
                    };

                (async () => {
                    try {
                        const response = await fetchImpl(streamUrl, {headers, signal: abortController.signal});

                        if (abortController.signal.aborted) {
                            await response?.body?.cancel?.().catch(() => {});
                            return
                        }

                        if (!response?.ok || !response.body) {
                            await response?.body?.cancel?.().catch(() => {});
                            release();

                            if (!abortController.signal.aborted) {
                                onEvent?.({
                                    data      : {reason: `stream refused: HTTP ${response?.status ?? 0}`, status: response?.status ?? 0},
                                    event     : 'error',
                                    id        : null,
                                    kind      : 'seat-stream',
                                    receivedAt: Date.now(),
                                    seatId    : trimmedSeatId
                                })
                            }
                            return
                        }

                        const
                            decoder = new TextDecoder(),
                            reader  = response.body.getReader();

                        let buffer           = '',
                            disconnectReason = null,
                            sawTerminalEvent = false;

                        try {
                            for (;;) {
                                const {done, value} = await reader.read();

                                if (done || abortController.signal.aborted) break;

                                buffer += decoder.decode(value, {stream: true}).replace(/\r\n/g, '\n');

                                const parts = buffer.split('\n\n');

                                buffer = parts.pop() ?? '';

                                for (const block of parts) {
                                    if (abortController.signal.aborted) break;
                                    if (!block) continue;

                                    let event = 'message', id = null;
                                    const dataLines = [];

                                    for (const line of block.split('\n')) {
                                        if (!line || line.startsWith(':')) continue;

                                        const
                                            colon = line.indexOf(':'),
                                            field = colon === -1 ? line : line.slice(0, colon),
                                            val   = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');

                                        if (field === 'event') event = val || 'message';
                                        else if (field === 'id') id = val;
                                        else if (field === 'data') dataLines.push(val)
                                    }

                                    if (abortController.signal.aborted) break;

                                    if (dataLines.length === 0) {
                                        onEvent?.({data: null, event: 'heartbeat', id: null, kind: 'seat-stream', receivedAt: Date.now(), seatId: trimmedSeatId});
                                        continue
                                    }

                                    try {
                                        const parsed = JSON.parse(dataLines.join('\n'));

                                        if (event === 'replaced' || event === 'gap') {
                                            sawTerminalEvent = true;
                                            release()
                                        }

                                        onEvent?.({
                                            data      : parsed,
                                            event,
                                            id,
                                            kind      : 'seat-stream',
                                            receivedAt: Date.now(),
                                            seatId    : trimmedSeatId
                                        })
                                    } catch {/* skip malformed JSON frame */}

                                    if (sawTerminalEvent) break
                                }

                                if (abortController.signal.aborted || sawTerminalEvent) break
                            }
                        } catch (error) {
                            disconnectReason = error?.message || 'stream disconnected'
                        } finally {
                            await reader.cancel().catch(() => {});
                            release();

                            if (!abortController.signal.aborted && !sawTerminalEvent) {
                                onEvent?.({
                                    data      : {reason: disconnectReason || 'stream ended'},
                                    event     : 'closed',
                                    id        : null,
                                    kind      : 'seat-stream',
                                    receivedAt: Date.now(),
                                    seatId    : trimmedSeatId
                                })
                            }
                        }
                    } catch (error) {
                        release();

                        if (!abortController.signal.aborted) {
                            onEvent?.({
                                data      : {reason: error?.message || 'stream disconnected'},
                                event     : 'closed',
                                id        : null,
                                kind      : 'seat-stream',
                                receivedAt: Date.now(),
                                seatId    : trimmedSeatId
                            })
                        }
                    } finally {
                        release()
                    }
                })();

                return {
                    close() {
                        release();
                        abortController.abort()
                    }
                }
            }
        })
    }

    // An explicitly wired bridge (the ViewportController injector — Neural Link, tests, dev
    // tooling) marks `selected: true`: an empty registry from a deliberately chosen source renders
    // its TRUE zero state. The boot-default install remains unanswered until a source responds.
    Object.defineProperty(registryBridge, 'selected', {
        configurable: true,
        value       : selected
    });

    agentOS.fleet                = agentOS.fleet || {};
    agentOS.fleet.registryBridge = registryBridge;

    return registryBridge
}
