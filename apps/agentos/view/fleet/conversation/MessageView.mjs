import Component             from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import ConversationInterrupt from './Interrupt.mjs';
import MessageView           from '../../../../../node_modules/neo.mjs/src/chat/MessageView.mjs';
import PlanPartComponent     from './PlanPartComponent.mjs';
import SeatTranscriptFormat  from '../../../util/SeatTranscriptFormat.mjs';

/**
 * @summary Thin subclass of {@link Neo.chat.MessageView} for the cockpit's seat conversation pane.
 *
 * Declaratively registers the cockpit's `plan` and `interrupt` part renderers via `partModules`
 * (preserving Neo.chat's built-in `text`, `reasoning`, `toolCall`, and `file` parts through deep
 * config merge across pooled row reuse), surfaces concrete failure reasons on failed turns, names
 * the selected agent on assistant cards, and keeps unstamped user turns neutral (`'Prompt'`) rather
 * than guessing `'You'`.
 *
 * @class AgentOS.view.fleet.conversation.MessageView
 * @extends Neo.chat.MessageView
 */
class ConversationMessageView extends MessageView {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.MessageView'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.MessageView',
        /**
         * @member {String} ntype='fm-conversation-message-view'
         * @protected
         */
        ntype: 'fm-conversation-message-view',
        /**
         * Optional seat display name rendered on assistant cards instead of generic `'Assistant'`.
         * Falls back to the ancestor conversation StateProvider's `displayName` when mounted.
         * @member {String|null} agentName_=null
         * @reactive
         */
        agentName_: null,
        /**
         * Extends {@link Neo.chat.MessageView#items} via deep merge with an inline error notice
         * rendered between `parts` and `footer` whenever a turn fails.
         * @member {Object} items
         * @reactive
         */
        items: {
            error: {
                module : Component,
                baseCls: ['fm-conversation-turn-error'],
                hidden : true,
                role   : 'alert',
                tag    : 'p',
                weight : 25
            }
        },
        /**
         * Extends {@link Neo.chat.MessageView#partModules_} via deep merge with the cockpit's
         * `plan` and `interrupt` part renderers.
         * @member {Object} partModules
         * @reactive
         */
        partModules: {
            interrupt: {
                listeners: {resolve: 'onPermissionResolve'},
                module   : ConversationInterrupt
            },
            plan: {module: PlanPartComponent}
        }
    }

    /**
     * Last origin modifier applied to this message view (`'cockpit'`, `'wake'`, `'other'`, or `null`).
     * @member {String|null} currentOrigin=null
     * @protected
     */
    currentOrigin = null

    /**
     * @summary Refreshes visible role chrome when {@link #agentName_} changes after construction.
     * @param {String|null} value
     * @param {String|null} oldValue
     * @protected
     */
    afterSetAgentName(value, oldValue) {
        if (oldValue !== undefined && this.isConstructed) {
            this.syncChrome()
        }
    }

    /**
     * @summary Resolves the visible sender label: structured origin or neutral `'Prompt'` for
     * user turns, and the selected seat's name for assistant turns.
     * @param {String} role Message role (`'user'`, `'assistant'`, `'system'`, `'tool'`)
     * @returns {String}
     * @protected
     */
    getRoleLabel(role) {
        if (role === 'user') {
            let {label} = SeatTranscriptFormat.classifyTurnOrigin(this.record);

            return label ?? 'Prompt'
        }

        if (role === 'assistant') {
            let name = SeatTranscriptFormat.trimmedString(this.agentName)
                ?? SeatTranscriptFormat.trimmedString(this.getStateProvider()?.getData('displayName'));

            if (name) return name
        }

        return super.getRoleLabel(role)
    }

    /**
     * @summary Synchronizes standard chat chrome, structured turn-origin modifier classes, and the
     * inline failure-reason banner for failed turns across pooled row swaps.
     * @protected
     */
    syncChrome() {
        let me          = this,
            {origin}    = SeatTranscriptFormat.classifyTurnOrigin(me.record),
            errorCmp    = me.getReference('error'),
            errorReason = me.record?.status === 'failed'
                ? SeatTranscriptFormat.formatTurnError(me.record?.metadata?.error, '')
                : '';

        super.syncChrome();

        if (errorCmp) {
            errorCmp.set({
                hidden: !errorReason,
                text  : errorReason
            })
        }

        if (me.currentOrigin !== origin) {
            if (me.currentOrigin) {
                me.removeCls(`fm-conversation-origin-${me.currentOrigin}`)
            }

            if (origin) {
                me.addCls(`fm-conversation-origin-${origin}`);
                me.vdom['data-origin'] = origin
            } else {
                delete me.vdom['data-origin']
            }

            me.currentOrigin = origin;
            me.update()
        }
    }
}

export default Neo.setupClass(ConversationMessageView);
