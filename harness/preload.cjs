const {contextBridge, ipcRenderer} = require('electron');

const fleetEventListeners = new Set();
const seatStreamListeners = new Map();
let lastFleetEventState = null;
let ipcEventHookAttached = false;
let seatStreamSeq = 0;

/**
 * @summary Dispatches one sanitized main-process Fleet push or scoped seat-stream frame to local renderer listeners.
 * @param {*} _event
 * @param {Object} frame
 */
function onShellFleetEvent(_event, frame) {
    if (frame?.kind === 'seat-stream') {
        const entry = seatStreamListeners.get(frame.subscriptionId);

        if (entry) {
            try {
                entry.listener(frame)
            } catch {/* a consumer fault never tears down the shell push subscription */}
        }
        return
    }

    if (frame?.kind === 'state') {
        lastFleetEventState = frame
    }

    fleetEventListeners.forEach(listener => {
        try {
            listener(frame)
        } catch {/* a consumer fault never tears down the shell push subscription */}
    })
}

/**
 * @summary Ensures the single shared `shell-fleet-event` IPC listener is attached while any listener is active.
 */
function ensureShellFleetEventListener() {
    if (!ipcEventHookAttached) {
        ipcEventHookAttached = true;
        ipcRenderer.on('shell-fleet-event', onShellFleetEvent)
    }
}

/**
 * @summary Detaches the shared `shell-fleet-event` IPC listener once neither global nor seat-stream listeners remain.
 */
function releaseShellFleetEventListenerIfIdle() {
    if (ipcEventHookAttached && fleetEventListeners.size === 0 && seatStreamListeners.size === 0) {
        ipcEventHookAttached = false;
        ipcRenderer.removeListener('shell-fleet-event', onShellFleetEvent)
    }
}

/**
 * @summary Subscribes to main-owned sanitized Fleet push events or, when `options.seatId` is
 * provided, one scoped per-seat ACP SSE stream over the same preload bridge (ADR 0034 §2.3 item 12).
 * @param {Function} listener Receives `{kind: 'topic'|'state'|'wake'|'seat-stream', ...}` envelopes.
 * @param {Object}   [options] Optional `{seatId, after, sessionId}` for a scoped seat stream.
 * @returns {Function} Idempotent unsubscribe closure.
 */
function subscribeFleetEvents(listener, options) {
    if (typeof listener !== 'function') {
        throw new TypeError('subscribeFleetEvents requires a listener function')
    }

    if (options && typeof options === 'object' && options.seatId !== undefined) {
        const
            subscriptionId = `seat-stream-${++seatStreamSeq}`,
            payload        = {
                subscriptionId,
                seatId: options.seatId,
                ...(options.after !== undefined ? {after: options.after} : {}),
                ...(options.sessionId ? {sessionId: options.sessionId} : {})
            };

        seatStreamListeners.set(subscriptionId, {listener, seatId: options.seatId});
        ensureShellFleetEventListener();

        ipcRenderer.invoke('shell-fleet-events-subscribe', payload)
            .then(reply => {
                if (reply && reply.ok === false && seatStreamListeners.has(subscriptionId)) {
                    try {
                        listener({
                            kind          : 'seat-stream',
                            subscriptionId,
                            seatId        : options.seatId,
                            event         : 'error',
                            id            : null,
                            data          : {reason: reply.reason ?? 'refused', ...(reply.status !== undefined ? {status: reply.status} : {})},
                            receivedAt    : Date.now()
                        })
                    } catch {/* consumer fault stays local */}
                }
            })
            .catch(error => {
                if (seatStreamListeners.has(subscriptionId)) {
                    try {
                        listener({
                            kind          : 'seat-stream',
                            subscriptionId,
                            seatId        : options.seatId,
                            event         : 'error',
                            id            : null,
                            data          : {reason: error?.message || 'seat-stream subscribe failed'},
                            receivedAt    : Date.now()
                        })
                    } catch {/* consumer fault stays local */}
                }
            });

        let active = true;

        return () => {
            if (!active) return;

            active = false;
            seatStreamListeners.delete(subscriptionId);
            releaseShellFleetEventListenerIfIdle();
            ipcRenderer.invoke('shell-fleet-events-unsubscribe', {subscriptionId}).catch(() => {})
        }
    }

    const wasEmpty = fleetEventListeners.size === 0;

    fleetEventListeners.add(listener);

    if (wasEmpty) {
        ensureShellFleetEventListener();
        ipcRenderer.invoke('shell-fleet-events-subscribe')
            .then(reply => {
                if (reply?.ok && reply.state) {
                    lastFleetEventState = reply.state;

                    if (fleetEventListeners.has(listener)) {
                        try {
                            listener(reply.state)
                        } catch {/* consumer fault stays local */}
                    }
                }
            })
            .catch(() => {})
    } else if (lastFleetEventState) {
        const snapshot = lastFleetEventState;

        Promise.resolve().then(() => {
            if (fleetEventListeners.has(listener)) {
                try {
                    listener(snapshot)
                } catch {/* consumer fault stays local */}
            }
        })
    }

    let active = true;

    return () => {
        if (!active) return;

        active = false;
        fleetEventListeners.delete(listener);

        if (fleetEventListeners.size === 0) {
            lastFleetEventState = null;
            releaseShellFleetEventListenerIfIdle();
            ipcRenderer.invoke('shell-fleet-events-unsubscribe').catch(() => {})
        }
    }
}

// The ONE capability surface every shell window gets (the Electron-shell ADR §2.3.4 —
// ticket-ref-ok: this preload IS that contract's implementation): named, allowlisted affordances
// only — never ipcRenderer raw, never Node. Deliberately minimal in the shell skeleton:
// capabilities land with their consuming leaves (E5 carries the contract; additions amend the
// shell ADR §2.3 first).
contextBridge.exposeInMainWorld('neoShell', {
    // The plane-attach broker (§2.3.8): main prompts for the PAT itself or probes the stored one, so no
    // request or reply ever carries it.
    attachPlane : request => ipcRenderer.invoke('shell-plane-attach', request),
    // Pull-shaped whole-Brain health from the lifecycle owner. Consumers that render this answer
    // must re-read it for as long as they render (interval is leaf property).
    brainHealth : () => ipcRenderer.invoke('brain-health'),
    fleetRequest: request => ipcRenderer.invoke('fleet-request', request),
    planeStatus : () => ipcRenderer.invoke('shell-plane-status'),
    probePlane  : () => ipcRenderer.invoke('shell-plane-probe'),
    // Runs a boot the plane refused for a reason that is not the credential's again, with the stored
    // record: no prompt, no relaunch (§2.3.8).
    retryPlane  : () => ipcRenderer.invoke('shell-plane-retry'),
    // The tenant's declared external peers (§2.3.13): pull-shaped, plain data the tenant wrote.
    externalPeers: () => ipcRenderer.invoke('shell-external-peers'),
    // Seat durable-id transition, independent of the Fleet child's availability.
    seatRenameApply: request => ipcRenderer.invoke('shell-seat-rename-apply', request),
    seatRenamePlan : request => ipcRenderer.invoke('shell-seat-rename-plan', request),
    // Installation placement (ADR 0034 item 11), independent of the Fleet child's availability.
    seatRootStatus : () => ipcRenderer.invoke('shell-seat-root-status'),
    seatRootPlan   : () => ipcRenderer.invoke('shell-seat-root-plan'),
    seatRootConsent: request => ipcRenderer.invoke('shell-seat-root-consent', request),
    // The first-run setup broker (the setup card's Create door): every reply is the recipe's own
    // JSON, main runs the host effects through the Brain's host-effect module, and a credential is
    // asked for in main's window — the reply names the kept file's path only, never a value.
    setupAnswer         : request => ipcRenderer.invoke('shell-setup-answer', request),
    setupConnect        : () => ipcRenderer.invoke('shell-setup-connect'),
    setupCredential     : request => ipcRenderer.invoke('shell-setup-credential', request),
    setupEffect         : request => ipcRenderer.invoke('shell-setup-effect', request),
    setupEvaluate       : request => ipcRenderer.invoke('shell-setup-evaluate', request),
    setupOpenDocker     : request => ipcRenderer.invoke('shell-setup-open-docker', {action: request?.action}),
    setupPresets        : () => ipcRenderer.invoke('shell-setup-presets'),
    setupProbe          : () => ipcRenderer.invoke('shell-setup-probe'),
    shellVersion        : process.versions.electron,
    subscribeFleetEvents,
    verifyPlane         : () => ipcRenderer.invoke('shell-plane-verify')
});

/**
 * Reports renderer failures over a private, sender-validated diagnostic channel.
 * @summary Makes the smoke verdict fail on uncaught errors and unhandled promise rejections.
 * @param {String} type
 * @param {*} error
 */
function reportRuntimeError(type, error) {
    ipcRenderer.send('shell-runtime-error', {
        message: String(error?.message ?? error?.reason ?? error ?? 'unknown renderer error'),
        type
    })
}

window.addEventListener('error', event => reportRuntimeError('error', event.error ?? event.message));
window.addEventListener('unhandledrejection', event => reportRuntimeError('unhandledrejection', event.reason));

const
    // how long a cold roster (no answer yet) may stay cold before the first-paint report calls it
    // cold: a plane that answers inside the window lands as the answer it is, the plain smoke
    // (no plane spawned) reports its honest cold paint once the window elapsed
    COLD_SETTLE_MS         = 10000,
    FIRST_PAINT_TIMEOUT_MS = 60000,
    TOUR_CONTROL_SELECTOR  = [
        '.fm-fleet-cockpit .fm-fusion-tour',
        '.fm-fleet-cockpit .fm-tour-caption'
    ].join(', ');

/**
 * Tests whether a product marker participates in the visible first paint.
 * @summary Keeps DOM-resident hidden cockpit content out of the product witness.
 * @param {Element} element
 * @returns {Boolean}
 */
function isElementVisible(element) {
    const style = window.getComputedStyle(element);

    return style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        element.getClientRects().length > 0
}

/**
 * Adapter states a cockpit head can render, as `is-<state>` classes (`FleetGrid.mjs` renders
 * `is-${adapterState}`; `FleetCockpit` starts `cold` and promotes on a capability answer).
 * @type {String[]}
 */
const ADAPTER_STATES = ['live', 'cold', 'stale', 'degraded', 'partial'];

/**
 * @summary Resolves the single adapter state a class list advertises, or `unknown`.
 *
 * Mirrors `adapterWitness.resolveAdapterState`. The duplication is forced, not chosen: this file is
 * CommonJS because Electron cannot load an ESM preload in a sandboxed renderer, so it cannot import the
 * ESM module. A spec asserts the two state lists stay identical.
 * @param {Object} classList
 * @returns {String}
 */
function resolveAdapterStateFromClassList(classList) {
    const matched = ADAPTER_STATES.filter(state => classList.contains(`is-${state}`));

    return matched.length === 1 ? matched[0] : 'unknown';
}

/**
 * @summary Reports which adapter state a cockpit head is actually rendering, plus its label text.
 *
 * Scoped selectors were the defect this replaces: reading `.fm-fleet-head.is-cold .fm-fleet-stale`
 * can only ever observe the ONE state we do not want to ship. A promoted (live) cockpit made that
 * selector match nothing and the field reported `null` — indistinguishable from a broken selector or
 * an absent cockpit, so the witness could not report success at all, only failure. The state is now
 * read from the element and returned as data, which makes `live` a positive observation and keeps
 * absence distinct from every rendered state.
 * @param {String} headSelector  The adapter head carrying the `is-<state>` class.
 * @param {String} labelSelector The label inside that head.
 * @returns {{state: String|null, label: String|null}} `state` is `null` only when the head is absent.
 */
function readAdapterHead(headSelector, labelSelector) {
    const head = document.querySelector(headSelector);

    if (!head) return {state: null, label: null};

    return {
        // EXACTLY ONE known class, or `unknown`. First-match resolution reported a confident answer
        // about a contradictory DOM: a head carrying `is-live is-cold` resolved to whichever state
        // sat earlier in the list. Ambiguity and unrecognised-state now share the same fail-closed
        // outcome — not ready, not conclusive.
        state: resolveAdapterStateFromClassList(head.classList),
        label: head.querySelector(labelSelector)?.textContent?.trim() ?? null
    }
}

/**
 * Reads the product-owned DOM markers needed by the packaged first-paint contract.
 * @summary Produces a bounded semantic snapshot without exposing page state or transport to the renderer.
 * @returns {Object}
 */
function collectFirstPaintSnapshot() {
    const
        cards      = [...document.querySelectorAll('.fm-fleet-cockpit .fm-agent-card')],
        cockpit    = document.querySelector('.fm-fleet-cockpit'),
        cta        = document.querySelector('.fm-fleet-cockpit .fm-fleet-empty-cta'),
        rosterHead = readAdapterHead('.fm-fleet-cockpit .fm-fleet-head', '.fm-fleet-stale'),
        streamHead = readAdapterHead('.fm-fleet-cockpit .fm-stream-head', '.fm-stream-state');

    return {
        activityLabel   : streamHead.label,
        cardCount       : cards.filter(isElementVisible).length,
        cockpitVisible  : Boolean(cockpit && isElementVisible(cockpit)),
        // the roster's own empty state: a live answer with no agents renders the CTA, a cold roster
        // (no answer yet) hides it — a visible CTA is an ANSWER, never a paint of nothing
        emptyCta        : Boolean(cta && isElementVisible(cta)),
        rosterLabel     : rosterHead.label,
        rosterState     : rosterHead.state,
        streamState     : streamHead.state,
        tourControlCount: document.querySelectorAll(TOUR_CONTROL_SELECTOR).length
    }
}

// Boot reporter (smoke + diagnostics): polls the DOM (the preload world shares the DOM, never
// page JS state) and reports ONCE when the harness app has mounted. Note for the next author:
// webContents.executeJavaScript wedges on this SharedWorker-heavy page — preload+IPC is the
// reliable observation channel (the shell ADR spike's reporting pattern).
const t0 = Date.now();

const timer = setInterval(() => {
    const
        mounted  = document.querySelectorAll('[class*="neo-"]').length,
        viewport = document.querySelector('[id^="neo-vnode-"], .neo-viewport');

    if (mounted > 10) {
        clearInterval(timer);
        ipcRenderer.send('shell-boot-report', {
            bootMs    : Date.now() - t0,
            mounted,
            viewportId: viewport?.id ?? null
        })
    } else if (Date.now() - t0 > 30000) {
        clearInterval(timer);
        ipcRenderer.send('shell-boot-report', {bootMs: null, mounted, timedOut: true})
    }
}, 250);

// Separate from generic boot: the product receipt waits for the exact cold-first-paint semantics,
// while popup/shared-heap boot reports remain fast even if a later window has already promoted live.
const firstPaintTimer = setInterval(function reportFirstPaint() {
    const
        elapsed  = Date.now() - t0,
        snapshot = collectFirstPaintSnapshot(),
        // Ready = the cockpit rendered RECOGNISED adapter heads, in ANY honest state. Pinning one
        // state's labels here meant a cockpit wired to the live fleet could never become ready: it
        // would wait out the full timeout and report `timedOut: true`, so the product receipt was
        // reachable only while the product was unfinished. Label-vs-state AGREEMENT is judged by the
        // shell, which owns the verdict — the preload only observes. `tourControlCount === 0` stays:
        // the receipt is for the product first paint, not a demo tour.
        //
        // The roster's ANSWER is what the product receipt is for: real cards, or the empty CTA a live
        // empty answer renders. Nothing is seeded any more, so a cold roster (no answer yet) is
        // reported only once it has stayed cold past the settle window — the plain smoke, which
        // spawns no plane, paints cold and says so; a plane that answers inside the window lands as
        // the answer it is.
        // An empty answer and its header class can arrive in separate DOM updates.
        rosterAnswered = snapshot.cardCount > 0 || (snapshot.emptyCta && snapshot.rosterState !== 'cold'),
        ready    = snapshot.cockpitVisible &&
            (rosterAnswered || (snapshot.rosterState === 'cold' && !snapshot.emptyCta && elapsed >= COLD_SETTLE_MS)) &&
            snapshot.rosterState !== null && snapshot.rosterState !== 'unknown' &&
            snapshot.streamState !== null && snapshot.streamState !== 'unknown' &&
            snapshot.tourControlCount === 0,
        timedOut = elapsed > FIRST_PAINT_TIMEOUT_MS;

    if (ready || timedOut) {
        clearInterval(firstPaintTimer);
        ipcRenderer.send('shell-first-paint-report', {
            ...snapshot,
            rendererFirstPaintMs: ready ? elapsed : null,
            timedOut
        })
    }
}, 250);
