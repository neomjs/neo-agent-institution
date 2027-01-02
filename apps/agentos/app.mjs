import Viewport                                           from './view/Viewport.mjs';
import {establishFleetSessionCustody, resolveFleetUrl}    from './fleet/fleetSessionCustody.mjs';
import {FLEET_LOCAL_TRANSPORT_ERRORS, installFleetBridge} from './fleet/installFleetBridge.mjs';
import {redeemFleetBearerHandshakeUntilAvailable}         from './fleet/redeemFleetBearerHandshake.mjs';
import WindowManager                                      from '../../node_modules/neo.mjs/src/manager/Window.mjs';

// The custody machine + endpoint authority moved VERBATIM to ./fleet/fleetSessionCustody.mjs —
// the instance-switch owner needs them without an import cycle through this boot module; the
// re-export keeps this module's surface, and every existing spec import, unchanged.
export {establishFleetSessionCustody, resolveFleetUrl};

/**
 * @summary Resolve a currently connected AgentOS window for App-Worker→main RMA. `onStart()` runs
 * for every joining window, so a closure pinned to the latest popup would strand the retained
 * cockpit when that popup closes. The live Window manager is the authority; the boot id is only a
 * pre-registration fallback while the first app instance is being created.
 * @param {Object} options
 * @param {String} options.fallbackWindowId
 * @param {Object} [options.apps=Neo.apps]
 * @param {Object[]} [options.windows=WindowManager.items]
 * @returns {String|null}
 */
export function resolveFleetWindowId({fallbackWindowId, apps = Neo.apps, windows = WindowManager.items} = {}) {
    const live = windows.find(item => item.appName === 'AgentOS');

    return live?.id ?? (apps?.[fallbackWindowId] ? fallbackWindowId : null)
}

/**
 * @summary Resolves the AgentOS Fleet transport from the authoritative serialized worker URL.
 *
 * Both initial worker creation and late `startWorker()` registration already carry the absolute
 * main-thread `location.href`. Deriving the scheme from that value keeps one URL authority instead
 * of adding a second `protocol` field that can drift between producer paths. A missing or malformed
 * `href` throws before bridge installation, preserving the fail-closed transport boundary.
 *
 * @param {Object} urlConfig
 * @param {String} urlConfig.href Absolute main-thread URL serialized into `Neo.config.url`.
 * @returns {'shell'|'browser'}
 */
export function resolveFleetTransportMode({href}) {
    return new URL(href).protocol === 'app:' ? 'shell' : 'browser'
}

let browserFleetHealPromise   = null,
    shellFleetBridge          = null,
    shellBootWindowId         = null,
    shellFleetSubscriptionSeq = 0;

/**
 * @summary Runs one bounded browser-handshake heal against the bridge that owned the disconnected
 * boot moment. The expected-bridge guard cancels when an operator switch, manual re-wire, or newer
 * successful owner publishes a replacement. Session custody performs the second CAS after the
 * authenticated proof, closing the verification-window race too.
 *
 * Never throws: exhaustion or lost authority leaves the already-rendered shell on its honest
 * fail-closed bridge, where the instance switcher and Reconnect control remain operable.
 *
 * @param {Object} opts
 * @param {Object} opts.expectedBridge Published bridge this heal is allowed to replace.
 * @param {String} opts.fleetUrl Fleet endpoint authority.
 * @param {Object} [opts.target=globalThis]
 * @param {Function} [opts.redeemImpl=redeemFleetBearerHandshakeUntilAvailable]
 * @param {Function} [opts.establishImpl=establishFleetSessionCustody]
 * @param {Object} [opts.redemptionOptions]
 * @returns {Promise<Boolean>} true only when the authenticated candidate retained promotion authority.
 */
export async function healBrowserFleetSession({
    expectedBridge,
    fleetUrl,
    target = globalThis,
    redeemImpl = redeemFleetBearerHandshakeUntilAvailable,
    establishImpl = establishFleetSessionCustody,
    redemptionOptions = {}
} = {}) {
    const stillExpected = () => target.AgentOS?.fleet?.registryBridge === expectedBridge;

    try {
        const redeemed = await redeemImpl({
            ...redemptionOptions,
            shouldContinue: stillExpected,
            url           : fleetUrl
        });

        if (!redeemed || !stillExpected()) {
            return false
        }

        const {promoted} = establishImpl({fleetUrl, redeemed, target});

        return await promoted
    } catch {
        return false
    }
}

/** @summary Starts a window while preserving the current entry-owned shell bridge across joins. */
export const onStart = () => {
    const
        fallbackWindowId = Neo.bootingWindowId,
        fleetUrl         = resolveFleetUrl();

    let browserHeal = null;

    if (resolveFleetTransportMode(Neo.config.url) === 'shell') {
        shellBootWindowId = fallbackWindowId;
        const route = () => resolveFleetWindowId({fallbackWindowId: shellBootWindowId});

        // Packaged custody is the electron-main custodian shape: endpoint, credential, and profile
        // identity all live with main; the worker receives only the send capability, so there is
        // no profileId to stamp and nothing to retire on this side of the boundary.
        // Joining windows share this custodian. Keep its bridge identity while it is current;
        // the send closure resolves live window membership on every call.
        if (!shellFleetBridge || globalThis.AgentOS?.fleet?.registryBridge !== shellFleetBridge) {
            const subscribeEvents = (listener, options = null) => {
                const
                    windowId  = route(),
                    appWorker = Neo.worker?.App,
                    targetId  = appWorker?.id;

                if (!windowId || !targetId || !Neo.main?.addon?.ShellPlane?.subscribeFleetEvents) {
                    return () => {}
                }

                const
                    subscriptionId = `shell-fleet-sub-${++shellFleetSubscriptionSeq}`,
                    handler        = data => {
                        data?.subscriptionId === subscriptionId && data.frame && listener(data.frame)
                    },
                    seatFields     = options && typeof options === 'object' && typeof options.seatId === 'string' && options.seatId
                        ? {
                            seatId: options.seatId,
                            ...(options.after !== undefined ? {after: options.after} : {}),
                            ...(typeof options.sessionId === 'string' && options.sessionId ? {sessionId: options.sessionId} : {})
                        }
                        : {};

                appWorker.on('shellFleetEvent', handler);
                Neo.main.addon.ShellPlane.subscribeFleetEvents({subscriptionId, targetId, windowId, ...seatFields}).catch(() => {});

                let active = true;

                return () => {
                    if (!active) return;

                    active = false;
                    appWorker.un('shellFleetEvent', handler);

                    Neo.main?.addon?.ShellPlane?.unsubscribeFleetEvents?.({
                        subscriptionId,
                        windowId
                    }).catch(() => {})
                }
            };

            shellFleetBridge = installFleetBridge({
                credentialIngress: 'shell',
                probePlane       : () => {
                    const windowId = route();

                    return windowId && Neo.main?.addon?.ShellPlane?.probePlane
                        ? Neo.main.addon.ShellPlane.probePlane({windowId})
                        : Promise.reject(new Error(FLEET_LOCAL_TRANSPORT_ERRORS.noLiveWindow))
                },
                send: request => {
                    const windowId = route();

                    return windowId
                        ? Neo.Main.fleetRequest({request, windowId})
                        : Promise.reject(new Error(FLEET_LOCAL_TRANSPORT_ERRORS.noLiveWindow))
                },
                subscribeEvents
            })
        }
    } else {
        // Direct-browser dev mode renders FIRST with whatever custody truth exists now: launcher
        // slots establish synchronously; absence publishes/preserves a fail-closed bridge. The top
        // chrome instance switcher is the recovery path, so no network wait may gate Neo.app().
        const
            hadBearer = (globalThis.AgentOS?.fleet?.bearerToken ?? null) !== null,
            {bridge}  = establishFleetSessionCustody({fleetUrl});

        if (!hadBearer) {
            browserHeal = {expectedBridge: bridge, fleetUrl}
        }
    }

    // The in-flight heal is a published fact BEFORE the shell exists — `AgentOS.fleet.custodyHeal`,
    // a promise resolving `true` exactly when the heal retained promotion authority — so the
    // cockpit's liveness owner can chain its immediate re-drive onto it at construct time: the
    // construct-time reads answer on the fail-closed bridge, custody is promoted a few hundred
    // milliseconds later, and without this the cockpit sits on that cold verdict until the next
    // cadence tick. The heal itself still starts only AFTER shell creation (no network wait gates
    // Neo.app()), and keeps one SharedWorker-wide window in flight: a later joining window may
    // start a fresh bounded window after exhaustion, replacing the slot; no permanent poller lives.
    // A boot without a heal (shell transport, a bearer already in custody) publishes no slot.
    let settleHeal = null;

    if (browserHeal && browserFleetHealPromise === null) {
        globalThis.AgentOS.fleet.custodyHeal = new Promise(resolve => { settleHeal = resolve })
    }

    Neo.app({
        mainView: Viewport,
        name    : 'AgentOS'
    });

    if (settleHeal) {
        const current = browserFleetHealPromise = healBrowserFleetSession(browserHeal);

        current.then(settleHeal);

        current.finally(() => {
            browserFleetHealPromise === current && (browserFleetHealPromise = null)
        })
    }
};
