import Base                                          from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import {FLEET_LOCAL_TRANSPORT_ERRORS as localErrors} from '../fleet/installFleetBridge.mjs';
import ViewerTime                                    from './ViewerTime.mjs';

const
    gibBytes                    = 1024 ** 3,
    kibBytes                    = 1024,
    localTransportErrorMessages = Object.freeze(new Set(Object.values(localErrors))),
    mibBytes                    = 1024 ** 2;

const laneKeys = Object.freeze(['embedding', 'chat']);

const laneDefinitions = Object.freeze({
    embedding: Object.freeze({
        costLine : 'When off: searches by meaning fail and new memories wait. Catches up by itself once it is on again.',
        shortName: 'Embedding',
        title    : 'Embedding: finds memories and documents by meaning'
    }),
    chat: Object.freeze({
        costLine : 'When off: summaries wait. Catches up by itself once it is on again.',
        shortName: 'Chat',
        title    : 'Chat: writes the summaries'
    })
});

const notApplicableCopy = 'Local model switches do not apply to this connection. They appear when the plane and its local models run on this machine.';

const unknownStatusCopy = Object.freeze({
    'lms-unreachable': 'Unknown · local model host unreachable; asked again with the next snapshot',
    'no-bridge'      : 'Unknown · no host connection available to read local models',
    unanswered       : 'Unknown · the host has not answered; asked again with the next snapshot',
    unsupported      : 'Unknown · this Fleet server does not report local model state'
});

const refusalCodeCopy = Object.freeze({
    'broken-record'          : 'The host could not read lms-model-lanes.json cleanly, so nothing changed. Repair or replace that file on this host before switching again.',
    'forged-provenance'      : 'The host refused this change because the caller identity was not trusted. Reconnect as an operator and try again.',
    'invalid-enabled'        : 'The switch request was malformed, so nothing changed. Reload this view and try again.',
    'invalid-input'          : 'The switch request was malformed, so nothing changed. Reload this view and try again.',
    'invalid-lane'           : 'The host did not recognize that model lane, so nothing changed. Reload this view and try again.',
    'invalid-reason'         : 'The host refused the switch reason, so nothing changed. Reload this view and try again.',
    'no-principal'           : 'Operator sign-in is required to switch local models. Connect as an operator and try again.',
    'not-applicable'         : notApplicableCopy,
    'not-operator'           : 'Only an operator account can switch local models. Connect with an operator session to change them.',
    'seat-credential-refused': 'Only an operator account can switch local models. Connect with an operator session to change them.',
    'seat-identity-refused'  : 'Only an operator account can switch local models. Connect with an operator session to change them.'
});

const wireStateCopy = Object.freeze({
    degraded            : 'The host could not complete the switch right now. Nothing changed here; try again once the host settles.',
    'operation-failed'  : 'The host could not save the switch right now. Nothing changed here; try again once the host settles.',
    refused             : 'The host refused the switch. Nothing changed here; check operator sign-in and try again.',
    'unsupported-method': 'This Fleet server does not support local model switches yet. Update the Fleet server to use them.'
});

/**
 * @summary Pure normalization, formatting, and wire helpers for System view's local embedding and chat model switches.
 *
 * Projects the Brain's `getModelLaneState` and `setModelLaneState` responses into honest, plain-language
 * row descriptors without ever flipping state optimistically or leaking raw transport errors into the UI.
 *
 * @class AgentOS.util.ModelLanes
 * @extends Neo.core.Base
 */
class ModelLanes extends Base {
    /**
     * Default settle polling interval in milliseconds while awaiting observed host transition.
     * @member {Number} defaultSettlePollMs=1500
     * @static
     */
    static defaultSettlePollMs = 1500
    /**
     * Default settle deadline in milliseconds before unlocking the row with a late-change notice.
     * @member {Number} defaultSettleTimeoutMs=30000
     * @static
     */
    static defaultSettleTimeoutMs = 30000
    /**
     * Default write-call timeout in milliseconds (allows time for the operator confirmation sheet).
     * @member {Number} defaultWriteTimeoutMs=60000
     * @static
     */
    static defaultWriteTimeoutMs = 60000
    /**
     * Per-lane static copy: title, short name, and pre-click cost line.
     * @member {Object} laneDefinitions
     * @static
     */
    static laneDefinitions = laneDefinitions
    /**
     * Canonical ordered model-lane keys (`['embedding', 'chat']`).
     * @member {ReadonlyArray<String>} laneKeys
     * @static
     */
    static laneKeys = laneKeys

    static config = {
        /**
         * @member {String} className='AgentOS.util.ModelLanes'
         * @protected
         */
        className: 'AgentOS.util.ModelLanes'
    }

    /**
     * @summary Builds the render-ready view model for one local model row from observed host state and pending intent.
     * @param {Object}      data                   Descriptor inputs.
     * @param {String}      data.lane              Model lane key (`'embedding'` or `'chat'`).
     * @param {Object}      [data.options={}]      Time formatting options (`locale`, `now`, `timeZone`).
     * @param {Object|null} [data.pending=null]    Active client intent `{phase: 'requesting'|'settling', targetEnabled}`.
     * @param {String|null} [data.readStatus=null] Read availability token (`'no-bridge'`, `'unsupported'`, or `'unanswered'`).
     * @param {Object|null} [data.snapshot=null]   Normalized host state from {@link #normalizeState}.
     * @returns {Object} Render-ready lane descriptor.
     */
    static describeLane(data={}) {
        let {lane, options = {}, pending = null, readStatus = null, snapshot = null} = data,
            def           = laneDefinitions[lane] ?? {costLine: '', shortName: String(lane ?? ''), title: String(lane ?? '')},
            laneData      = snapshot?.applicable === true ? snapshot.lanes?.[lane] ?? null : null,
            broken        = snapshot?.recordHealth?.status === 'broken',
            memText       = ModelLanes.formatMemoryBytes(laneData?.memoryBytes),
            sinceInfo     = laneData?.since ? ModelLanes.formatSince(laneData.since, options) : null,
            modelText     = laneData?.model ?? null,
            unknownStatus = unknownStatusCopy[readStatus] ?? unknownStatusCopy.unanswered,
            base          = {
                actionAriaLabel: null,
                actionLabel    : null,
                actionVisible  : false,
                busy           : false,
                costLine       : def.costLine,
                disabled       : true,
                modelText,
                shortName      : def.shortName,
                statusKind     : 'unknown',
                statusText     : unknownStatus,
                statusTitle    : sinceInfo?.title ?? laneData?.observedAt ?? null,
                targetEnabled  : null,
                title          : def.title,
                tone           : 'is-unknown'
            };

        if (pending?.phase === 'requesting') {
            let label = pending.targetEnabled ? 'Turning on…' : 'Turning off…';

            return {
                ...base,
                actionAriaLabel: `${label} ${def.shortName} model`,
                actionLabel    : label,
                actionVisible  : true,
                busy           : true,
                disabled       : true,
                statusKind     : pending.targetEnabled ? 'loading' : 'unloading',
                statusText     : label,
                targetEnabled  : pending.targetEnabled,
                tone           : 'is-pending'
            }
        }

        if (pending?.phase === 'settling') {
            let label  = pending.targetEnabled ? 'Loading…' : 'Unloading…',
                status = !pending.targetEnabled && memText ? `${label} · ${memText}` : label;

            return {
                ...base,
                actionAriaLabel: `${label} ${def.shortName} model`,
                actionLabel    : label,
                actionVisible  : true,
                busy           : true,
                disabled       : true,
                statusKind     : pending.targetEnabled ? 'loading' : 'unloading',
                statusText     : status,
                targetEnabled  : pending.targetEnabled,
                tone           : 'is-pending'
            }
        }

        if (!laneData || typeof laneData.enabled !== 'boolean') {
            return base
        }

        if (laneData.enabled === false) {
            if (laneData.pendingUnload === true) {
                let status = memText ? `Unloading… · ${memText}` : 'Unloading…';

                return {
                    ...base,
                    actionAriaLabel: `Unloading ${def.shortName} model`,
                    actionLabel    : 'Unloading…',
                    actionVisible  : true,
                    busy           : true,
                    disabled       : true,
                    statusKind     : 'unloading',
                    statusText     : status,
                    tone           : 'is-pending'
                }
            }

            if (laneData.loadedAgainstDecision === true) {
                let offPart    = sinceInfo ? `Off since ${sinceInfo.text}` : 'Off',
                    loadedPart = memText ? `still loaded (${memText})` : 'still loaded in memory';

                return {
                    ...base,
                    actionAriaLabel: `Turn on ${def.shortName} model`,
                    actionLabel    : 'Turn on',
                    actionVisible  : true,
                    disabled       : broken,
                    statusKind     : 'off-still-loaded',
                    statusText     : `${offPart} · ${loadedPart}`,
                    targetEnabled  : true,
                    tone           : 'is-warn'
                }
            }

            return {
                ...base,
                actionAriaLabel: `Turn on ${def.shortName} model`,
                actionLabel    : 'Turn on',
                actionVisible  : true,
                disabled       : broken,
                statusKind     : 'off',
                statusText     : sinceInfo ? `Off since ${sinceInfo.text}` : 'Off',
                targetEnabled  : true,
                tone           : 'is-off'
            }
        }

        if (laneData.loaded === true) {
            return {
                ...base,
                actionAriaLabel: `Turn off ${def.shortName} model`,
                actionLabel    : 'Turn off',
                actionVisible  : true,
                disabled       : broken,
                statusKind     : 'loaded',
                statusText     : memText ? `Loaded · ${memText}` : 'Loaded',
                targetEnabled  : false,
                tone           : 'is-loaded'
            }
        }

        if (laneData.loaded === false) {
            return {
                ...base,
                actionAriaLabel: `Turn off ${def.shortName} model`,
                actionLabel    : 'Turn off',
                actionVisible  : true,
                disabled       : broken,
                statusKind     : 'on-idle',
                statusText     : 'On · not loaded, loads when needed',
                targetEnabled  : false,
                tone           : 'is-idle'
            }
        }

        return {
            ...base,
            statusKind: 'unknown',
            statusText: snapshot.lmsReachable === false
                ? unknownStatusCopy['lms-unreachable']
                : unknownStatusCopy.unanswered,
            tone      : 'is-unknown'
        }
    }

    /**
     * @summary Returns the plain-English explanation for an `applicable: false` response without echoing raw server text.
     * @param {String|null} [reason=null] Wire `reason` token.
     * @returns {String} Safe explanation for the operator.
     */
    static describeNotApplicable(reason=null) {
        return notApplicableCopy
    }

    /**
     * @summary Maps any non-settled `setModelLaneState` result, wire error, or timeout into a bounded plain-word notice.
     * @param {Object}      data                       Outcome classification inputs.
     * @param {Error|null}  [data.error=null]          Rejected bridge error, if any.
     * @param {Object|null} [data.result=null]         Resolved wire result, if any.
     * @param {Boolean}     [data.targetEnabled=false] Intended enabled state of the switch click.
     * @param {Boolean}     [data.timedOut=false]      True when the write call exceeded its bound.
     * @returns {{kind: String, text: String, tone: String}} Bounded notice descriptor.
     */
    static describeWriteOutcome(data={}) {
        let {error = null, result = null, targetEnabled = false, timedOut = false} = data;

        if (timedOut) {
            return {
                kind: 'timeout',
                text: 'No answer from the host yet — nothing changed here. Asked again with the next snapshot.',
                tone: 'is-warn'
            }
        }

        if (result?.status === 'not-confirmed') {
            return {
                kind: 'not-confirmed',
                text: 'Not confirmed — nothing changed.',
                tone: 'is-info'
            }
        }

        if (result?.status === 'busy') {
            return {
                kind: 'busy',
                text: 'Another confirmation window is already open — finish that one first.',
                tone: 'is-info'
            }
        }

        if (result?.status === 'confirmation-required') {
            return {
                kind: 'confirmation-required',
                text: 'Confirmation is required in the desktop app to change local models. Open this view in the desktop app to switch them.',
                tone: 'is-info'
            }
        }

        if (result && typeof result.code === 'string' && refusalCodeCopy[result.code]) {
            return {
                kind: result.code,
                text: refusalCodeCopy[result.code],
                tone: 'is-warn'
            }
        }

        if (result && (result.ok === false || result.status === 'refused' || result.status === 'rejected')) {
            return {
                kind: 'refused',
                text: 'The host refused the switch. Nothing changed here; check operator sign-in and try again.',
                tone: 'is-warn'
            }
        }

        if (error?.fleetWireState && wireStateCopy[error.fleetWireState]) {
            return {
                kind: error.fleetWireState,
                text: wireStateCopy[error.fleetWireState],
                tone: 'is-warn'
            }
        }

        if (error?.fleetConnectionState === 'unreachable') {
            return {
                kind: 'unreachable',
                text: 'The host is unreachable right now. Nothing changed here; asked again with the next snapshot.',
                tone: 'is-warn'
            }
        }

        return {
            kind: 'error',
            text: targetEnabled
                ? 'Could not turn the model on right now. Nothing changed here; try again on the next snapshot.'
                : 'Could not turn the model off right now. Nothing changed here; try again on the next snapshot.',
            tone: 'is-warn'
        }
    }

    /**
     * @summary Formats a non-negative byte count into human-readable memory units (`GB`, `MB`, `KB`, `B`).
     * @param {Number|null} bytes Memory size in bytes.
     * @returns {String|null} Formatted memory label, or `null` when absent or invalid.
     */
    static formatMemoryBytes(bytes) {
        if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
            return null
        }

        if (bytes >= gibBytes) {
            return `${(bytes / gibBytes).toFixed(1)} GB`
        }

        if (bytes >= mibBytes) {
            let mib = bytes / mibBytes;

            return mib >= 10 ? `${Math.round(mib)} MB` : `${mib.toFixed(1)} MB`
        }

        if (bytes >= kibBytes) {
            return `${Math.round(bytes / kibBytes)} KB`
        }

        return `${Math.round(bytes)} B`
    }

    /**
     * @summary Formats an ISO timestamp for "Off since …" using viewer calendar days (`today`, `yesterday`, or date).
     * @param {String|Number|Date|null} instant          Timestamp to format.
     * @param {Object}                  [options={}]     Optional `locale`, `now`, and `timeZone` overrides.
     * @returns {{text: String, title: String}|null} Viewer-local text and exact ISO UTC title, or `null`.
     */
    static formatSince(instant, options={}) {
        let formatted = ViewerTime.formatViewerTime(instant, options);

        if (!formatted) {
            return null
        }

        let date               = instant instanceof Date ? instant : new Date(instant),
            now                = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now()),
            {locale, timeZone} = options,
            zoneOptions        = timeZone ? {timeZone} : {},
            dayFormat, timeFormat;

        try {
            dayFormat  = new Intl.DateTimeFormat('en-CA', {day: '2-digit', month: '2-digit', year: 'numeric', ...zoneOptions});
            timeFormat = new Intl.DateTimeFormat(locale, {hour: '2-digit', minute: '2-digit', ...zoneOptions})
        } catch {
            dayFormat  = new Intl.DateTimeFormat('en-CA', {day: '2-digit', month: '2-digit', year: 'numeric'});
            timeFormat = new Intl.DateTimeFormat(locale, {hour: '2-digit', minute: '2-digit'})
        }

        let targetDay    = dayFormat.format(date),
            todayDay     = dayFormat.format(now),
            timeText     = timeFormat.format(date),
            todayParts   = todayDay.split('-').map(Number),
            yesterdayUtc = new Date(Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2] - 1)),
            yesterdayDay = yesterdayUtc.toISOString().slice(0, 10);

        if (targetDay === todayDay) {
            return {text: `today, ${timeText}`, title: formatted.title}
        }

        if (targetDay === yesterdayDay) {
            return {text: `yesterday, ${timeText}`, title: formatted.title}
        }

        return formatted
    }

    /**
     * @summary Checks whether a value is a plain JSON-style object.
     * @param {*} value Candidate value.
     * @returns {Boolean} True when `value` is a non-array plain object.
     */
    static isPlainObject(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return false
        }

        let proto = Object.getPrototypeOf(value);

        return proto === Object.prototype || proto === null
    }

    /**
     * @summary Checks whether observed host lane data has reached the settled post-switch state.
     * @param {Object}      data               Settlement check inputs.
     * @param {String}      data.lane          Model lane key (`'embedding'` or `'chat'`).
     * @param {Object|null} data.snapshot      Normalized host state.
     * @param {Boolean}     data.targetEnabled Desired enabled flag.
     * @returns {Boolean} True once the host observes the settled target state.
     */
    static isTransitionSettled(data={}) {
        let {lane, snapshot, targetEnabled} = data;

        if (!snapshot) {
            return false
        }

        if (snapshot.applicable === false) {
            return true
        }

        let laneData = snapshot.lanes?.[lane];

        if (!laneData || laneData.enabled !== targetEnabled) {
            return false
        }

        return targetEnabled
            ? laneData.loaded === true
            : laneData.loaded !== true && laneData.pendingUnload !== true
    }

    /**
     * @summary Normalizes one raw lane entry from `getModelLaneState()` into a closed, safe shape.
     * @param {String} lane Lane key (`'embedding'` or `'chat'`).
     * @param {*}      raw  Raw wire lane object.
     * @returns {Object|null} Normalized lane record, or `null` when malformed.
     */
    static normalizeLane(lane, raw) {
        if (!ModelLanes.isPlainObject(raw) || typeof raw.enabled !== 'boolean') {
            return null
        }

        let since = typeof raw.since === 'string' && Number.isFinite(Date.parse(raw.since)) ? raw.since : null,
            model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null;

        return {
            by                   : typeof raw.by === 'string' && raw.by.trim() ? raw.by.trim() : null,
            contextLength        : typeof raw.contextLength === 'number' && Number.isFinite(raw.contextLength) ? raw.contextLength : null,
            enabled              : raw.enabled,
            lane,
            loaded               : typeof raw.loaded === 'boolean' ? raw.loaded : null,
            loadedAgainstDecision: raw.loadedAgainstDecision === true,
            memoryBytes          : typeof raw.memoryBytes === 'number' && Number.isFinite(raw.memoryBytes) && raw.memoryBytes >= 0 ? raw.memoryBytes : null,
            model,
            observedAt           : typeof raw.observedAt === 'string' && raw.observedAt.trim() ? raw.observedAt.trim() : null,
            pendingUnload        : raw.pendingUnload === true,
            reason               : typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
            since
        }
    }

    /**
     * @summary Normalizes a raw `getModelLaneState()` wire answer into a validated host snapshot or `null`.
     * @param {*} raw Raw wire payload.
     * @returns {Object|null} Validated snapshot, or `null` when absent or malformed.
     */
    static normalizeState(raw) {
        if (!ModelLanes.isPlainObject(raw) || typeof raw.applicable !== 'boolean') {
            return null
        }

        if (raw.applicable === false) {
            return {
                applicable  : false,
                brokenRecord: false,
                host        : null,
                lanes       : null,
                lmsReachable: null,
                observedAt  : null,
                reason      : typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : 'not-applicable',
                recordHealth: {error: null, status: 'ok'}
            }
        }

        let broken    = raw.recordHealth?.status === 'broken' || raw.brokenRecord === true,
            rawLanes  = ModelLanes.isPlainObject(raw.lanes) ? raw.lanes : {},
            embedding = ModelLanes.normalizeLane('embedding', rawLanes.embedding),
            chat      = ModelLanes.normalizeLane('chat', rawLanes.chat);

        return {
            applicable  : true,
            brokenRecord: broken,
            host        : typeof raw.host === 'string' && raw.host.trim() ? raw.host.trim() : null,
            lanes       : {chat, embedding},
            lmsReachable: typeof raw.lmsReachable === 'boolean' ? raw.lmsReachable : null,
            observedAt  : typeof raw.observedAt === 'string' && raw.observedAt.trim() ? raw.observedAt.trim() : null,
            reason      : typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
            recordHealth: {
                error : typeof raw.recordHealth?.error === 'string' ? raw.recordHealth.error : null,
                status: broken ? 'broken' : 'ok'
            }
        }
    }

    /**
     * @summary Reads live local model lane state from the active Fleet bridge without throwing.
     * @param {Object|null} bridge Active Fleet registry bridge.
     * @returns {Promise<{ok: Boolean, reason: String|null, snapshot: Object|null, unsupported: Boolean}>} Read result.
     */
    static async readState(bridge) {
        if (typeof bridge?.getModelLaneState !== 'function') {
            return {ok: false, reason: 'no-bridge', snapshot: null, unsupported: true}
        }

        try {
            let raw      = await bridge.getModelLaneState(),
                snapshot = ModelLanes.normalizeState(raw);

            return {
                ok         : snapshot !== null,
                reason     : snapshot !== null ? null : 'unanswered',
                snapshot,
                unsupported: false
            }
        } catch (error) {
            let unsupported = error?.fleetWireState === 'unsupported-method',
                noBridge    = !unsupported && typeof error?.message === 'string' && localTransportErrorMessages.has(error.message);

            return {
                ok      : false,
                reason  : unsupported ? 'unsupported' : (noBridge ? 'no-bridge' : 'unanswered'),
                snapshot: null,
                unsupported
            }
        }
    }

    /**
     * @summary Sends one bounded `setModelLaneState` call over the Fleet bridge without throwing.
     * @param {Object|null} bridge                   Active Fleet registry bridge.
     * @param {Object}      [options={}]             Write request parameters.
     * @param {Boolean}     options.enabled          Target enabled state.
     * @param {String}      options.lane             Target lane (`'embedding'` or `'chat'`).
     * @param {String|null} [options.reason=null]    Optional operator reason.
     * @param {Number}      [options.timeoutMs=60000] Timeout ceiling in milliseconds.
     * @returns {Promise<{notice: Object|null, ok: Boolean, result: Object|null, snapshot: Object|null, timedOut: Boolean}>} Outcome.
     */
    static async writeState(bridge, options={}) {
        let {enabled, lane, reason = null, timeoutMs = ModelLanes.defaultWriteTimeoutMs} = options;

        if (typeof bridge?.setModelLaneState !== 'function') {
            return {
                notice  : ModelLanes.describeWriteOutcome({error: {fleetWireState: 'unsupported-method'}, targetEnabled: enabled}),
                ok      : false,
                result  : null,
                snapshot: null,
                timedOut: false
            }
        }

        let payload = {
                enabled,
                lane,
                ...(typeof reason === 'string' && reason.trim() ? {reason: reason.trim()} : {})
            },
            timerId = null;

        try {
            let outcome = await Promise.race([
                Promise.resolve(bridge.setModelLaneState(payload)).then(result => ({result, timedOut: false})),
                new Promise(resolve => {
                    timerId = setTimeout(() => resolve({result: null, timedOut: true}), timeoutMs)
                })
            ]);

            clearTimeout(timerId);

            if (outcome.timedOut) {
                return {
                    notice  : ModelLanes.describeWriteOutcome({targetEnabled: enabled, timedOut: true}),
                    ok      : false,
                    result  : null,
                    snapshot: null,
                    timedOut: true
                }
            }

            let {result} = outcome;

            if (result?.ok === true) {
                return {
                    notice  : null,
                    ok      : true,
                    result,
                    snapshot: ModelLanes.normalizeState(result),
                    timedOut: false
                }
            }

            return {
                notice  : ModelLanes.describeWriteOutcome({result, targetEnabled: enabled}),
                ok      : false,
                result  : result ?? null,
                snapshot: null,
                timedOut: false
            }
        } catch (error) {
            clearTimeout(timerId);

            return {
                notice  : ModelLanes.describeWriteOutcome({error, targetEnabled: enabled}),
                ok      : false,
                result  : null,
                snapshot: null,
                timedOut: false
            }
        }
    }
}

export default Neo.setupClass(ModelLanes);
