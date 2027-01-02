import Base          from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import HarnessChoice from './HarnessChoice.mjs';
import ViewerTime    from './ViewerTime.mjs';

const
    rectKeys               = Object.freeze(['x', 'y', 'width', 'height']),
    placementSources       = Object.freeze(['target', 'last-captured']),
    refusalPlacementStates = Object.freeze(['refused', 'unavailable', 'unsupported']),
    appliedPlacementStates = Object.freeze(['applied', 'kept', 'restored']),
    windowWireMethods      = Object.freeze([
        'getSeatWindowState',
        'setSeatWindowTarget',
        'adoptSeatWindowTarget',
        'applySeatWindowTarget'
    ]),
    hostRefusalPattern     = /assistive\s+access|\(-25211\)|apple\s+events|system\s+events|\(-1743\)|privilege\s+violation|\(-10004\)|accessibility|system\s*&\s*app\s*protection|privacy\s*&\s*security|system\s+settings|automation\s+permission/i,
    osascriptMissingRe     = /osascript.*(?:unavailable|not\s+found|enoent)/i,
    osascriptAnyRe         = /\bosascript\b/i,
    displayMissingRe       = /target\s+display\s+is\s+not\s+currently\s+connected|display.*not.*connected|monitor.*disconnected/i,
    notRunningRe           = /seat\s+is\s+not\s+running/i,
    noWindowRe             = /no\s+visible\s+window|window-not-found|no\s+window\s+appeared|\(-1719\)/i,
    notMatchedDisplayRe    = /could\s+not\s+match\s+the\s+window\s+to\s+a\s+connected\s+display/i,
    cannotFitDisplayRe     = /target\s+rectangle\s+cannot\s+fit/i,
    frameRejectedRe        = /did\s+not\s+take\s+the\s+requested\s+frame/i,
    moveFailedRe           = /could\s+not\s+be\s+moved\s+or\s+read\s+back/i,
    unsupportedPlatformRe  = /window\s+placement\s+is\s+not\s+supported\s+on|no\s+window\s+adapter\s+on/i,
    displayListFailedRe    = /host\s+display\s+list/i,
    noManagedWindowRe      = /does\s+not\s+have\s+a\s+managed\s+desktop\s+window/i,
    noSavedTargetRe        = /no\s+saved\s+window\s+target/i,
    stoppedBeforeWindowRe  = /stopped\s+before\s+its\s+window\s+appeared/i,
    unixPathRe             = /(^|[\s(['"])\/(?:[^\s/'"()[\]]+\/)+[^\s/'"()[\]]*/g,
    windowsPathRe          = /[A-Za-z]:\\[^\s'"()[\]]+/g,
    hostPermissionFallback = 'This computer refused window control for this seat.',
    missingMonitorMessage  = 'The saved monitor is not connected right now. Your saved place is kept until it returns.',
    unsupportedFleetCopy   = 'This Fleet does not offer window placement controls yet.';

/**
 * @summary Validates, formats, translates, and invokes monitor-anchored window placement operations
 * for external desktop-harness seats.
 *
 * Consumes the Fleet roster row's `windowTarget` and `windowPlacement` projections alongside the
 * four Fleet wire verbs (`getSeatWindowState`, `adoptSeatWindowTarget`, `applySeatWindowTarget`,
 * `setSeatWindowTarget`). All refusal and host reasons pass through {@link #plainReason} so UI copy
 * stays in plain words, strips filesystem paths, and never advises granting OS permission overrides.
 *
 * @class AgentOS.util.SeatWindowTarget
 * @extends Neo.core.Base
 */
class SeatWindowTarget extends Base {
    /**
     * Fleet wire method names consumed by the seat window-place surface.
     * @member {ReadonlyArray<String>} wireMethods
     * @static
     */
    static wireMethods = windowWireMethods

    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatWindowTarget'
         * @protected
         */
        className: 'AgentOS.util.SeatWindowTarget'
    }

    /**
     * @summary Whether a harness type runs as a managed desktop application window (`runsAs === 'app'`).
     * @param {String|null|undefined} harnessType
     * @returns {Boolean}
     */
    static isDesktopHarness(harnessType) {
        return HarnessChoice.choiceOf(harnessType)?.runsAs === 'app'
    }

    /**
     * @summary Validates a window rectangle `{x, y, width, height}` with positive integer dimensions.
     * @param {*} raw
     * @returns {{x: Number, y: Number, width: Number, height: Number}|null}
     */
    static normalizeRect(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null
        }

        if (!rectKeys.every(key => Number.isFinite(raw[key])) || raw.width <= 0 || raw.height <= 0) {
            return null
        }

        return {
            x     : Math.round(raw.x),
            y     : Math.round(raw.y),
            width : Math.round(raw.width),
            height: Math.round(raw.height)
        }
    }

    /**
     * @summary Validates a persisted monitor-anchored target `{displayUuid, rect, setAt}`, or returns `null`.
     * @param {*} raw
     * @returns {{displayUuid: String, rect: Object, setAt: String|null}|null}
     */
    static normalizeTarget(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null
        }

        const
            displayUuid = typeof raw.displayUuid === 'string' ? raw.displayUuid.trim() : '',
            rect        = SeatWindowTarget.normalizeRect(raw.rect),
            setAt       = typeof raw.setAt === 'string' && !Number.isNaN(Date.parse(raw.setAt)) ? raw.setAt : null;

        if (!displayUuid || !rect) {
            return null
        }

        return {displayUuid, rect, setAt}
    }

    /**
     * @summary Validates one connected display entry from `getSeatWindowState.displays[]`.
     * @param {*} raw
     * @returns {{displayUuid: String, displayId: Number|null, name: String, isPrimary: Boolean, bounds: Object|null, workArea: Object|null}|null}
     */
    static normalizeDisplay(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null
        }

        const displayUuid = typeof raw.displayUuid === 'string' ? raw.displayUuid.trim() : '';

        if (!displayUuid) {
            return null
        }

        const
            displayId = Number.isInteger(raw.displayId) ? raw.displayId : null,
            name      = typeof raw.name === 'string' && raw.name.trim()
                ? raw.name.trim()
                : (displayId !== null ? `Display ${displayId}` : 'Connected monitor');

        return {
            displayUuid,
            displayId,
            name,
            isPrimary: Boolean(raw.isPrimary),
            bounds   : SeatWindowTarget.normalizeRect(raw.bounds),
            workArea : SeatWindowTarget.normalizeRect(raw.workArea)
        }
    }

    /**
     * @summary Validates a seat window placement status `{state, reason, source, rect, at, displayUuid}`.
     * @param {*} raw
     * @returns {{state: String, reason: String|null, source: String|null, rect: Object|null, at: String|null, displayUuid: String|null}|null}
     */
    static normalizePlacement(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.state !== 'string' || !raw.state.trim()) {
            return null
        }

        const displayUuid = typeof raw.displayUuid === 'string' && raw.displayUuid.trim() ? raw.displayUuid.trim() : null;

        return {
            state      : raw.state.trim(),
            reason     : typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
            source     : placementSources.includes(raw.source) ? raw.source : null,
            rect       : SeatWindowTarget.normalizeRect(raw.rect ?? raw.observed),
            at         : typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? raw.at : null,
            displayUuid
        }
    }

    /**
     * @summary Normalizes a `getSeatWindowState` (or adopt/set state) reply into a safe snapshot.
     * @param {*} raw
     * @returns {Object|null}
     */
    static normalizeState(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.agentId !== 'string' || !raw.agentId.trim()) {
            return null
        }

        const displays = Array.isArray(raw.displays)
            ? raw.displays.map(item => SeatWindowTarget.normalizeDisplay(item)).filter(Boolean)
            : [];

        return {
            agentId        : raw.agentId.trim(),
            supported      : raw.supported !== false,
            degraded       : Boolean(raw.degraded),
            reason         : typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
            displays,
            target         : SeatWindowTarget.normalizeTarget(raw.target),
            lastCaptured   : raw.lastCaptured && typeof raw.lastCaptured === 'object' ? raw.lastCaptured : null,
            windowPlacement: SeatWindowTarget.normalizePlacement(raw.windowPlacement ?? raw.placement)
        }
    }

    /**
     * @summary Translates any Brain window-placement reason into concise, honest plain words.
     * Strips filesystem paths and blocks macOS permission-override wording or raw scripting codes.
     * @param {*}           reason
     * @param {String|null} [fallback=null]
     * @returns {String|null}
     */
    static plainReason(reason, fallback = null) {
        const text = typeof reason === 'string' ? reason.trim() : '';

        if (!text) {
            return fallback
        }

        if (hostRefusalPattern.test(text)) {
            return hostPermissionFallback
        }

        if (osascriptMissingRe.test(text)) {
            return 'Window placement is not available on this computer.'
        }

        if (displayMissingRe.test(text)) {
            return missingMonitorMessage
        }

        if (notRunningRe.test(text)) {
            return 'This seat is not running right now.'
        }

        if (stoppedBeforeWindowRe.test(text)) {
            return 'The seat stopped before its window opened.'
        }

        if (noWindowRe.test(text)) {
            return 'No open window was found for this seat.'
        }

        if (notMatchedDisplayRe.test(text)) {
            return 'Could not match the seat window to a connected monitor.'
        }

        if (cannotFitDisplayRe.test(text)) {
            return 'The saved window size does not fit on this monitor right now.'
        }

        if (frameRejectedRe.test(text)) {
            return 'The seat window did not move to the saved place (the monitor or app may have clamped it).'
        }

        if (moveFailedRe.test(text)) {
            return 'The seat window could not be moved right now.'
        }

        if (unsupportedPlatformRe.test(text)) {
            return 'Window placement is not supported on this platform.'
        }

        if (displayListFailedRe.test(text)) {
            return 'Connected monitors could not be read right now.'
        }

        if (noManagedWindowRe.test(text)) {
            return 'This seat manages its own window.'
        }

        if (noSavedTargetRe.test(text)) {
            return 'No saved place yet.'
        }

        if (osascriptAnyRe.test(text)) {
            return hostPermissionFallback
        }

        const sanitized = text
            .replace(windowsPathRe, '')
            .replace(unixPathRe, '$1')
            .replace(/\s{2,}/g, ' ')
            .trim();

        if (!sanitized || hostRefusalPattern.test(sanitized) || osascriptAnyRe.test(sanitized)) {
            return fallback ?? hostPermissionFallback
        }

        return sanitized.length > 200 ? `${sanitized.slice(0, 197)}…` : sanitized
    }

    /**
     * @summary Whether a wire error or envelope indicates an older Fleet without window-place verbs.
     * @param {*} errorOrResult
     * @returns {Boolean}
     */
    static isUnsupportedError(errorOrResult) {
        return errorOrResult?.fleetWireState === 'unsupported-method'
            || errorOrResult?.status === 'not-wired'
    }

    /**
     * @summary Classifies a wire error or domain refusal into bounded plain-word copy and whether
     * the connected Fleet lacks the window-place verbs.
     * @param {*}      errorOrResult
     * @param {String} [fallback='The window action could not be completed.']
     * @returns {{reason: String, unsupported: Boolean}}
     */
    static refusalOf(errorOrResult, fallback = 'The window action could not be completed.') {
        if (SeatWindowTarget.isUnsupportedError(errorOrResult)) {
            return {reason: unsupportedFleetCopy, unsupported: true}
        }

        if (typeof errorOrResult?.reason === 'string' && errorOrResult.reason.trim()) {
            return {
                reason     : SeatWindowTarget.plainReason(errorOrResult.reason, fallback),
                unsupported: false
            }
        }

        switch (errorOrResult?.fleetWireState) {
            case 'refused':
                return {reason: 'The Fleet refused the window action.', unsupported: false}
            case 'degraded':
            case 'operation-failed':
                return {reason: 'The Fleet could not complete the window action.', unsupported: false}
        }

        return {
            reason     : errorOrResult?.fleetConnectionState === 'unreachable'
                ? 'The Fleet is unreachable right now.'
                : fallback,
            unsupported: false
        }
    }

    /**
     * @summary Resolves the connected display matching a saved target's `displayUuid`, if present.
     * @param {Object|null} target
     * @param {Object[]|null} displays
     * @returns {Object|null}
     */
    static matchDisplay(target, displays) {
        if (!target?.displayUuid || !Array.isArray(displays)) {
            return null
        }

        return displays.find(entry => entry?.displayUuid === target.displayUuid) ?? null
    }

    /**
     * @summary Builds the plain-word display model for `SeatWindowTargetContainer` from the current
     * seat record, fetched window state, clock, and bridge support flag.
     * @param {Object}        [options={}]
     * @param {Object|null}   [options.record=null]
     * @param {Object|null}   [options.windowState=null]
     * @param {Number|null}   [options.now=null]
     * @param {Boolean}       [options.unsupported=false]
     * @returns {{detailReason: String|null, displayMissing: Boolean, hasTarget: Boolean, matchedDisplay: Object|null, placement: Object|null, statusText: String, statusTitle: String|null, statusTone: String, supported: Boolean, target: Object|null}}
     */
    static describe({record = null, windowState = null, now = null, unsupported = false} = {}) {
        const
            state          = SeatWindowTarget.normalizeState(windowState),
            target         = state ? state.target : SeatWindowTarget.normalizeTarget(record?.windowTarget),
            placement      = state?.windowPlacement ?? SeatWindowTarget.normalizePlacement(record?.windowPlacement),
            supported      = state ? state.supported : true,
            displaysKnown  = Boolean(state && state.supported && !state.degraded),
            matchedDisplay = SeatWindowTarget.matchDisplay(target, state?.displays),
            placementSaysMissing = Boolean(
                target &&
                placement &&
                refusalPlacementStates.includes(placement.state) &&
                typeof placement.reason === 'string' &&
                displayMissingRe.test(placement.reason) &&
                (!placement.displayUuid || placement.displayUuid === target.displayUuid)
            ),
            displayMissing = Boolean(target) && (
                (displaysKnown && !matchedDisplay) ||
                (!displaysKnown && placementSaysMissing)
            ),
            savedTime      = target?.setAt
                ? ViewerTime.formatViewerTime(target.setAt, Number.isFinite(now) ? {now} : {})
                : null;

        let statusText  = 'No saved place yet.',
            statusTone  = 'empty',
            statusTitle = null,
            detailReason = null;

        if (unsupported && !target) {
            statusText = unsupportedFleetCopy;
            statusTone = 'unsupported'
        } else if (!supported && !target) {
            statusText = SeatWindowTarget.plainReason(state?.reason, 'Window placement is not supported for this seat.');
            statusTone = 'unsupported'
        } else if (target) {
            if (matchedDisplay) {
                statusText  = `Saved on ${matchedDisplay.name}`;
                statusTone  = 'saved';
                statusTitle = savedTime ? `${statusText} · saved ${savedTime.title}` : statusText
            } else if (displayMissing) {
                statusText   = 'Saved place · monitor disconnected';
                statusTone   = 'missing';
                statusTitle  = savedTime ? `Saved ${savedTime.title}` : null;
                detailReason = missingMonitorMessage
            } else {
                statusText  = 'Saved place';
                statusTone  = 'saved';
                statusTitle = savedTime ? `Saved place · saved ${savedTime.title}` : null
            }
        }

        if (!detailReason) {
            if (!supported && target) {
                detailReason = SeatWindowTarget.plainReason(state?.reason, 'Window placement is not supported on this platform.')
            } else if (state?.degraded) {
                detailReason = SeatWindowTarget.plainReason(state.reason, 'Connected monitors could not be read right now.')
            } else if (placement && refusalPlacementStates.includes(placement.state) && placement.reason) {
                detailReason = SeatWindowTarget.plainReason(placement.reason)
            }
        }

        return {
            detailReason,
            displayMissing,
            hasTarget: Boolean(target),
            matchedDisplay,
            placement,
            statusText,
            statusTitle,
            statusTone,
            supported,
            target
        }
    }

    /**
     * @summary Reads a seat's current displays, saved target, and placement status via `getSeatWindowState`.
     * Never throws.
     * @param {Object|null} bridge
     * @param {String}      agentId
     * @returns {Promise<{ok: Boolean, state?: Object, reason?: String, unsupported?: Boolean}>}
     */
    static async readState(bridge, agentId) {
        if (typeof bridge?.getSeatWindowState !== 'function') {
            return {ok: false, reason: unsupportedFleetCopy, unsupported: true}
        }

        let result;

        try {
            result = await bridge.getSeatWindowState({agentId})
        } catch (error) {
            return {ok: false, ...SeatWindowTarget.refusalOf(error, 'Could not read window state.')}
        }

        if (!result || result.status === 'rejected' || result.status === 'not-wired') {
            return {ok: false, ...SeatWindowTarget.refusalOf(result, 'Could not read window state.')}
        }

        const state = SeatWindowTarget.normalizeState(result);

        if (!state) {
            return {ok: false, reason: 'The Fleet returned an unreadable window state.', unsupported: false}
        }

        return {ok: true, state}
    }

    /**
     * @summary Adopts the running seat's current native window rectangle via `adoptSeatWindowTarget`.
     * Preserves any existing saved target on refusal. Never throws.
     * @param {Object|null} bridge
     * @param {String}      agentId
     * @returns {Promise<{ok: Boolean, state?: Object|null, target?: Object|null, status?: String, reason?: String, unsupported?: Boolean}>}
     */
    static async adopt(bridge, agentId) {
        if (typeof bridge?.adoptSeatWindowTarget !== 'function') {
            return {ok: false, reason: unsupportedFleetCopy, unsupported: true}
        }

        let result;

        try {
            result = await bridge.adoptSeatWindowTarget({agentId})
        } catch (error) {
            return {ok: false, ...SeatWindowTarget.refusalOf(error, 'Could not save this window place.')}
        }

        if (result?.status === 'adopted') {
            const state = SeatWindowTarget.normalizeState(result);

            if (!state || !state.target) {
                return {ok: false, reason: 'The Fleet saved the place without returning its state.', unsupported: false}
            }

            return {ok: true, state, status: 'adopted', target: state.target}
        }

        const refusal = SeatWindowTarget.refusalOf(result, 'Could not save this window place.');

        return {
            ok         : false,
            reason     : refusal.reason,
            status     : result?.status ?? 'refused',
            target     : Object.hasOwn(result ?? {}, 'target') ? SeatWindowTarget.normalizeTarget(result.target) : undefined,
            unsupported: refusal.unsupported
        }
    }

    /**
     * @summary Applies the seat's saved window target via `applySeatWindowTarget`.
     * Preserves the saved target on refusal or missing display. Never throws.
     * @param {Object|null} bridge
     * @param {String}      agentId
     * @returns {Promise<{ok: Boolean, placement?: Object|null, target?: Object|null, state?: String, reason?: String, unsupported?: Boolean}>}
     */
    static async apply(bridge, agentId) {
        if (typeof bridge?.applySeatWindowTarget !== 'function') {
            return {ok: false, reason: unsupportedFleetCopy, unsupported: true}
        }

        let result;

        try {
            result = await bridge.applySeatWindowTarget({agentId})
        } catch (error) {
            return {ok: false, ...SeatWindowTarget.refusalOf(error, 'Could not move the seat window.')}
        }

        const
            placement = SeatWindowTarget.normalizePlacement(result),
            target    = Object.hasOwn(result ?? {}, 'target') ? SeatWindowTarget.normalizeTarget(result.target) : undefined;

        if (placement && appliedPlacementStates.includes(placement.state)) {
            return {ok: true, placement, state: placement.state, target}
        }

        const refusal = SeatWindowTarget.refusalOf(result, 'Could not move the seat window.');

        return {
            ok         : false,
            placement,
            reason     : refusal.reason,
            state      : placement?.state ?? 'refused',
            target,
            unsupported: refusal.unsupported
        }
    }

    /**
     * @summary Clears the seat's saved window target via `setSeatWindowTarget({agentId, target: null})`.
     * Never throws.
     * @param {Object|null} bridge
     * @param {String}      agentId
     * @returns {Promise<{ok: Boolean, state?: Object|null, target?: Object|null, reason?: String, unsupported?: Boolean}>}
     */
    static async forget(bridge, agentId) {
        if (typeof bridge?.setSeatWindowTarget !== 'function') {
            return {ok: false, reason: unsupportedFleetCopy, unsupported: true}
        }

        let result;

        try {
            result = await bridge.setSeatWindowTarget({agentId, target: null})
        } catch (error) {
            return {ok: false, ...SeatWindowTarget.refusalOf(error, 'Could not forget the saved place.')}
        }

        if (result?.status === 'accepted') {
            const state = SeatWindowTarget.normalizeState(result);

            return {
                ok    : true,
                state,
                target: state ? state.target : null
            }
        }

        return {ok: false, ...SeatWindowTarget.refusalOf(result, 'Could not forget the saved place.')}
    }
}

export default Neo.setupClass(SeatWindowTarget);
