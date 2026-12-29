import Base               from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import FleetAdmission     from './FleetAdmission.mjs';
import GoldenPathEnvelope from './GoldenPathEnvelope.mjs';
import GraphSceneEnvelope from './GraphSceneEnvelope.mjs';
import HarnessGenerations from './HarnessGenerations.mjs';
import PlaneAdmission     from './PlaneAdmission.mjs';

/**
 * @module apps/agentos/util/TargetBinding
 * @summary The rule the cockpit's retained truth obeys: rows a store holds belong to the profile
 * whose answer produced them. `DeploymentStateRead` stamps its picture with the answering
 * `profileId`; this helper brings the roster, the activity feed, the Golden Path, the graph scene and
 * the operator's own mailbox under the same rule, lifted beside the liveness owner (which holds the size
 * bar). The activity feed's clear also serves its other authorities, the Activity mode and the observer
 * admission ({@link AgentOS.util.ActivityObserver}). A read through a bridge bound to
 * ANOTHER profile first retires the previous profile's truth — both stores empty, both surfaces read
 * `cold`, the Golden Path and graph leaves return to unobserved, the roster-derived consumers re-snapshot —
 * so the new profile's first live answer is a first admission, and its failure shows its own cold
 * truth instead of another instance's residents labelled `stale`. The generation fences only drop
 * a LATE answer from the previous bridge; nothing else touched rows already admitted. A
 * same-profile failure keeps its last-known rows as `stale`, unchanged.
 */
class TargetBinding extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.TargetBinding'
         * @protected
         */
        className: 'AgentOS.util.TargetBinding'
    }

    /**
     * @summary Bind the three outage sources before taking a read generation. Any one can be
     * first on the new plane, even if the previous roster never answered.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner The liveness owner.
     * @param {Object|null|undefined} bridge An absent bridge carries no change of profile.
     * @returns {String|null} The profile for the read, including the unnamed shell profile.
     */
    static bindPlaneReads(owner, bridge) {
        const profileId = bridge?.profileId ?? null,
              previous  = owner.planeReadProfileId;

        if (!bridge || previous === profileId) return profileId;

        owner.planeReadProfileId = profileId;

        if (previous !== undefined) {
            owner.gridReadGeneration++;
            owner.streamReadGeneration++;
            owner.deploymentStateReadGeneration++;
            owner.presenceWiredProfileId = null;
            owner.a2aWiredProfileId      = null;
            owner.planeOutageEpisodes    = null;
            owner.component.getStateProvider().setData({planeOutageNote: FleetAdmission.blankOutageNote()})
        }

        return profileId
    }

    /**
     * @summary Retire the roster when the bridge in hand belongs to another profile than the rows
     * the store holds. The store empties and the surface reads `cold` until the new profile
     * answers; the selection reconciles against the emptied store so the inspector never keeps
     * another instance's resident.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner The liveness owner.
     * @param {Object} options
     * @param {Neo.data.Store} options.store The provider-owned roster store.
     * @param {Neo.component.Base|null} options.grid The held grid, if materialized.
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @returns {Boolean} whether a retirement happened
     */
    static retireRoster(owner, {store, grid, profileId}) {
        if (!owner.rosterWired || owner.rosterProfileId === profileId) {
            return false
        }

        owner.lastLiveRows           = null;
        owner.rosterWired            = false;
        owner.rosterProfileId        = null;
        owner.fleetStartGate         = null;
        owner.rotationRead           = null;

        store.clear();

        PlaneAdmission.retire(owner, {profileId});
        owner.publishConnection('grid', {data: {
            fleetStartGate    : {state: null, reason: null},
            gridAdapterState  : 'cold',
            gridDegradedReason: null,
            harnessGenerations: HarnessGenerations.blankEnvelope(),
            operatorPresence  : FleetAdmission.operatorPresenceOf(null),
            presenceCapability: FleetAdmission.presenceCapabilityOf(null)
        }});
        grid && (grid.adapterState = 'cold');

        owner.reconcileSelection();
        TargetBinding.refreshRosterConsumers(owner);

        return true
    }

    /**
     * @summary Retire the activity feed when the bridge in hand belongs to another profile than
     * the events the store holds ({@link #clearActivity}).
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner The liveness owner.
     * @param {Object} options
     * @param {Neo.data.Store} options.store The provider-owned activity store.
     * @param {Neo.component.Base|null} options.stream The held stream, if materialized.
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @returns {Boolean} whether a retirement happened
     */
    static retireActivity(owner, {store, stream, profileId}) {
        if (!owner.activityWired || owner.activityProfileId === profileId) {
            return false
        }

        TargetBinding.clearActivity(owner, {store, stream});

        return true
    }

    /**
     * @summary Empty the activity feed for another authority: another profile, Activity mode or observer
     * admission. The rows go with their counts and paging, so an older page in flight lands nowhere, and so do
     * the observer's held admission and continuation. The header reads `not answered yet` until the new
     * authority answers, and a cold stream shows no row.
     *
     * `rows: false` keeps the rows for the next admission, which replaces them in one Store transaction (the
     * feed is no longer wired). A store that empties and refills before the buffered list's update lands keeps
     * stale pooled rows in the DOM, and an observer's next answer can be that fast.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner The liveness owner.
     * @param {Object} [options]
     * @param {Neo.data.Store|null} [options.store] The provider-owned activity store.
     * @param {Neo.component.Base|null} [options.stream] The held stream, if materialized.
     * @param {Boolean} [options.rows=true] Empty the store now
     */
    static clearActivity(owner, {store = owner.resolveFleetActivityEventsStore(), stream = owner.getReference('activity-stream'), rows = true} = {}) {
        owner.activityWired            = false;
        owner.activityProfileId        = null;
        owner.activityAdmissionKey     = null;
        owner.activityContinuation     = null;
        owner.activityHistoryFlight    = null;
        owner.activityHistoryStalledAt = null;
        owner.activityHistoryGeneration++;

        rows && store?.clear();

        // the old authority's exhausted mailbox, guidance and observation are not the new one's
        const guidance = {
            head     : null,
            headTitle: null,
            missing  : null,
            reason   : null,
            recheck  : null,
            remaining: null,
            repair   : null,
            summary  : null
        };
        owner.publishConnection('stream', {data: {
            activityCounts        : [],
            activityGuidance      : guidance,
            activityObservation   : {clamped: false, policy: null, reason: null, state: null},
            streamAdapterState    : 'cold',
            streamDegradedReason  : null,
            streamHistoryExhausted: false
        }});
        stream && (typeof stream.set === 'function' ? stream.set({adapterState: 'cold', guidance}) : (stream.adapterState = 'cold', stream.guidance = guidance))
    }

    /**
     * @summary Retire the held exchange records when the bridge in hand belongs to another profile than the
     * one that answered them. Each declared peer stays, because the declaration is the shell's and no profile's,
     * and reads `unavailable` until the new profile answers, so one instance's records never stand under
     * another's name. The read that calls this has already taken its generation.
     * @param {AgentOS.view.fleet.cockpit.Controller} owner The cockpit controller.
     * @param {Object} options
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @param {AgentOS.store.ExternalPeers} options.store The provider's peer Store.
     * @returns {Boolean} whether a retirement happened
     */
    static retireExternalPeers(owner, {profileId, store}) {
        if (store.getCount() === 0 || owner.externalPeersProfileId === profileId) {
            return false
        }

        store.items.forEach(record => record.set({exchangeAt: null, exchangeBy: null, exchangeState: 'unavailable'}));
        owner.externalPeersProfileId = null;

        return true
    }

    /**
     * @summary Retire the held open work when the bridge in hand belongs to another profile than the
     * one that answered it. The owner returns to unobserved until the new profile answers, so one
     * instance's open PRs and merge queue never stand under another's name. The read that calls this
     * has already taken its generation, which fences any earlier profile's read still in flight.
     * @param {AgentOS.view.fleet.cockpit.Controller} owner The cockpit controller.
     * @param {Object} options
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @returns {Boolean} whether a retirement happened
     */
    static retireOpenWork(owner, {profileId}) {
        if (!owner.openWorkSnapshot || owner.openWorkProfileId === profileId) {
            return false
        }

        owner.openWorkSnapshot  = null;
        owner.openWorkProfileId = null;

        return true
    }

    /**
     * @summary Retire the held recent turns when the bridge in hand belongs to another profile than the one
     * that answered them. The Agent Detail's Thought stream returns to unobserved until the new profile
     * answers for the seat shown, so one instance's turns never stand under another's name; the seat stays
     * held, the read that calls this asks for it anew. That read has already taken its generation, which
     * fences any earlier profile's read still in flight.
     * @param {AgentOS.util.RecentTurnsRead} reader The cockpit's recent-turns reader.
     * @param {Object} options
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @returns {Boolean} whether a retirement happened
     */
    static retireRecentTurns(reader, {profileId}) {
        if (!reader.snapshot || reader.profileId === profileId) {
            return false
        }

        reader.snapshot  = null;
        reader.profileId = null;

        return true
    }

    /**
     * @summary Retire the Golden Path when the bridge in hand belongs to another profile than the read
     * the leaf holds or the read on the wire. The leaf returns to unobserved, so a failed first read lands
     * as unavailable, never as another instance's route withheld. The read on the wire keeps its slot until
     * it settles, so one read stays in flight, and its fence moves, so it never lands over the new
     * profile's read; a read already fenced needs no second retirement.
     * @param {AgentOS.view.fleet.cockpit.ReadingSurfacesController} owner The reading-surfaces owner.
     * @param {Object} options
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @returns {Boolean} whether a retirement happened
     */
    static retireGoldenPath(owner, {profileId}) {
        const
            flight = owner.goldenPathFlight,
            held   = owner.goldenPathHeld,
            live   = flight && flight.generation === owner.goldenPathReadGeneration;

        if ((!held || owner.goldenPathProfileId === profileId) && (!live || flight.profileId === profileId)) {
            return false
        }

        owner.goldenPathHeld      = false;
        owner.goldenPathProfileId = null;
        owner.goldenPathReadGeneration++;

        held && owner.component.getStateProvider()?.setData({goldenPathEnvelope: GoldenPathEnvelope.blank()});

        return true
    }

    /**
     * @summary Retire the graph scene when the bridge in hand belongs to another profile than the read
     * the leaf holds. The leaf returns to its unobserved declaration until the new profile answers, so
     * the Observatory never draws one instance's neighbourhood under another's name; its selection
     * clears with it.
     * @param {AgentOS.view.fleet.cockpit.ReadingSurfacesController} owner The reading-surfaces owner.
     * @param {Object} options
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @returns {Boolean} whether a retirement happened
     */
    static retireGraphScene(owner, {profileId}) {
        if (!owner.graphSceneHeld || owner.graphSceneProfileId === profileId) {
            return false
        }

        owner.graphSceneHeld      = false;
        owner.graphSceneProfileId = null;

        owner.component.getStateProvider()?.setData({graphSceneEnvelope: GraphSceneEnvelope.blank()});

        return true
    }

    /**
     * @summary Retire the operator's own mailbox when the bridge in hand belongs to another profile than
     * the identity and window the owner holds. They leave together: the window was read as that
     * identity, and one operator handle can name two instances, so the pane's subject check cannot
     * tell them apart. The pane reads `unobserved` until the new profile's identity binds and reads
     * its own first window; the open questions, the expired asks and the last send's outcome go with them.
     * @param {AgentOS.view.fleet.cockpit.Controller} owner The cockpit controller.
     * @param {Object} options
     * @param {String|null} options.profileId The profile the bridge in hand is bound to.
     * @returns {Boolean} whether a retirement happened
     */
    static retireOperatorMailbox(owner, {profileId}) {
        if ((!owner.operatorRecord && !owner.operatorSnapshot) || owner.operatorProfileId === profileId) {
            return false
        }

        owner.operatorIdentityPosture = null;
        owner.operatorProfileId       = null;
        owner.operatorRecord          = null;
        owner.operatorSnapshot        = null;
        owner.operatorInboxReadGeneration++;

        owner.component.getOperatorMailboxPane()?.set({composeOutcome: null, expired: null, identityPosture: null, questions: null, readFailed: false, record: null, snapshot: null});

        return true
    }

    /**
     * @summary Re-snapshot the roster-derived consumers from the store as it stands: resident panes
     * take their options at projection time, which can precede the first live answer, and a
     * retirement changes what the roster says. Pane-first, so a non-materialized pane costs no
     * option rebuild.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner The liveness owner.
     */
    static refreshRosterConsumers(owner) {
        const
            cockpit     = owner.component,
            catchUpPane = cockpit.getCatchUpPane(),
            stream      = owner.getReference('activity-stream'),
            mailboxPane = cockpit.getOperatorMailboxPane();

        catchUpPane && catchUpPane.set({partitionOptions: owner.buildCatchUpPartitionOptions()});
        stream      && stream.set({actorDirectory: owner.buildActivityActorDirectory()});
        mailboxPane && mailboxPane.set({recipientOptions: owner.buildOperatorRecipientOptions()})
    }
}

export default Neo.setupClass(TargetBinding);
