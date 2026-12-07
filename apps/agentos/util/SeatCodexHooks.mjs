import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary Pure helpers for Fleet-owned Codex Desktop hook approval refusals (`FLEET_CODEX_HOOK_APPROVAL_REQUIRED`)
 * surfaced by Brain `startAgent` and resolved in-app through `approveCodexFleetHooks`.
 *
 * Keeps closed slot/hash validation, path-free refusal sanitization, and card/Detail copy in one
 * shared helper so `FleetLifecycleIntentAdapter`, `CardControlStatus`, `AgentCard`, and
 * `SeatRuntimeContainer` never duplicate hook parsing or drift in wording.
 *
 * @class AgentOS.util.SeatCodexHooks
 * @extends Neo.core.Base
 */

const
    APPROVAL_REQUIRED_CODE = 'FLEET_CODEX_HOOK_APPROVAL_REQUIRED',
    ACTION_LABEL           = 'Approve hooks & Start',
    HASH_PATTERN           = /^sha256:[a-f0-9]{64}$/,
    VALID_SLOTS            = new Set(['helper-guard', 'wake-admission']),
    SLOT_LABELS            = Object.freeze({
        'helper-guard'  : 'Require fresh Terra or Luna helpers',
        'wake-admission': 'Neo Codex wake admission'
    });

class SeatCodexHooks extends Base {
    static APPROVAL_REQUIRED_CODE = APPROVAL_REQUIRED_CODE
    static ACTION_LABEL           = ACTION_LABEL

    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatCodexHooks'
         * @protected
         */
        className: 'AgentOS.util.SeatCodexHooks'
    }

    /**
     * @summary Normalize and bound a wire `codexHookApproval` payload into safe, path-free UI state.
     * @param {Object|null} raw Raw `codexHookApproval` object from a Start refusal.
     * @returns {{canApproveInApp: Boolean, hooks: Object[]}|null}
     */
    static sanitizeApproval(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.hooks)) {
            return null
        }

        const hooks = [];

        for (const item of raw.hooks) {
            if (!item || typeof item !== 'object' || !VALID_SLOTS.has(item.slot) ||
                typeof item.currentHash !== 'string' || !item.currentHash.trim()) {
                continue
            }

            hooks.push({
                slot       : item.slot,
                eventName  : item.slot === 'helper-guard' ? 'preToolUse' : 'userPromptSubmit',
                label      : SLOT_LABELS[item.slot],
                trustStatus: typeof item.trustStatus === 'string' && item.trustStatus ? item.trustStatus : 'untrusted',
                enabled    : Boolean(item.enabled),
                currentHash: item.currentHash.trim()
            })
        }

        if (hooks.length === 0) {
            return null
        }

        return {
            canApproveInApp: Boolean(raw.canApproveInApp && hooks.every(h => HASH_PATTERN.test(h.currentHash))),
            hooks
        }
    }

    /**
     * @summary Whether a seat's `controlReason` is a Start refusal waiting on Fleet Codex hook approval.
     * @param {Object|null} controlReason
     * @returns {Boolean}
     */
    static isApprovalRefusal(controlReason) {
        return Boolean(
            controlReason?.kind === 'rejected' &&
            controlReason.code === APPROVAL_REQUIRED_CODE &&
            Array.isArray(controlReason.codexHookApproval?.hooks) &&
            controlReason.codexHookApproval.hooks.length > 0
        )
    }

    /**
     * @summary Extract the exact `[{slot, currentHash}]` approval list for `approveCodexFleetHooks`,
     * or `null` when in-app approval is unavailable or any hash is not a valid SHA-256 digest.
     * @param {Object|null} controlReason
     * @returns {Array<{slot: String, currentHash: String}>|null}
     */
    static approvalsPayload(controlReason) {
        if (!SeatCodexHooks.isApprovalRefusal(controlReason) || !controlReason.codexHookApproval.canApproveInApp) {
            return null
        }

        const
            hooks = controlReason.codexHookApproval.hooks,
            seen  = new Set(),
            list  = [];

        for (const hook of hooks) {
            if (!VALID_SLOTS.has(hook.slot) || seen.has(hook.slot) || !HASH_PATTERN.test(hook.currentHash)) {
                return null
            }

            seen.add(hook.slot);
            list.push({slot: hook.slot, currentHash: hook.currentHash})
        }

        return list.length > 0 ? list : null
    }

    /**
     * @summary Human-readable status word for one pending Fleet Codex hook.
     * @param {Object} hook
     * @returns {'disabled'|'updated'|'new'}
     */
    static statusWord(hook) {
        if (!hook?.enabled) return 'disabled';
        return hook.trustStatus === 'modified' ? 'updated' : 'new'
    }

    /**
     * @summary Short fingerprint label (`sha256:dc891a31…`) for compact card tooltips.
     * @param {String} hash
     * @returns {String}
     */
    static shortHash(hash) {
        const value = String(hash || '');
        return value.length > 19 ? `${value.slice(0, 15)}…` : value
    }

    /**
     * @summary Compose the roster card's status line and tooltip for a Codex hook approval refusal.
     * @param {Object|null} controlReason
     * @returns {{text: String, title: String}|null}
     */
    static cardLine(controlReason) {
        if (!SeatCodexHooks.isApprovalRefusal(controlReason)) {
            return null
        }

        const
            {hooks, canApproveInApp} = controlReason.codexHookApproval,
            countText = hooks.length === 1
                ? `Fleet hook “${hooks[0].label}” needs approval`
                : `${hooks.length} Fleet Codex hooks need approval`,
            details   = hooks.map(hook => `${hook.label} (${SeatCodexHooks.statusWord(hook)} · ${SeatCodexHooks.shortHash(hook.currentHash)})`).join('; '),
            suffix    = canApproveInApp ? ` · ${ACTION_LABEL}` : ' · review in Detail › Runtime';

        return {
            text : `⚠ ${countText}${suffix}`,
            title: `${countText}: ${details}.`
        }
    }

    /**
     * @summary Build the Detail › Runtime review copy listing each pending Fleet hook and full fingerprint.
     * @param {Object|null} controlReason
     * @returns {{heading: String, summaryText: String, canApproveInApp: Boolean}|null}
     */
    static detailSummary(controlReason) {
        if (!SeatCodexHooks.isApprovalRefusal(controlReason)) {
            return null
        }

        const
            {hooks, canApproveInApp} = controlReason.codexHookApproval,
            heading = hooks.length === 1
                ? '1 Fleet Codex hook requires one-time approval before Start:'
                : `${hooks.length} Fleet Codex hooks require one-time approval before Start:`,
            lines   = hooks.map(hook =>
                `• ${hook.label} (${SeatCodexHooks.statusWord(hook)}) — ${hook.currentHash}`
            );

        return {
            heading,
            summaryText: [heading, ...lines].join('\n'),
            canApproveInApp
        }
    }
}

export default Neo.setupClass(SeatCodexHooks);
