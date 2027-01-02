import Button               from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Component            from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import InterruptPart        from '../../../../../node_modules/neo.mjs/src/chat/part/Interrupt.mjs';
import SeatTranscriptFormat from '../../../util/SeatTranscriptFormat.mjs';

const
    commandCollapseChars = 240,
    commandCollapseLines = 4,
    detailsCollapseChars = 240,
    optionKindOrder      = Object.freeze({
        allow_always : 40,
        allow_once   : 30,
        reject_always: 10,
        reject_once  : 0
    }),
    pathsCollapseCount   = 4,
    pathsCollapseChars   = 220;

/**
 * @summary Cockpit subclass of {@link Neo.chat.part.Interrupt} for seated ACP permission requests.
 *
 * Extends the Engine interrupt card purely through its documented seams (`escapeControlChars`,
 * `getHeadingText`, `hasPromptMessage`, `getDetailsConfig`, `getActions`, `formatResolutionSummary`):
 * - Builds action details strictly from structured `kind`, `command`, `paths`, and remaining input
 *   `details` (never consulting the untrusted agent `title`), preserving Brain's `[U+XXXX]` markers
 *   with zero double-escaping.
 * - Renders long commands, path lists, and extra details in full with bounded scrollboxes plus
 *   accessible expand/collapse toggles so nothing is ever truncated away before answering.
 * - Renders the agent's own offered `options` verbatim (`optionId`, `name`, `kind`) in safety-first
 *   order (`reject_once`, `reject_always`, unknown, `allow_once`, `allow_always` last), never
 *   translating options to `{approved, scope}`, never auto-focusing `allow_*`, and blocking
 *   accidental single-key or double-click submission.
 * - Formats settled decisions with the chosen option, author attribution (`decidedBy`), reason,
 *   and timestamp across local and cross-window resolutions.
 *
 * @class AgentOS.view.fleet.conversation.Interrupt
 * @extends Neo.chat.part.Interrupt
 */
class ConversationInterrupt extends InterruptPart {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.Interrupt'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.Interrupt',
        /**
         * @member {String} ntype='fm-conversation-interrupt'
         * @protected
         */
        ntype: 'fm-conversation-interrupt',
        /**
         * @member {String[]} cls=['fm-conversation-interrupt']
         * @reactive
         */
        cls: ['fm-conversation-interrupt']
    }

    /**
     * Optional transient error or confirmation notice shown inline on an active permission card.
     * @member {String|null} actionFeedback=null
     * @protected
     */
    actionFeedback = null
    /**
     * Section keys (`'command'`, `'paths'`, `'details'`) expanded to full height for the active part.
     * @member {Set<String>|null} expandedSections=null
     * @protected
     */
    expandedSections = null
    /**
     * Last rendered interrupt part id used to reset per-card expansion and feedback on row reuse.
     * @member {String|null} lastRenderedPartId=null
     * @protected
     */
    lastRenderedPartId = null
    /**
     * Ordered option descriptors aligned 1:1 with the rendered action buttons.
     * @member {Array<{kind: String|null, name: String, optionId: String}>} renderedOptions=[]
     * @protected
     */
    renderedOptions = []
    /**
     * Request id currently submitting to `answerPermission`, guarding double submits while allowing
     * clean unlock on transient transport errors.
     * @member {String|null} submittingRequestId=null
     * @protected
     */
    submittingRequestId = null

    /**
     * @summary Wires delegated expand/collapse toggles and initializes per-card expansion state.
     * @param {Object} config
     */
    construct(config) {
        super.construct(config);

        let me = this;

        me.expandedSections = new Set();

        me.addDomListeners({
            click   : me.onExpandToggleClick,
            delegate: '.fm-permission-expand-btn',
            scope   : me
        })
    }

    /**
     * @summary Resets per-card submission locks, inline feedback, and section expansions when the
     * bound part identity changes or settles.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetPart(value, oldValue) {
        let me     = this,
            nextId = value?.id ?? null;

        if (nextId !== me.lastRenderedPartId) {
            me.lastRenderedPartId  = nextId;
            me.actionFeedback      = null;
            me.submittingRequestId = null;
            me.expandedSections?.clear()
        } else if (value?.resolution != null) {
            me.actionFeedback      = null;
            me.submittingRequestId = null
        }

        super.afterSetPart(value, oldValue)
    }

    /**
     * @summary Builds one scrollable, optionally expandable detail block for long commands or JSON input.
     * @param {Object}  data
     * @param {String}  data.collapseLabel Button text when expanded
     * @param {String}  data.expandLabel   Button text when collapsed
     * @param {String}  data.label         Visible section label
     * @param {Boolean} data.longContent   True when content exceeds the compact preview threshold
     * @param {String}  data.sectionKey    Stable section key (`'command'` or `'details'`)
     * @param {String}  data.text          Full, revealed text (never truncated)
     * @returns {Object} VDOM node
     * @protected
     */
    buildCodeSectionVdom({collapseLabel, expandLabel, label, longContent, sectionKey, text}) {
        let expanded = this.expandedSections?.has(sectionKey) === true,
            headerCn = [{tag: 'span', cls: ['fm-permission-section-label'], text: label}];

        if (longContent) {
            headerCn.push({
                tag            : 'button',
                'aria-expanded': String(expanded),
                cls            : ['fm-permission-expand-btn'],
                'data-section' : sectionKey,
                id             : `${this.id}-expand-${sectionKey}`,
                text           : expanded ? collapseLabel : expandLabel,
                type           : 'button'
            })
        }

        return {
            cls: ['fm-permission-section', `fm-permission-${sectionKey}`, ...(longContent ? ['is-long'] : []), ...(expanded ? ['is-expanded'] : [])],
            cn : [
                {cls: ['fm-permission-section-head'], cn: headerCn},
                {
                    tag     : 'pre',
                    cls     : ['fm-permission-code', ...(expanded ? ['is-expanded'] : [])],
                    tabIndex: 0,
                    cn      : [{tag: 'code', text}]
                }
            ]
        }
    }

    /**
     * @summary Builds the structured detail VDOM children for a Brain permission card strictly from
     * `kind`, `command`, `paths`, and `details` (never consulting untrusted agent `title`).
     * @param {Object} part
     * @returns {Object[]} VDOM child nodes
     * @protected
     */
    buildPermissionDetailsCn(part) {
        let me        = this,
            details   = SeatTranscriptFormat.normalizePermissionDetails(part?.metadata ?? part),
            since     = part?.resolution == null ? SeatTranscriptFormat.nonEmptyString(part?.metadata?.since) : null,
            sinceText = since ? (me.formatTimestamp(since) || since) : null,
            kindCn    = [
                {tag: 'span', cls: ['fm-permission-kind-label'], text: 'Action'},
                {tag: 'span', cls: ['fm-permission-kind-badge'], text: details.kind}
            ];

        if (sinceText) {
            kindCn.push({
                tag : 'span',
                cls : ['fm-permission-waiting-since'],
                text: `Waiting since ${sinceText}`
            })
        }

        let cn = [{cls: ['fm-permission-kind-row'], cn: kindCn}];

        if (details.hasHiddenCharacters) {
            let codes = details.hiddenCodePoints.length > 0
                ? ` (${details.hiddenCodePoints.map(code => `[${code}]`).join(', ')})`
                : '';

            cn.push({
                cls : ['fm-permission-hidden-warning'],
                role: 'note',
                text: `Hidden or direction-changing characters revealed${codes}. Inspect carefully before allowing.`
            })
        }

        if (details.command !== null) {
            let lineCount   = details.command.split('\n').length,
                longCommand = details.command.length > commandCollapseChars || lineCount > commandCollapseLines;

            cn.push(me.buildCodeSectionVdom({
                collapseLabel: 'Collapse command',
                expandLabel  : 'Show full command',
                label        : 'Command',
                longContent  : longCommand,
                sectionKey   : 'command',
                text         : details.command
            }))
        }

        if (details.paths.length > 0) {
            let totalChars = details.paths.reduce((sum, item) => sum + item.length, 0),
                longPaths  = details.paths.length > pathsCollapseCount || totalChars > pathsCollapseChars,
                expanded   = me.expandedSections?.has('paths') === true,
                headerCn   = [{
                    tag : 'span',
                    cls : ['fm-permission-section-label'],
                    text: details.paths.length === 1 ? 'Path' : `Paths (${details.paths.length})`
                }];

            if (longPaths) {
                headerCn.push({
                    tag            : 'button',
                    'aria-expanded': String(expanded),
                    cls            : ['fm-permission-expand-btn'],
                    'data-section' : 'paths',
                    id             : `${me.id}-expand-paths`,
                    text           : expanded ? 'Collapse paths' : `Show all ${details.paths.length} paths`,
                    type           : 'button'
                })
            }

            cn.push({
                cls: ['fm-permission-section', 'fm-permission-paths-section', ...(longPaths ? ['is-long'] : []), ...(expanded ? ['is-expanded'] : [])],
                cn : [
                    {cls: ['fm-permission-section-head'], cn: headerCn},
                    {
                        tag     : 'ul',
                        cls     : ['fm-permission-paths', ...(expanded ? ['is-expanded'] : [])],
                        tabIndex: longPaths ? 0 : undefined,
                        cn      : details.paths.map(filePath => ({
                            tag : 'li',
                            cls : ['fm-permission-path-item'],
                            text: filePath
                        }))
                    }
                ]
            })
        }

        if (details.details !== null) {
            let longDetails = details.details.length > detailsCollapseChars || details.details.includes('\n');

            cn.push(me.buildCodeSectionVdom({
                collapseLabel: 'Collapse input',
                expandLabel  : 'Show full input',
                label        : 'Additional input',
                longContent  : longDetails,
                sectionKey   : 'details',
                text         : details.details
            }))
        }

        if (details.command === null && details.paths.length === 0 && details.details === null) {
            cn.push({
                tag : 'p',
                cls : ['fm-permission-summary-fallback'],
                text: details.summary
            })
        }

        if (me.actionFeedback) {
            cn.push({
                tag : 'p',
                cls : ['fm-permission-feedback'],
                role: 'alert',
                text: me.actionFeedback
            })
        }

        return cn
    }

    /**
     * @summary Builds the structured detail component for an active or resolved Brain permission card.
     * @param {Object} part
     * @returns {Object} Component config for the `details` slot
     * @protected
     */
    buildPermissionDetailsComponent(part) {
        return {
            module   : Component,
            baseCls  : ['fm-permission-details'],
            reference: 'permission-details',
            vdom     : {cls: ['fm-permission-details'], cn: this.buildPermissionDetailsCn(part)}
        }
    }

    /**
     * @summary Reveals any raw invisible/bidi control characters as `[U+XXXX]` while passing
     * existing Brain `[U+XXXX]` markers through untouched (zero double-escaping).
     * @param {*} text
     * @returns {String}
     * @protected
     */
    escapeControlChars(text) {
        return SeatTranscriptFormat.revealInvisibleChars(String(text ?? '')).text
    }

    /**
     * @summary Formats a recorded Brain permission decision (`option`, `decidedBy`, `reason`) for
     * the resolved card, falling back to the Engine default for standard AG-UI resolutions.
     * @param {Object} resolution Resolution payload attached to the interrupt part
     * @returns {{detail: String, label: String}}
     * @protected
     */
    formatResolutionSummary(resolution) {
        let chosen = resolution?.option?.name
            ?? resolution?.optionId
            ?? (resolution?.outcome === 'cancelled' || resolution?.status === 'cancelled' ? 'Cancelled' : null)
            ?? (resolution?.status === 'timed-out' ? 'Timed out' : null)
            ?? (resolution?.status === 'gone' ? 'Closed' : null);

        if (!chosen && !resolution?.decidedBy && !resolution?.reason) {
            return super.formatResolutionSummary(resolution)
        }

        let parts = [];

        if (chosen)                parts.push(this.escapeControlChars(chosen));
        if (resolution?.decidedBy) parts.push(`by ${this.escapeControlChars(resolution.decidedBy)}`);
        if (resolution?.reason && resolution.reason !== 'viewer-answered') {
            parts.push(`(${this.escapeControlChars(resolution.reason)})`)
        }

        if (!resolution?.resolvedAt && resolution?.decidedAt) {
            let formatted = this.formatTimestamp(resolution.decidedAt);

            if (formatted) parts.push(formatted)
        }

        return {detail: '', label: parts.join(' · ')}
    }

    /**
     * @summary Renders the agent's own offered permission `options` verbatim via `Neo.chat.part.Interrupt`'s
     * `getActions` seam, ordered safely with refusals first and `allow_always` last.
     * @param {Object|null} part
     * @returns {Object[]}
     * @protected
     */
    getActions(part) {
        let me = this;

        if (!me.isBrainPermissionPart(part)) {
            me.renderedOptions = [];
            return super.getActions(part)
        }

        if (me.getCardState(part) !== 'active') {
            me.renderedOptions = [];
            return []
        }

        let options = SeatTranscriptFormat.normalizePermissionOptions(part?.metadata?.options);

        if (options.length === 0) {
            me.renderedOptions = [];
            return []
        }

        let ordered = me.orderPermissionOptions(options),
            locked  = Boolean(me.submittingRequestId && me.submittingRequestId === part?.metadata?.requestId);

        me.renderedOptions = ordered;

        return ordered.map(option => {
            let kind     = option.kind ?? 'unknown',
                kindCls  = `fm-permission-option-${kind.replace(/[^a-z0-9_-]/gi, '-').toLowerCase()}`,
                isAllow  = kind === 'allow_once' || kind === 'allow_always',
                isAlways = kind === 'allow_always';

            return {
                module   : Button,
                ariaLabel: `${option.name}${isAlways ? ' (allows future matching requests)' : ''}`,
                cls      : ['neo-chat-part-interrupt-action', 'fm-permission-option', kindCls],
                disabled : locked,
                handler  : 'up.onPermissionOptionClick',
                text     : option.name,
                ui       : isAllow && !isAlways ? 'primary' : 'secondary'
            }
        })
    }

    /**
     * @summary Stamps verbatim option `data-*` attributes onto rendered permission action buttons
     * after the superclass builds them so DOM hooks, styling, and tests can inspect exact options.
     * @param {Object} data
     * @protected
     */
    syncActions(data) {
        let me = this;

        super.syncActions(data);

        if (!me.isBrainPermissionPart(data?.part) || me.renderedOptions.length === 0) return;

        let actions = me.getReference('actions');

        if (!actions?.items?.length) return;

        actions.items.forEach((item, index) => {
            let option = me.renderedOptions[index];

            if (!option) return;

            let kind     = option.kind ?? 'unknown',
                isReject = kind === 'reject_once' || kind === 'reject_always',
                vdom     = item.getVdomRoot();

            vdom['data-option-id']    = option.optionId;
            vdom['data-option-index'] = String(index);
            vdom['data-option-kind']  = kind;
            vdom['data-safe']         = isReject ? 'true' : 'false';
            vdom.type                 = 'button'
        });

        actions.updateDepth = -1;
        actions.update()
    }

    /**
     * @summary Builds structured details for active and resolved Brain permission cards.
     * @param {Object|null} part
     * @returns {Object|Object[]|null}
     * @protected
     */
    getDetailsConfig(part) {
        let me = this;

        if (!me.isBrainPermissionPart(part)) {
            return super.getDetailsConfig(part)
        }

        let state = me.getCardState(part);

        if (state === 'empty') return null;

        if (state === 'resolved') {
            return [
                me.buildPermissionDetailsComponent(part),
                super.getDetailsConfig(part)
            ].filter(Boolean)
        }

        return me.buildPermissionDetailsComponent(part)
    }

    /**
     * @summary Provides an app-owned heading for Brain permission cards.
     * @param {Object}      data
     * @param {Object|null} data.part
     * @param {String}      data.state
     * @returns {String}
     * @protected
     */
    getHeadingText({part, state}) {
        if (this.isBrainPermissionPart(part)) {
            if (state === 'resolved') return 'Permission decision';
            if (state === 'expired')  return 'Permission expired';
            return 'Permission requested'
        }

        return super.getHeadingText({part, state})
    }

    /**
     * @summary Suppresses the untrusted free-text prompt box for Brain permission cards because
     * structured `kind`, `command`, `paths`, and `details` are rendered directly in `details`.
     * @param {Object|null} part
     * @returns {Boolean}
     * @protected
     */
    hasPromptMessage(part) {
        if (this.isBrainPermissionPart(part)) return false;

        return super.hasPromptMessage(part)
    }

    /**
     * @summary Reports whether `part` represents a structured Brain ACP permission request/decision.
     * @param {Object|null} part
     * @returns {Boolean}
     * @protected
     */
    isBrainPermissionPart(part) {
        let meta = part?.metadata;

        return Boolean(meta && (
            meta.requestId ||
            meta.asked ||
            Array.isArray(meta.options)
        ))
    }

    /**
     * @summary Toggles full-height expansion for a long command, paths list, or extra input section.
     * @param {Object} data Delegated DOM click payload
     * @protected
     */
    onExpandToggleClick(data) {
        let me      = this,
            section = data?.path?.find(node => node.cls?.includes('fm-permission-expand-btn'))?.attributes?.['data-section']
                ?? data?.target?.data?.section
                ?? null;

        if (!section) return;

        if (me.expandedSections.has(section)) {
            me.expandedSections.delete(section)
        } else {
            me.expandedSections.add(section)
        }

        let detailsCmp = me.getReference('permission-details');

        if (detailsCmp && me.part) {
            detailsCmp.vdom.cn = me.buildPermissionDetailsCn(me.part);
            detailsCmp.update()
        } else {
            me.syncState(true)
        }
    }

    /**
     * @summary Emits `resolve` carrying the agent's verbatim `{optionId, kind, name, requestId}`
     * when the operator explicitly activates an offered option button.
     * @param {Object} data Button click event payload
     * @protected
     */
    onPermissionOptionClick(data) {
        let me        = this,
            {part}    = me,
            btn       = data?.component,
            actions   = me.getReference('actions'),
            btnIndex  = actions?.items ? actions.items.indexOf(btn) : -1,
            option    = btnIndex >= 0 ? me.renderedOptions[btnIndex] : null,
            requestId = part?.metadata?.requestId ?? null,
            optionId  = option?.optionId ?? btn?.vdom?.['data-option-id'] ?? null;

        if (data?.detail > 1 || data?.repeat === true) return;
        if (!part || part.resolution != null || !optionId) return;
        if (requestId && me.submittingRequestId === requestId) return;

        me.actionFeedback      = null;
        me.submittingRequestId = requestId ?? part.id;
        me.lockControls();

        me.fire('resolve', {
            component  : me,
            interruptId: part.id,
            payload    : {
                kind     : option?.kind ?? btn?.vdom?.['data-option-kind'] ?? null,
                name     : option?.name ?? btn?.text ?? optionId,
                optionId,
                requestId
            },
            status: 'resolved'
        })
    }

    /**
     * @summary Orders offered options safely: refusals first, unknown kinds middle, `allow_once`
     * next, and `allow_always` strictly last while preserving relative order within each bucket.
     * @param {Array<{kind: String|null, name: String, optionId: String}>} options
     * @returns {Array<{kind: String|null, name: String, optionId: String}>}
     * @protected
     */
    orderPermissionOptions(options) {
        return options
            .map((option, index) => ({
                index,
                option,
                rank: Object.hasOwn(optionKindOrder, option.kind) ? optionKindOrder[option.kind] : 20
            }))
            .sort((a, b) => a.rank - b.rank || a.index - b.index)
            .map(entry => entry.option)
    }

    /**
     * @summary Unlocks action buttons and optionally surfaces an inline feedback message if
     * answering failed transiently so the operator can retry without reloading the pane.
     * @param {String|null} [feedback=null]
     */
    unlockSubmission(feedback=null) {
        let me = this;

        me.submittingRequestId = null;
        me.actionFeedback      = feedback;

        if (me.isConstructed && !me.isDestroyed) {
            me.syncState(true)
        }
    }
}

export default Neo.setupClass(ConversationInterrupt);
