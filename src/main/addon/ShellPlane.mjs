import Base from '../../../node_modules/neo.mjs/src/main/addon/Base.mjs';

/**
 * @summary Forwards one setup call to the shell, or answers the no-shell envelope: every setup
 * channel replies in the same `{ok, reason}` shape, so a browser reads one honest refusal. A
 * module function, so the remotes read no instance state.
 * @param {String} name The preload key (`setupEvaluate`, …)
 * @param {Object} request
 * @returns {Promise<Object>}
 */
function forwardSetup(name, request) {
    return globalThis.neoShell?.[name]
        ? globalThis.neoShell[name](request)
        : Promise.resolve({ok: false, reason: 'no-shell'})
}

/**
 * @summary The cockpit's reach into the packaged shell's main-process brokers: the plane-attach broker
 * and the first-run setup channels.
 *
 * The shell's preload answers every call in Electron main. Main prompts for a credential itself, or
 * probes the stored one, so no call from here carries one, and no answer returns one — a credential
 * answer is the path of the file main kept. In a browser there is no shell: each call answers "not
 * available" instead of failing, and the setup card then shows the CLI's command.
 * @class Neo.main.addon.ShellPlane
 * @extends Neo.main.addon.Base
 */
class ShellPlane extends Base {
    static config = {
        /**
         * @member {String} className='Neo.main.addon.ShellPlane'
         * @protected
         */
        className: 'Neo.main.addon.ShellPlane',
        /**
         * Remote method access for other workers
         * @member {Object} remote={app: [//...]}
         * @protected
         * @reactive
         */
        remote: {
            app: [
                'attachPlane',
                'externalPeers',
                'planeStatus',
                'probePlane',
                'retryPlane',
                'seatRenameApply',
                'seatRenamePlan',
                'seatRootConsent',
                'seatRootPlan',
                'seatRootStatus',
                'setupAnswer',
                'setupConnect',
                'setupCredential',
                'setupEffect',
                'setupEvaluate',
                'setupOpenDocker',
                'setupPresets',
                'setupProbe',
                'subscribeFleetEvents',
                'unsubscribeFleetEvents',
                'verifyPlane'
            ]
        }
    }

    /**
     * Active `neoShell.subscribeFleetEvents` unsubscribe closures keyed by App-Worker subscription id.
     * @member {Map<String, Function>} fleetEventSubscriptions=new Map()
     * @protected
     */
    fleetEventSubscriptions = new Map()

    /**
     * @summary Asks the shell to attach a plane. Only the plane base crosses; main prompts for the PAT.
     * @param {Object} data
     * @param {String} data.planeBase
     * @returns {Promise<{ok: Boolean, reason: String|null, relaunching: Boolean}>}
     */
    attachPlane({planeBase}) {
        return globalThis.neoShell?.attachPlane
            ? globalThis.neoShell.attachPlane({planeBase})
            : Promise.resolve({ok: false, reason: 'no-shell', relaunching: false})
    }

    /**
     * @summary Reads the tenant's declared external peers from main. In a browser there is no shell and so no
     * declaration.
     * @returns {Promise<{peers: Object[]}>} `peers` holds `{alias, channel, link, linkOpens}` rows.
     */
    externalPeers() {
        return globalThis.neoShell?.externalPeers
            ? globalThis.neoShell.externalPeers()
            : Promise.resolve({peers: []})
    }

    /**
     * @summary Reads whether this shell is packaged and has a plane configured and attached.
     * @returns {Promise<Object>} `{available: false}` without a shell; otherwise the shell's answer with
     * `available: true`.
     */
    async planeStatus() {
        return globalThis.neoShell?.planeStatus
            ? {available: true, ...await globalThis.neoShell.planeStatus()}
            : {available: false}
    }

    /**
     * @summary Reads `/fleet/probe` through the shell's Fleet capability (no arguments cross).
     * @returns {Promise<Object>}
     */
    probePlane() {
        return globalThis.neoShell?.probePlane
            ? globalThis.neoShell.probePlane()
            : Promise.resolve({ok: false, reason: 'no-shell'})
    }

    /**
     * @summary Asks the shell to run a boot the plane refused for a reason that is not the credential's
     * again, with its stored record (no arguments cross, nothing prompts, nothing relaunches).
     * @returns {Promise<{ok: Boolean, reason: String|null}>}
     */
    retryPlane() {
        return globalThis.neoShell?.retryPlane
            ? globalThis.neoShell.retryPlane()
            : Promise.resolve({ok: false, reason: 'no-shell'})
    }

    /**
     * @summary Plans a stopped seat's durable-id transition in main.
     * @param {Object} data
     * @param {String} data.id
     * @param {String} data.to
     * @returns {Promise<Object>} Main's plan or refusal
     */
    seatRenamePlan({id, to} = {}) {
        return globalThis.neoShell?.seatRenamePlan
            ? globalThis.neoShell.seatRenamePlan({id, to})
            : Promise.resolve({state: 'refused', code: 'no-shell', reason: 'no-shell'})
    }

    /**
     * @summary Applies a reviewed seat durable-id transition in main.
     * @param {Object} data
     * @param {String} data.id
     * @param {String} data.to
     * @param {String} data.fingerprint
     * @returns {Promise<Object>} Main's result or refusal
     */
    seatRenameApply({fingerprint, id, to} = {}) {
        return globalThis.neoShell?.seatRenameApply
            ? globalThis.neoShell.seatRenameApply({fingerprint, id, to})
            : Promise.resolve({state: 'refused', code: 'no-shell', reason: 'no-shell'})
    }

    /**
     * @summary Reads this installation's root, pending inputs and boot outcome, even with Fleet held.
     * @returns {Promise<Object>} Main's result, or a named no-shell refusal
     */
    seatRootStatus() {
        return globalThis.neoShell?.seatRootStatus
            ? globalThis.neoShell.seatRootStatus()
            : Promise.resolve({state: 'refused', code: 'no-shell', reason: 'no-shell'})
    }

    /**
     * @summary Reviews the shell-owned roots and every row of the proposed placement transition.
     * @returns {Promise<Object>} Main's plan or refusal
     */
    seatRootPlan() {
        return globalThis.neoShell?.seatRootPlan
            ? globalThis.neoShell.seatRootPlan()
            : Promise.resolve({state: 'refused', code: 'no-shell', reason: 'no-shell'})
    }

    /**
     * @summary Returns only the reviewed fingerprint; main owns every path and the relaunch.
     * @param {Object} data
     * @param {String} data.fingerprint
     * @returns {Promise<Object>} Consented or refused
     */
    seatRootConsent({fingerprint}) {
        return globalThis.neoShell?.seatRootConsent
            ? globalThis.neoShell.seatRootConsent({fingerprint})
            : Promise.resolve({state: 'refused', code: 'no-shell', reason: 'no-shell'})
    }

    /**
     * @summary Records a consent for one question. A credential answer is the path main produced;
     * a value is refused by main, never recorded.
     * @param {Object} data
     * @param {String} data.stepId
     * @param {String} data.answer
     * @returns {Promise<Object>} `{ok, evaluation}`, or `{ok: false, reason}`
     */
    setupAnswer({answer, stepId}) {
        return forwardSetup('setupAnswer', {answer, stepId})
    }

    /**
     * @summary Connects this app to the institution the finished setup has started. Main knows its address and keeps the
     * token, so nothing crosses in either direction.
     * @returns {Promise<{ok: Boolean, reason: String|null, relaunching: Boolean}>}
     */
    setupConnect() {
        return forwardSetup('setupConnect', {})
    }

    /**
     * @summary Opens main's credential window for one credential question; the reply names the
     * kept file's path only, beside the re-evaluated steps.
     * @param {Object} data
     * @param {String} data.stepId
     * @returns {Promise<Object>}
     */
    setupCredential({stepId}) {
        return forwardSetup('setupCredential', {stepId})
    }

    /**
     * @summary Consents to one host effect; main runs it through the host-effect module and answers
     * the re-evaluated steps.
     * @param {Object} data
     * @param {String} data.effectId
     * @param {String} [data.fingerprint] The evaluation's the consent was given on; main refuses once it changed
     * @param {Boolean} [data.newAttempt] `true` consents to writing the witness again; it crosses only as `true`
     * @returns {Promise<Object>}
     */
    setupEffect({effectId, fingerprint, newAttempt}) {
        return forwardSetup('setupEffect', {effectId, ...(fingerprint && {fingerprint}), ...(newAttempt === true && {newAttempt})})
    }

    /**
     * @summary Evaluates the recipe for the bound target — the CLI's `--json` shape.
     * @param {Object} [data]
     * @param {Object} [data.target] `{planeId, dataRoot, endpoint}`, each optional
     * @param {Boolean} [data.fresh] `true` starts a new run; main refuses anything but a boolean
     * @returns {Promise<Object>}
     */
    setupEvaluate(data = {}) {
        return forwardSetup('setupEvaluate', {target: data.target ?? null, ...(data.fresh === undefined ? {} : {fresh: data.fresh})})
    }

    /**
     * @summary Opens Docker Desktop's download page (`install`) or Docker Desktop itself (`open`)
     * through the shell's setup broker. Only the named action crosses; main owns the URL and launch.
     * @param {Object} [data]
     * @param {'install'|'open'} [data.action]
     * @returns {Promise<Object>}
     */
    setupOpenDocker({action} = {}) {
        return forwardSetup('setupOpenDocker', {action})
    }

    /**
     * @summary The preset table, as main holds it.
     * @returns {Promise<Object>}
     */
    setupPresets() {
        return forwardSetup('setupPresets', {})
    }

    /**
     * @summary The placement probe's JSON for this machine.
     * @returns {Promise<Object>}
     */
    setupProbe() {
        return forwardSetup('setupProbe', {})
    }

    /**
     * @summary Opens a read-only Fleet push or scoped per-seat stream subscription on
     * `window.neoShell.subscribeFleetEvents` and relays sanitized frames to the App Worker via `Neo.worker.App.fireEvent`.
     * @param {Object} data
     * @param {Number} [data.after] Optional transcript cursor for a scoped per-seat stream.
     * @param {String} [data.seatId] Optional seat identifier opening a scoped per-seat stream.
     * @param {String} [data.sessionId] Optional ACP session identifier for a scoped per-seat stream.
     * @param {String} data.subscriptionId Caller-scoped subscription key.
     * @param {String} data.targetId Registered App-Worker Observable instance id.
     * @returns {{available: Boolean}}
     */
    subscribeFleetEvents({after, seatId, sessionId, subscriptionId, targetId} = {}) {
        if (typeof globalThis.neoShell?.subscribeFleetEvents !== 'function' ||
            typeof subscriptionId !== 'string' || !subscriptionId ||
            typeof targetId !== 'string' || !targetId) {
            return {available: false}
        }

        this.unsubscribeFleetEvents({subscriptionId});

        const
            onFrame     = frame => {
                Neo.worker?.App?.fireEvent?.({
                    frame,
                    id  : targetId,
                    name: 'shellFleetEvent',
                    subscriptionId
                })
            },
            seatOptions = typeof seatId === 'string' && seatId
                ? {
                    seatId,
                    ...(after !== undefined ? {after} : {}),
                    ...(typeof sessionId === 'string' && sessionId ? {sessionId} : {})
                }
                : null,
            unsubscribe = seatOptions
                ? globalThis.neoShell.subscribeFleetEvents(onFrame, seatOptions)
                : globalThis.neoShell.subscribeFleetEvents(onFrame);

        if (typeof unsubscribe === 'function') {
            this.fleetEventSubscriptions.set(subscriptionId, unsubscribe)
        }

        return {available: true}
    }

    /**
     * @summary Releases one active `window.neoShell.subscribeFleetEvents` subscription by id.
     * @param {Object} data
     * @param {String} data.subscriptionId
     * @returns {{unsubscribed: Boolean}}
     */
    unsubscribeFleetEvents({subscriptionId} = {}) {
        const unsubscribe = this.fleetEventSubscriptions.get(subscriptionId);

        if (!unsubscribe) {
            return {unsubscribed: false}
        }

        this.fleetEventSubscriptions.delete(subscriptionId);

        try {
            unsubscribe()
        } catch {/* detaching from a torn-down preload is best-effort */}

        return {unsubscribed: true}
    }

    /**
     * @summary Releases all active Fleet push subscriptions when the addon tears down.
     * @param {...*} args
     */
    destroy(...args) {
        for (const subscriptionId of [...this.fleetEventSubscriptions.keys()]) {
            this.unsubscribeFleetEvents({subscriptionId})
        }

        super.destroy(...args)
    }

    /**
     * @summary Asks the shell whether the plane still admits the PAT this shell launched with.
     * @returns {Promise<{cause: String|null}>} `{cause: null}` without a shell.
     */
    async verifyPlane() {
        return globalThis.neoShell?.verifyPlane
            ? globalThis.neoShell.verifyPlane()
            : {cause: null}
    }
}

export default Neo.setupClass(ShellPlane);
