import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary Live seat-stream subscription, frame application, exponential reconnect backoff, and
 * teardown helpers for {@link AgentOS.view.fleet.conversation.Controller}.
 *
 * Extracted along the conversation pane's live-transport seam while routing every overridable hook
 * back through the controller instance so subclasses, `Neo.overwrites`, and controller unit stubs
 * continue to intercept every step.
 *
 * @class AgentOS.util.SeatConversationStream
 * @extends Neo.core.Base
 */
class SeatConversationStream extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.SeatConversationStream'
         * @protected
         */
        className: 'AgentOS.util.SeatConversationStream'
    }

    /**
     * @summary Computes the next reconnect delay: fast fixed delay after a `gap`, or bounded
     * exponential backoff after an unexpected disconnect.
     * @param {AgentOS.view.fleet.conversation.Controller} controller Owning conversation controller
     * @param {Boolean}                                    useBackoff True for unexpected disconnect backoff
     * @returns {Number}
     * @static
     */
    static computeReconnectDelay(controller, useBackoff) {
        let floor, maxBackoff;

        if (!useBackoff) {
            return Math.max(0, Number(controller.component?.reconnectDelayMs ?? 150))
        }

        controller.reconnectAttempts++;

        floor      = Math.max(0, Number(controller.component?.reconnectFloorMs ?? 2000));
        maxBackoff = Math.max(floor, Number(controller.component?.reconnectMaxBackoffMs ?? 30000));

        return Math.min(floor * (2 ** (controller.reconnectAttempts - 1)), maxBackoff)
    }

    /**
     * @summary Consumes one live frame from `openSeatStream`, rejecting stale-generation or
     * foreign-seat frames, applying AG-UI updates to the store, reconnecting with backoff on
     * unexpected disconnect, and halting cleanly on `replaced`.
     * @param {AgentOS.view.fleet.conversation.Controller} controller          Owning conversation controller
     * @param {Object}                                     data                Frame dispatch payload
     * @param {String}                                     data.expectedSeatId Expected seat id
     * @param {Object}                                     data.frame          Incoming stream frame
     * @param {Number}                                     data.gen            Stream generation token
     * @static
     */
    static handleFrame(controller, {expectedSeatId, frame, gen}) {
        let control, cursor, events, nextPatch, provider, store, translated;

        if (gen !== controller.generation || controller.isDestroyed) return;
        if (frame?.seatId && frame.seatId !== expectedSeatId) return;

        provider          = controller.getStateProvider();
        translated        = controller.translator.translateStreamFrame(frame);
        control           = translated.control;
        events            = translated.events;

        if (control) {
            if (control.type === 'ready') {
                controller.reconnectAttempts = 0;

                if (control.sessionId && !controller.activeSessionId) controller.activeSessionId = control.sessionId;

                provider?.setData({
                    liveStatus : 'live',
                    sessionId  : controller.activeSessionId ?? control.sessionId ?? null,
                    streamError: null
                });
                void controller.actions?.refreshPendingPermissions({gen, seatId: expectedSeatId})
            } else if (control.type === 'replaced') {
                controller.teardownStream();
                controller.reconnectAttempts = 0;
                provider?.setData({
                    liveStatus : 'replaced',
                    streamError: control.reason || 'Stream moved to another window'
                });
                return
            } else if (control.type === 'gap') {
                controller.scheduleStreamReconnect({gen, seatId: expectedSeatId, useBackoff: false});
                return
            } else if (control.type === 'closed') {
                controller.scheduleStreamReconnect({gen, seatId: expectedSeatId, useBackoff: true});
                return
            } else if (control.type === 'error') {
                if (controller.isPermanentStreamError(control.status)) {
                    controller.teardownStream();
                    provider?.setData({
                        liveStatus : 'error',
                        streamError: control.reason || 'Seat stream unavailable'
                    })
                } else {
                    controller.scheduleStreamReconnect({gen, seatId: expectedSeatId, useBackoff: true})
                }
                return
            }
        }

        if (events.length > 0) {
            controller.reducer.apply(events);

            store     = controller.getMessageStore();
            cursor    = controller.translator.getCursor();
            nextPatch = controller.actions?.reconcileLiveEvents({control, events, gen, seatId: expectedSeatId}) ?? {};

            if (cursor.sessionId && cursor.sessionId !== controller.activeSessionId) {
                controller.activeSessionId = cursor.sessionId;
                nextPatch.sessionId        = cursor.sessionId
            }

            if (controller.firstLoadedSeq === null && cursor.firstSeq !== null) {
                controller.firstLoadedSeq = cursor.firstSeq
            }

            if (controller.translator.sessionTitle && provider?.getData('sessionTitle') !== controller.translator.sessionTitle) {
                nextPatch.sessionTitle = controller.translator.sessionTitle
            }

            if ((store?.count ?? 0) > 0 && provider?.getData('viewState') !== 'active') {
                nextPatch.viewState      = 'active';
                nextPatch.loadingHistory = false;
                nextPatch.streamError    = null
            }

            if (Object.keys(nextPatch).length > 0) provider?.setData(nextPatch)
        }
    }

    /**
     * @summary Subscribes to `registryBridge.openSeatStream` from the translator's committed cursor.
     * @param {AgentOS.view.fleet.conversation.Controller} controller     Owning conversation controller
     * @param {Object}                                     data           Subscription options
     * @param {Number}                                     data.gen       Generation token
     * @param {String}                                     data.seatId    Target seat identifier
     * @param {String|null}                                data.sessionId Target session identifier
     * @static
     */
    static open(controller, {gen, seatId, sessionId}) {
        let bridge = controller.getBridge(),
            cursor, opts;

        if (gen !== controller.generation || controller.isDestroyed || typeof bridge?.openSeatStream !== 'function') return;

        controller.teardownStream();

        cursor = controller.translator?.getCursor() ?? {lastSeq: 0, sessionId: null};
        opts   = {
            after  : cursor.lastSeq,
            onEvent: frame => controller.onStreamFrame({expectedSeatId: seatId, frame, gen}),
            ...(sessionId || cursor.sessionId ? {sessionId: sessionId || cursor.sessionId} : {})
        };

        try {
            controller.streamHandle = bridge.openSeatStream(seatId, opts)
        } catch {
            if (gen === controller.generation && !controller.isDestroyed) {
                controller.scheduleStreamReconnect({gen, seatId, useBackoff: true})
            }
        }
    }

    /**
     * @summary Closes the current stream, sets `liveStatus` to `'reconnecting'`, and schedules
     * reopening from the last committed cursor after the computed delay.
     * @param {AgentOS.view.fleet.conversation.Controller} controller            Owning conversation controller
     * @param {Object}                                     data                  Reconnect options
     * @param {Number}                                     data.gen              Generation token
     * @param {String}                                     data.seatId           Target seat identifier
     * @param {Boolean}                                    [data.useBackoff=false] True to apply exponential backoff
     * @static
     */
    static scheduleReconnect(controller, {gen, seatId, useBackoff=false}) {
        let delay, reopen;

        if (gen !== controller.generation || controller.isDestroyed) return;

        controller.teardownStream();
        controller.getStateProvider()?.setData({liveStatus: 'reconnecting', streamError: null});

        delay  = controller.computeReconnectDelay(useBackoff);
        reopen = () => {
            controller.reconnectTimer = null;

            if (gen === controller.generation && !controller.isDestroyed) {
                controller.openLiveStream({gen, seatId, sessionId: controller.activeSessionId})
            }
        };

        delay === 0 ? reopen() : (controller.reconnectTimer = setTimeout(reopen, delay))
    }

    /**
     * @summary Closes any open live stream handle and cancels pending reconnect timers.
     * @param {AgentOS.view.fleet.conversation.Controller} controller Owning conversation controller
     * @static
     */
    static teardown(controller) {
        let handle;

        controller.actions?.stopPermissionPoll();

        if (controller.reconnectTimer !== null) {
            clearTimeout(controller.reconnectTimer);
            controller.reconnectTimer = null
        }

        if (controller.streamHandle) {
            handle                  = controller.streamHandle;
            controller.streamHandle = null;

            try {
                handle.close?.()
            } catch {/* stream teardown is best-effort */}
        }
    }
}

export default Neo.setupClass(SeatConversationStream);
