import Component      from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import {isDescriptor} from '../../../../../node_modules/neo.mjs/src/core/ConfigSymbols.mjs';

/**
 * Maps ACP plan step statuses to non-color indicator glyphs and human-readable labels.
 * @type {Object<String, {cls: String, glyph: String, label: String}>}
 */
const planStepStatusMeta = Object.freeze({
    cancelled  : Object.freeze({cls: 'is-stopped',     glyph: '✕', label: 'Cancelled'}),
    completed  : Object.freeze({cls: 'is-completed',   glyph: '✓', label: 'Completed'}),
    done       : Object.freeze({cls: 'is-completed',   glyph: '✓', label: 'Completed'}),
    failed     : Object.freeze({cls: 'is-failed',      glyph: '✕', label: 'Failed'}),
    in_progress: Object.freeze({cls: 'is-in-progress', glyph: '◐', label: 'In progress'}),
    pending    : Object.freeze({cls: 'is-pending',     glyph: '○', label: 'Pending'})
});

/**
 * @summary Custom {@link Neo.chat.MessageView} part module rendering agent execution plans
 * (`{type: 'plan', ...}` produced by {@link AgentOS.fleet.SeatEventReducer#onActivitySnapshot}).
 *
 * Supports both ordered checklist plans (`planType: 'items'`) and Markdown plans
 * (`planType: 'markdown'`), exposes an accessible disclosure toggle that syncs with
 * `MessageView#expandedParts` via `expandedChange`, carries non-color status indicators beside
 * every step label, and renders all agent-authored content strictly through VDOM `text`.
 *
 * @class AgentOS.view.fleet.conversation.PlanPartComponent
 * @extends Neo.component.Base
 */
class PlanPartComponent extends Component {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.PlanPartComponent'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.PlanPartComponent',
        /**
         * @member {String} ntype='fm-conversation-plan-part'
         * @protected
         */
        ntype: 'fm-conversation-plan-part',
        /**
         * @member {String[]} baseCls=['fm-conversation-plan']
         * @protected
         */
        baseCls: ['fm-conversation-plan'],
        /**
         * Collapsed by default to match {@link Neo.chat.MessageView#expandedParts} recycling
         * semantics; toggling fires `expandedChange` so expansion persists across virtual scrolling.
         * @member {Boolean} expanded_=false
         * @reactive
         */
        expanded_: false,
        /**
         * Plan message part object bound by {@link Neo.chat.MessageView}.
         * @member {Object|null} part_
         * @reactive
         */
        part_: {
            [isDescriptor]: true,
            clone         : 'none',
            isEqual       : (a, b) => a === b,
            value         : null
        },
        /**
         * Owning message record reference supplied by {@link Neo.chat.MessageView}.
         * @member {Object|null} record=null
         */
        record: null,
        /**
         * @member {Object} _vdom
         */
        _vdom: {
            tag: 'section',
            'aria-label': 'Agent plan',
            cn : [
                {
                    tag            : 'button',
                    'aria-expanded': 'false',
                    cls            : ['fm-conversation-plan-toggle'],
                    type           : 'button',
                    cn             : [
                        {tag: 'span', 'aria-hidden': 'true', cls: ['fm-conversation-plan-chevron']},
                        {tag: 'span', cls: ['fm-conversation-plan-title'], text: 'Plan'},
                        {tag: 'span', cls: ['fm-conversation-plan-summary'], text: ''}
                    ]
                },
                {
                    tag      : 'div',
                    cls      : ['fm-conversation-plan-body'],
                    removeDom: true,
                    cn       : []
                }
            ]
        }
    }

    /**
     * @summary Attaches click delegation for the plan disclosure button.
     * @param {Object} config
     */
    construct(config) {
        super.construct(config);

        const me = this;

        me.addDomListeners({
            click   : me.onToggleClick,
            delegate: '.fm-conversation-plan-toggle',
            scope   : me
        })
    }

    /**
     * @summary Syncs DOM disclosure state and notifies {@link Neo.chat.MessageView} on toggles.
     * @param {Boolean} value
     * @param {Boolean} oldValue
     * @protected
     */
    afterSetExpanded(value, oldValue) {
        const
            me       = this,
            expanded = Boolean(value);

        me.toggleCls('is-expanded', expanded);

        if (me.isConstructed) {
            me.syncVdom()
        }

        if (oldValue !== undefined) {
            me.fire('expandedChange', {
                component: me,
                expanded,
                part     : me.part,
                record   : me.record
            })
        }
    }

    /**
     * @summary Re-renders the plan VDOM whenever the bound part reference changes.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetPart(value, oldValue) {
        if (this.isConstructed) {
            this.syncVdom()
        }
    }

    /**
     * @summary Populates initial VDOM after construction configs settle.
     * @protected
     */
    onConstructed() {
        super.onConstructed();
        this.toggleCls('is-expanded', Boolean(this.expanded));
        this.syncVdom()
    }

    /**
     * @summary Toggles the collapsed/expanded disclosure state.
     * @protected
     */
    onToggleClick() {
        this.expanded = !this.expanded
    }

    /**
     * @summary Resolves the status badge descriptor for one plan step.
     * @param {String|null|undefined} status
     * @returns {{cls: String, glyph: String, label: String}}
     * @protected
     */
    resolveStepStatus(status) {
        const key = typeof status === 'string' ? status.toLowerCase() : 'pending';

        return Object.hasOwn(planStepStatusMeta, key) ? planStepStatusMeta[key] : planStepStatusMeta.pending
    }

    /**
     * @summary Builds the summary count label shown on the plan header.
     * @param {Object|null} part
     * @returns {String}
     * @protected
     */
    formatSummary(part) {
        if (!part) return '';
        if (part.removed) return 'Cleared';

        if (part.planType === 'markdown') {
            return part.path ? part.path : 'Markdown plan'
        }

        const entries = Array.isArray(part.entries) ? part.entries : [];

        if (part.truncated) {
            const total = Number.isInteger(part.count) ? part.count : entries.length;

            return `${total} steps (preview)`
        }

        if (entries.length === 0) return 'No steps';

        const completed = entries.filter(item => item?.status === 'completed' || item?.status === 'done').length;

        return `${completed}/${entries.length} done`
    }

    /**
     * @summary Synchronizes the plan header and step list / markdown body into VDOM using text-only nodes.
     * @protected
     */
    syncVdom() {
        const
            me         = this,
            part       = me.part,
            expanded   = Boolean(me.expanded),
            root       = me.getVdomRoot(),
            toggleNode = root.cn[0],
            bodyNode   = root.cn[1],
            bodyId     = `${me.id}__body`,
            summary    = me.formatSummary(part);

        toggleNode['aria-expanded'] = String(expanded);
        toggleNode.cn[1].text       = part?.planId ? `Plan · ${part.planId}` : 'Plan';
        toggleNode.cn[2].text       = summary;

        bodyNode.id        = bodyId;
        bodyNode.removeDom = !expanded;

        if (expanded) {
            toggleNode['aria-controls'] = bodyId;
            bodyNode.cn                 = me.buildBodyNodes(part)
        } else {
            delete toggleNode['aria-controls'];
            bodyNode.cn = []
        }

        me.update()
    }

    /**
     * @summary Builds VDOM child nodes for the expanded plan body.
     * @param {Object|null} part
     * @returns {Object[]}
     * @protected
     */
    buildBodyNodes(part) {
        if (!part) return [];

        if (part.removed) {
            return [{
                tag : 'p',
                cls : ['fm-conversation-plan-empty'],
                text: 'This plan was cleared by the agent.'
            }]
        }

        if (part.planType === 'markdown') {
            return [{
                tag : 'pre',
                cls : ['fm-conversation-plan-markdown'],
                text: part.content || ''
            }]
        }

        if (part.truncated && part.preview) {
            return [{
                tag : 'pre',
                cls : ['fm-conversation-plan-markdown'],
                text: part.preview
            }]
        }

        const entries = Array.isArray(part.entries) ? part.entries : [];

        if (entries.length === 0) {
            return [{
                tag : 'p',
                cls : ['fm-conversation-plan-empty'],
                text: 'No plan steps listed.'
            }]
        }

        return [{
            tag: 'ol',
            cls: ['fm-conversation-plan-list'],
            cn : entries.map(entry => {
                const
                    meta     = this.resolveStepStatus(entry?.status),
                    text     = typeof entry?.content === 'string' ? entry.content : String(entry?.content ?? ''),
                    priority = typeof entry?.priority === 'string' && entry.priority.trim() ? entry.priority.trim() : null;

                return {
                    tag: 'li',
                    cls: ['fm-conversation-plan-item', meta.cls],
                    cn : [
                        {
                            tag          : 'span',
                            'aria-hidden': 'true',
                            cls          : ['fm-conversation-plan-glyph'],
                            text         : meta.glyph
                        },
                        {
                            tag : 'span',
                            cls : ['fm-conversation-plan-step-text'],
                            text
                        },
                        {
                            tag : 'span',
                            cls : ['fm-conversation-plan-step-status'],
                            text: priority ? `${meta.label} · ${priority}` : meta.label
                        }
                    ]
                }
            })
        }]
    }
}

export default Neo.setupClass(PlanPartComponent);
