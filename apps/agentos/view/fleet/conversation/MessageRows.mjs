import MessageRows  from '../../../../../node_modules/neo.mjs/src/chat/MessageRows.mjs';
import MotionSignal from '../../../../../node_modules/neo.mjs/src/dashboard/dock/projection/MotionSignal.mjs';

const motionSettlePollMs = 60;

/**
 * @summary Dock-aware {@link Neo.chat.MessageRows} subclass for the Fleet cockpit conversation pane.
 *
 * Defers `getBoundingClientRect` slot measurements while any dock FLIP or maximize transition holds
 * a CSS scale transform via {@link Neo.dashboard.dock.projection.MotionSignal}, preventing scaled
 * mid-motion bounding rects from corrupting {@link Neo.grid.RowGeometry} heights, scroll offsets,
 * `inert` row flags, and keyboard focus navigation. Once dock motion clears, resets stale geometry
 * heights and re-measures mounted rows at unscaled layout dimensions.
 *
 * @class AgentOS.view.fleet.conversation.MessageRows
 * @extends Neo.chat.MessageRows
 */
class ConversationMessageRows extends MessageRows {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.conversation.MessageRows'
         * @protected
         */
        className: 'AgentOS.view.fleet.conversation.MessageRows',
        /**
         * @member {String} ntype='fm-conversation-message-rows'
         * @protected
         */
        ntype: 'fm-conversation-message-rows'
    }

    /**
     * Active timer waiting for {@link Neo.dashboard.dock.projection.MotionSignal} to clear before
     * re-measuring row heights at scale 1.
     * @member {*|null} motionRetryTimer=null
     * @protected
     */
    motionRetryTimer = null

    /**
     * @summary Clears any pending post-motion re-measure timer.
     * @protected
     */
    clearMotionRetry() {
        if (this.motionRetryTimer !== null) {
            clearTimeout(this.motionRetryTimer);
            this.motionRetryTimer = null
        }
    }

    /**
     * @summary Cancels pending motion-settle timers before destroying the list.
     * @param {...*} args
     */
    destroy(...args) {
        this.clearMotionRetry();
        super.destroy(...args)
    }

    /**
     * @summary Reports whether any dock workspace motion carrying CSS FLIP transforms is active.
     * @returns {Boolean}
     * @protected
     */
    isDockAnimating() {
        return MotionSignal.activeMotions.size > 0
    }

    /**
     * @summary Measures mounted row rects only while no dock FLIP transform is active; defers and
     * re-measures cleanly after motion settles if a transition is running before or during the RPC.
     * @returns {Promise<void>}
     * @protected
     */
    async measureMountedSlotsAndAnchor() {
        let me = this;

        if (!me.mounted || me.isDestroyed || !me.store || !me.geometry) return;

        if (me.isDockAnimating()) {
            me.scheduleMeasureAfterMotion();
            return
        }

        await super.measureMountedSlotsAndAnchor();

        if (!me.isDestroyed && me.isDockAnimating()) {
            me.geometry?.clearHeights();
            me.scheduleMeasureAfterMotion()
        }
    }

    /**
     * @summary Defers geometry re-measurement until dock motion clears, then resets stale heights,
     * reconciles the mounted pool, and re-measures mounted rows at unscaled layout dimensions.
     * @protected
     */
    scheduleMeasureAfterMotion() {
        let me = this;

        if (me.motionRetryTimer !== null || me.isDestroyed) return;

        me.motionRetryTimer = setTimeout(() => {
            me.motionRetryTimer = null;

            if (me.isDestroyed || !me.mounted) return;

            if (me.isDockAnimating()) {
                me.scheduleMeasureAfterMotion();
                return
            }

            if (!me.geometry || !(me.store?.getCount() > 0)) return;

            if (!me.followEnd && me.anchorRecordId === null) me.captureScrollAnchor();
            me.geometry.clearHeights();
            me.scrollTop = me.followEnd ? me.getMaxScrollTop() : (me.restoreScrollAnchor(), me.scrollTop);

            me.runProgrammaticScroll(async () => {
                await me.createItems();
                if (me.isDestroyed || !me.mounted) return;
                await me.measureMountedSlotsAndAnchor()
            })
        }, motionSettlePollMs)
    }
}

export default Neo.setupClass(ConversationMessageRows);
