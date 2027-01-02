import InterruptPartComponent from './InterruptPartComponent.mjs';
import MessageView            from '../../../../../node_modules/neo.mjs/src/chat/MessageView.mjs';
import PlanPartComponent      from './PlanPartComponent.mjs';
import SeatTranscriptFormat   from '../../../util/SeatTranscriptFormat.mjs';

/**
 * @summary Thin subclass of {@link Neo.chat.MessageView} for the cockpit's seat conversation pane.
 *
 * Declaratively registers the cockpit's `plan` and `interrupt` part renderers via `partModules_`
 * (preserving Neo.chat's built-in `text`, `reasoning`, `toolCall`, and `file` parts through deep
 * config merge across pooled row reuse) and distinguishes structured user-turn origins (`cockpit` /
 * `operator` / authored non-wake turns vs `wake` turns) without guessing from prose.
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
         * Extends {@link Neo.chat.MessageView#partModules_} via deep merge with the cockpit's
         * `plan` and `interrupt` part renderers.
         * @member {Object} partModules
         * @reactive
         */
        partModules: {
            interrupt: {module: InterruptPartComponent},
            plan     : {module: PlanPartComponent}
        }
    }

    /**
     * Last origin modifier applied to this message view (`'cockpit'`, `'wake'`, `'other'`, or `null`).
     * @member {String|null} currentOrigin=null
     * @protected
     */
    currentOrigin = null

    /**
     * @summary Resolves the visible sender label, reflecting structured turn origin when present.
     * @param {String} role Message role (`'user'`, `'assistant'`, `'system'`, `'tool'`)
     * @returns {String}
     * @protected
     */
    getRoleLabel(role) {
        if (role === 'user') {
            const {label} = SeatTranscriptFormat.classifyTurnOrigin(this.record);

            if (label) return label
        }

        return super.getRoleLabel(role)
    }

    /**
     * @summary Synchronizes standard chat chrome plus structured turn-origin modifier classes and
     * `data-origin` attributes (`cockpit` vs `wake`) so both visuals and assistive technologies
     * distinguish cockpit/person-sent turns from wake turns.
     * @protected
     */
    syncChrome() {
        const
            me     = this,
            {origin} = SeatTranscriptFormat.classifyTurnOrigin(me.record);

        super.syncChrome();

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
