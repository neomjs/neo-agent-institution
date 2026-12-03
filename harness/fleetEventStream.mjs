import {containsSensitiveValue} from './fleetCapability.mjs';

/**
 * @module harness/fleetEventStream
 * @summary Main-process single SSE consumer and sanitized renderer broadcast hub for `GET /fleet/events`.
 *
 * Electron main owns the single class-1 authenticated SSE connection to the local Fleet bridge so
 * renderer windows never hold the bearer token or SSE URL.
 * Incoming SSE frames (`state`, `fleet-topic`, `wake`) are projected onto an allowlisted secret-free
 * schema, censused through {@link containsSensitiveValue}, and broadcast only to sender-validated
 * harness `WebContents` whose listeners are automatically detached on destroy, crash, or reload.
 */

/**
 * @summary Canonical IPC channel names for the read-only Fleet push subscription.
 * @type {Readonly<{event: String, subscribe: String, unsubscribe: String}>}
 */
export const FLEET_EVENT_CHANNELS = Object.freeze({
    event      : 'shell-fleet-event',
    subscribe  : 'shell-fleet-events-subscribe',
    unsubscribe: 'shell-fleet-events-unsubscribe'
});

/**
 * @summary Canonical invalidation topic names emitted by Brain `GET /fleet/events`.
 * @type {Readonly<String[]>}
 */
export const FLEET_EVENT_TOPICS = Object.freeze([
    'open-work',
    'roster',
    'questions',
    'activity',
    'health'
]);

/**
 * @summary Maximum silence window (ms) without bytes or keep-alive comments before an open stream
 * is treated as stalled, fallback polling is restored, and reconnect begins (> 3× Brain's 25 s heartbeat).
 * @type {Number}
 */
export const FLEET_EVENT_STALE_AFTER_MS = 90_000;

const
    DEFAULT_RETRY_FLOOR_MS = 2_000,
    MAX_BACKOFF_MS         = 30_000;

/**
 * @summary Incremental SSE frame parser splitting complete `\n\n` / `\r\n\r\n` events from a trailing partial buffer.
 * @param {String} buffer Raw decoded chunk stream accumulated so far.
 * @returns {{frames: Array<{event: String, data: String|null, retry: Number|null}>, rest: String}}
 */
export function parseSseFrames(buffer) {
    const
        normalized = buffer.replace(/\r\n/g, '\n'),
        parts      = normalized.split('\n\n'),
        rest       = parts.pop() ?? '',
        frames     = [];

    for (const block of parts) {
        if (!block) continue;

        let
            event     = 'message',
            retry     = null,
            dataLines = [];

        for (const rawLine of block.split('\n')) {
            if (!rawLine || rawLine.startsWith(':')) continue;

            const
                colon = rawLine.indexOf(':'),
                field = colon === -1 ? rawLine : rawLine.slice(0, colon),
                value = colon === -1 ? '' : rawLine.slice(colon + 1).replace(/^ /, '');

            if (field === 'event') {
                event = value || 'message'
            } else if (field === 'data') {
                dataLines.push(value)
            } else if (field === 'retry') {
                const parsed = Number.parseInt(value, 10);

                if (Number.isFinite(parsed) && parsed > 0) {
                    retry = parsed
                }
            }
        }

        frames.push({
            event,
            data : dataLines.length > 0 ? dataLines.join('\n') : null,
            retry
        })
    }

    return {frames, rest}
}

/**
 * @summary Builds the deduplicated non-empty protected secret list used by {@link containsSensitiveValue}.
 * @param {Array<*>} [values=[]]
 * @returns {String[]}
 * @private
 */
function normalizeProtectedValues(values = []) {
    return [...new Set((Array.isArray(values) ? values : [])
        .flatMap(value => typeof value === 'string' ? [value, value.trim()] : [])
        .filter(Boolean))]
}

/**
 * @summary Projects one outbound Fleet push frame onto the strict allowlisted scalar schema and
 * refuses fail-closed (`null`) if any protected secret appears in keys or values.
 * @param {*} frame Candidate `{kind: 'topic'|'state'|'wake', ...}` frame.
 * @param {Array<*>} [sensitiveValues=[]] Main-owned protected secret values.
 * @returns {Object|null}
 */
export function sanitizeFleetEventFrame(frame, sensitiveValues = []) {
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return null;

    let sanitized = null;

    if (frame.kind === 'topic') {
        if (typeof frame.topic !== 'string' || !frame.topic.trim()) return null;

        sanitized = {
            kind      : 'topic',
            topic     : frame.topic.trim(),
            revision  : Number.isInteger(frame.revision) ? frame.revision : null,
            observedAt: typeof frame.observedAt === 'string' && frame.observedAt ? frame.observedAt : null,
            changed   : frame.changed !== false,
            receivedAt: Number.isFinite(frame.receivedAt) ? frame.receivedAt : null
        }
    } else if (frame.kind === 'state') {
        sanitized = {
            kind          : 'state',
            alive         : frame.alive === true ? true : 'unknown',
            connected     : Boolean(frame.connected),
            armedForViewer: typeof frame.armedForViewer === 'boolean' ? frame.armedForViewer : null,
            reason        : typeof frame.reason === 'string' && frame.reason ? frame.reason : null,
            observedAt    : typeof frame.observedAt === 'string' && frame.observedAt ? frame.observedAt : null
        }
    } else if (frame.kind === 'wake') {
        const rawEnv = frame.envelope && typeof frame.envelope === 'object' && !Array.isArray(frame.envelope)
            ? frame.envelope
            : null;

        sanitized = {
            kind          : 'wake',
            subscriptionId: typeof frame.subscriptionId === 'string' && frame.subscriptionId ? frame.subscriptionId : null,
            envelope      : rawEnv
                ? {
                    eventId  : typeof rawEnv.eventId === 'string' ? rawEnv.eventId : null,
                    eventType: typeof rawEnv.eventType === 'string' ? rawEnv.eventType : null,
                    logId    : Number.isFinite(rawEnv.logId) ? rawEnv.logId : null,
                    emittedAt: typeof rawEnv.emittedAt === 'string' ? rawEnv.emittedAt : null
                }
                : null,
            receivedAt: Number.isFinite(frame.receivedAt) ? frame.receivedAt : null
        }
    } else if (frame.kind === 'heartbeat') {
        sanitized = {
            kind      : 'heartbeat',
            observedAt: typeof frame.observedAt === 'string' && frame.observedAt ? frame.observedAt : null,
            receivedAt: Number.isFinite(frame.receivedAt) ? frame.receivedAt : null
        }
    } else {
        return null
    }

    const protectedValues = normalizeProtectedValues(sensitiveValues);

    try {
        JSON.stringify(sanitized);

        if (protectedValues.length > 0 && containsSensitiveValue(sanitized, protectedValues)) {
            return null
        }
    } catch {
        return null
    }

    return sanitized
}

/**
 * @summary Creates the single Electron-main SSE consumer connected to `HARNESS_BRAIN` `GET /fleet/events`.
 *
 * Re-reads `{fleetPort, bearerToken}` via `getEndpoint()` before every connect attempt so Fleet
 * child restarts, port changes, and bearer rotations reconnect cleanly with bounded exponential backoff.
 * @param {Object} options
 * @param {Function} options.getEndpoint `() => Promise<{fleetPort: Number, bearerToken: String}|null> | Object|null`
 * @param {Function} [options.fetchImpl=globalThis.fetch] Injectable fetch transport for tests.
 * @param {Number} [options.retryFloorMs=2000] Initial reconnect backoff floor (ms).
 * @param {Number} [options.maxBackoffMs=30000] Upper bound for reconnect backoff (ms).
 * @param {Number} [options.staleAfterMs=90000] Silence timeout (ms) without bytes or keep-alive comments before fallback + reconnect.
 * @param {Function} [options.now=Date.now] Clock function.
 * @param {Function} [options.setTimeoutImpl=setTimeout] Injectable timer scheduler for tests.
 * @param {Function} [options.clearTimeoutImpl=clearTimeout] Injectable timer clearer for tests.
 * @param {Object} [options.logger=console] Logger.
 * @param {Function|null} [options.onEvent=null] Receives every normalized `{kind: 'topic'|'state'|'wake'|'heartbeat', ...}` frame.
 * @param {Function|null} [options.onStateChange=null] Receives normalized `{kind: 'state', ...}` frames on liveness changes.
 * @returns {{start: Function, stop: Function, reconnect: Function, getState: Function}}
 */
export function createFleetEventStream({
    getEndpoint,
    fetchImpl                   = globalThis.fetch,
    retryFloorMs: initialFloor  = DEFAULT_RETRY_FLOOR_MS,
    maxBackoffMs                = MAX_BACKOFF_MS,
    staleAfterMs                = FLEET_EVENT_STALE_AFTER_MS,
    now                         = Date.now,
    setTimeoutImpl              = setTimeout,
    clearTimeoutImpl            = clearTimeout,
    logger                      = console,
    onEvent                     = null,
    onStateChange               = null
} = {}) {
    if (typeof getEndpoint !== 'function' || typeof fetchImpl !== 'function') {
        throw new TypeError('createFleetEventStream requires getEndpoint and fetchImpl')
    }

    let
        stopped          = true,
        epoch            = 0,
        connected        = false,
        alive            = 'unknown',
        armedForViewer   = null,
        reason           = 'shell fleet push stream not started',
        observedAt       = null,
        lastActivityAt   = null,
        retryFloorMs     = initialFloor,
        consecutiveDrops = 0,
        abortController  = null,
        activeReader     = null,
        silenceTimer     = null,
        sleepTimer       = null,
        sleepResolve     = null;

    function snapshotState() {
        if (!stopped && connected && alive === true && lastActivityAt !== null && Number.isFinite(staleAfterMs) && staleAfterMs > 0) {
            const age = now() - lastActivityAt;

            if (age > staleAfterMs) {
                return {
                    kind          : 'state',
                    alive         : 'unknown',
                    connected     : false,
                    armedForViewer: null,
                    reason        : `shell fleet push silent for ${Math.round(age / 1000)}s — liveness unconfirmed; poll remains the truth lane`,
                    observedAt    : new Date(now()).toISOString()
                }
            }
        }

        return {
            kind: 'state',
            alive,
            connected,
            armedForViewer,
            reason,
            observedAt
        }
    }

    function clearSilenceTimer() {
        if (silenceTimer !== null) {
            clearTimeoutImpl(silenceTimer);
            silenceTimer = null
        }
    }

    function armSilenceTimer(myEpoch) {
        clearSilenceTimer();

        if (stopped || myEpoch !== epoch || !Number.isFinite(staleAfterMs) || staleAfterMs <= 0) return;

        silenceTimer = setTimeoutImpl(() => {
            silenceTimer = null;

            if (stopped || myEpoch !== epoch || !connected) return;

            const ageMs = lastActivityAt === null ? staleAfterMs : Math.max(staleAfterMs, now() - lastActivityAt);

            publishState({
                alive         : 'unknown',
                connected     : false,
                armedForViewer: null,
                reason        : `shell fleet push silent for ${Math.max(1, Math.round(ageMs / 1000))}s — reconnecting; poll remains the truth lane`,
                observedAt    : new Date(now()).toISOString()
            });

            try {
                abortController?.abort()
            } catch {/* aborting a stalled stream is best-effort */}

            try {
                activeReader?.cancel()?.catch?.(() => {})
            } catch {/* cancelling a stalled reader is best-effort */}
        }, staleAfterMs);
        silenceTimer?.unref?.()
    }

    function emitEvent(frame) {
        if (typeof onEvent === 'function') {
            try {
                onEvent(frame)
            } catch (error) {
                logger.warn?.(`[fleetEventStream] onEvent observer failed: ${error?.message ?? error}`)
            }
        }
    }

    function publishState(next) {
        const
            changed = next.alive !== alive ||
                next.connected !== connected ||
                next.armedForViewer !== armedForViewer ||
                next.reason !== reason;

        alive          = next.alive;
        connected      = next.connected;
        armedForViewer = next.armedForViewer;
        reason         = next.reason;
        observedAt     = next.observedAt ?? new Date(now()).toISOString();

        if (!changed) return;

        const stateFrame = snapshotState();

        if (typeof onStateChange === 'function') {
            try {
                onStateChange(stateFrame)
            } catch (error) {
                logger.warn?.(`[fleetEventStream] onStateChange observer failed: ${error?.message ?? error}`)
            }
        }

        emitEvent(stateFrame)
    }

    function observeFrame(frame) {
        const stamp = now();

        if (frame.retry) {
            retryFloorMs = Math.max(frame.retry, initialFloor)
        }

        if (frame.data === null) {
            if (alive === true && connected) {
                emitEvent({
                    kind      : 'heartbeat',
                    observedAt: new Date(stamp).toISOString(),
                    receivedAt: stamp
                })
            }
            return
        }

        let payload;

        try {
            payload = JSON.parse(frame.data)
        } catch {
            return
        }

        if (frame.event === 'state') {
            const armed = typeof payload?.armedForViewer === 'boolean' ? payload.armedForViewer : null;

            consecutiveDrops = 0;

            publishState({
                alive         : true,
                connected     : true,
                armedForViewer: armed,
                reason        : armed === true
                    ? 'shell fleet push stream connected · armed for this viewer'
                    : `shell fleet push stream connected${payload?.reason ? ` · ${payload.reason}` : ''}`,
                observedAt    : new Date(stamp).toISOString()
            })
        } else if (frame.event === 'fleet-topic' && typeof payload?.topic === 'string' && payload.topic) {
            emitEvent({
                kind      : 'topic',
                topic     : payload.topic,
                revision  : Number.isInteger(payload.revision) ? payload.revision : null,
                observedAt: typeof payload.observedAt === 'string' ? payload.observedAt : new Date(stamp).toISOString(),
                changed   : payload.changed !== false,
                receivedAt: stamp
            })
        } else if (frame.event === 'wake') {
            emitEvent({
                kind          : 'wake',
                subscriptionId: typeof payload?.subscriptionId === 'string' ? payload.subscriptionId : null,
                envelope      : payload?.envelope ?? null,
                receivedAt    : stamp
            })
        }
    }

    function wakeSleep() {
        if (sleepTimer) {
            clearTimeout(sleepTimer);
            sleepTimer = null
        }

        if (sleepResolve) {
            const resolve = sleepResolve;

            sleepResolve = null;
            resolve()
        }
    }

    async function connectOnce(myEpoch) {
        const endpoint = await getEndpoint();

        if (stopped || myEpoch !== epoch) return;

        if (!endpoint || !Number.isInteger(endpoint.fleetPort) || endpoint.fleetPort < 1 || endpoint.fleetPort > 65535 || typeof endpoint.bearerToken !== 'string' || !endpoint.bearerToken) {
            publishState({
                alive         : 'unknown',
                connected     : false,
                armedForViewer: null,
                reason        : 'shell fleet push waiting for Fleet transport readiness'
            });
            return
        }

        abortController = new AbortController();

        const response = await fetchImpl(`http://127.0.0.1:${endpoint.fleetPort}/fleet/events`, {
            headers: {
                accept       : 'text/event-stream',
                Authorization: `Bearer ${endpoint.bearerToken}`
            },
            signal: abortController.signal
        });

        if (stopped || myEpoch !== epoch) return;

        if (!response.ok || !response.body) {
            publishState({
                alive         : 'unknown',
                connected     : false,
                armedForViewer: null,
                reason        : `shell fleet push refused: HTTP ${response.status}`
            });
            return
        }

        lastActivityAt = now();

        publishState({
            alive         : 'unknown',
            connected     : true,
            armedForViewer: null,
            reason        : 'shell fleet push open, state handshake pending'
        });
        armSilenceTimer(myEpoch);

        const
            decoder = new TextDecoder(),
            reader  = response.body.getReader();

        activeReader = reader;

        let buffer = '';

        try {
            for (;;) {
                const {value, done} = await reader.read();

                if (done || stopped || myEpoch !== epoch) break;

                if (value && value.byteLength > 0) {
                    lastActivityAt = now();
                    armSilenceTimer(myEpoch)
                }

                buffer += decoder.decode(value, {stream: true});

                const {frames, rest} = parseSseFrames(buffer);

                buffer = rest;
                frames.forEach(observeFrame)
            }

            if (!stopped && myEpoch === epoch && connected) {
                publishState({
                    alive         : 'unknown',
                    connected     : false,
                    armedForViewer: null,
                    reason        : 'shell fleet push disconnected (stream ended) — poll remains the truth lane'
                })
            }
        } catch (error) {
            if (!stopped && myEpoch === epoch && connected) {
                publishState({
                    alive         : 'unknown',
                    connected     : false,
                    armedForViewer: null,
                    reason        : `shell fleet push disconnected (${error?.message ?? error}) — poll remains the truth lane`
                })
            }
        } finally {
            clearSilenceTimer();
            if (activeReader === reader) activeReader = null;
            try {
                await reader.cancel()
            } catch {/* teardown of an already-closed reader is best-effort */}
        }
    }

    async function runLoop(myEpoch) {
        while (!stopped && myEpoch === epoch) {
            try {
                await connectOnce(myEpoch)
            } catch (error) {
                if (!stopped && myEpoch === epoch) {
                    publishState({
                        alive         : 'unknown',
                        connected     : false,
                        armedForViewer: null,
                        reason        : `shell fleet push disconnected (${error?.message ?? error}) — poll remains the truth lane`
                    })
                }
            }

            if (stopped || myEpoch !== epoch) return;

            consecutiveDrops++;

            const backoff = Math.min(retryFloorMs * Math.max(1, 2 ** (consecutiveDrops - 1)), maxBackoffMs);

            await new Promise(resolve => {
                sleepResolve = resolve;
                sleepTimer   = setTimeout(() => {
                    sleepTimer   = null;
                    sleepResolve = null;
                    resolve()
                }, backoff);
                sleepTimer.unref?.()
            })
        }
    }

    return {
        /** @summary Starts the single main-process SSE connection loop. Idempotent. */
        start() {
            if (!stopped) return;

            stopped = false;
            epoch++;
            runLoop(epoch).catch(error => {
                logger.warn?.(`[fleetEventStream] loop exited unexpectedly: ${error?.message ?? error}`)
            })
        },

        /** @summary Stops the SSE loop and aborts any active socket or backoff timer. Idempotent. */
        stop() {
            if (stopped) return;

            stopped = true;
            epoch++;
            clearSilenceTimer();
            wakeSleep();

            try {
                abortController?.abort()
            } catch {/* aborting a settled request is a no-op */}

            publishState({
                alive         : 'unknown',
                connected     : false,
                armedForViewer: null,
                reason        : 'shell fleet push stopped'
            })
        },

        /** @summary Interrupts any active socket or backoff wait to reconnect immediately (e.g. after Fleet respawn). */
        reconnect() {
            if (stopped) {
                this.start();
                return
            }

            epoch++;
            consecutiveDrops = 0;
            clearSilenceTimer();
            wakeSleep();

            try {
                abortController?.abort()
            } catch {/* aborting a settled request is a no-op */}

            runLoop(epoch).catch(error => {
                logger.warn?.(`[fleetEventStream] reconnect loop exited unexpectedly: ${error?.message ?? error}`)
            })
        },

        /** @summary Returns the current normalized stream state envelope. */
        getState: snapshotState
    }
}

/**
 * @summary Tracks sender-validated renderer `WebContents` subscribers and broadcasts sanitized
 * Fleet push frames fail-closed over {@link FLEET_EVENT_CHANNELS.event}.
 *
 * Every subscriber is automatically detached on `destroyed`, `render-process-gone`, and top-frame
 * navigation so listeners never leak across renderer reloads or crashes.
 * @param {Object} options
 * @param {Function} options.isTrustedSender Validates an Electron IPC event's `senderFrame`.
 * @param {Function} [options.getProtectedValues] Returns main's active protected secrets for census checks.
 * @param {Function} [options.getState] Returns the stream's current state frame for initial subscribe replies.
 * @param {Object} [options.logger=console]
 * @returns {{subscribe: Function, unsubscribe: Function, broadcast: Function, dispose: Function, readonly subscriberCount: Number}}
 */
export function createFleetEventHub({
    isTrustedSender,
    getProtectedValues = () => [],
    getState           = () => null,
    logger             = console
} = {}) {
    if (typeof isTrustedSender !== 'function') {
        throw new TypeError('createFleetEventHub requires isTrustedSender')
    }

    const subscribers = new Map();

    function detach(sender) {
        const cleanup = subscribers.get(sender);

        if (!cleanup) return;

        subscribers.delete(sender);

        try {
            cleanup()
        } catch {/* detaching from a destroyed WebContents is best-effort */}
    }

    function attach(sender) {
        if (!sender || subscribers.has(sender) || sender.isDestroyed?.()) return;

        const
            onGone = () => detach(sender),
            onNav  = (_event, _url, isInPlace, isMainFrame) => {
                if (isMainFrame !== false && isInPlace !== true) {
                    detach(sender)
                }
            };

        sender.once?.('destroyed', onGone);
        sender.on?.('render-process-gone', onGone);
        sender.on?.('did-start-navigation', onNav);

        subscribers.set(sender, () => {
            sender.removeListener?.('destroyed', onGone);
            sender.removeListener?.('render-process-gone', onGone);
            sender.removeListener?.('did-start-navigation', onNav)
        })
    }

    return {
        /**
         * @summary Registers a trusted renderer frame for push frames and returns the current sanitized stream state.
         * @param {Object} event Electron IPC invoke event.
         * @returns {{ok: Boolean, reason?: String, state?: Object|null}}
         */
        subscribe(event) {
            if (!isTrustedSender(event)) {
                return {ok: false, reason: 'fleet-events: untrusted shell sender'}
            }

            attach(event.sender);

            const current = getState?.();

            return {
                ok   : true,
                state: current ? sanitizeFleetEventFrame(current, getProtectedValues()) : null
            }
        },

        /**
         * @summary Detaches a trusted renderer frame from push frames.
         * @param {Object} event Electron IPC invoke event.
         * @returns {{ok: Boolean, reason?: String}}
         */
        unsubscribe(event) {
            if (!isTrustedSender(event)) {
                return {ok: false, reason: 'fleet-events: untrusted shell sender'}
            }

            detach(event.sender);
            return {ok: true}
        },

        /**
         * @summary Sanitizes and broadcasts one frame to all live trusted subscribers. Drops fail-closed on secret match.
         * @param {Object} frame
         * @returns {{delivered: Number, dropped: Boolean}}
         */
        broadcast(frame) {
            const safeFrame = sanitizeFleetEventFrame(frame, getProtectedValues());

            if (!safeFrame) {
                logger.warn?.('[fleetEventHub] dropped malformed or secret-bearing push frame');
                return {delivered: 0, dropped: true}
            }

            let delivered = 0;

            for (const sender of [...subscribers.keys()]) {
                if (sender.isDestroyed?.()) {
                    detach(sender);
                    continue
                }

                try {
                    sender.send(FLEET_EVENT_CHANNELS.event, safeFrame);
                    delivered++
                } catch {
                    detach(sender)
                }
            }

            return {delivered, dropped: false}
        },

        /** @summary Detaches every subscriber at shutdown. */
        dispose() {
            for (const sender of [...subscribers.keys()]) {
                detach(sender)
            }
        },

        get subscriberCount() {
            return subscribers.size
        }
    }
}
