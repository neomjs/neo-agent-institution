import Component      from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import {isDescriptor} from '../../../../../node_modules/neo.mjs/src/core/ConfigSymbols.mjs';
import ViewerTime     from '../../../util/ViewerTime.mjs';

/**
 * @summary Custom {@link Neo.chat.MessageView} part module rendering permission questions and
 * recorded answers (`{type: 'interrupt', ...}` emitted by {@link Neo.chat.EventReducer#onRunFinished}).
 *
 * Presents the requested action and its settled outcome (or pending status) in clear human prose
 * without dumping raw protocol JSON, keeping answering controls out of scope for this read-only pane.
 *
 * @class AgentOS.view.fleet.conversation.InterruptPartComponent
 * @extends Neo.component.Base
 */
class InterruptPartComponent extends Component {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.InterruptPartComponent'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.InterruptPartComponent',
        /**
         * @member {String} ntype='fm-conversation-interrupt-part'
         * @protected
         */
        ntype: 'fm-conversation-interrupt-part',
        /**
         * @member {String[]} baseCls=['fm-conversation-interrupt']
         * @protected
         */
        baseCls: ['fm-conversation-interrupt'],
        /**
         * Interrupt message part bound by {@link Neo.chat.MessageView}.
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
         * @member {String} role='group'
         * @reactive
         */
        role: 'group',
        /**
         * @member {Object} _vdom
         */
        _vdom: {
            tag         : 'section',
            'aria-label': 'Permission question',
            cn          : [
                {
                    tag: 'div',
                    cls: ['fm-conversation-interrupt-head'],
                    cn : [
                        {tag: 'span', cls: ['fm-conversation-interrupt-label'], text: 'Question'},
                        {tag: 'span', cls: ['fm-conversation-interrupt-badge'], text: ''}
                    ]
                },
                {tag: 'p', cls: ['fm-conversation-interrupt-prompt'], text: ''},
                {tag: 'p', cls: ['fm-conversation-interrupt-answer'], text: ''}
            ]
        }
    }

    /**
     * @summary Re-renders the question card when the bound part changes.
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
     * @summary Renders initial question/answer VDOM once constructed.
     * @protected
     */
    onConstructed() {
        super.onConstructed();
        this.syncVdom()
    }

    /**
     * @summary Classifies the interrupt resolution into a visual modifier class and concise badge label.
     * @param {Object|null} resolution
     * @returns {{cls: String, label: String}}
     * @protected
     */
    describeOutcome(resolution) {
        if (!resolution) {
            return {cls: 'is-waiting', label: 'Waiting for answer'}
        }

        const
            optionKind = resolution.option?.kind ?? null,
            outcome    = resolution.outcome ?? null;

        if (outcome === 'cancelled') {
            return {cls: 'is-cancelled', label: 'Cancelled'}
        }

        if (typeof optionKind === 'string' && optionKind.startsWith('allow')) {
            return {cls: 'is-allowed', label: 'Allowed'}
        }

        if (typeof optionKind === 'string' && optionKind.startsWith('reject')) {
            return {cls: 'is-denied', label: 'Denied'}
        }

        return {cls: 'is-answered', label: 'Answered'}
    }

    /**
     * @summary Formats the human-facing answer provenance line for a resolved or pending question.
     * @param {Object|null} resolution
     * @returns {{text: String, title: String|null}}
     * @protected
     */
    formatAnswerLine(resolution) {
        if (!resolution) {
            return {
                text : 'Waiting for an answer.',
                title: null
            }
        }

        const
            parts  = [],
            chosen = resolution.option?.name ?? resolution.optionId ?? null;

        if (chosen) {
            parts.push(`Answer: ${chosen}`)
        } else if (resolution.outcome === 'cancelled') {
            parts.push('Answer: Cancelled')
        }

        if (resolution.decidedBy) {
            parts.push(`by ${resolution.decidedBy}`)
        }

        if (resolution.reason) {
            parts.push(`(${resolution.reason})`)
        }

        let title = null;

        if (resolution.decidedAt) {
            const formatted = ViewerTime.formatViewerTime(resolution.decidedAt);

            if (formatted) {
                parts.push(formatted.text);
                title = formatted.title
            } else {
                title = String(resolution.decidedAt)
            }
        }

        return {
            text : parts.join(' · ') || 'Answered',
            title
        }
    }

    /**
     * @summary Synchronizes the question text, outcome badge, and answer line into VDOM.
     * @protected
     */
    syncVdom() {
        const
            me         = this,
            part       = me.part,
            resolution = part?.resolution ?? null,
            outcome    = me.describeOutcome(resolution),
            answer     = me.formatAnswerLine(resolution),
            root       = me.getVdomRoot(),
            headNode   = root.cn[0],
            promptNode = root.cn[1],
            answerNode = root.cn[2];

        me.removeCls(['is-allowed', 'is-answered', 'is-cancelled', 'is-denied', 'is-waiting']);
        me.addCls(outcome.cls);

        headNode.cn[1].text = outcome.label;
        promptNode.text     = part?.message || 'Permission requested';
        answerNode.text     = answer.text;

        if (answer.title) {
            answerNode.title = answer.title
        } else {
            delete answerNode.title
        }

        me.update()
    }
}

export default Neo.setupClass(InterruptPartComponent);
