import Base          from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import HarnessChoice from './HarnessChoice.mjs';

const
    refusalStates  = Object.freeze(['refused', 'unavailable', 'unsupported']),
    appliedStates  = Object.freeze(['applied', 'kept', 'restored']),
    displayMissRe  = /target\s+display\s+is\s+not\s+currently\s+connected|display.*not.*connected|monitor.*disconnected/i,
    missingCopy    = 'The saved monitor is not connected right now. Your saved place is kept until it returns.',
    unsupportedMsg = 'This Fleet does not offer window placement controls yet.',
    hostRefusalMsg = 'This computer refused window control for this seat.',
    defaultFailure = "Couldn't update the window place on this computer.",
    actionSpecs    = Object.freeze({
        read  : {method: 'getSeatWindowState',    fallback: "Couldn't read the window place right now."},
        adopt : {method: 'adoptSeatWindowTarget', fallback: "The place couldn't be saved on this computer."},
        apply : {method: 'applySeatWindowTarget', fallback: "The window couldn't be moved right now."},
        forget: {method: 'setSeatWindowTarget',   fallback: "The saved place couldn't be cleared right now."}
    }),
    wireMessages   = Object.freeze({refused: 'The Fleet refused the window action.', degraded: 'The Fleet could not complete the window action.', 'operation-failed': 'The Fleet could not complete the window action.'}),
    reasonMatchers = Object.freeze([
        [/osascript.*(?:unavailable|not\s+found|enoent)/i, 'Window placement is not available on this computer.'],
        [/assistive\s+access|\(-25211\)|apple\s+events|system\s+events|\(-1743\)|privilege\s+violation|\(-10004\)|accessibility|system\s*&\s*app\s*protection|privacy\s*&\s*security|system\s+settings|automation\s+permission|\bosascript\b/i, hostRefusalMsg],
        [displayMissRe,                                    missingCopy],
        [/seat\s+is\s+not\s+running/i,                     'This seat is not running right now.'],
        [/stopped\s+before\s+its\s+window\s+appeared/i,    'The seat stopped before its window opened.'],
        [/no\s+visible\s+window|window-not-found|no\s+window\s+appeared|\(-1719\)/i, 'No open window was found for this seat.'],
        [/could\s+not\s+match\s+the\s+window\s+to\s+a\s+connected\s+display/i,       'Could not match the seat window to a connected monitor.'],
        [/target\s+rectangle\s+cannot\s+fit/i,             'The saved window size does not fit on this monitor right now.'],
        [/did\s+not\s+take\s+the\s+requested\s+frame/i,    'The seat window did not move to the saved place.'],
        [/could\s+not\s+be\s+moved\s+or\s+read\s+back/i,   'The seat window could not be moved right now.'],
        [/window\s+placement\s+is\s+not\s+supported\s+on|no\s+window\s+adapter\s+on/i, 'Window placement is not supported on this platform.'],
        [/host\s+display\s+list/i,                         'Connected monitors could not be read right now.'],
        [/does\s+not\s+have\s+a\s+managed\s+desktop\s+window/i, 'This seat manages its own window.'],
        [/no\s+saved\s+window\s+target/i,                  'No saved place yet.']
    ]);

/**
 * @summary Translates Fleet seat window state into plain-word copy and invokes the four seat
 * window-place wire verbs. Unknown server errors map to plain text with raw text kept in `title`.
 * @class AgentOS.util.SeatWindowTarget
 * @extends Neo.core.Base
 */
class SeatWindowTarget extends Base {
    static config = {
        /** @member {String} className='AgentOS.util.SeatWindowTarget' @protected */
        className: 'AgentOS.util.SeatWindowTarget'
    }

    /** @summary Whether a harness type runs as a managed desktop window (`runsAs === 'app'`). @param {String|null} harnessType @returns {Boolean} */
    static isDesktopHarness(harnessType) { return HarnessChoice.choiceOf(harnessType)?.runsAs === 'app' }
    /** @summary Stable comparison key for one seat's saved window target. @param {Object|null} target @param {String} [agentId=''] @returns {String} */
    static targetKey(target, agentId = '') {
        const uuid = typeof target?.displayUuid === 'string' ? target.displayUuid.trim() : '';
        return `${agentId ?? ''}|${uuid}|${uuid ? (target.setAt ?? '') : ''}`
    }
    /** @summary Resolves the connected display matching `target.displayUuid`, or `null`. @param {Object|null} target @param {Object[]|null} displays @returns {Object|null} */
    static matchDisplay(target, displays) { return target?.displayUuid && Array.isArray(displays) ? displays.find(d => d?.displayUuid === target.displayUuid) ?? null : null }
    /** @summary Whether a retained placement refusal belongs to the current saved target. @param {Object|null} target @param {Object|null} placement @returns {Boolean} */
    static isActiveRefusal(target, placement) {
        if (!target?.displayUuid || placement?.source !== 'target' || !refusalStates.includes(placement?.state)) return false;
        const atMs = Date.parse(placement.at), setAtMs = Date.parse(target.setAt);
        return Number.isFinite(atMs) && Number.isFinite(setAtMs) && atMs >= setAtMs
    }

    /** @summary Translates a host/server reason into plain-word `text` and an optional raw-error tooltip `title`. @param {*} reason @param {String} [fallback] @returns {{text: String, title: String|null}} */
    static explainReason(reason, fallback = defaultFailure) {
        const text = typeof reason === 'string' ? reason.trim() : '';
        if (!text) return {text: fallback, title: null};
        for (const [pattern, copy] of reasonMatchers) {
            if (pattern.test(text)) return {text: copy, title: null}
        }
        return {text: fallback, title: text}
    }

    /** @summary Classifies a wire error or domain refusal into plain copy, optional tooltip, and support flag. @param {*} errorOrResult @param {String} [fallback] @returns {{reason: String, title: String|null, unsupported: Boolean}} */
    static refusalOf(errorOrResult, fallback = defaultFailure) {
        if (errorOrResult?.fleetWireState === 'unsupported-method' || errorOrResult?.status === 'not-wired') {
            return {reason: unsupportedMsg, title: null, unsupported: true}
        }
        if (typeof errorOrResult?.reason === 'string' && errorOrResult.reason.trim()) {
            const {text, title} = SeatWindowTarget.explainReason(errorOrResult.reason, fallback);
            return {reason: text, title, unsupported: false}
        }
        const reason = wireMessages[errorOrResult?.fleetWireState]
            ?? (errorOrResult?.fleetConnectionState === 'unreachable' ? 'The Fleet is unreachable right now.' : fallback);
        return {reason, title: null, unsupported: false}
    }

    /** @summary Builds the plain-word view model for `SeatWindowTargetContainer`. @param {Object} [options={}] @returns {Object} */
    static describe({record = null, windowState = null, unsupported = false} = {}) {
        const
            state          = windowState?.agentId ? windowState : null,
            rawTarget      = state ? state.target : record?.windowTarget,
            target         = typeof rawTarget?.displayUuid === 'string' && rawTarget.displayUuid.trim() ? rawTarget : null,
            placement      = state?.windowPlacement ?? record?.windowPlacement ?? null,
            supported      = state ? state.supported !== false : true,
            stopped        = record?.state === 'off' || record?.participationStatus === 'operator_benched',
            displaysKnown  = Boolean(state && supported && !state.degraded),
            matchedDisplay = SeatWindowTarget.matchDisplay(target, state?.displays),
            activeRefusal  = SeatWindowTarget.isActiveRefusal(target, placement),
            refusalMissing = activeRefusal && displayMissRe.test(placement.reason ?? '') && (!placement.displayUuid || placement.displayUuid === target.displayUuid),
            displayMissing = Boolean(target) && ((displaysKnown && !matchedDisplay) || (!displaysKnown && refusalMissing));

        let statusText = 'No saved place yet.', statusTone = 'empty', detailReason = null, detailTitle = null, detailTone = 'refused';

        if (unsupported && !target) { statusText = unsupportedMsg; statusTone = 'unsupported' }
        else if (!supported && !target) { statusText = SeatWindowTarget.explainReason(state?.reason, 'Window placement is not supported for this seat.').text; statusTone = 'unsupported' }
        else if (target) {
            if (matchedDisplay) { statusText = `Saved on ${matchedDisplay.name?.trim() || 'Connected monitor'}`; statusTone = 'saved' }
            else if (displayMissing) { statusText = 'Saved place · monitor disconnected'; statusTone = 'missing'; detailReason = missingCopy }
            else { statusText = 'Saved place'; statusTone = 'saved' }
        }

        if (!detailReason) {
            if (!supported && target) ({text: detailReason, title: detailTitle} = SeatWindowTarget.explainReason(state?.reason, 'Window placement is not supported on this platform.'));
            else if (state?.degraded) ({text: detailReason, title: detailTitle} = SeatWindowTarget.explainReason(state.reason, 'Connected monitors could not be read right now.'));
            else if (activeRefusal && placement.reason) ({text: detailReason, title: detailTitle} = SeatWindowTarget.explainReason(placement.reason, actionSpecs.apply.fallback));
            else if (stopped && supported && !unsupported) { detailReason = 'Start this seat to save or move its window.'; detailTone = 'info' }
        }

        return {detailReason, detailTitle, detailTone, displayMissing, hasTarget: Boolean(target), matchedDisplay, statusText, statusTone, stopped, supported, target}
    }

    /** @summary Invokes one seat-window wire verb (`read`|`adopt`|`apply`|`forget`) safely without throwing. @param {Object|null} bridge @param {String} action @param {String} agentId @returns {Promise<Object>} */
    static async invoke(bridge, action, agentId) {
        const spec = actionSpecs[action];
        if (!spec || typeof bridge?.[spec.method] !== 'function') return {ok: false, reason: unsupportedMsg, title: null, unsupported: true};

        let result;
        try { result = await bridge[spec.method](action === 'forget' ? {agentId, target: null} : {agentId}) }
        catch (error) { return {ok: false, ...SeatWindowTarget.refusalOf(error, spec.fallback)} }

        if (!result || result.status === 'rejected' || result.status === 'not-wired') return {ok: false, ...SeatWindowTarget.refusalOf(result, spec.fallback)};
        if (action === 'read') return result.agentId ? {ok: true, state: result} : {ok: false, reason: spec.fallback, title: null, unsupported: false};
        if (action === 'adopt') return result.status === 'adopted' && result.target?.displayUuid ? {ok: true, state: result, target: result.target} : {ok: false, ...SeatWindowTarget.refusalOf(result, spec.fallback)};
        if (action === 'forget') return result.status === 'accepted' ? {ok: true, state: result, target: null} : {ok: false, ...SeatWindowTarget.refusalOf(result, spec.fallback)};

        return appliedStates.includes(result.state)
            ? {ok: true, alreadyThere: result.state === 'kept', placement: result, target: result.target}
            : {ok: false, placement: result, ...SeatWindowTarget.refusalOf(result, spec.fallback)}
    }
}

export default Neo.setupClass(SeatWindowTarget);
