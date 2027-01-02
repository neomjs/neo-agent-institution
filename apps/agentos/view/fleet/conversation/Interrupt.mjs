import InterruptPart from '../../../../../node_modules/neo.mjs/src/chat/part/Interrupt.mjs';

/**
 * @summary Thin subclass of {@link Neo.chat.part.Interrupt} formatting settled Brain permission
 * decisions (chosen option, decision author, and reason) alongside the Engine's built-in timestamp.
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
        ntype: 'fm-conversation-interrupt'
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
            ?? (resolution?.outcome === 'cancelled' ? 'Cancelled' : null);

        if (!chosen && !resolution?.decidedBy && !resolution?.reason) {
            return super.formatResolutionSummary(resolution)
        }

        let parts = [];

        if (chosen)                parts.push(chosen);
        if (resolution?.decidedBy) parts.push(`by ${resolution.decidedBy}`);
        if (resolution?.reason)    parts.push(`(${resolution.reason})`);
        if (!resolution?.resolvedAt && resolution?.decidedAt) {
            let formatted = this.formatTimestamp(resolution.decidedAt);

            if (formatted) parts.push(formatted)
        }

        return {detail: '', label: parts.join(' · ')}
    }
}

export default Neo.setupClass(ConversationInterrupt);
