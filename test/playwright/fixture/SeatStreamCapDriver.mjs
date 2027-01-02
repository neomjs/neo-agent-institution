import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary App-Worker test helper driving the live `AgentOS.fleet.registryBridge` seat-stream
 * and wake-stream APIs directly inside the SharedWorker realm for browser connection-cap E2E specs.
 *
 * Opens and closes real `openSeatStream` handles, ensures one `/fleet/events` wake stream is open,
 * probes `listAgents` latency from the same SharedWorker, and reports matching resource-timing
 * entries so specs can verify zero network requests leave the browser for capped streams.
 *
 * @class AgentOS.test.SeatStreamCapDriver
 * @extends Neo.core.Base
 */
class SeatStreamCapDriver extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.test.SeatStreamCapDriver'
         * @protected
         */
        className: 'AgentOS.test.SeatStreamCapDriver'
    }

    /**
     * Open seat-stream handles keyed by `seatId`.
     * @member {Map<String, Object>} handles
     * @protected
     */
    handles = new Map()
    /**
     * Received event names keyed by `seatId`.
     * @member {Map<String, String[]>} receivedEvents
     * @protected
     */
    receivedEvents = new Map()

    /**
     * @summary Closes every seat stream opened by this driver.
     */
    closeAll() {
        for (const handle of this.handles.values()) {
            try { handle.close() } catch {/* best-effort cleanup */}
        }

        this.handles.clear();
        this.receivedEvents.clear()
    }

    /**
     * @summary Closes one seat stream opened by this driver.
     * @param {String} seatId
     * @returns {Boolean} True when a tracked handle was closed.
     */
    closeSeatStream(seatId) {
        const handle = this.handles.get(seatId);

        if (!handle) return false;

        this.handles.delete(seatId);
        handle.close();
        return true
    }

    /**
     * @summary Counts SharedWorker resource-timing entries whose URL contains `substring`.
     * @param {String} substring
     * @returns {Number}
     */
    countResourceEntries(substring) {
        return self.performance.getEntriesByType('resource')
            .filter(entry => typeof entry?.name === 'string' && entry.name.includes(substring))
            .length
    }

    /**
     * @summary Returns current open seat-stream ready states and the mounted cockpit's live
     * `/fleet/events` wake-stream connection status.
     * @returns {{readySeats: String[], wakeConnected: Boolean}}
     */
    getStatus() {
        const
            cockpit       = Neo.manager.Component.findFirst('ntype', 'fm-fleet-cockpit'),
            wakeDesc      = cockpit?.getController?.()?.viewerWakeConsumer?.describe?.() ?? null,
            readySeats    = [];

        for (const [seatId, events] of this.receivedEvents.entries()) {
            if (events.includes('ready')) readySeats.push(seatId)
        }

        return {
            readySeats,
            wakeConnected: Boolean(wakeDesc?.connected)
        }
    }

    /**
     * @summary Opens real browser seat streams for each id in `seatIds` on `AgentOS.fleet.registryBridge`.
     * @param {String[]} seatIds
     * @returns {Number} Number of streams opened.
     */
    openSeatStreams(seatIds) {
        const bridge = globalThis.AgentOS?.fleet?.registryBridge;

        if (typeof bridge?.openSeatStream !== 'function') {
            throw new Error('SeatStreamCapDriver: AgentOS.fleet.registryBridge.openSeatStream unavailable')
        }

        for (const seatId of seatIds) {
            const events = [];

            this.receivedEvents.set(seatId, events);

            const handle = bridge.openSeatStream(seatId, {
                after  : 0,
                onEvent: frame => {
                    events.push(frame?.event ?? 'unknown')
                }
            });

            this.handles.set(seatId, handle)
        }

        return this.handles.size
    }

    /**
     * @summary Calls `AgentOS.fleet.registryBridge.listAgents()` inside the SharedWorker and returns
     * its elapsed duration and returned seat ids.
     * @param {Number} [timeoutMs=4000]
     * @returns {Promise<{count?: Number, error?: String, ids?: String[], ms: Number, status: String}>}
     */
    async probeListAgents(timeoutMs = 4000) {
        const
            bridge    = globalThis.AgentOS?.fleet?.registryBridge,
            startedAt = performance.now();

        if (typeof bridge?.listAgents !== 'function') {
            return {error: 'listAgents unavailable', ms: 0, status: 'unavailable'}
        }

        const request = bridge.listAgents().then(
            rows => ({
                count : Array.isArray(rows) ? rows.length : 0,
                ids   : Array.isArray(rows) ? rows.map(row => row.id).sort() : [],
                ms    : Math.round(performance.now() - startedAt),
                status: 'resolved'
            }),
            error => ({
                error : error?.message ?? String(error),
                ms    : Math.round(performance.now() - startedAt),
                status: 'rejected'
            })
        );

        return Promise.race([
            request,
            new Promise(resolve => setTimeout(() => resolve({
                ms    : Math.round(performance.now() - startedAt),
                status: 'timed-out'
            }), timeoutMs))
        ])
    }
}

export default Neo.setupClass(SeatStreamCapDriver);

Neo.get('fm-seat-stream-cap-driver') || Neo.create(SeatStreamCapDriver, {id: 'fm-seat-stream-cap-driver'});
