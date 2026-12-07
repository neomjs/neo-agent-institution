import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary Thin structural guards and card/Detail copy for Fleet-owned Codex Desktop hook approval
 * refusals (`FLEET_CODEX_HOOK_APPROVAL_REQUIRED`) surfaced by Brain `startAgent` and resolved in-app
 * through `Detail › Runtime` (`approveCodexFleetHooks`).
 *
 * Consumes the path-free `{slot, label, trustStatus, enabled, currentHash}` descriptors Brain emits
 * without duplicating Brain's hook-slot or label schema.
 *
 * @class AgentOS.util.SeatCodexHooks
 * @extends Neo.core.Base
 */

const
    APPROVAL_REQUIRED_CODE = 'FLEET_CODEX_HOOK_APPROVAL_REQUIRED',
    ACTION_LABEL           = 'Approve hooks & Start',
    HASH_PATTERN           = /^sha256:[a-f0-9]{64}$/,
    SLOT_PATTERN           = /^[a-z0-9][a-z0-9._-]{0,63}$/i,
    PATH_PATTERN           = /(?:^|[\s([{"'])(?:\/[^\s/]|~\/|[A-Za-z]:\\|\\\\)/;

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

    /** @summary Trim wire text and fall back when empty or path-like. @protected */
    static safeText(value, fallback) {
        const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
        return text && !PATH_PATTERN.test(text) ? text : fallback
    }

    /**
     * @summary Bound wire `codexHookApproval` into safe, path-free UI state directly from Brain's descriptors.
     * @param {Object|null} raw
     * @returns {{canApproveInApp: Boolean, hooks: Object[]}|null}
     */
    static sanitizeApproval(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.hooks)) return null;

        const hooks = [], seen = new Set();

        for (const item of raw.hooks) {
            const slot        = typeof item?.slot === 'string' ? item.slot.trim() : '',
                  currentHash = typeof item?.currentHash === 'string' ? item.currentHash.trim() : '';

            if (!SLOT_PATTERN.test(slot) || seen.has(slot) || !currentHash || PATH_PATTERN.test(currentHash)) continue;

            seen.add(slot);
            hooks.push({
                slot,
                label      : SeatCodexHooks.safeText(item.label, slot),
                trustStatus: SeatCodexHooks.safeText(item.trustStatus, 'untrusted'),
                enabled    : Boolean(item.enabled),
                currentHash
            })
        }

        return hooks.length
            ? {canApproveInApp: Boolean(raw.canApproveInApp && hooks.every(h => HASH_PATTERN.test(h.currentHash))), hooks}
            : null
    }

    /** @summary Whether `controlReason` is a Start refusal waiting on Fleet Codex hook approval. */
    static isApprovalRefusal(controlReason) {
        return Boolean(
            controlReason?.kind === 'rejected' &&
            controlReason.code === APPROVAL_REQUIRED_CODE &&
            controlReason.codexHookApproval?.hooks?.length > 0
        )
    }

    /** @summary Extract `[{slot, currentHash}]` for `approveCodexFleetHooks`, or `null` if unavailable/invalid. */
    static approvalsPayload(controlReason) {
        if (!SeatCodexHooks.isApprovalRefusal(controlReason) || !controlReason.codexHookApproval.canApproveInApp) return null;

        const seen = new Set(), list = [];

        for (const {slot, currentHash} of controlReason.codexHookApproval.hooks) {
            if (!SLOT_PATTERN.test(slot) || seen.has(slot) || !HASH_PATTERN.test(currentHash)) return null;
            seen.add(slot);
            list.push({slot, currentHash})
        }

        return list.length ? list : null
    }

    /** @summary Human-readable status word (`disabled` | `updated` | `new`) for one pending Fleet hook. */
    static statusWord(hook) {
        return !hook?.enabled ? 'disabled' : hook.trustStatus === 'modified' ? 'updated' : 'new'
    }

    /** @summary Short fingerprint label (`sha256:dc891a31…`) for compact card tooltips. */
    static shortHash(hash) {
        const value = String(hash || '');
        return value.length > 19 ? `${value.slice(0, 15)}…` : value
    }

    /** @summary Compose the roster card status line and tooltip directing the operator to `Detail › Runtime`. */
    static cardLine(controlReason) {
        if (!SeatCodexHooks.isApprovalRefusal(controlReason)) return null;

        const {hooks, canApproveInApp} = controlReason.codexHookApproval,
              countText = hooks.length === 1
                  ? `Fleet hook “${hooks[0].label}” needs approval`
                  : `${hooks.length} Fleet Codex hooks need approval`,
              details   = hooks.map(h => `${h.label} (${SeatCodexHooks.statusWord(h)} · ${SeatCodexHooks.shortHash(h.currentHash)})`).join('; '),
              action    = canApproveInApp ? 'Approve' : 'Review';

        return {text: `${countText} · ${action} in Detail › Runtime`, title: `${countText}: ${details}.`}
    }

    /** @summary Build the Detail › Runtime review copy listing each pending Fleet hook and full fingerprint. */
    static detailSummary(controlReason) {
        if (!SeatCodexHooks.isApprovalRefusal(controlReason)) return null;

        const {hooks, canApproveInApp} = controlReason.codexHookApproval,
              heading = hooks.length === 1
                  ? '1 Fleet Codex hook requires one-time approval before Start:'
                  : `${hooks.length} Fleet Codex hooks require one-time approval before Start:`,
              lines   = hooks.map(h => `• ${h.label} (${SeatCodexHooks.statusWord(h)}) — ${h.currentHash}`);

        return {heading, summaryText: [heading, ...lines].join('\n'), canApproveInApp}
    }
}

export default Neo.setupClass(SeatCodexHooks);
