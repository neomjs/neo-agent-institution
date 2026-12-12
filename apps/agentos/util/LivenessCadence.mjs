import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary The Fleet cockpit's per-read liveness cadence: which wire reads one pass of the cadence
 * owner launches, and when each comes due again.
 *
 * Each read has its own interval because each answers a question that changes on its own scale — the
 * roster and the activity stream within a minute, the tasks, the deployment picture and the Brain's
 * health over minutes. Every one of them but the open work is a Memory Core call behind the fleet
 * server, so one shared fast tick made an open cockpit the plane's heaviest caller, and a slow plane
 * then queued every other seat behind it. The open work reads the fleet server's own producer, which
 * observes GitHub once a minute, so a faster read would only repeat its answer. The shown seat's recent
 * turns (the Agent Detail's Thought stream) read on the open work's interval and only while the detail
 * shows a seat: an idle cockpit launches nothing for them. The Golden Path changes once per producer
 * pass, and each read costs three Memory Core calls, so a current route reschedules its read to its own
 * expiry ({@link #reschedule}); its interval only paces the retries while no route is current.
 *
 * A due read still launches while an earlier one of its wires hangs, up to the in-flight cap: that
 * probe is what notices a recovered transport. The bounded read window is far shorter than any
 * interval, so by the time a read comes due again its previous attempt has already been reported.
 * The inbox serializes one wire instead: a timeout ages the retained window until that wire settles.
 *
 * The schedule is plain data and every method is pure: the controller holds the state, this class
 * decides.
 * @class AgentOS.util.LivenessCadence
 * @extends Neo.core.Base
 */
class LivenessCadence extends Base {
    /**
     * The interval (ms) each read comes due on.
     * @type {Object<String, Number>}
     */
    static DEFAULT_INTERVALS = Object.freeze({
        activity       : 60000,
        roster         : 60000,
        brainHealth    : 120000,
        tasks          : 120000,
        deploymentState: 120000,
        openWork       : 60000,
        operatorInbox  : 60000,
        recentTurns    : 60000,
        goldenPath     : 120000,
        externalPeers  : 120000
    })

    /**
     * Widened reconciliation sweep interval (ms) while the push event stream is live: push delivers
     * sub-second invalidations, and this safety sweep preserves "push for latency, poll for truth".
     * @type {Number}
     */
    static PUSH_LIVE_SWEEP_MS = 300000

    /**
     * Canonical mapping from `GET /fleet/events` production-emitted `fleet-topic` names
     * (`devFleetServer.mjs`: `open-work`, `roster`, `activity`, `questions`, `health`) to
     * {@link #READS} keys. Reads absent from this map (`tasks`, `goldenPath`) stay on their
     * configured polling cadence even while the push stream is live. `open-work` also invalidates
     * `activity` because `fleetActivity`'s `pr-lane` slot reads the open-work producer's state
     * directly (cold-start coverage recovery and PR transitions).
     * @type {Object<String, Readonly<String[]>>}
     */
    static PUSH_TOPIC_READS = Object.freeze({
        'open-work': Object.freeze(['openWork', 'activity']),
        roster     : Object.freeze(['roster']),
        activity   : Object.freeze(['activity', 'recentTurns']),
        questions  : Object.freeze(['operatorInbox', 'openWork']),
        health     : Object.freeze(['brainHealth', 'deploymentState'])
    })

    /**
     * Exact set of {@link #READS} keys backed by a production-emitted push invalidation topic.
     * Derived from {@link #PUSH_TOPIC_READS} so widened reconciliation intervals never drift ahead
     * of what the Brain producer actually emits.
     * @type {ReadonlySet<String>}
     */
    static PUSH_INVALIDATED_READS = Object.freeze(new Set(
        Object.values(LivenessCadence.PUSH_TOPIC_READS).flat()
    ))

    /**
     * The cadence owner's pass interval (ms): how often it checks which reads are due. A due read
     * launches on the first pass at or after its due time, so it can wait up to one pass past its
     * interval; a pass that launches nothing costs the fleet bridge nothing.
     * @type {Number}
     */
    static DEFAULT_PASS = 15000

    /**
     * How often (ms) the liveness pass re-checks the launched PAT with the shell
     * ({@link AgentOS.util.PlaneCredentialCheck#recheck}). The plane caches a PAT verification for 300 s
     * (`NEO_AUTH_PAT_CACHE_TTL_SECONDS`) on its own clock, and an episode ask stamps `state.at` off the
     * 15 s pass grid, so a 45 s re-check bounds worst-case detection after a revoke to 360 s
     * (300 s cache + 45 s re-check + 15 s liveness pass) instead of stacking two 300 s intervals.
     * @type {Number}
     */
    static DEFAULT_RECHECK = 45000

    /**
     * Each liveness read: the controller method that launches it and the controller counter of its
     * unsettled wire reads.
     * An absent per-read cap uses the cockpit's shared cap.
     * @type {Object<String, Object>}
     */
    static READS = Object.freeze({
        activity       : Object.freeze({load: 'loadActivity',        inFlight: 'streamReadInFlight'}),
        roster         : Object.freeze({load: 'loadRoster',          inFlight: 'gridReadInFlight'}),
        brainHealth    : Object.freeze({load: 'loadBrainHealth',     inFlight: 'brainHealthReadInFlight'}),
        tasks          : Object.freeze({load: 'loadTasks',           inFlight: 'tasksReadInFlight'}),
        deploymentState: Object.freeze({load: 'loadDeploymentState', inFlight: 'deploymentStateReadInFlight'}),
        openWork       : Object.freeze({load: 'loadOpenWork',        inFlight: 'openWorkReadInFlight'}),
        operatorInbox  : Object.freeze({load: 'refreshOperatorInbox', inFlight: 'operatorInboxReadInFlight', cap: 1}),
        recentTurns    : Object.freeze({load: 'loadRecentTurns',     inFlight: 'recentTurnsReadInFlight'}),
        goldenPath     : Object.freeze({load: 'loadGoldenPath',      inFlight: 'goldenPathReadInFlight', cap: 1}),
        externalPeers  : Object.freeze({load: 'loadExternalPeers',   inFlight: 'externalPeersReadInFlight', cap: 1})
    })

    static config = {
        /**
         * @member {String} className='AgentOS.util.LivenessCadence'
         * @protected
         */
        className: 'AgentOS.util.LivenessCadence'
    }

    /**
     * @summary When each read comes due, starting from `now`. The cockpit issues every read at
     * mount, so none of them is due again before its interval.
     * @param {Number} now Epoch ms.
     * @param {Object<String, Number>} intervals Per-read intervals, keyed like {@link #READS}.
     * @returns {Object<String, Number>} Epoch ms per read key.
     */
    static create(now, intervals) {
        return Object.fromEntries(Object.keys(LivenessCadence.READS).map(key => [key, now + intervals[key]]))
    }

    /**
     * @summary Decide one pass of the cadence owner. A read that is due comes due again one interval
     * from `now`, and launches unless its unsettled wires already fill the cap.
     * @param {Object<String, Number>} dueAt The current schedule.
     * @param {Object} options
     * @param {Number} options.cap The in-flight cap per read.
     * @param {Function} options.inFlight `key => Number`: the read's unsettled wire reads.
     * @param {Object<String, Number>} options.intervals Per-read intervals, keyed like {@link #READS}.
     * @param {Number} options.now Epoch ms.
     * @returns {{launch: String[], dueAt: Object<String, Number>}} The read keys to launch now, and the next schedule.
     */
    static plan(dueAt, {cap, inFlight, intervals, now}) {
        const
            launch = [],
            next   = {...dueAt};

        Object.keys(LivenessCadence.READS).forEach(key => {
            if (now < next[key]) return;

            next[key] = now + intervals[key];
            inFlight(key) < (LivenessCadence.READS[key].cap ?? cap) && launch.push(key)
        });

        return {launch, dueAt: next}
    }

    /**
     * @summary Bring one read's next due time forward to `at`, never later than it already was.
     * @param {Object<String, Number>} dueAt The current schedule.
     * @param {String} key A read key, as in {@link #READS}.
     * @param {Number} at Epoch ms.
     * @returns {Object<String, Number>} The next schedule.
     */
    static expedite(dueAt, key, at) {
        return {...dueAt, [key]: Math.min(dueAt[key], at)}
    }

    /**
     * @summary Bring every read's next due time forward to `at`, never postponing a read that is
     * already due earlier. Used when the Fleet's start gate leaves `booting` so any read that
     * timed out or landed partial during boot retries on the very next pass.
     * @param {Object<String, Number>} dueAt The current schedule.
     * @param {Number} at Epoch ms.
     * @returns {Object<String, Number>} The next schedule.
     */
    static expediteAll(dueAt, at) {
        const next = {...dueAt};

        Object.keys(LivenessCadence.READS).forEach(key => {
            if (Number.isFinite(next[key])) {
                next[key] = Math.min(next[key], at)
            }
        });

        return next
    }

    /**
     * @summary Reconcile the schedule against a Fleet start-gate observation: while booting,
     * expedite `roster` so the gate clears within one pass; once the gate leaves `booting`,
     * expedite every read so boot-window timeouts and partial feeds recover on the next pass
     * (including under push-live safety-sweep widening). Steady non-booting admissions return
     * `dueAt` unchanged.
     * @param {Object<String, Number>} dueAt The current schedule.
     * @param {Object} options
     * @param {Object|null} [options.previous=null] Prior `fleetStartGate` (`{state, reason}` or null).
     * @param {Object|null} [options.current=null] Admitted `fleetStartGate` (`{state, reason}` or null).
     * @param {Number} options.at Observation instant (epoch ms).
     * @returns {Object<String, Number>}
     */
    static reconcileStartGate(dueAt, {previous = null, current = null, at}) {
        if (current?.state === 'booting') {
            return LivenessCadence.expedite(dueAt, 'roster', at)
        }

        if (previous?.state === 'booting') {
            return LivenessCadence.expediteAll(dueAt, at)
        }

        return dueAt
    }

    /**
     * @summary Set one read's next due time to `at`, earlier or later than it was: a read whose answer
     * names its own expiry comes due at that expiry, not on its interval.
     * @param {Object<String, Number>} dueAt The current schedule.
     * @param {String} key A read key, as in {@link #READS}.
     * @param {Number} at Epoch ms.
     * @returns {Object<String, Number>} The next schedule.
     */
    static reschedule(dueAt, key, at) {
        return {...dueAt, [key]: at}
    }

    /**
     * @summary Returns the cockpit read keys invalidated by a canonical `fleet-topic` push frame.
     * @param {String} topic
     * @returns {Readonly<String[]>}
     */
    static readsForTopic(topic) {
        return LivenessCadence.PUSH_TOPIC_READS[topic] ?? []
    }

    /**
     * @summary Re-targets an active schedule when push liveness transitions: disconnecting clamps
     * widened safety-sweep due times back within standard polling intervals immediately; connecting
     * widens future non-due reads out to the safety-sweep cadence without deferring already-due reads.
     * @param {Object<String, Number>} dueAt
     * @param {Object} options
     * @param {Object<String, Number>} options.intervals Target per-read intervals.
     * @param {Number} options.now Epoch ms.
     * @param {Boolean} [options.widen=false] `true` on push connect, `false` on push disconnect.
     * @returns {Object<String, Number>}
     */
    static retargetSchedule(dueAt, {intervals, now, widen = false}) {
        const next = {...dueAt};

        Object.keys(LivenessCadence.READS).forEach(key => {
            const
                current  = next[key],
                interval = intervals[key];

            if (!Number.isFinite(current) || !Number.isFinite(interval)) return;

            const target = now + interval;

            next[key] = widen
                ? (current > now ? Math.max(current, target) : current)
                : Math.min(current, target)
        });

        return next
    }

    /**
     * @summary The intervals for one pass. While the Fleet's start gate is booting, the roster comes due
     * on every pass, so the gate's line clears and Start opens within one pass of the Fleet finishing.
     * While the push event stream is live, only reads backed by a production-emitted topic
     * ({@link #PUSH_INVALIDATED_READS}) widen to {@link #PUSH_LIVE_SWEEP_MS} as a reconciliation safety
     * sweep; pull-only reads (`tasks`, `goldenPath`) keep their configured polling intervals, and
     * disconnecting restores `intervals` automatically for every read.
     * @param {Object<String, Number>} intervals Per-read intervals, keyed like {@link #READS}.
     * @param {Object} options
     * @param {Number} options.pass The cadence owner's pass interval (ms).
     * @param {Boolean} [options.pushLive=false] Whether the push event stream is live.
     * @param {Object|null} options.startGate The last admitted roster's `{state, reason}`, or null.
     * @returns {Object<String, Number>}
     */
    static intervalsFor(intervals, {pass, pushLive = false, startGate}) {
        const booting = startGate?.state === 'booting';

        if (!pushLive && !booting) {
            return intervals
        }

        const base = pushLive
            ? Object.fromEntries(Object.keys(LivenessCadence.READS).map(key => [
                key,
                LivenessCadence.PUSH_INVALIDATED_READS.has(key)
                    ? Math.max(Number.isFinite(intervals[key]) ? intervals[key] : 0, LivenessCadence.PUSH_LIVE_SWEEP_MS)
                    : intervals[key]
            ]))
            : intervals;

        return booting ? {...base, roster: Math.min(Number.isFinite(intervals.roster) ? intervals.roster : pass, pass)} : base
    }
}

export default Neo.setupClass(LivenessCadence);
