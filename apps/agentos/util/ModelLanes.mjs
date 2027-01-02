import Base                                          from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import {FLEET_LOCAL_TRANSPORT_ERRORS as localErrors} from '../fleet/installFleetBridge.mjs';
import SetupAsks                                     from './SetupAsks.mjs';
import ViewerTime                                    from './ViewerTime.mjs';

const
    localTransportErrors   = Object.freeze(new Set(Object.values(localErrors))),
    laneKeys               = Object.freeze(['embedding', 'chat']),
    isLaneActive           = d => typeof d?.status === 'string' && d.status.trim() !== '' && d.status.trim() !== 'idle',
    isLaneProcessingPrompt = d => typeof d?.status === 'string' && d.status.trim() === 'processingPrompt',
    laneQueued             = d => Number.isInteger(d?.queued) && d.queued > 0 ? d.queued : 0,
    laneLastUsed           = d => typeof d?.lastUsedTime === 'number' && Number.isFinite(d.lastUsedTime) && d.lastUsedTime > 0 ? d.lastUsedTime : null,
    notApplicableCopy    = 'Local model switches do not apply to this connection. They appear when the plane and its local models run on this machine.',
    operatorOnlyCopy     = 'Only an operator account can switch local models. Connect with an operator session to change them.',
    laneDefinitions      = Object.freeze({
        embedding: Object.freeze({
            costLine : 'When off: searches by meaning fail and new memories wait. Catches up by itself once it is on again.',
            shortName: 'Embedding',
            title    : 'Embedding: finds memories and documents by meaning'
        }),
        chat: Object.freeze({
            costLine : 'When off: questions fail, summaries wait. Catches up by itself once it is on again.',
            shortName: 'Chat',
            title    : 'Chat: writes the summaries and answers questions'
        })
    }),
    unknownStatusCopy    = Object.freeze({
        'lms-unreachable': 'Unknown · local model host unreachable; asked again with the next snapshot',
        'no-bridge'      : 'Unknown · no host connection available to read local models',
        unanswered       : 'Unknown · the host has not answered; asked again with the next snapshot',
        unsupported      : 'Unknown · this Fleet server does not report local model state'
    }),
    outcomeCopy          = Object.freeze({
        'broken-record'          : 'The host could not read lms-model-lanes.json cleanly, so nothing changed. Repair or replace that file on this host before switching again.',
        degraded                 : 'The host could not complete the switch right now. Nothing changed here; try again once the host settles.',
        'no-principal'           : 'Operator sign-in is required to switch local models. Connect as an operator and try again.',
        'not-applicable'         : notApplicableCopy,
        'not-operator'           : operatorOnlyCopy,
        'operation-failed'       : 'The host could not save the switch right now. Nothing changed here; try again once the host settles.',
        refused                  : 'The host refused the switch. Nothing changed here; check operator sign-in and try again.',
        'seat-credential-refused': operatorOnlyCopy,
        'seat-identity-refused'  : operatorOnlyCopy,
        'unsupported-method'     : 'This Fleet server does not support local model switches yet. Update the Fleet server to use them.'
    });

/**
 * @summary Pure normalization, formatting, and Fleet read helpers for System view's local model switches.
 *
 * Projects `getModelLaneState` and `setModelLaneState` answers into plain-language row descriptors,
 * distinguishes active busy models from stalled ones across reads, and scopes transient notices to the state they belong to.
 *
 * @class AgentOS.util.ModelLanes
 * @extends Neo.core.Base
 */
class ModelLanes extends Base {
    static laneDefinitions   = laneDefinitions
    static laneKeys          = laneKeys
    static notApplicableCopy = notApplicableCopy
    static pollMs            = 1500
    static settleMs          = 30000
    static stalledPromptMs   = 900000
    static writeMs           = 60000

    static config = {
        /** @member {String} className='AgentOS.util.ModelLanes' */
        className: 'AgentOS.util.ModelLanes'
    }

    /**
     * @summary Builds the render-ready descriptor for one local model row from observed host state and pending intent.
     * @param {Object} [data={}] Inputs `{busyObserved, lane, options, pending, readStatus, snapshot}`.
     * @returns {Object} Render-ready lane descriptor.
     */
    static describeLane(data={}) {
        let {busyObserved = null, lane, options = {}, pending = null, readStatus = null, snapshot = null} = data,
            def       = laneDefinitions[lane] ?? {costLine: '', shortName: String(lane ?? ''), title: String(lane ?? '')},
            d         = snapshot?.applicable === true ? snapshot.lanes?.[lane] ?? null : null,
            broken    = snapshot?.brokenRecord === true,
            mem       = Number.isFinite(d?.memoryBytes) && d.memoryBytes >= 0 ? SetupAsks.gibText(d.memoryBytes) : null,
            sinceInfo = d?.since ? ModelLanes.formatSince(d.since, options) : null,
            baseTitle = sinceInfo?.title ?? (typeof d?.observedAt === 'string' && d.observedAt.trim() ? d.observedAt.trim() : null),
            modelText = typeof d?.model === 'string' && d.model.trim() ? d.model.trim() : null,
            row       = (statusKind, tone, statusText, {actionLabel = null, busy = false, statusTitle = baseTitle, targetEnabled = null} = {}) => ({
                actionAriaLabel: actionLabel ? `${actionLabel} ${def.shortName} model` : null,
                actionLabel, actionVisible: Boolean(actionLabel), busy, disabled: broken || !actionLabel,
                modelText, statusKind, statusText, statusTitle, targetEnabled, tone
            });

        if (pending?.phase === 'requesting' || pending?.phase === 'settling') {
            let req = pending.phase === 'requesting', label = req ? (pending.targetEnabled ? 'Turning on…' : 'Turning off…') : (pending.targetEnabled ? 'Loading…' : 'Unloading…');
            return row(pending.targetEnabled ? 'loading' : 'unloading', 'is-pending', !req && !pending.targetEnabled && mem ? `${label} · ${mem}` : label, {actionLabel: label, busy: true, targetEnabled: pending.targetEnabled})
        }
        if (!d || typeof d.enabled !== 'boolean') return row('unknown', 'is-unknown', unknownStatusCopy[readStatus] ?? unknownStatusCopy.unanswered);
        if (!d.enabled) {
            if (d.pendingUnload === true) return row('unloading', 'is-pending', mem ? `Unloading… · ${mem}` : 'Unloading…', {actionLabel: 'Unloading…', busy: true});
            let offPart = sinceInfo ? `Off since ${sinceInfo.text}` : 'Off';
            return d.loadedAgainstDecision === true
                ? row('off-still-loaded', 'is-warn', `${offPart} · ${mem ? `still loaded (${mem})` : 'still loaded in memory'}`, {actionLabel: 'Turn on', targetEnabled: true})
                : row('off', 'is-off', offPart, {actionLabel: 'Turn on', targetEnabled: true})
        }
        if (d.loaded === true) {
            let nowMs        = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now()),
                active       = isLaneActive(d),
                queued       = laneQueued(d),
                lastUsedTime = laneLastUsed(d),
                lastUsed     = lastUsedTime !== null ? ViewerTime.formatViewerTime(lastUsedTime, options) : null,
                offBtn       = {actionLabel: 'Turn off', targetEnabled: false};

            if (active || queued > 0) {
                let observedEnd = Number.isFinite(busyObserved?.seenAt) ? busyObserved.seenAt : nowMs,
                    stalled     = Boolean(
                        isLaneProcessingPrompt(d) &&
                        busyObserved &&
                        busyObserved.lastUsedTime === lastUsedTime &&
                        Number.isFinite(busyObserved.observedAt) &&
                        observedEnd - busyObserved.observedAt >= ModelLanes.stalledPromptMs
                    );

                if (stalled) {
                    let parts = ['Loaded, no answer for 15 min', ...(lastUsed ? [`last answer ${lastUsed.text}`] : []), ...(queued ? [`${queued} queued`] : []), ...(mem ? [mem] : [])];
                    return row('hung', 'is-bad', parts.join(' · '), {...offBtn, statusTitle: lastUsed?.title ?? baseTitle})
                }

                let parts = ['Loaded, busy', ...(lastUsed ? [`last answer ${lastUsed.text}`] : []), ...(queued ? [`${queued} queued`] : []), ...(mem ? [mem] : [])];
                return row('busy', 'is-warn', parts.join(' · '), {...offBtn, statusTitle: lastUsed?.title ?? baseTitle})
            }
            return row('loaded', 'is-loaded', mem ? `Loaded · ${mem}` : 'Loaded', offBtn)
        }
        return d.loaded === false
            ? row('on-idle', 'is-idle', 'On · not loaded, loads by itself on the next pass', {actionLabel: 'Turn off', targetEnabled: false})
            : row('unknown', 'is-unknown', snapshot.lmsReachable === false ? unknownStatusCopy['lms-unreachable'] : unknownStatusCopy.unanswered)
    }

    /**
     * @summary Maps a non-settled switch result, wire error, write timeout, or settle timeout into a plain-word notice.
     * @param {Object} [data={}] Inputs `{error, laneData, result, settleExpired, shellMode, targetEnabled, timedOut}`.
     * @returns {{kind: String, text: String, tone: String}} Bounded notice descriptor.
     */
    static describeWriteOutcome(data={}) {
        let {error = null, laneData = null, result = null, settleExpired = false, shellMode = false, targetEnabled = false, timedOut = false} = data;

        if (settleExpired) {
            if (!targetEnabled) return {kind: 'late-change', text: 'Turn-off was saved, but the host is still unloading the model. Asked again with the next snapshot.', tone: 'is-warn'};
            return laneData?.enabled === true
                ? {kind: 'saved-on-demand', text: 'Turn-on was saved. The model loads by itself on the next pass.', tone: 'is-info'}
                : {kind: 'late-change', text: 'Turn-on was saved, but the host has not confirmed the change yet. Asked again with the next snapshot.', tone: 'is-warn'}
        }
        if (timedOut) return {kind: 'timeout', text: 'No answer yet. The question may still be open.', tone: 'is-warn'};
        if (result?.status === 'not-confirmed') return {kind: 'not-confirmed', text: 'Not confirmed — nothing changed.', tone: 'is-info'};
        if (result?.status === 'busy') return {kind: 'busy', text: 'Another confirmation window is already open — finish that one first.', tone: 'is-info'};
        if (result?.status === 'confirmation-required') {
            return {kind: 'confirmation-required', text: shellMode ? 'Confirmation did not open — nothing changed.' : 'Confirmation is required in the desktop app to change local models. Open this view in the desktop app to switch them.', tone: 'is-info'}
        }
        if (typeof result?.code === 'string' && outcomeCopy[result.code]) return {kind: result.code, text: outcomeCopy[result.code], tone: 'is-warn'};
        if (result && (result.ok === false || result.status === 'refused' || result.status === 'rejected')) return {kind: 'refused', text: outcomeCopy.refused, tone: 'is-warn'};
        if (error?.fleetWireState && outcomeCopy[error.fleetWireState]) return {kind: error.fleetWireState, text: outcomeCopy[error.fleetWireState], tone: 'is-warn'};
        if (error?.fleetConnectionState === 'unreachable') return {kind: 'unreachable', text: 'The host is unreachable right now. Nothing changed here; asked again with the next snapshot.', tone: 'is-warn'};
        return {kind: 'error', text: `Could not turn the model ${targetEnabled ? 'on' : 'off'} right now. Nothing changed here; try again on the next snapshot.`, tone: 'is-warn'}
    }

    /**
     * @summary Formats a timestamp for "Off since …" via {@link AgentOS.util.ViewerTime#formatViewerTime}.
     * @param {String|Number|Date|null} instant      Timestamp to format.
     * @param {Object}                  [options={}] Optional `locale`, `now`, and `timeZone` overrides.
     * @returns {{text: String, title: String}|null} Viewer-local text and exact ISO UTC title, or `null`.
     */
    static formatSince(instant, options={}) {
        let formatted = ViewerTime.formatViewerTime(instant, options);
        if (!formatted) return null;
        let timeOnly = ViewerTime.formatViewerTime(instant, {...options, now: instant})?.text,
            nowMs    = options.now instanceof Date ? options.now.getTime() : (options.now ?? Date.now());
        if (formatted.text === timeOnly) return {text: `today, ${timeOnly}`, title: formatted.title};
        if (ViewerTime.formatViewerTime(instant, {...options, now: nowMs - 86_400_000})?.text === timeOnly) return {text: `yesterday, ${timeOnly}`, title: formatted.title};
        return formatted
    }

    /**
     * @summary Checks whether observed host lane data has reached the settled post-switch state.
     * @param {Object} [data={}] Inputs `{lane, snapshot, targetEnabled}`.
     * @returns {Boolean} True once the host observes the settled target state.
     */
    static isTransitionSettled(data={}) {
        let {lane, snapshot, targetEnabled} = data, d = snapshot?.lanes?.[lane];
        return Boolean(snapshot && (snapshot.applicable === false || (d && d.enabled === targetEnabled && (targetEnabled ? d.loaded === true : d.loaded !== true && d.pendingUnload !== true))))
    }

    /**
     * @summary Computes one lane's state fingerprint so transient notices expire when host state changes.
     * @param {String}      lane     Model lane key.
     * @param {Object|null} snapshot Normalized host state.
     * @returns {String} Deterministic state key.
     */
    static laneStateKey(lane, snapshot) {
        let d = snapshot?.applicable === true ? snapshot.lanes?.[lane] : null;
        return d
            ? [d.enabled, d.loaded === true ? true : (d.loaded === false ? false : null), d.pendingUnload === true, d.loadedAgainstDecision === true, d.since ?? '', d.status ?? '', d.queued ?? '', d.lastUsedTime ?? '', snapshot.brokenRecord].join('|')
            : (snapshot?.applicable === false ? 'na' : 'unknown')
    }

    /**
     * @summary Normalizes a raw `getModelLaneState()` wire answer into the validated snapshot shape, or `null`.
     * @param {*} raw Raw wire payload.
     * @returns {Object|null} Validated snapshot, or `null` when absent or malformed.
     */
    static normalizeState(raw) {
        if (!Neo.isObject(raw) || typeof raw.applicable !== 'boolean') return null;
        if (!raw.applicable) return {applicable: false, brokenRecord: false, lanes: null, lmsReachable: null};
        let rawLanes = Neo.isObject(raw.lanes) ? raw.lanes : {}, lanes = {};
        laneKeys.forEach(k => { lanes[k] = Neo.isObject(rawLanes[k]) && typeof rawLanes[k].enabled === 'boolean' ? rawLanes[k] : null });
        return {applicable: true, brokenRecord: raw.recordHealth?.status === 'broken' || raw.brokenRecord === true, lanes, lmsReachable: typeof raw.lmsReachable === 'boolean' ? raw.lmsReachable : null}
    }

    /**
     * @summary Tracks per-lane continuous `processingPrompt` observation across reads, preserving the count across
     * failed reads (`snapshot === null`), clearing when a lane leaves `processingPrompt`, and resetting when `lastUsedTime` advances.
     * @param {Object}      [observedByLane={}] Previous `{[lane]: {lastUsedTime, observedAt, seenAt}}` map.
     * @param {Object|null} [snapshot=null]     Normalized host state (`null` preserves existing observations).
     * @param {Number|Date} [now=Date.now()]    Current timestamp (epoch ms or `Date`).
     * @returns {Object} Next per-lane `processingPrompt` observation map.
     */
    static observeBusy(observedByLane={}, snapshot=null, now=Date.now()) {
        if (snapshot === null) return {...observedByLane};
        if (snapshot?.applicable !== true) return {};
        let nowMs = now instanceof Date ? now.getTime() : now,
            next  = {};
        laneKeys.forEach(lane => {
            let d = snapshot.lanes?.[lane];
            if (!d || d.enabled !== true || d.loaded !== true || !isLaneProcessingPrompt(d)) return;
            let lastUsedTime = laneLastUsed(d),
                prev         = observedByLane?.[lane];
            next[lane] = prev && prev.lastUsedTime === lastUsedTime && Number.isFinite(prev.observedAt)
                ? {lastUsedTime, observedAt: prev.observedAt, seenAt: nowMs}
                : {lastUsedTime, observedAt: nowMs, seenAt: nowMs}
        });
        return next
    }

    /**
     * @summary Reads live local model lane state from the active Fleet bridge without throwing.
     * @param {Object|null} bridge Active Fleet registry bridge.
     * @returns {Promise<{ok: Boolean, reason: String|null, snapshot: Object|null, unsupported: Boolean}>} Read result.
     */
    static async readState(bridge) {
        if (typeof bridge?.getModelLaneState !== 'function') return {ok: false, reason: 'no-bridge', snapshot: null, unsupported: true};
        try {
            let snapshot = ModelLanes.normalizeState(await bridge.getModelLaneState());
            return {ok: snapshot !== null, reason: snapshot !== null ? null : 'unanswered', snapshot, unsupported: false}
        } catch (error) {
            let unsupported = error?.fleetWireState === 'unsupported-method',
                noBridge    = !unsupported && typeof error?.message === 'string' && localTransportErrors.has(error.message);
            return {ok: false, reason: unsupported ? 'unsupported' : (noBridge ? 'no-bridge' : 'unanswered'), snapshot: null, unsupported}
        }
    }
}

export default Neo.setupClass(ModelLanes);
