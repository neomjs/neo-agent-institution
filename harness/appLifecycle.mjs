// The Electron app-lifecycle owner: the organism outlives its windows.
// Electron objects stay injected so this state machine is testable from the repository's root
// unit runner, which deliberately does not install the harness-local Electron dependency.

export const BRAIN_STATES = Object.freeze(['running', 'degraded', 'stopped']);

/**
 * The start argument that names the cockpit's first route. Only a relaunch of this shell sets it.
 * @type {String}
 */
const START_ROUTE_ARGUMENT = '--cockpit-route=';

/**
 * @summary The arguments a relaunch starts the shell with: the ones it runs with, without the route of an earlier
 * relaunch, and the route this one names.
 * @param {String[]} argv `process.argv`
 * @param {String|null} [route=null]
 * @returns {String[]}
 */
export function relaunchArguments(argv, route = null) {
    return [
        ...argv.slice(1).filter(argument => !argument.startsWith(START_ROUTE_ARGUMENT)),
        ...(route ? [START_ROUTE_ARGUMENT + route] : [])
    ]
}

/**
 * @summary The URL hash the first cockpit window opens with, or an empty string for its first page.
 * @param {String[]} argv `process.argv`
 * @returns {String}
 */
export function startRouteHash(argv) {
    const route = argv.find(argument => argument.startsWith(START_ROUTE_ARGUMENT))?.slice(START_ROUTE_ARGUMENT.length) ?? '';

    return /^(\/[a-z-]+)+$/.test(route) ? `#${route}` : ''
}

const brainStates = new Set(BRAIN_STATES);

// Severity encodes the supersession rule: an owned-child fault outranks every window-scoped or
// readiness cause, mirroring settleBrainBoot's `up && !brainFaulted` vote.
const CAUSE_SEVERITY = Object.freeze({
    'boot-not-ready'          : 1,
    'cockpit-closed'          : 1,
    'cockpit-destroyed'       : 1,
    'organism-beside-plane'   : 1,
    'owned-child-termination' : 2,
    'plane-credential-refused': 1,
    'plane-identity-changed'  : 1,
    'plane-not-a-plane'       : 1,
    'plane-refused'           : 1,
    'plane-unreachable'       : 1,
    'render-process-gone'     : 1
});

/**
 * @summary Creates the one shell owner for the retained cockpit, tray truth, and Brain teardown.
 * @param {Object} options
 * @param {Electron.App|import('node:events').EventEmitter} options.app Electron app or a test fake.
 * @param {Function} [options.isValidRecoveryUrl] Validates the main-frame URL landed by a cockpit recovery load.
 * @param {Number} [options.maxRendererRecoveries=3] Max cockpit auto-reloads inside the rolling window.
 * @param {Function} [options.now] Clock returning epoch milliseconds for crash-loop windowing.
 * @param {Function} [options.onRendererGone] Receives structured renderer-exit and recovery telemetry.
 * @param {Function} [options.onTeardownError] Receives an unexpected teardown rejection.
 * @param {Function} [options.onTeardownSettled] Receives the single settled teardown report.
 * @param {Function|null} [options.recoverCockpit=null] Optional `(win) => Promise|void` recovery hook; defaults to `win.webContents.reload()`.
 * @param {Number} [options.rendererRecoveryWindowMs=300000] Rolling window in ms for crash-loop detection.
 * @param {Boolean} [options.smokeMode=false] Keeps smoke terminal: no tray and no retained window.
 * @param {Function} options.teardownBrain Settles teardown of only the Brain children we own.
 * @returns {Object}
 */
export function createAppLifecycle({
    app,
    isValidRecoveryUrl       = url => typeof url !== 'string' || !url.startsWith('chrome-error://'),
    maxRendererRecoveries    = 3,
    now                      = () => Date.now(),
    onRendererGone           = () => {},
    onTeardownError          = () => {},
    onTeardownSettled        = () => {},
    recoverCockpit           = null,
    rendererRecoveryWindowMs = 5 * 60 * 1000,
    smokeMode                = false,
    teardownBrain
}) {
    let
        activeRecovery             = null,
        allowFinalQuit             = false,
        brainCause                 = null,
        brainFaulted               = false,
        brainState                 = 'stopped',
        causeSeq                   = 0,
        cockpitClosed              = false,
        cockpitWindow              = null,
        explicitQuit               = false,
        normalQuit                 = null,
        projectedCause             = null,
        projectedState             = 'stopped',
        rendererCause              = null,
        rendererGone               = false,
        rendererRecoveryTimestamps = [],
        terminalExit               = null,
        teardown                   = null,
        trayController             = null;

    /**
     * @summary Selects the highest-severity, earliest-observed cause across Brain and cockpit renderer faults.
     * @returns {Object|null}
     */
    function selectEffectiveCause() {
        if (!rendererGone || !rendererCause) {
            return brainCause
        }

        if (!brainCause) {
            return rendererCause
        }

        if (brainCause.severity !== rendererCause.severity) {
            return brainCause.severity > rendererCause.severity ? brainCause : rendererCause
        }

        return brainCause.seq <= rendererCause.seq ? brainCause : rendererCause
    }

    /**
     * @summary Projects combined Brain readiness and cockpit availability onto the tray and health wire.
     * @returns {'running'|'degraded'|'stopped'}
     */
    function reconcileHealth() {
        const
            nextState = rendererGone && !explicitQuit && !allowFinalQuit ? 'degraded' : brainState,
            nextCause = nextState === 'degraded' ? selectEffectiveCause() : null;

        projectedCause = nextCause;

        if (projectedState !== nextState) {
            projectedState = nextState;
            trayController?.setState(nextState)
        }

        return projectedState
    }

    /**
     * @summary Retains the ONE bounded Brain degrade cause under severity-tiered first-cause-wins.
     * Within a tier the first cause of an episode survives; a higher-severity cause supersedes a
     * lower one, never the reverse.
     * @param {String} source A key of CAUSE_SEVERITY.
     * @param {String|null} [detail=null] Bounded human-readable summary from the observation site.
     * @returns {Object}
     */
    function recordBrainCause(source, detail = null) {
        const severity = CAUSE_SEVERITY[source];

        if (!severity) {
            throw new Error(`Unsupported harness Brain cause source: ${source}`)
        }

        if (!brainCause || severity > brainCause.severity) {
            brainCause = {detail, observedAt: now(), seq: ++causeSeq, severity, source}
        }

        return brainCause
    }

    /**
     * @summary Updates the Brain truth and projects combined health into the existing tray handle.
     * A retained cause never survives out of a degraded episode: `running` recovers Brain state, and
     * an explicit quit/teardown (`stopped`) must never render as impairment.
     * @param {'running'|'degraded'|'stopped'} state
     * @returns {String}
     */
    function setBrainState(state) {
        if (!brainStates.has(state)) {
            throw new Error(`Unsupported harness Brain state: ${state}`)
        }

        if (state === 'running' || state === 'stopped') {
            brainCause = null
        }

        if (state === 'stopped' && (explicitQuit || allowFinalQuit || teardown)) {
            activeRecovery = null;
            rendererGone   = false;
            rendererCause  = null
        }

        brainState = state;
        return reconcileHealth()
    }

    /**
     * @summary Settles asynchronous Brain boot without erasing an owned-child fault that arrived
     * while readiness was still resolving. A failed boot keeps the cause its refusal named, and falls
     * back to the generic `boot-not-ready` when it named none.
     * @param {Boolean} up Whether the bounded boot contract reached ready.
     * @param {{source: String, detail: (String|null)}|null} [cause=null] The failed boot's typed cause.
     * @returns {'running'|'degraded'}
     */
    function settleBrainBoot(up, cause = null) {
        up || recordBrainCause(cause?.source ?? 'boot-not-ready', cause?.detail ?? null);
        return setBrainState(up && !brainFaulted ? 'running' : 'degraded')
    }

    /**
     * @summary Opens the episode of a boot run again: the refusal that ended the last boot stops being
     * the retained cause, so the next settle records its own. The state stays `degraded` until then.
     * @returns {Boolean} `false` after an owned-child fault, whose cause a new boot must not erase.
     */
    function beginBrainBoot() {
        if (brainFaulted) {
            return false
        }

        brainCause = null;
        reconcileHealth();
        return true
    }

    /**
     * @summary Coalesces every exit path onto one owned-child teardown promise.
     * @returns {Promise<Object|null>}
     */
    function teardownOwnedBrain() {
        if (!teardown) {
            teardown = Promise.resolve()
                .then(teardownBrain)
                .then(async report => {
                    await onTeardownSettled(report);
                    return report
                })
        }

        return teardown
    }

    /**
     * @summary Hides only the retained cockpit while normal app operation continues.
     * @param {Electron.Event|Object} event
     */
    function onCockpitClose(event) {
        if (!explicitQuit && !allowFinalQuit && trayController) {
            event.preventDefault();
            cockpitWindow.hide()
        }
    }

    /**
     * @summary Resolves the cockpit renderer recovery handler when recovery is possible.
     * @returns {Function|null}
     */
    function resolveCockpitRecovery() {
        return recoverCockpit ?? (typeof cockpitWindow?.webContents?.reload === 'function' ? () => cockpitWindow.webContents.reload() : null)
    }

    /**
     * @summary Marks the current cockpit recovery attempt failed while keeping the shell degraded for manual retry.
     * @param {Object} attempt
     * @param {String} errorMessage
     */
    function failCockpitRecovery(attempt, errorMessage) {
        if (activeRecovery === attempt) {
            activeRecovery = null
        }

        if (!attempt.reported) {
            attempt.reported = true;
            onRendererGone({...attempt.context, action: 'recover-failed', error: errorMessage})
        }
    }

    /**
     * @summary Completes the active cockpit recovery only when load completion, navigation status, and recovery promise agree.
     * @param {Object} attempt
     */
    function maybeCompleteCockpitRecovery(attempt) {
        if (activeRecovery !== attempt || cockpitClosed || cockpitWindow?.isDestroyed?.()) {
            return
        }

        if (attempt.failed) {
            failCockpitRecovery(attempt, attempt.failureReason ?? 'navigation-failed');
            return
        }

        if (!attempt.finishedLoad || !attempt.promiseSettled) {
            return
        }

        activeRecovery = null;
        rendererGone   = false;
        rendererCause  = null;
        reconcileHealth()
    }

    /**
     * @summary Invokes cockpit recovery with both synchronous and asynchronous failure reporting.
     * @param {Function} recover
     * @param {Object} context
     */
    function invokeCockpitRecovery(recover, context) {
        const attempt = {
            context,
            failed        : false,
            failureReason : null,
            finishedLoad  : false,
            promiseSettled: false,
            reported      : false
        };

        activeRecovery = attempt;

        try {
            const result = recover(cockpitWindow);

            if (result && typeof result.then === 'function') {
                result.then(
                    () => {
                        if (activeRecovery !== attempt) {
                            return
                        }

                        attempt.promiseSettled = true;
                        maybeCompleteCockpitRecovery(attempt)
                    },
                    error => {
                        failCockpitRecovery(attempt, String(error?.message ?? error))
                    }
                )
            } else {
                attempt.promiseSettled = true;
                maybeCompleteCockpitRecovery(attempt)
            }
        } catch (error) {
            failCockpitRecovery(attempt, String(error?.message ?? error))
        }
    }

    /**
     * @summary Attaches hide-on-close and bounded renderer-exit recovery to the one durable cockpit window.
     * @param {Electron.BrowserWindow|import('node:events').EventEmitter} win
     * @returns {Object}
     */
    function attachCockpitWindow(win) {
        if (cockpitWindow && cockpitWindow !== win) {
            throw new Error('The harness lifecycle already owns a different cockpit window')
        }

        cockpitWindow = win;

        if (!smokeMode) {
            cockpitWindow.on('close', onCockpitClose);
            cockpitWindow.once('closed', () => {
                cockpitClosed  = true;
                activeRecovery = null;

                if (!explicitQuit && !allowFinalQuit) {
                    recordBrainCause('cockpit-closed');
                    setBrainState('degraded')
                }
            });
            cockpitWindow.webContents?.on?.('render-process-gone', (_event, details) => {
                if (explicitQuit || allowFinalQuit || cockpitClosed || cockpitWindow.isDestroyed()) {
                    return
                }

                const
                    exitCode = details?.exitCode ?? null,
                    reason   = details?.reason ?? 'unknown';

                if (reason === 'clean-exit') {
                    onRendererGone({
                        action       : 'ignored-clean-exit',
                        attempt      : 0,
                        exitCode,
                        maxRecoveries: maxRendererRecoveries,
                        reason,
                        windowMs     : rendererRecoveryWindowMs
                    });
                    return
                }

                const detail = details ? (exitCode === null ? String(reason) : `${reason} (exit ${exitCode})`).slice(0, 200) : null;

                activeRecovery = null;
                rendererGone   = true;

                if (!rendererCause) {
                    rendererCause = {
                        detail,
                        observedAt: now(),
                        seq       : ++causeSeq,
                        severity  : CAUSE_SEVERITY['render-process-gone'],
                        source    : 'render-process-gone'
                    }
                }

                reconcileHealth();

                const recover = resolveCockpitRecovery();

                if (!recover) {
                    onRendererGone({
                        action       : 'unrecoverable',
                        attempt      : 0,
                        exitCode,
                        maxRecoveries: maxRendererRecoveries,
                        reason,
                        windowMs     : rendererRecoveryWindowMs
                    });
                    return
                }

                const currentNow = now();

                rendererRecoveryTimestamps = rendererRecoveryTimestamps.filter(ts => currentNow - ts <= rendererRecoveryWindowMs);

                if (rendererRecoveryTimestamps.length >= maxRendererRecoveries) {
                    onRendererGone({
                        action       : 'crash-loop-breaker',
                        attempt      : rendererRecoveryTimestamps.length,
                        exitCode,
                        maxRecoveries: maxRendererRecoveries,
                        reason,
                        windowMs     : rendererRecoveryWindowMs
                    });
                    return
                }

                rendererRecoveryTimestamps.push(currentNow);

                const context = {
                    action       : 'auto-recover',
                    attempt      : rendererRecoveryTimestamps.length,
                    exitCode,
                    maxRecoveries: maxRendererRecoveries,
                    reason,
                    windowMs     : rendererRecoveryWindowMs
                };

                onRendererGone(context);
                invokeCockpitRecovery(recover, context)
            });
            cockpitWindow.webContents?.on?.('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
                if (!activeRecovery || isMainFrame === false) {
                    return
                }

                if (!activeRecovery.failed) {
                    activeRecovery.failed        = true;
                    activeRecovery.failureReason = `did-fail-load ${errorCode}${errorDescription ? ` ${errorDescription}` : ''}`
                }
            });
            cockpitWindow.webContents?.on?.('did-navigate', (_event, url, httpResponseCode, httpStatusText) => {
                if (!activeRecovery) {
                    return
                }

                if (typeof httpResponseCode === 'number' && httpResponseCode >= 400) {
                    if (!activeRecovery.failed) {
                        activeRecovery.failed        = true;
                        activeRecovery.failureReason = `http ${httpResponseCode}${httpStatusText ? ` ${httpStatusText}` : ''}`
                    }

                    return
                }

                if (typeof url === 'string' && !isValidRecoveryUrl(url) && !activeRecovery.failed) {
                    activeRecovery.failed        = true;
                    activeRecovery.failureReason = `invalid-recovery-url ${url}`
                }
            });
            cockpitWindow.webContents?.on?.('did-finish-load', () => {
                if (!activeRecovery || !rendererGone || cockpitClosed || cockpitWindow.isDestroyed()) {
                    return
                }

                activeRecovery.finishedLoad = true;
                maybeCompleteCockpitRecovery(activeRecovery)
            })
        }

        return win
    }

    /**
     * @summary Shows and focuses the retained cockpit without creating a new renderer generation.
     * Triggers a fresh recovery reload when a prior renderer crash exhausted the auto-recovery budget.
     * @returns {Boolean} False when no surviving cockpit exists.
     */
    function openCockpit() {
        if (!cockpitWindow || cockpitWindow.isDestroyed()) {
            recordBrainCause('cockpit-destroyed');
            setBrainState('degraded');
            return false
        }

        if (rendererGone && !activeRecovery) {
            const recover = resolveCockpitRecovery();

            if (recover) {
                rendererRecoveryTimestamps = [];

                const context = {
                    action       : 'manual-recover',
                    attempt      : 1,
                    exitCode     : null,
                    maxRecoveries: maxRendererRecoveries,
                    reason       : 'open-cockpit',
                    windowMs     : rendererRecoveryWindowMs
                };

                onRendererGone(context);
                invokeCockpitRecovery(recover, context)
            }
        }

        cockpitWindow.isMinimized?.() && cockpitWindow.restore();
        cockpitWindow.show();
        cockpitWindow.focus();
        return true
    }

    /**
     * @summary Installs the one tray controller after Electron becomes ready.
     * @param {Function} createTray Injected Electron Tray/Menu composition factory.
     * @returns {Object|null}
     */
    function installTray(createTray) {
        if (smokeMode) {
            return null
        }

        if (!trayController) {
            trayController = createTray({
                onOpen: openCockpit,
                onQuit: requestQuit,
                state : projectedState
            })
        }

        return trayController
    }

    /**
     * @summary Routes a headed witness through the exact menu item callback shipped in the tray.
     * @param {'open-cockpit'|'quit'} action
     * @returns {Boolean}
     */
    function invokeTrayAction(action) {
        return trayController?.invoke(action) === true
    }

    /**
     * @summary Marks unexpected owned-child termination as degraded without inventing a poller.
     * The termination edge is the fault-observation site, so the cause (which child, which event)
     * is produced here — downstream consumers can never reconstruct it.
     * @param {import('node:events').EventEmitter} child
     * @param {String|null} [label=null] The owned child's registry identity, e.g. 'orchestrator'.
     * @returns {Function} Removes both observation listeners.
     */
    function watchBrainChild(child, label = null) {
        const onUnexpectedTermination = summary => {
            if (!teardown && !explicitQuit && !allowFinalQuit) {
                brainFaulted = true;
                recordBrainCause('owned-child-termination', `${label ?? 'brain-child'}: ${summary}`.slice(0, 200));
                setBrainState('degraded')
            }
        };

        const
            onError = error => onUnexpectedTermination(`error ${String(error?.message ?? error ?? 'unknown')}`),
            onExit  = (code, signal) => onUnexpectedTermination(signal ? `exit signal ${signal}` : `exit code ${code}`);

        child.once('error', onError);
        child.once('exit', onExit);

        return () => {
            child.off('error', onError);
            child.off('exit', onExit)
        }
    }

    /**
     * @summary Starts one explicit normal quit; repeated tray intents coalesce at this boundary.
     * @returns {Boolean} True only for the intent that called `app.quit()`.
     */
    function requestQuit() {
        if (explicitQuit || allowFinalQuit) {
            return false
        }

        explicitQuit = true;
        app.quit();
        return true
    }

    /**
     * @summary Preserves smoke/error `app.exit` semantics after the same exact-once teardown.
     * @param {Number} code
     * @returns {Promise<Object|null>}
     */
    function exitTerminal(code) {
        if (!terminalExit) {
            explicitQuit = true;
            terminalExit = teardownOwnedBrain()
                .catch(error => {
                    onTeardownError(error);
                    return null
                })
                .then(report => {
                    setBrainState('stopped');
                    trayController?.destroy();
                    trayController = null;
                    allowFinalQuit = true;
                    app.exit(code);
                    return report
                })
        }

        return terminalExit
    }

    app.on('before-quit', () => {
        // Native app-menu / OS quit is an explicit intent even though it did not traverse our tray.
        explicitQuit = true
    });

    app.on('will-quit', event => {
        if (allowFinalQuit) {
            return
        }

        event.preventDefault();
        explicitQuit = true;

        if (!normalQuit) {
            normalQuit = teardownOwnedBrain()
                .catch(error => onTeardownError(error))
                .then(() => {
                    setBrainState('stopped');
                    trayController?.destroy();
                    trayController = null;
                    allowFinalQuit = true;
                    app.quit()
                })
        }
    });

    app.on('window-all-closed', () => {
        // Smoke and a tray-init failure remain quittable; a reachable product tray survives here.
        (smokeMode || !trayController) && app.quit()
    });

    app.on('activate', openCockpit);

    return {
        attachCockpitWindow,
        beginBrainBoot,
        exitTerminal,
        /**
         * @summary The shell health wire payload: current state plus the retained cause.
         * Severity stays producer-internal; the wire carries `{source, detail, observedAt}`.
         * @returns {{state: String, cause: {source: String, detail: String|null, observedAt: Number}|null}}
         */
        get brainHealth() {
            return {
                cause: projectedCause ? {detail: projectedCause.detail, observedAt: projectedCause.observedAt, source: projectedCause.source} : null,
                state: projectedState
            }
        },
        get brainState() { return projectedState },
        installTray,
        invokeTrayAction,
        openCockpit,
        requestQuit,
        setBrainState,
        settleBrainBoot,
        teardown: teardownOwnedBrain,
        watchBrainChild
    }
}
