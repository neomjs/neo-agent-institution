import Button                    from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Composer                  from '../../../../../node_modules/neo.mjs/src/chat/Composer.mjs';
import {isDescriptor, mergeFrom} from '../../../../../node_modules/neo.mjs/src/core/ConfigSymbols.mjs';

/**
 * @summary Thin subclass of {@link Neo.chat.Composer} for seated ACP agent conversations.
 *
 * Extends the Engine composer through its keyed `items` (`[mergeFrom]`) and method seams without
 * copying it: hides the unused attachment strip (`files: false`), adds a dedicated `stop` button
 * while a turn is running so the operator can either stop the current turn or queue another prompt,
 * and keeps the message field editable when a seat is stopped or waiting for sign-in so drafts
 * stay preserved in the pane's `StateProvider`.
 *
 * @class AgentOS.view.fleet.conversation.Composer
 * @extends Neo.chat.Composer
 */
class ConversationComposer extends Composer {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.Composer'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.Composer',
        /**
         * @member {String} ntype='fm-conversation-composer'
         * @protected
         */
        ntype: 'fm-conversation-composer',
        /**
         * @member {String[]} cls=['fm-conversation-composer']
         * @reactive
         */
        cls: ['fm-conversation-composer'],
        /**
         * True when the selected seat can accept a submitted prompt right now. False keeps the
         * textarea editable so drafts survive stopped or login-waiting seats while preventing
         * accidental clears or silent sends.
         * @member {Boolean} canSubmit_=true
         * @reactive
         */
        canSubmit_: true,
        /**
         * ACP `promptSeat` accepts plain text prompts; disable the Engine file-attachment strip.
         * @member {Boolean} files=false
         */
        files: false,
        /**
         * Adds a dedicated `stop` button slot beside `send` via keyed `items` deep merge so
         * stopping a running turn and queuing a follow-up prompt are both directly reachable.
         * @member {Object} items
         * @reactive
         */
        items: {
            stop: {
                module     : Button,
                [mergeFrom]: 'stopConfig',
                cls        : ['fm-conversation-composer-stop'],
                handler    : 'up.onStopButtonClick',
                hidden     : true,
                iconCls    : 'fa-solid fa-stop',
                text       : 'Stop',
                ui         : 'secondary',
                weight     : 25
            }
        },
        /**
         * Optional contextual placeholder naming the selected seat or blocked state.
         * @member {String|null} placeholderHint_=null
         * @reactive
         */
        placeholderHint_: null,
        /**
         * Number of prompts currently queued behind an active turn on this seat.
         * @member {Number} queuedCount_=0
         * @reactive
         */
        queuedCount_: 0,
        /**
         * Deep-merged configuration overrides applied to the `stop` button slot via `[mergeFrom]`.
         * @member {Object|null} stopConfig={[isDescriptor]: true, merge: 'deep', value: null}
         */
        stopConfig: {
            [isDescriptor]: true,
            merge         : 'deep',
            value         : null
        },
        /**
         * True while a `cancelSeatTurn` request is in flight for the active turn.
         * @member {Boolean} stopping_=false
         * @reactive
         */
        stopping_: false
    }

    /**
     * @summary Updates send button eligibility and root modifier class when {@link #canSubmit_} changes.
     * @param {Boolean} value
     * @param {Boolean} oldValue
     * @protected
     */
    afterSetCanSubmit(value, oldValue) {
        let me = this;

        me.toggleCls('is-blocked', !value);
        me.isConstructed && me.syncSendButton()
    }

    /**
     * @summary Updates the field placeholder when {@link #placeholderHint_} changes.
     * @param {String|null} value
     * @param {String|null} oldValue
     * @protected
     */
    afterSetPlaceholderHint(value, oldValue) {
        this.isConstructed && this.syncLabels()
    }

    /**
     * @summary Updates action labels when {@link #queuedCount_} changes.
     * @param {Number} value
     * @param {Number} oldValue
     * @protected
     */
    afterSetQueuedCount(value, oldValue) {
        this.isConstructed && this.syncSendButton()
    }

    /**
     * @summary Updates the stop button state when {@link #stopping_} changes.
     * @param {Boolean} value
     * @param {Boolean} oldValue
     * @protected
     */
    afterSetStopping(value, oldValue) {
        this.isConstructed && this.syncSendButton()
    }

    /**
     * @summary Returns true only when the composer is enabled, the seat can accept prompts, and
     * the draft contains non-whitespace text.
     * @returns {Boolean}
     * @protected
     */
    canSend() {
        let me = this;

        return !me.disabled && Boolean(me.canSubmit) && me.getText().trim().length > 0
    }

    /**
     * @summary Returns the dedicated Stop button child in the `stop` slot.
     * @returns {Neo.button.Base|null}
     */
    getStopButton() {
        return this.getReference('stop')
    }

    /**
     * @summary Always submits when clicking the primary Send/Queue button; stopping uses {@link #onStopButtonClick}.
     */
    onSendButtonClick() {
        let me = this;

        if (me.disabled) return;

        me.submit()
    }

    /**
     * @summary Fires `stop` when the user clicks the dedicated Stop button during an active turn.
     */
    onStopButtonClick() {
        let me = this;

        if (me.disabled || !me.running || me.stopping) return;

        me.fire('stop', {component: me})
    }

    /**
     * @summary Submits the current draft even while {@link #running} is active so the Brain can
     * queue follow-up prompts behind a running turn. When {@link #canSubmit_} is false, fires
     * `blockedSubmit` and preserves the draft untouched.
     * @returns {Boolean} True when a `send` event was dispatched and not aborted
     */
    submit() {
        let me = this;

        if (me.disabled) return false;

        if (!me.canSubmit) {
            if (me.getText().trim().length > 0) {
                me.fire('blockedSubmit', {
                    component: me,
                    text     : me.getText()
                })
            }

            return false
        }

        if (!me.canSend()) return false;

        let payload = {
            ...me.getPayload(),
            abort    : false,
            component: me
        };

        me.fire('send', payload);

        if (payload.abort) return false;

        if (me.getText() === payload.text) {
            me.clear()
        }

        return true
    }

    /**
     * @summary Applies the contextual seat placeholder when configured, falling back to Engine defaults.
     * @protected
     */
    syncLabels() {
        super.syncLabels();

        let me    = this,
            field = me.getField();

        if (!field) return;

        if (typeof me.placeholderHint === 'string' && me.placeholderHint.trim().length > 0) {
            field.placeholderText = me.placeholderHint
        }

        field.changeInputElKey?.('aria-label', me.placeholderHint || 'Message to seated agent')
    }

    /**
     * @summary Synchronizes the primary Send/Queue button and the dedicated Stop button.
     * @protected
     */
    syncSendButton() {
        let me        = this,
            sendBtn   = me.getSendButton(),
            stopBtn   = me.getStopButton(),
            isRunning = Boolean(me.running),
            isStop    = Boolean(me.stopping),
            sendLabel = isRunning ? 'Queue' : 'Send';

        if (sendBtn) {
            sendBtn.removeCls('neo-chat-composer-stop');
            sendBtn.set({
                ariaLabel: isRunning ? 'Queue message for next turn' : 'Send message',
                disabled : !me.canSend(),
                iconCls  : isRunning ? 'fa-solid fa-layer-group' : 'fa-solid fa-paper-plane',
                text     : sendLabel,
                ui       : 'primary'
            });
            sendBtn.changeVdomRootKey('aria-label', isRunning ? 'Queue message for next turn' : 'Send message')
        }

        if (stopBtn) {
            let stopLabel = isStop ? 'Stopping…' : 'Stop';

            stopBtn.set({
                disabled: Boolean(me.disabled) || isStop,
                hidden  : !isRunning,
                text    : stopLabel
            });
            stopBtn.changeVdomRootKey('aria-label', isStop ? 'Stopping current turn' : 'Stop current turn')
        }
    }
}

export default Neo.setupClass(ConversationComposer);
