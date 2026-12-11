import CockpitStateProvider from './StateProvider.mjs';
import ComponentController  from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';
import LivenessCadence      from '../../../util/LivenessCadence.mjs';

/**
 * Surfaces re-read once whenever the push stream connects or reconnects so missed transitions catch up.
 * Derived directly from {@link AgentOS.util.LivenessCadence.PUSH_INVALIDATED_READS}.
 * @type {Readonly<String[]>}
 */
const PUSH_RECONNECT_READS = Object.freeze([...LivenessCadence.PUSH_INVALIDATED_READS]);

/**
 * Surfaces invalidated when a direct-browser `wake` frame arrives without a preceding `fleet-topic` frame.
 * @type {Readonly<String[]>}
 */
const WAKE_SIGNAL_READS = Object.freeze(['operatorInbox', 'activity', 'roster', 'recentTurns']);

/**
 * @class AgentOS.view.fleet.cockpit.ViewerWakeController
 * @extends Neo.controller.Component
 * @summary The cockpit's viewer-wake custody, observation, and push-driven invalidation layer.
 * LivenessController extends it, retaining one final controller instance and the same inherited
 * caller seams. Push events coalesce bursty topic frames, defer while the window is hidden and
 * flush once on visibility return, catch up on reconnect, and restore standard polling immediately
 * whenever the push stream disconnects or is unwired.
 */
class ViewerWakeController extends ComponentController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.cockpit.ViewerWakeController'
         * @protected
         */
        className: 'AgentOS.view.fleet.cockpit.ViewerWakeController'
    }

    /**
     * The live wake-stream consumer + the bridge identity it was opened against (custody heals
     * swap the bridge; a kept consumer would outlive its authority).
     * @member {Object|null} viewerWakeConsumer=null
     * @protected
     */
    viewerWakeConsumer = null

    /**
     * @member {Object|null} viewerWakeBridge=null
     * @protected
     */
    viewerWakeBridge = null

    /**
     * Whether the active push stream is currently live (`alive === true`), widening background polling
     * in {@link AgentOS.util.LivenessCadence#intervalsFor} until disconnect.
     * @member {Boolean} pushStreamLive=false
     * @protected
     */
    pushStreamLive = false

    /**
     * Dirty {@link AgentOS.util.LivenessCadence.READS} keys accumulated during the debounce window
     * or while the cockpit window is hidden.
     * @member {Set<String>} pushDirtyReads=new Set()
     * @protected
     */
    pushDirtyReads = new Set()

    /**
     * Pending coalescing timer handle for push-triggered surface refreshes.
     * @member {Number|Object|null} pushFlushTimer=null
     * @protected
     */
    pushFlushTimer = null

    /**
     * Burst coalescing delay (ms) before launching queued push reads.
     * @member {Number} pushDebounceMs=150
     * @protected
     */
    pushDebounceMs = 150


    /**
     * @summary The provider-owned bounded viewer-wake feed; absent composition yields no feed.
     * @returns {Neo.data.Store|null}
     * @protected
     */
    getViewerWakeFeed() {
        return this.resolveProviderStore('viewerWakeFeed')
    }

    /**
     * @summary Resolves one optional provider-hosted Store by name without calling `getStore()`
     * on absent keys; bare mounts degrade silently to `null`.
     * @param {String} name
     * @returns {Neo.data.Store|null}
     * @protected
     */
    resolveProviderStore(name) {
        return CockpitStateProvider.resolveOptionalStore(this.component?.getStateProvider?.(), name)
    }


    /**
     * @summary Keep exactly one wake-stream consumer bound to the CURRENT bridge identity: a
     * custody heal swaps the bridge, and a consumer kept across that swap would hold a
     * credentialed connection on dead authority. An unwired bridge stamps the honest not-wired
     * truth instead and restores standard polling.
     * @protected
     */
    ensureViewerWakeStream() {
        const
            me       = this,
            {bridge} = me;

        if (!bridge?.openWakeStream) {
            if (me.viewerWakeConsumer) {
                me.viewerWakeConsumer.stop();
                me.viewerWakeConsumer = null;
                me.viewerWakeBridge   = null
            }

            me.onFleetPushStateChange({alive: 'unknown'}, {stamp: false});
            me.stampViewerWake({
                alive     : 'unknown',
                reason    : 'wake push not wired — this composition carries no direct-browser wake capability',
                capturedAt: Date.now()
            });
            return
        }

        if (me.viewerWakeConsumer && me.viewerWakeBridge === bridge) {
            me.onFleetPushStateChange(me.viewerWakeConsumer.resolveDeliveryLiveness());
            me.pushDirtyReads?.size && me.pushFlushTimer == null && me.flushDirtyPushReads();
            return
        }

        me.viewerWakeConsumer?.stop();
        me.onFleetPushStateChange({alive: 'unknown'}, {stamp: false});

        me.viewerWakeConsumer = bridge.openWakeStream({
            onStateChange: liveness => me.onFleetPushStateChange(liveness),
            onTopic      : frame => me.onFleetPushTopic(frame),
            onWake       : signal => me.onViewerWakeSignal(signal),
            ...(me.component.wakePollDigest ? {pollDigest: me.component.wakePollDigest} : {})
        });
        me.viewerWakeBridge = bridge;

        me.viewerWakeConsumer.start();
        me.stampViewerWake()
    }


    /**
     * @summary Clears any pending push coalescing timer without discarding queued dirty topics.
     * @protected
     */
    clearPushFlushTimer() {
        if (this.pushFlushTimer != null) {
            clearTimeout(this.pushFlushTimer);
            this.pushFlushTimer = null
        }
    }


    /**
     * @summary Queues one or more cockpit read keys for coalesced refresh; while hidden, keys stay
     * buffered with zero HTTP reads until {@link #onPushVisibilityChange} flushes them on unhide.
     * @param {Iterable<String>} keys
     * @protected
     */
    queuePushReads(keys) {
        const me = this;

        if (me.isDestroyed || !keys) return;

        me.pushDirtyReads ||= new Set();

        let added = false;

        for (const key of keys) {
            if (Object.hasOwn(LivenessCadence.READS, key)) {
                me.pushDirtyReads.add(key);
                added = true
            }
        }

        if (!added || me.livenessHidden || me.pushFlushTimer != null || me.livenessSchedule == null) return;

        me.pushFlushTimer = setTimeout(() => {
            me.pushFlushTimer = null;
            me.flushDirtyPushReads()
        }, me.pushDebounceMs ?? 150);
        me.pushFlushTimer.unref?.()
    }


    /**
     * @summary Handles one `fleet-topic` push invalidation frame by mapping its topic to cockpit reads.
     * @param {Object} frame `{topic, revision, observedAt, changed, receivedAt}`
     * @protected
     */
    onFleetPushTopic({topic, changed = true} = {}) {
        if (this.isDestroyed || changed === false || typeof topic !== 'string') return;

        this.queuePushReads(LivenessCadence.readsForTopic(topic))
    }


    /**
     * @summary Reacts to push-stream liveness transitions: live widens cadence and queues one
     * reconnect catch-up pass; disconnect immediately clamps the schedule back to default polling.
     * @param {Object} liveness `{alive: Boolean|'unknown', reason?: String}`
     * @param {Object} [options]
     * @param {Boolean} [options.stamp=true] Whether to stamp updated consumer observations onto the provider.
     * @protected
     */
    onFleetPushStateChange(liveness, {stamp = true} = {}) {
        const
            me       = this,
            nextLive = liveness?.alive === true,
            wasLive  = me.pushStreamLive === true,
            cockpit  = me.component;

        if (me.isDestroyed) return;

        me.pushStreamLive = nextLive;
        stamp && me.stampViewerWake();

        if (wasLive === nextLive) return;

        const now = Date.now();

        if (nextLive) {
            if (me.livenessSchedule && cockpit?.livenessCadence) {
                const liveIntervals = LivenessCadence.intervalsFor(cockpit.livenessCadence, {
                    pass     : cockpit.livenessPollInterval ?? LivenessCadence.DEFAULT_PASS,
                    pushLive : true,
                    startGate: me.fleetStartGate
                });

                me.livenessSchedule = LivenessCadence.retargetSchedule(me.livenessSchedule, {
                    intervals: liveIntervals,
                    now,
                    widen    : true
                })
            }

            me.queuePushReads(PUSH_RECONNECT_READS)
        } else if (me.livenessSchedule && cockpit?.livenessCadence) {
            const fallbackIntervals = LivenessCadence.intervalsFor(cockpit.livenessCadence, {
                pass     : cockpit.livenessPollInterval ?? LivenessCadence.DEFAULT_PASS,
                pushLive : false,
                startGate: me.fleetStartGate
            });

            me.livenessSchedule = LivenessCadence.retargetSchedule(me.livenessSchedule, {
                intervals: fallbackIntervals,
                now,
                widen    : false
            })
        }
    }


    /**
     * @summary Suspends push flush timers while hidden and drains buffered dirty topics once on unhide.
     * @param {Boolean} hidden
     * @protected
     */
    onPushVisibilityChange(hidden) {
        if (hidden) {
            this.clearPushFlushTimer();
            return
        }

        this.flushDirtyPushReads()
    }


    /**
     * @summary Launches each buffered dirty push read within its in-flight cap and advances its
     * background schedule due time so the next cadence pass does not immediately double-read.
     * Any key currently at its in-flight cap stays in {@link #pushDirtyReads} until the active
     * read settles and triggers a trailing refresh via {@link #onPushReadSettled}.
     * @param {Number} [now=Date.now()]
     * @returns {String[]} The read keys actually launched.
     * @protected
     */
    flushDirtyPushReads(now = Date.now()) {
        const
            me      = this,
            cockpit = me.component;

        if (me.isDestroyed || me.livenessHidden || !me.pushDirtyReads?.size) return [];

        me.clearPushFlushTimer();

        const
            keys      = [...me.pushDirtyReads],
            launched  = [],
            cap       = cockpit?.maxReadsInFlight ?? 2,
            intervals = cockpit?.livenessCadence
                ? LivenessCadence.intervalsFor(cockpit.livenessCadence, {
                    pass     : cockpit.livenessPollInterval ?? LivenessCadence.DEFAULT_PASS,
                    pushLive : me.pushStreamLive === true,
                    startGate: me.fleetStartGate
                })
                : null;

        for (const key of keys) {
            const readSpec = LivenessCadence.READS[key];

            if (!readSpec || typeof me[readSpec.load] !== 'function') {
                me.pushDirtyReads.delete(key);
                continue
            }

            const
                inFlight = Number(me[readSpec.inFlight] ?? 0),
                limit    = readSpec.cap ?? cap;

            if (inFlight >= limit) continue;

            me.pushDirtyReads.delete(key);

            let readPromise;

            try {
                readPromise = Promise.resolve(me[readSpec.load]())
            } catch {
                readPromise = Promise.resolve()
            }

            readPromise.catch(() => {}).finally(() => me.onPushReadSettled(key));
            key === 'roster' && Promise.resolve(me.loadPlaneAdmission?.()).catch(() => {});
            launched.push(key);

            if (me.livenessSchedule && intervals?.[key]) {
                me.livenessSchedule = LivenessCadence.reschedule(me.livenessSchedule, key, now + intervals[key])
            }
        }

        return launched
    }


    /**
     * @summary Runs when a push-launched read settles: if a newer invalidation arrived while the read
     * was at its in-flight cap and no debounce window is still pending, immediately launches the
     * retained trailing refresh so newer revisions are never dropped.
     * @param {String} key
     * @protected
     */
    onPushReadSettled(key) {
        const me = this;

        if (me.isDestroyed || me.livenessHidden || !me.pushDirtyReads?.has(key) || me.pushFlushTimer != null) return;

        const readSpec = LivenessCadence.READS[key];

        if (!readSpec) return;

        const
            inFlight = Number(me[readSpec.inFlight] ?? 0),
            limit    = readSpec.cap ?? me.component?.maxReadsInFlight ?? 2;

        if (inFlight >= limit) return;

        me.flushDirtyPushReads()
    }


    /**
     * @summary One observed wake frame → the bounded feed, an immediate stamp, and a coalesced
     * refresh of wake-affected cockpit surfaces.
     * @param {Object} signal `{subscriptionId, envelope, receivedAt}` from the consumer's onWake.
     * @protected
     */
    onViewerWakeSignal({subscriptionId, envelope, receivedAt}) {
        const me = this;

        if (me.isDestroyed) return;

        if (envelope?.eventId) {
            me.getViewerWakeFeed()?.addSignal({
                eventId  : envelope.eventId,
                kind     : envelope.eventType ?? 'wake',
                logId    : envelope.logId ?? null,
                emittedAt: envelope.emittedAt ?? null,
                receivedAt,
                subscriptionId
            })
        }

        me.stampViewerWake();
        me.queuePushReads(WAKE_SIGNAL_READS)
    }


    /**
     * @summary Write the consumer's OWN observations into the provider (`viewerWake`) so the
     * Wake routes diagnostics surface binds and renders from one writer.
     * @param {Object|null} [streamOverride=null] Optional stream liveness override when unwired.
     * @protected
     */
    stampViewerWake(streamOverride = null) {
        const
            me       = this,
            provider = me.component.getStateProvider(),
            consumer = me.viewerWakeConsumer,
            snapshot = consumer?.describe() ?? null,
            liveness = streamOverride ?? (consumer
                ? {...consumer.resolveDeliveryLiveness(), capturedAt: Date.now()}
                : {alive: 'unknown', reason: 'wake stream not started', capturedAt: Date.now()}),
            armed    = !me.bridge?.openWakeStream
                ? false
                : snapshot?.lastState
                    ? snapshot.lastState.armedForViewer === true
                    : null;

        if (!provider) return;

        provider.setData('viewerWake', {
            armed,
            stream : liveness,
            catchUp: snapshot?.lastCatchUp ?? {state: null, at: null, pending: null},
            signals: (me.getViewerWakeFeed()?.items ?? []).slice(0, 5).map(record => ({
                kind      : record.kind,
                emittedAt : record.emittedAt,
                receivedAt: record.receivedAt
            }))
        })
    }


    /**
     * @summary Release the credentialed consumer and pending push flush state when the final controller leaves.
     * @param {...*} args
     */
    destroy(...args) {
        const me = this;

        me.clearPushFlushTimer();
        me.pushDirtyReads?.clear();
        me.pushStreamLive = false;
        me.viewerWakeConsumer?.stop();
        me.viewerWakeConsumer = null;
        me.viewerWakeBridge   = null;
        super.destroy(...args)
    }
}

export default Neo.setupClass(ViewerWakeController);
