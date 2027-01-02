import BrainHealthRead             from '../../../util/BrainHealthRead.mjs';
import DeploymentStateRead         from '../../../util/DeploymentStateRead.mjs';
import FleetAdmission              from '../../../util/FleetAdmission.mjs';
import FleetLifecycleIntentAdapter from '../../../util/FleetLifecycleIntentAdapter.mjs';
import LivenessCadence             from '../../../util/LivenessCadence.mjs';
import LivenessFeedRead            from '../../../util/LivenessFeedRead.mjs';
import PlaneAdmission              from '../../../util/PlaneAdmission.mjs';
import PlaneCredentialCheck        from '../../../util/PlaneCredentialCheck.mjs';
import RosterRow                   from '../../../util/RosterRow.mjs';
import ViewerWakeController        from './ViewerWakeController.mjs';

/**
 * @summary The cockpit's liveness layer — the fenced wire reads that make `live` mean live, and
 * everything derived from them: the roster/activity/Brain-health loads with their loss edges
 * (delegated to {@link AgentOS.util.LivenessFeedRead}, {@link AgentOS.util.BrainHealthRead}, and
 * {@link AgentOS.util.DeploymentStateRead}), the cadence owner, and host-scoped listener binding.
 * Viewer-wake custody belongs to the inherited ViewerWakeController layer; host connection,
 * one-click reconnect and roster-derived reading-surface option builders live on
 * {@link AgentOS.view.fleet.cockpit.ReadingSurfacesController}. The intent layer
 * ({@link AgentOS.view.fleet.cockpit.Controller}) extends it; splitting the read layer from the
 * command layer keeps each below the app-file bound with one honest seam.
 *
 * Every read follows one discipline: fence bump FIRST (absence is newer knowledge — an older
 * in-flight read must not outlive it), verb-presence check, typed unavailable fallback (never a
 * fabricated success), and only the newest generation writes. All shared render truths land on
 * {@link AgentOS.view.fleet.cockpit.StateProvider}; the banner and telltale derive themselves.
 *
 * @class AgentOS.view.fleet.cockpit.LivenessController
 * @extends AgentOS.view.fleet.cockpit.ViewerWakeController
 */
class LivenessController extends ViewerWakeController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.cockpit.LivenessController'
         * @protected
         */
        className: 'AgentOS.view.fleet.cockpit.LivenessController'
    }

    /**
     * Monotonic read-fence for pending permission count projection across roster cards.
     * @member {Number} pendingPermissionsGeneration=0
     * @protected
     */
    pendingPermissionsGeneration = 0
    /**
     * The reader's clock (epoch ms) at the last roster admission — the observation instant of every
     * detail pane that reads the roster row (the repository pane today).
     * @member {Number|null} rosterObservedAt=null
     * @protected
     */
    rosterObservedAt = null
    /**
     * Monotonic read-fence for the Brain-health pulls — only the newest generation may write.
     * @member {Number} brainHealthReadGeneration=0
     * @protected
     */
    brainHealthReadGeneration = 0
    /**
     * Unsettled Brain-health reads on the wire, released on the read's OWN settle.
     * @member {Number} brainHealthReadInFlight=0
     * @protected
     */
    brainHealthReadInFlight = 0
    /**
     * Monotonic read-fence for the deployment-state pulls — the System view's plane picture.
     * @member {Number} deploymentStateReadGeneration=0
     * @protected
     */
    deploymentStateReadGeneration = 0
    /**
     * Unsettled deployment-state reads on the wire, released on the read's OWN settle.
     * @member {Number} deploymentStateReadInFlight=0
     * @protected
     */
    deploymentStateReadInFlight = 0
    /**
     * Read-fence for the ROSTER surface — see the class summary's one discipline.
     * @member {Number} gridReadGeneration=0
     * @protected
     */
    gridReadGeneration = 0
    /**
     * Count of UNDERLYING roster reads still unresolved on the wire — the accumulation bound.
     * Counts the WIRE, not the wrapper: {@link #boundedRead} settles its own race on timeout, so
     * releasing there would bound nothing while the underlying read keeps hanging.
     * @member {Number} gridReadInFlight=0
     * @protected
     */
    gridReadInFlight = 0
    /**
     * The plane-credential check's state: its open episode, its latest question to the shell and when it
     * asked. Its shape is {@link AgentOS.util.PlaneCredentialCheck}'s; `null` until it first asks.
     * @member {Object|null} planeCheck=null
     * @protected
     */
    planeCheck = null
    /**
     * The shared outage readers' profile. An unnamed shell binds to null on first read.
     * @member {String|null|undefined} planeReadProfileId
     * @protected
     */
    planeReadProfileId
    /**
     * The last mapped LIVE roster rows — the vessel-return reconcile source.
     * @member {Object[]|null} lastLiveRows=null
     * @protected
     */
    lastLiveRows = null
    /**
     * Re-entrancy latch, held by {@link #reconcileRoster}: the store fires `load` for the reconcile's
     * own adds and removals, and {@link #onRosterStoreLoad} would answer each with another reconcile
     * of the same snapshot — unlatched, that recursion is a real stack overflow (~524 frames on a
     * 5k-row snapshot).
     * @member {Boolean} reconcilingRoster=false
     * @protected
     */
    reconcilingRoster = false
    /**
     * The Application host currently carrying {@link #onLivenessVisibility}, detached before rebinding
     * onto a reloaded page's app.
     * @member {Neo.controller.Application|null} livenessApp=null
     * @protected
     */
    livenessApp = null
    /**
     * Whether the cockpit's window is hidden: a hidden cockpit issues no liveness read.
     * @member {Boolean} livenessHidden=false
     * @protected
     */
    livenessHidden = false
    /**
     * The provider-owned roster Store currently carrying {@link #onRosterStoreLoad} and
     * {@link #onDetailRecordChange}, detached before rebinding onto a reloaded page's store.
     * @member {Neo.data.Store|null} rosterStore=null
     * @protected
     */
    rosterStore = null
    /**
     * When each liveness read comes due (epoch ms per read) — {@link AgentOS.util.LivenessCadence}.
     * @member {Object|null} livenessSchedule=null
     * @protected
     */
    livenessSchedule = null
    /**
     * The liveness re-poll interval id; `null` = not started.
     * @member {Number|null} livenessTimerId=null
     * @protected
     */
    livenessTimerId = null
    /**
     * Counts liveness starts. A callback attached by an earlier start (the custody heal's) checks
     * it before acting, so a stop/restart before the heal settles cannot deliver twice.
     * @member {Number} livenessGeneration=0
     * @protected
     */
    livenessGeneration = 0
    /**
     * Whether any populated LIVE roster snapshot has been admitted — flips empty snapshots to
     * their ordinary authoritative meaning (a real fleet may genuinely drain).
     * @member {Boolean} rosterWired=false
     * @protected
     */
    rosterWired = false
    /**
     * The profile whose roster answer the store holds — {@link AgentOS.util.TargetBinding}.
     * @member {String|null} rosterProfileId=null
     * @protected
     */
    rosterProfileId = null
    /**
     * The Fleet's start gate from the last admitted roster: `{state, reason}` while it refuses every Start, else null.
     * @member {Object|null} fleetStartGate=null
     * @protected
     */
    fleetStartGate = null
    /**
     * Read-fence for the ACTIVITY surface.
     * @member {Number} streamReadGeneration=0
     * @protected
     */
    streamReadGeneration = 0
    /**
     * @member {Number} streamReadInFlight=0
     * @protected
     */
    streamReadInFlight = 0
    /**
     * Whether the activity feed accepted a complete or partial answer. The first admitted page
     * replaces whatever the store holds; later pages merge.
     * @member {Boolean} activityWired=false
     * @protected
     */
    activityWired = false
    /**
     * The profile whose activity answer the store holds — {@link AgentOS.util.TargetBinding}.
     * @member {String|null} activityProfileId=null
     * @protected
     */
    activityProfileId = null
    /**
     * @summary Re-poll the roster once a lifecycle intent settled in a way the roster can read
     * ({@link AgentOS.util.FleetLifecycleIntentAdapter.rosterMayRead}): a runtime change, or a
     * refusal whose recorded cause the card then words. Never on a timeout, whose outcome is unknown.
     * @param {Promise<Boolean>} settled
     * @param {Function} [isCurrent] Recheck the operation's target after waiting.
     * @returns {Promise<*>}
     * @protected
     */
    async refreshRosterOnSettle(settled, isCurrent=() => true) {
        if (await settled && !this.isDestroyed && isCurrent()) {
            return this.loadRoster()
        }
    }

    /**
     * @summary Bind a lifecycle round-trip to its roster record and profile. A UI timeout returns
     * promptly; its later answer still reconciles and re-polls while that same attempt is current.
     * @param {Object} intent The card or batch lifecycle intent.
     * @param {Object} record Its provider-owned roster record.
     * @returns {Promise<Object>} Adapter result; a timeout's settlement includes the late re-poll.
     */
    async requestFleetLifecycle(intent, record) {
        const
            me        = this,
            bridge    = me.bridge,
            profileId = me.bridgeProfileId,
            store     = me.resolveFleetRosterStore(),
            agentId   = record.agentId,
            isCurrent = () => !me.isDestroyed && me.bridgeProfileId === profileId &&
                (!store || (me.resolveFleetRosterStore() === store &&
                    (store.get(agentId) ?? store.allItems?.get(agentId)) === record)),
            result      = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent(intent, record, {bridge, isCurrent});

        if (result.settlement) {
            result.settlement = result.settlement.then(async answer => {
                await me.refreshRosterOnSettle(Promise.resolve(FleetLifecycleIntentAdapter.rosterMayRead(answer)), answer.isCurrent);
                return answer
            }).catch(error => {
                console.error('FleetCockpit: late lifecycle reconciliation failed', FleetLifecycleIntentAdapter.sanitizeControlReason(error?.message));
                return {ok: false, status: 'rejected', isCurrent: () => false}
            })
        }

        return result
    }

    /**
     * @summary The provider-owned roster store — the WRITE authority (a torn/absent grid never
     * stops live ingest). Bare mounts degrade silently to `null`.
     * @returns {Neo.data.Store|null}
     */
    resolveFleetRosterStore() {
        return this.resolveProviderStore('fleetRoster')
    }

    /**
     * @summary The provider-owned activity store, same silent optional-store tolerance.
     * @returns {Neo.data.Store|null}
     */
    resolveFleetActivityEventsStore() {
        return this.resolveProviderStore('fleetActivityEvents')
    }

    /**
     * @summary Bind the activity stream to the live feed via {@link AgentOS.util.LivenessFeedRead#loadActivity}.
     * @returns {Promise<void>}
     * @protected
     */
    loadActivity() {
        return LivenessFeedRead.loadActivity(this)
    }

    /**
     * @summary Bind the fleet roster to the running fleet via {@link AgentOS.util.LivenessFeedRead#loadRoster}.
     * @returns {Promise<void>}
     * @protected
     */
    loadRoster() {
        return LivenessFeedRead.loadRoster(this)
    }

    /**
     * @summary Wake one fresh roster read on a late valid initial shell answer via {@link AgentOS.util.LivenessFeedRead#recoverInitialRoster}.
     * @param {Promise} read      The original wire read owning its in-flight slot until settlement.
     * @param {Object}  authority Captured bridge, read generation, expected lifetime, and profile.
     * @returns {void}
     * @protected
     */
    recoverInitialRoster(read, {bridge, generation, livenessGeneration, profileId}={}) {
        LivenessFeedRead.recoverInitialRoster(this, {bridge, generation, livenessGeneration, profileId, read})
    }

    /**
     * @summary Admits an ANSWERED activity feed — the one path a wired answer and a test's landing
     * share; the rule lives in `AgentOS.util.FleetAdmission` (this file holds its size bar).
     * {@link #loadActivity} calls it after its generation fence; the tests' landing calls it directly.
     * @param {Object} answer `{events, counts, profileId, partial, reason}`
     * @protected
     */
    admitActivity(answer) {
        FleetAdmission.admitActivity(this, answer)
    }

    /**
     * @summary Admits an ANSWERED roster over record-shaped rows — the one path a wired answer and a
     * test's landing share; the rule lives in `AgentOS.util.FleetAdmission` (this file holds its size
     * bar). {@link #loadRoster} calls it after its generation fence and validation; the tests' landing
     * calls it directly.
     * @param {Object} answer `{rows, capabilities, harnessGenerations, operatorPresence, profileId, startGate}`
     * @protected
     */
    admitRoster(answer) {
        FleetAdmission.admitRoster(this, answer);
        PlaneCredentialCheck.observe(this, answer.capabilities);
        this.onRosterSettled();
        void this.syncPendingPermissions()
    }

    /**
     * @summary Projects live open permission request counts from `bridge.listPermissionRequests({})`
     * onto `stores.fleetRoster` records so cards display the clickable Asking indicator.
     * @returns {Promise<void>}
     * @protected
     */
    async syncPendingPermissions() {
        let me     = this,
            bridge = me.bridge,
            store  = me.resolveFleetRosterStore();

        if (!store || typeof bridge?.listPermissionRequests !== 'function') return;

        let all = store.allItems?.items ?? store.items ?? [];

        if (!all.some(rec => rec.harnessType === 'acp')) return;

        let gen = ++me.pendingPermissionsGeneration;

        try {
            let reply = await bridge.listPermissionRequests({});

            if (gen !== me.pendingPermissionsGeneration || me.isDestroyed || reply?.ok === false) return;

            let counts = new Map();

            for (const req of Array.isArray(reply?.requests) ? reply.requests : []) {
                if (typeof req?.seatId === 'string' && req.seatId) {
                    counts.set(req.seatId, (counts.get(req.seatId) ?? 0) + 1)
                }
            }

            let current = store.allItems?.items ?? store.items ?? [];

            for (const rec of current) {
                let next = counts.get(rec.agentId) ?? 0;

                if (next > 0 || (Number.isInteger(rec.pendingPermissionCount) && rec.pendingPermissionCount !== next)) {
                    rec.set({pendingPermissionCount: next})
                }
            }
        } catch {/* opportunistic permission badge refresh */}
    }

    /**
     * @summary The roster settled: called once per admitted roster, after its records landed. The
     * batch layer reads the fleet button's plan here (`FleetBatchController`); this layer adds nothing.
     * @protected
     */
    onRosterSettled() {}

    /**
     * @summary The roster was retired for another target: the bridge in hand belongs to a profile
     * other than the rows the store held, and the store emptied. The batch layer drops an armed stop
     * here; this layer adds nothing.
     * @protected
     */
    onRosterRetired() {}

    /**
     * @summary The Brain-health read owner's pull — the daemon surface on the liveness cadence.
     * The seam lives in `AgentOS.util.BrainHealthRead` (this file holds its size bar); this method
     * is the cadence's, the reconnect's and the fixtures' handle.
     * @returns {Promise<void>}
     * @protected
     */
    loadBrainHealth() {
        return BrainHealthRead.load(this)
    }

    /**
     * @summary Apply one Brain-health wire answer — the banner pipeline's and the fixtures' handle;
     * the rule lives in `AgentOS.util.BrainHealthRead`.
     * @param {Object|null} response The lifecycle owner's `{state, cause, transport?}` payload.
     * @protected
     */
    applyBrainHealth(response) {
        BrainHealthRead.apply(this, response)
    }

    /**
     * @summary The deployment-state read owner's pull — the System view's plane picture on the
     * liveness cadence. The seam itself lives in `AgentOS.util.DeploymentStateRead` (this file
     * holds its size bar); this method is the cadence's, the reconnect's and the fixtures' handle.
     * @returns {Promise<void>}
     * @protected
     */
    loadDeploymentState() {
        return DeploymentStateRead.load(this)
    }

    /**
     * @summary Advance one wired surface to its degraded truth via {@link AgentOS.util.LivenessFeedRead#degradeWiredSurface}.
     * @param {String}                  surface         Surface key (`'grid'` or `'stream'`).
     * @param {*}                       error           The untrusted transport failure.
     * @param {Neo.component.Base|null} [consumer=null] The held child whose badge mirrors the state.
     * @returns {void}
     * @protected
     */
    degradeWiredSurface(surface, error, consumer=null) {
        LivenessFeedRead.degradeWiredSurface(this, {consumer, error, surface})
    }

    /**
     * @summary Retain a finite producer classification and safe reason via {@link AgentOS.util.LivenessFeedRead#connectionObservation}.
     * @param {*} error The bridge failure or locally produced read-bound error.
     * @returns {{reason: String|null, state: String|null}} Typed connection observation.
     * @protected
     */
    connectionObservation(error) {
        return LivenessFeedRead.connectionObservation(this, error)
    }

    /**
     * @summary Publish one read owner's observation with its state via {@link AgentOS.util.LivenessFeedRead#publishConnection}.
     * @param {String}  surface                 The owner key (e.g. `'grid'`, `'stream'`, `'system'`).
     * @param {Object}  [options={}]            Publication options.
     * @param {Object}  [options.data={}]       Additional validated state from this read owner.
     * @param {*}       [options.error=null]    Terminal failure, or `null` to clear the observation.
     * @param {Boolean} [options.pending=false] True while the admitted read is still in flight.
     * @returns {void}
     * @protected
     */
    publishConnection(surface, {pending=false, error=null, data={}}={}) {
        LivenessFeedRead.publishConnection(this, {data, error, pending, surface})
    }

    /**
     * @summary Redact and bound an untrusted transport failure via {@link AgentOS.util.LivenessFeedRead#toSafeDegradedReason}.
     * @param {*} error An Error, a string reason, or any other thrown value.
     * @returns {String|null} Sanitized reason string, or `null` when unknowable.
     * @protected
     */
    toSafeDegradedReason(error) {
        return LivenessFeedRead.toSafeDegradedReason(error)
    }

    /**
     * @summary Bound one liveness read via {@link AgentOS.util.LivenessFeedRead#boundedRead}.
     * @param {Promise}  read          The underlying wire read promise.
     * @param {Function} onWireSettled Releases the surface's in-flight slot.
     * @returns {Promise} Settles with the read, or rejects with a timeout error.
     * @protected
     */
    boundedRead(read, onWireSettled) {
        return LivenessFeedRead.boundedRead(this, {onWireSettled, read})
    }

    /**
     * @summary Map one assembler DTO row onto the FleetAgent record contract — the mapping lives in
     * {@link AgentOS.util.RosterRow}; this seam stays for the reconcile path and its witnesses.
     * @param {Object}      row            One cockpit DTO row.
     * @param {Object|null} [asleepMap=null] Optional map of sleeping seat metadata.
     * @returns {Object} FleetAgent record field values.
     */
    mapRosterRow(row, asleepMap = null) {
        return RosterRow.mapRosterRow(row, asleepMap)
    }

    /**
     * @summary Reconcile an authoritative roster snapshot onto the store via {@link AgentOS.util.LivenessFeedRead#reconcileRoster}.
     * @param {Neo.data.Store} store Provider-owned roster store.
     * @param {Object[]}       rows  Mapped snapshot rows keyed by `agentId`.
     * @returns {void}
     * @protected
     */
    reconcileRoster(store, rows) {
        LivenessFeedRead.reconcileRoster(this, {rows, store})
    }

    /**
     * @summary Source-precedence guard: once the bridge has answered, a later store `load` from any
     * other writer would silently replace live rows (the grid still claiming `live`). Any store
     * load landing AFTER live truth re-applies the last authoritative snapshot — idempotent,
     * fail-closed toward live. A load before live truth passes through: nothing is seeded, so the
     * store holds only what a landing put there. Latched via {@link #reconcilingRoster}: the
     * reconciliation's own mutations fire `load` back into this listener.
     * @protected
     */
    onRosterStoreLoad() {
        const me = this;

        if (!me.reconcilingRoster && me.rosterWired && me.lastLiveRows) {
            me.reconcileRoster(me.resolveFleetRosterStore(), me.lastLiveRows)
        }
    }

    /**
     * @summary Keep the open detail inspector truthful over time — route the roster store's
     * `recordChange` to the live {@link AgentOS.view.fleet.detail.Container} when the changed
     * record is the one being inspected (mirrors how the grid routes `recordChange` to its
     * cards). A roster re-poll mutating the selected resident (state, lane, sources) thus
     * re-renders the detail in place — reactive to record MUTATION, not only to a re-seat.
     * Routed through the view's phase-blind accessor so a popped-out inspector updates exactly
     * like a docked one.
     * @param {Object} data The store `recordChange` event `{record, ...}`.
     * @protected
     */
    onDetailRecordChange({record}) {
        const cockpit = this.component;

        if (record === cockpit.detailRecord) {
            cockpit.getAgentDetailPane()?.applyRecord();
            cockpit.getConversationPane?.()?.onSelectedRecordUpdate()
        }
    }

    /**
     * @summary Re-seat (or clear) the owner-held selection after a membership change — the
     * removal fires no recordChange, so the selection must reconcile explicitly.
     * @protected
     */
    reconcileSelection() {
        const cockpit = this.component;

        if (!cockpit.detailRecord) {
            return
        }

        const current = this.resolveFleetRosterStore()?.get(cockpit.detailRecord.agentId) ?? null;

        if (current !== cockpit.detailRecord) {
            this.applySelection(current)
        }
    }

    /**
     * @summary Binds roster reconciliation and detail-mutation listeners to the current provider's
     * `fleetRoster` store, detaching any prior store first and reconciling held live rows onto a new
     * page's empty store immediately.
     * @protected
     */
    bindRosterStore() {
        let me    = this,
            store = me.resolveFleetRosterStore();

        if ((me.rosterStore ?? null) !== store) {
            me.unbindRosterStore();

            if (store) {
                me.rosterStore = store;
                store.on({load: me.onRosterStoreLoad, recordChange: me.onDetailRecordChange, scope: me});

                if (me.rosterWired && me.lastLiveRows) {
                    me.reconcileRoster(store, me.lastLiveRows)
                }
            }
        }
    }

    /**
     * @summary Detaches roster listeners from the last bound roster store.
     * @protected
     */
    unbindRosterStore() {
        let me = this;

        me.rosterStore?.un({load: me.onRosterStoreLoad, recordChange: me.onDetailRecordChange, scope: me});
        me.rosterStore = null
    }

    /**
     * @summary Binds {@link #onLivenessVisibility} to the cockpit's current Application host,
     * detaching any departed host first and syncing `livenessHidden` to the new window's state.
     * @protected
     */
    bindLivenessVisibility() {
        let me  = this,
            app = me.component?.app ?? null;

        if ((me.livenessApp ?? null) !== app) {
            me.livenessApp?.un('visibilitychange', me.onLivenessVisibility, me);
            me.livenessApp = app;
            app?.on('visibilitychange', me.onLivenessVisibility, me);

            let hidden = Boolean(Neo.currentWorker?.hiddenTick?.isHidden?.(me.component?.windowId));

            if (me.livenessHidden !== undefined && hidden !== me.livenessHidden) {
                me.livenessHidden = hidden;
                me.onPushVisibilityChange(hidden)
            }
        }
    }

    /**
     * @summary Detaches {@link #onLivenessVisibility} from the last bound Application host.
     * @protected
     */
    unbindLivenessVisibility() {
        let me = this;

        (me.livenessApp ?? me.component?.app)?.un('visibilitychange', me.onLivenessVisibility, me);
        me.livenessApp = null
    }

    /**
     * @summary Start the ongoing liveness owner — the mechanism that makes `live` mean live: an
     * interval re-drive of the EXISTING read verbs (never a separate ping — a second writer could
     * disagree with the first), each on its own cadence ({@link AgentOS.util.LivenessCadence}) and
     * capped per surface: the fence makes a late read harmless, not absent, and a transport slower
     * than the cadence must not pile unbounded reads onto a bridge already failing to answer.
     * Idempotent: re-calling while running refreshes the visibility listener without stacking timers.
     * @protected
     */
    startLiveness() {
        let me      = this,
            cockpit = me.component;

        if (me.livenessTimerId !== null) {
            me.bindLivenessVisibility();
            return
        }

        // every start is a new generation: a callback attached by an earlier start — the custody
        // heal's, pending across a stop/restart — must not act on behalf of this one
        me.livenessGeneration++;
        me.livenessSchedule = LivenessCadence.create(Date.now(), cockpit.livenessCadence);
        me.livenessTimerId  = setInterval(() => me.onLivenessTick(), cockpit.livenessPollInterval);

        me.bindLivenessVisibility();

        // the daemon surface has no other first read; waiting a full cadence would leave a
        // boot-time fault invisible — the plane picture has no other first read either
        me.loadBrainHealth();
        me.loadDeploymentState();
        me.loadPlaneAdmission();

        me.followCustodyHeal()
    }

    /**
     * @summary Pull the plane's owner-principal admission from `/fleet/probe`.
     * @returns {Promise<void>}
     */
    loadPlaneAdmission() {
        return PlaneAdmission.load(this)
    }

    /**
     * @summary Apply a plane-admission snapshot to the cockpit state provider.
     * @param {Object|null} snapshot
     */
    applyPlaneAdmission(snapshot) {
        PlaneAdmission.apply(this, snapshot)
    }

    /**
     * @summary One pass of the liveness owner: launch the reads that are due, none while hidden.
     * @param {Number} [now=Date.now()]
     * @protected
     */
    onLivenessTick(now = Date.now()) {
        const
            me      = this,
            cockpit = me.component;

        if (me.livenessHidden || me.isDestroyed) return;

        [cockpit.getOperatorMailboxPane(), cockpit.getGoldenPathPane()].forEach(pane => pane?.set({now}));

        const {launch, dueAt} = LivenessCadence.plan(me.livenessSchedule, {
            cap      : cockpit.maxReadsInFlight,
            inFlight : key => me[LivenessCadence.READS[key].inFlight],
            intervals: LivenessCadence.intervalsFor(cockpit.livenessCadence, {pass: cockpit.livenessPollInterval, pushLive: me.pushStreamLive, startGate: me.fleetStartGate}),
            now
        });

        me.livenessSchedule = dueAt;
        launch.forEach(key => me[LivenessCadence.READS[key].load]());
        launch.includes('roster') && me.loadPlaneAdmission();
        PlaneCredentialCheck.recheck(me, now);

        // the system lane's cadence is also the System view's only clock: a pass that launches no
        // deployment read still publishes its instant, so a retained picture's age keeps moving
        launch.includes('deploymentState') || me.tickSystemLane();

        // no in-flight cap: this launches no wire read — it compares bridge identity (the
        // custody-heal rebuild trigger) and copies the consumer's local observations
        me.ensureViewerWakeStream()
    }

    /**
     * @summary Pause the liveness reads while the cockpit's window is hidden; visibility returning
     * launches what fell due meanwhile, once.
     * @param {Object} data The app's `visibilitychange` payload: `{hidden, windowId}`.
     * @protected
     */
    onLivenessVisibility({hidden, windowId}) {
        const me = this;

        if (windowId !== me.component.windowId) return;

        me.livenessHidden = hidden;
        me.onPushVisibilityChange(hidden);
        hidden || me.livenessTimerId === null || me.onLivenessTick()
    }

    /**
     * @summary Publish the system lane's cadence tick when its reads hang at the cap: the slots
     * stay held (the wire's own settle frees them — the accumulation bound), no read launches and
     * no observation changes, but the retained picture's age must keep moving from the reader's
     * anchor. The tick instant is the only fact written.
     * @protected
     */
    tickSystemLane() {
        this.component.getStateProvider()?.setData({systemTickAt: Date.now()})
    }

    /**
     * @summary A boot-time custody heal promotes AFTER the construct-time reads answered on the
     * fail-closed bridge — measured on a fresh boot against an armed server: promotion at 0.3s,
     * the first wire read at the 15s cadence tick. The boot module publishes the in-flight heal as
     * `AgentOS.fleet.custodyHeal`; its `true` resolution re-drives every seam now, the way the
     * Reconnect click does. No slot, a heal that ends without promotion, or liveness stopped in
     * the meantime: nothing happens. A promise callback cannot be detached, so the re-drive is
     * fenced to the liveness generation that attached it: a stop/restart before the heal settles
     * leaves the earlier callback inert, and the heal re-drives exactly once.
     * @protected
     */
    followCustodyHeal() {
        const
            me         = this,
            generation = me.livenessGeneration;

        globalThis.AgentOS?.fleet?.custodyHeal?.then(promoted => {
            promoted && !me.isDestroyed && me.livenessTimerId !== null && me.livenessGeneration === generation && me.reconnectFleet()
        })
    }

    /**
     * @summary Stop the liveness owner — exact-once, safe on a never-started cockpit. A timer
     * outliving its owner would keep re-polling on behalf of a destroyed surface.
     * @protected
     */
    stopLiveness() {
        let me = this;

        BrainHealthRead.stop(me);

        if (me.livenessTimerId !== null) {
            clearInterval(me.livenessTimerId);
            me.livenessTimerId = null;
            me.unbindLivenessVisibility()
        }
    }

    /**
     * @summary Release roster listeners and stop liveness before the inherited wake owner retires.
     * @param {...*} args
     */
    destroy(...args) {
        let me = this;

        me.unbindRosterStore();
        me.stopLiveness();

        super.destroy(...args)
    }
}

export default Neo.setupClass(LivenessController);
