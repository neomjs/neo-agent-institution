import ActivityObserver        from '../../../util/ActivityObserver.mjs';
import ExternalPeerRead        from '../../../util/ExternalPeerRead.mjs';
import FleetAdmission          from '../../../util/FleetAdmission.mjs';
import GoldenPathEnvelope      from '../../../util/GoldenPathEnvelope.mjs';
import GraphSceneEnvelope      from '../../../util/GraphSceneEnvelope.mjs';
import LivenessCadence         from '../../../util/LivenessCadence.mjs';
import PlaneCredentialCheck    from '../../../util/PlaneCredentialCheck.mjs';
import TargetBinding           from '../../../util/TargetBinding.mjs';
import LivenessController      from './LivenessController.mjs';
import {FLEET_COCKPIT_SOURCES} from '../../../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';

/**
 * @summary The owner of the cockpit's resident south reading surfaces, host connection, and
 * full-cockpit reconnect: the catch-up history (its read, the explicit mark and the live-activity
 * adjacency), the computed Golden Path, external-peer exchange reads, and the roster-derived
 * option builders for those panes.
 *
 * The catch-up snapshot is read by its one pane, so it stays owner-held and is written to that pane
 * at write time, through the view's phase-blind accessors. So a pane torn into a vessel still
 * receives the truth, and a rematerialized pane starts from it. The Golden Path is read by more than
 * one pane, so it lands in the provider's `goldenPathEnvelope` leaf, which those panes bind. Every read
 * follows the inherited discipline: bump the fence first, check the verb is present, fall back to a
 * typed unavailable envelope (never a fabricated success), and let only the newest generation write.
 *
 * Sits between the wire-liveness layer ({@link AgentOS.view.fleet.cockpit.LivenessController}) and
 * the intent layer ({@link AgentOS.view.fleet.cockpit.Controller}).
 *
 * @class AgentOS.view.fleet.cockpit.ReadingSurfacesController
 * @extends AgentOS.view.fleet.cockpit.LivenessController
 */
class ReadingSurfacesController extends LivenessController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.cockpit.ReadingSurfacesController'
         * @protected
         */
        className: 'AgentOS.view.fleet.cockpit.ReadingSurfacesController'
    }

    /**
     * The observer admission the activity rows belong to ({@link AgentOS.util.ActivityObserver}), `null` in the
     * mailbox mode and before an observer answer.
     * @member {String|null} activityAdmissionKey=null
     * @protected
     */
    activityAdmissionKey = null
    /**
     * The observer population's next older page, `{slots, offset}` as the Brain issued it, or `null` once it ended.
     * @member {Object|null} activityContinuation=null
     * @protected
     */
    activityContinuation = null
    /**
     * Read-fence for the activity feed's older pages.
     * @member {Number} activityHistoryGeneration=0
     * @protected
     */
    activityHistoryGeneration = 0
    /**
     * The generation of the older-page read in flight, or `null`. A read from before the feed's authority
     * changed stops counting ({@link AgentOS.util.TargetBinding#clearActivity}), so it can neither block nor
     * release the new authority's reads.
     * @member {Number|null} activityHistoryFlight=null
     * @protected
     */
    activityHistoryFlight = null
    /**
     * The store's count when an older mailbox page added no row; no page is asked again until it moves.
     * @member {Number|null} activityHistoryStalledAt=null
     * @protected
     */
    activityHistoryStalledAt = null
    /**
     * Read-fence for the message the Activity detail opened.
     * @member {Number} activityMessageReadGeneration=0
     * @protected
     */
    activityMessageReadGeneration = 0
    /**
     * Read-fence + owner-held snapshot for the catch-up history surface.
     * @member {Number} catchUpReadGeneration=0
     * @protected
     */
    catchUpReadGeneration = 0
    /**
     * @member {Object|null} catchUpSnapshot=null
     * @protected
     */
    catchUpSnapshot = null
    /**
     * The last explicit mark-caught-up outcome, owner-held for pane rematerialization.
     * @member {Object|null} catchUpMarkOutcome=null
     * @protected
     */
    catchUpMarkOutcome = null
    /**
     * The roster cards' rotation read ({@link AgentOS.util.SessionRotation#readOf}): its fence, the profile
     * it belongs to and the last readable answer. A profile switch retires it ({@link AgentOS.util.TargetBinding#retireRoster}).
     * @member {Object|null} rotationRead=null
     * @protected
     */
    rotationRead = null
    /**
     * Read-fence for the Golden Path surface.
     * @member {Number} goldenPathReadGeneration=0
     * @protected
     */
    goldenPathReadGeneration = 0
    /**
     * The Golden Path read on the wire, `{generation, landing, profileId, settled}`, shared by every request
     * ({@link #loadGoldenPath}); `settled` resolves when the wire itself settles.
     * @member {Object|null} goldenPathFlight=null
     * @protected
     */
    goldenPathFlight = null
    /**
     * Whether the Golden Path leaf holds a landed read, whose profile `goldenPathProfileId` names.
     * @member {Boolean} goldenPathHeld=false
     * @protected
     */
    goldenPathHeld = false
    /**
     * The profile whose bridge answered the read the Golden Path leaf holds ({@link AgentOS.util.TargetBinding}).
     * @member {String|null} goldenPathProfileId=null
     * @protected
     */
    goldenPathProfileId = null
    /**
     * Read-fence for the graph scene surface.
     * @member {Number} graphSceneReadGeneration=0
     * @protected
     */
    graphSceneReadGeneration = 0
    /**
     * Whether the graph leaf holds a landed read, whose profile `graphSceneProfileId` names.
     * @member {Boolean} graphSceneHeld=false
     * @protected
     */
    graphSceneHeld = false
    /**
     * The profile whose bridge answered the read the graph leaf holds ({@link AgentOS.util.TargetBinding}).
     * @member {String|null} graphSceneProfileId=null
     * @protected
     */
    graphSceneProfileId = null
    /**
     * Read-fence for the external-peer section ({@link AgentOS.util.ExternalPeerRead}).
     * @member {Number} externalPeersReadGeneration=0
     * @protected
     */
    externalPeersReadGeneration = 0
    /**
     * The external-peer read's unsettled wire reads, which the liveness cadence caps.
     * @member {Number} externalPeersReadInFlight=0
     * @protected
     */
    externalPeersReadInFlight = 0
    /**
     * The profile whose bridge answered the held exchange records ({@link AgentOS.util.TargetBinding}).
     * @member {String|null} externalPeersProfileId=null
     * @protected
     */
    externalPeersProfileId = null

    /**
     * @summary Relay the Activity stream's request for older events.
     * @returns {Promise<Object|null>}
     */
    onActivityHistoryRequest() {
        return this.loadActivityHistory()
    }

    /**
     * @summary Relay an admitted message row the Activity stream opened ({@link AgentOS.util.ActivityObserver#open}).
     * @param {Object} data `{messageId}`
     * @returns {Promise<void>}
     */
    onActivityMessageOpen(data) {
        return ActivityObserver.open(this, data)
    }

    /**
     * @summary Relay the Activity header's mode choice ({@link AgentOS.util.ActivityObserver#switchMode}).
     * @param {Object} data `{mode}`
     * @returns {Boolean} Whether the mode changed
     */
    onActivityModeChange(data) {
        return ActivityObserver.switchMode(this, data.mode)
    }

    /**
     * @summary READ-OBSERVE: the activity feed's next older page. The mailbox is the one lane that pages,
     * so the read asks it alone (`slots: ['a2a']`). An observer mode asks where the held canonical
     * continuation points, and its page lands only under the admission that issued it
     * ({@link AgentOS.util.ActivityObserver#admitHistory}); its population has ended once the continuation does.
     * The mailbox feed has no continuation, so it asks at the offset of the mailbox rows the store holds: a
     * message lands as one row, and ids dedupe the overlap that new arrivals shift in. It has ended once it
     * answers no older row, and a page that added nothing is not followed until the store moves.
     *
     * One page is in flight at a time. Nothing is asked once the ring is full, since the page would be the tail
     * it evicts. The page lands through {@link AgentOS.util.FleetAdmission#admitActivityHistory}; a failed read
     * changes nothing. Every outcome belongs to the authority that asked: once the feed answers for another
     * profile, mode or admission, a late answer is dropped whole, an empty page's end-of-history included.
     * @param {Number} [limit=50] Rows per page.
     * @returns {Promise<Object|null>} The ingest result, or `null` when nothing was asked or landed.
     */
    async loadActivityHistory(limit = 50) {
        const
            me        = this,
            {bridge}  = me,
            provider  = me.component.getStateProvider(),
            store     = me.resolveFleetActivityEventsStore(),
            profileId = bridge?.profileId ?? null,
            selector  = ActivityObserver.selectorOf(me);

        if (!store || !me.activityWired || me.activityHistoryFlight !== null || provider?.getData('streamHistoryExhausted')
            || store.count >= store.maxRecords || store.count === me.activityHistoryStalledAt
            || typeof bridge?.fleetActivity !== 'function') {
            return null
        }

        const request = selector ? ActivityObserver.historyRequest(me, {limit, selector})
            : {limit, offset: store.items.filter(record => record.source === FLEET_COCKPIT_SOURCES.a2a).length, slots: ['a2a']};

        if (!request) {
            return null
        }

        const generation = ++me.activityHistoryGeneration;

        let answer;

        me.activityHistoryFlight = generation;

        try {
            answer = await me.boundedRead(
                Promise.resolve().then(() => bridge.fleetActivity(request)),
                () => { me.activityHistoryFlight === generation && (me.activityHistoryFlight = null) }
            )
        } catch (error) {
            return null
        }

        if (generation !== me.activityHistoryGeneration || me.isDestroyed || answer?.capability?.state !== 'wired'
            || !me.activityWired || me.activityProfileId !== profileId) {
            return null
        }

        const events = (answer.events || []).filter(event => event?.source === FLEET_COCKPIT_SOURCES.a2a);

        if (selector) {
            if (!ActivityObserver.admitHistory(me, answer, selector)) {
                return null
            }
        } else if (!events.length) {
            provider?.setData({streamHistoryExhausted: true});
            return null
        }

        const landed = FleetAdmission.admitActivityHistory(me, {events, profileId});

        // an observer page always advances its continuation, so only the mailbox feed can stall
        me.activityHistoryStalledAt = !selector && landed?.added === 0 ? store.count : null;

        return landed
    }

    /**
     * @summary Relay a CatchUpPane read intent.
     * @param {Object} data
     * @returns {Promise<Object>}
     */
    onCatchUpHistoryRequest(data) {
        const {source, ...params} = data;

        return this.loadCatchUp(params)
    }

    /**
     * @summary Relay the explicit runtime-only mark intent.
     * @param {Object} data
     * @returns {Promise<Object>}
     */
    onCatchUpMarkRequest(data) {
        return this.markCatchUp({windowEnd: data.windowEnd})
    }

    /**
     * @summary Route to the existing live adjacency without turning it into history authority.
     * @param {Object} data
     * @returns {Promise<Object>}
     */
    onCatchUpLiveSurfaceRequest(data) {
        return this.openCatchUpLiveSurface({target: data.target})
    }

    /**
     * @summary Relay a GoldenPathPane read intent. The graph scene is the neighbourhood of the same
     * route, so it is read beside it, on its own fence.
     * @returns {Promise<Object>} The landed Golden Path envelope.
     */
    onGoldenPathRequest() {
        this.loadGraphScene();

        return this.loadGoldenPath()
    }

    /**
     * @summary Focus the existing bounded live Activity surface as adjacency. No history citation
     * is injected into it and no alternate historical authority is implied.
     *
     * The stream is a resident south tab, so adjacency ACTIVATES its tab first: the jump usually
     * originates from a sibling reading surface (catch-up) whose tab is active, and focusing the
     * inactive card's unmounted DOM would be a silent no-op.
     * @param {Object} request `{target}`
     * @returns {Promise<{opened: Boolean, target: String}>}
     */
    async openCatchUpLiveSurface({target} = {}) {
        const
            me     = this,
            stream = target === 'activity-stream' ? me.getReference('activity-stream') : null;

        if (!stream) {
            return {opened: false, target: target || 'unknown'}
        }

        await me.revealResidentTab('stream');
        stream.focus(stream.id, false, true);

        return {opened: true, target}
    }

    /**
     * @summary Open one session's turns in the Memories pane, for a view outside the cockpit (the
     * Observatory's selected session): the pane's tab comes forward and the pane drills into the session
     * ({@link AgentOS.view.fleet.memories.Container#openSession}), whose `sessionDetailRequest` reads it the
     * way a summary card's does.
     * @param {Object}      request
     * @param {String}      request.sessionId
     * @param {String|null} [request.title] Display only
     * @returns {Promise<{opened: Boolean, sessionId: String|null}>}
     */
    async openMemoriesSession({sessionId, title = null} = {}) {
        const me = this, pane = me.component.getMemoriesPane();

        if (typeof sessionId !== 'string' || !sessionId || !pane) {
            return {opened: false, sessionId: sessionId ?? null}
        }

        await me.revealResidentTab('memories');
        pane.openSession({sessionId, title});

        return {opened: true, sessionId}
    }

    /**
     * @summary Open the operator's questions for a view outside the cockpit (Home's question or expired count):
     * the Mailbox tab comes forward showing `for you · open` or the expired asks, read anew.
     * @param {Object} [options]
     * @param {'open'|'expired'} [options.view='open']
     * @returns {Promise<{opened: Boolean}>}
     */
    async openOperatorQuestions({view = 'open'} = {}) {
        const me = this;

        await me.revealResidentTab('operator');

        const mailbox = me.component.getOperatorMailboxPane();

        mailbox?.showQuestions(view);

        return {opened: !!mailbox}
    }

    /**
     * @summary Open the fleet head's merge queue for a view outside the cockpit (Home's merge count): the
     * roster's tab comes forward and its awaiting-merge button opens its list, when there is one.
     *
     * The caller moves the route first, and the shell keeps no DOM for an inactive view, so the list opens
     * only once the button is mounted again. That wait belongs to the visit that asked: when the visit ends
     * or the button hides before it mounts, the request answers not opened, and a later mount opens nothing.
     * A hidden button has no list and is never mounted, so it answers at once.
     * @param {Object}      [options]
     * @param {AbortSignal} [options.signal] Aborts when the visit that asked ends
     * @returns {Promise<{opened: Boolean}>}
     */
    async openMergeQueue({signal} = {}) {
        const me = this;

        await me.revealResidentTab('fleet');

        const button = me.getReference('fleet-grid')?.getReference('awaiting-merge');

        if (!button || button.hidden || signal?.aborted || !await me.mountsWithinVisit(button, signal)) {
            return {opened: false}
        }

        return {opened: await button.openMenu()}
    }

    /**
     * @summary Waits for `button` to mount within the caller's visit: `true` once it mounts, `false` when
     * `signal` aborts or the button hides first. Both listeners are released at the first answer, and the
     * engine's mount promise, which outlives an unmount, can no longer change it.
     * @param {Neo.component.Base} button
     * @param {AbortSignal}        [signal]
     * @returns {Promise<Boolean>}
     * @protected
     */
    mountsWithinVisit(button, signal) {
        return new Promise(resolve => {
            let settled = false;

            const
                settle   = mounted => {
                    if (!settled) {
                        settled = true;
                        signal?.removeEventListener('abort', onAbort);
                        button.un('hiddenChange', onHidden);
                        resolve(mounted)
                    }
                },
                onAbort  = () => settle(false),
                onHidden = ({value}) => value && settle(false);

            signal?.addEventListener('abort', onAbort, {once: true});
            button.on('hiddenChange', onHidden);
            button.mountedPromise.then(() => settle(!signal?.aborted && !button.hidden))
        })
    }

    /**
     * @summary Bring a resident tab forward in whichever dock node holds it under the current perspective. A
     * pane that left the dock (a vessel window) or a node that already shows it needs nothing.
     * @param {String} itemId The dock item, e.g. `stream` or `memories`
     * @returns {Promise<void>}
     * @protected
     */
    async revealResidentTab(itemId) {
        const
            cockpit = this.component,
            nodes   = cockpit.dockModel?.nodes ?? {},
            nodeId  = Object.keys(nodes).find(id => nodes[id]?.items?.includes(itemId)),
            strip   = nodeId && cockpit.down({dockNodeId: nodeId}),
            index   = nodeId ? nodes[nodeId].items.indexOf(itemId) : -1;

        if (strip && index > -1 && strip.activeIndex !== index) {
            strip.activeIndex = index;
            // the card layout mounts the newly active item asynchronously; focus needs the DOM
            await cockpit.timeout(50)
        }
    }

    /**
     * @summary READ-OBSERVE: one pane history intent → the fleet history verb; a typed
     * unavailable envelope on absence/throw, the accepted snapshot owner-held and written to the
     * pane at WRITE time.
     * @param {Object} [params]
     * @returns {Promise<Object>}
     */
    async loadCatchUp(params = {}) {
        const
            me         = this,
            {bridge}   = me,
            generation = ++me.catchUpReadGeneration,
            fallback   = reason => ({
                capability         : {state: 'unavailable', reason},
                needsFirstUseWindow: false,
                partition          : params.partition || 'unified',
                viewerState        : {lastSeen: null, lastVisitAt: null},
                window             : null,
                sources            : null
            });

        let snapshot;

        if (typeof bridge?.fleetHistory !== 'function') {
            snapshot = fallback('fleet history verb not wired')
        } else {
            try {
                snapshot = await bridge.fleetHistory(params)
            } catch (error) {
                snapshot = fallback('fleet history read failed')
            }
        }

        if (generation === me.catchUpReadGeneration && !me.isDestroyed) {
            me.catchUpSnapshot = snapshot;

            const pane = me.component.getCatchUpPane();

            pane && (pane.snapshot = snapshot)
        }

        return snapshot
    }

    /**
     * @summary The Golden Path's unsettled wire reads, which the liveness cadence caps: one while a read
     * is on the wire.
     * @returns {Number}
     * @protected
     */
    get goldenPathReadInFlight() {
        return this.goldenPathFlight ? 1 : 0
    }

    /**
     * @summary READ: the computed Golden Path through the fleet bridge, one read at a time: the cadence,
     * Refresh, Reconnect and the admission recovery share the read on the wire, and only the wire's own
     * settle frees the next one (a bounded wait that timed out lands as a failed read). A read through
     * another profile's bridge first retires the landed route and fences the read in flight
     * ({@link AgentOS.util.TargetBinding#retireGoldenPath}); that read keeps the wire until it settles,
     * and a request meanwhile reads anew once it has, unless the owner is gone. Only the newest read
     * lands, and only while its owner lives. A failure keeps a route this profile landed, withheld with
     * the read's reason; with none, it lands as unavailable.
     * @returns {Promise<Object>} The landed envelope, or the closed shape of one that landed nowhere.
     */
    loadGoldenPath() {
        const
            me        = this,
            {bridge}  = me,
            profileId = bridge?.profileId ?? null;

        TargetBinding.retireGoldenPath(me, {profileId});

        const onWire = me.goldenPathFlight;

        if (onWire) {
            return onWire.generation === me.goldenPathReadGeneration
                ? onWire.landing
                : onWire.settled.then(() => me.isDestroyed ? onWire.landing : me.loadGoldenPath())
        }

        const
            generation = ++me.goldenPathReadGeneration,
            land       = (envelope, failure) => {
                if (me.isDestroyed || generation !== me.goldenPathReadGeneration) {
                    return GoldenPathEnvelope.fromWire(envelope ?? {capability: {state: 'unavailable', reason: failure}})
                }

                me.goldenPathHeld      = true;
                me.goldenPathProfileId = profileId;

                return me.writeGoldenPath(failure ? GoldenPathEnvelope.afterFailedRead(me.component.getStateProvider()?.getData('goldenPathEnvelope'), failure) : envelope)
            };

        if (typeof bridge?.fleetGoldenPath !== 'function') {
            return Promise.resolve(land(null, 'fleet golden path verb not wired'))
        }

        let settle;

        const flight = me.goldenPathFlight = {generation, landing: null, profileId, settled: new Promise(resolve => { settle = resolve })};

        flight.landing = me.boundedRead(
            Promise.resolve().then(() => bridge.fleetGoldenPath({})),
            () => {
                !me.isDestroyed && me.goldenPathFlight === flight && (me.goldenPathFlight = null);
                settle()
            }
        ).then(envelope => land(envelope, null), () => land(null, 'fleet golden path read failed'));

        return flight.landing
    }

    /**
     * @summary WRITE: lands one envelope in the provider's `goldenPathEnvelope` leaf, in the closed shape
     * every Golden Path pane binds, and sets the cadence's next read: at a current route's expiry,
     * otherwise one interval out.
     * @param {Object|null} envelope The wire envelope.
     * @param {Number} [now=Date.now()] Epoch ms.
     * @returns {Object} The landed envelope.
     */
    writeGoldenPath(envelope, now = Date.now()) {
        const
            me     = this,
            landed = GoldenPathEnvelope.fromWire(envelope);

        me.component.getStateProvider()?.setData({goldenPathEnvelope: landed});

        me.livenessSchedule && (me.livenessSchedule = LivenessCadence.reschedule(me.livenessSchedule, 'goldenPath',
            GoldenPathEnvelope.currentUntil(landed, now) ?? now + me.component.livenessCadence.goldenPath));

        return landed
    }

    /**
     * @summary READ: the bounded graph neighbourhood around the route through the fleet bridge. The
     * read fence lets the latest read win. The unavailable envelope is used when the verb is absent or
     * the read throws; the Golden Path leaf is never touched. A read through another profile's bridge
     * first retires the landed one ({@link AgentOS.util.TargetBinding#retireGraphScene}).
     * @returns {Promise<Object>} The landed envelope.
     */
    async loadGraphScene() {
        const
            me         = this,
            {bridge}   = me,
            profileId  = bridge?.profileId ?? null,
            generation = ++me.graphSceneReadGeneration,
            fallback   = reason => ({capability: {state: 'unavailable', reason}});

        let envelope;

        TargetBinding.retireGraphScene(me, {profileId});

        try {
            envelope = typeof bridge?.fleetGraphScene === 'function' ? await bridge.fleetGraphScene({}) : fallback('fleet graph scene verb not wired')
        } catch (error) {
            envelope = fallback('fleet graph scene read failed')
        }

        if (generation !== me.graphSceneReadGeneration || me.isDestroyed) {
            return GraphSceneEnvelope.fromWire(envelope)
        }

        me.graphSceneHeld      = true;
        me.graphSceneProfileId = profileId;

        return me.writeGraphScene(envelope)
    }

    /**
     * @summary WRITE: lands one envelope in the provider's `graphSceneEnvelope` leaf, in its closed shape.
     * @param {Object|null} envelope The wire envelope.
     * @returns {Object} The landed envelope.
     */
    writeGraphScene(envelope) {
        const landed = GraphSceneEnvelope.fromWire(envelope);

        this.component.getStateProvider()?.setData({graphSceneEnvelope: landed});

        return landed
    }

    /**
     * @summary READ-OBSERVE: the tenant's declared external peers and each one's newest recorded exchange,
     * landed in the provider's `externalPeers` Store ({@link AgentOS.util.ExternalPeerRead#load}).
     * @returns {Promise<Object[]|null>} The rows landed, or `null` when nothing landed.
     */
    loadExternalPeers() {
        return ExternalPeerRead.load(this)
    }

    /**
     * @summary RUNTIME-WRITE: advance the authenticated viewer's lastSeen through the pane's
     * rendered window end, then write the honest outcome back.
     * @param {Object} params `{windowEnd}`
     * @returns {Promise<Object>}
     */
    async markCatchUp(params) {
        const
            me       = this,
            {bridge} = me;

        let outcome;

        try {
            outcome = typeof bridge?.markFleetCaughtUp === 'function'
                ? await bridge.markFleetCaughtUp(params)
                : {status: 'not-wired', reason: 'fleet catch-up mark verb not wired'}
        } catch (error) {
            outcome = {status: 'error', reason: 'fleet catch-up mark failed'}
        }

        if (!me.isDestroyed) {
            me.catchUpMarkOutcome = outcome;

            const pane = me.component.getCatchUpPane();

            pane && (pane.markOutcome = outcome)
        }

        return outcome
    }

    /**
     * @summary Connects the controller to the cockpit's current host page — shared by initial
     * construction and main-window reload reclaim. Rebinds roster and visibility listeners without
     * duplicating timers or wake consumers, and runs one immediate pass so the new page's stores and
     * provider truths do not wait for the next cadence turn.
     * @param {Object}  [options={}]
     * @param {Boolean} [options.returning=false] True when reclaiming a retained cockpit on reload.
     */
    connectHost({returning=false}={}) {
        let me      = this,
            cockpit = me.component,
            wasLive = me.livenessTimerId !== null;

        me.bindRosterStore();

        me.loadActivity();
        me.loadRoster();
        me.loadTasks();
        me.loadOpenWork();
        me.loadExternalPeers();
        me.loadOperatorIdentity();

        if (returning) {
            me.loadGoldenPath();
            me.loadGraphScene()
        }

        if (me.pushDirtyReads?.size) {
            ['activity', 'brainHealth', 'deploymentState', 'externalPeers', 'openWork', 'roster', 'tasks', ...(returning ? ['goldenPath'] : [])]
                .forEach(key => me.pushDirtyReads.delete(key))
        }

        me.startLiveness();

        if (wasLive) {
            me.loadBrainHealth();
            me.loadDeploymentState();
            me.loadPlaneAdmission();
            me.livenessSchedule = LivenessCadence.create(Date.now(), LivenessCadence.intervalsFor(cockpit.livenessCadence, {
                pass     : cockpit.livenessPollInterval,
                pushLive : me.pushStreamLive,
                startGate: me.fleetStartGate
            }))
        }

        me.ensureViewerWakeStream()
    }

    /**
     * @summary The Reconnect affordance's one-click re-drive: every liveness seam immediately —
     * deliberately NOT capped (a direct call is operator-meant, never suppressed), but the Golden Path joins
     * its read on the wire. Pane histories ride it through each pane's own guarded refresh handler: they
     * have no cadence, so a failed first read would otherwise pin its unavailable envelope forever. A
     * standing credential cause is asked about again too: the shell's answer is the one that clears it.
     */
    reconnectFleet() {
        let me      = this,
            cockpit = me.component;

        me.loadActivity();
        me.loadRoster();
        me.loadPlaneAdmission();
        me.loadBrainHealth();
        PlaneCredentialCheck.reconnect(me);
        me.loadDeploymentState();
        me.loadGoldenPath();
        me.loadGraphScene();
        me.loadExternalPeers();
        me.ensureViewerWakeStream();

        cockpit.getMemoriesPane()?.onRefreshClick();
        cockpit.getCatchUpPane()?.onRefreshClick();
        cockpit.getWakeRoutesPane()?.onRefreshClick();

        me.loadTasks();
        me.loadOpenWork();
        me.loadRecentTurns()
    }

    /**
     * @summary Roster-joined actor facts for the activity stream's chips — `agentId →
     * {avatarUrl, displayName}` from the SAME provider-owned roster every other surface reads
     * (no second resident list). Rows without the facts contribute nothing: the stream renders a
     * missing entry handle-only, per its honest-absence contract.
     * @returns {Object}
     */
    buildActivityActorDirectory() {
        let rows = this.resolveFleetRosterStore()?.items ?? [];

        return Object.fromEntries(rows
            .filter(row => row.agentId)
            .map(row => [row.agentId, {
                ...(row.avatarUrl   ? {avatarUrl: row.avatarUrl}     : {}),
                ...(row.displayName ? {displayName: row.displayName} : {})
            }])
        )
    }

    /**
     * @summary Build the operator-compose recipient options from the LIVE roster — `{id, name}` records
     * the picker's ChipField store renders. The `id` is the mailbox IDENTITY (`@githubUsername`), NOT the
     * roster `agentId` (a Fleet key like `vega`), plus the `AGENT:*` broadcast sentinel. Empty until the
     * roster resolves — the pane picks recipients from a real current fleet, never a hand-mapped list.
     * @returns {Object[]}
     */
    buildOperatorRecipientOptions() {
        let rows = this.resolveFleetRosterStore()?.items ?? [];

        return [
            {id: 'AGENT:*', name: 'All agents (broadcast)'},
            ...rows
                .filter(row => row.githubUsername)
                .map(row => ({id: `@${row.githubUsername}`, name: row.githubUsername}))
        ]
    }

    /**
     * @summary Build canonical Fleet/agent Memory partitions from the live roster Store. PR history
     * remains Fleet-wide; these choices alter only the Memory operation in the Brain adapter.
     * @returns {Object[]}
     */
    buildCatchUpPartitionOptions() {
        let rows = this.resolveFleetRosterStore()?.items ?? [];

        return rows
            .filter(row => row.githubUsername)
            .map(row => ({
                id       : `catch-up-${row.agentId}`,
                label    : row.displayName || row.githubUsername,
                partition: `@${row.githubUsername}`
            }))
    }
}

export default Neo.setupClass(ReadingSurfacesController);
