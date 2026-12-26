import ActivityObserver     from './ActivityObserver.mjs';
import Base                 from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import FleetAdmission       from './FleetAdmission.mjs';
import PlaneCredentialCheck from './PlaneCredentialCheck.mjs';
import SourceHealth         from './SourceHealth.mjs';
import TargetBinding        from './TargetBinding.mjs';

const
    /**
     * Longest safe reason rendered on the spine banner — a transport error can carry an entire
     * response body, and that line is one row of shell chrome, not a log viewer.
     * @type {Number}
     */
    maxDegradedReasonLength = 120,
    /**
     * Credential-redaction patterns for wire-borne failure text, scheme rule FIRST — or
     * `Authorization: Bearer x` matches the pair rule, stops at the space, and republishes the
     * secret intact.
     * @type {RegExp}
     */
    bearerSchemeRegex   = /\b(?:authorization\s*[:=]\s*)?bearer\s+[^\s,;)]+/gi,
    credentialPairRegex = /\b(authorization|token|secret|password|pat|credential)\s*[:=]\s*[^\s,;)]+/gi,
    githubTokenRegex    = /\bgh[pousr]_[A-Za-z0-9_]+/g,
    gitlabTokenRegex    = /\bglpat-[A-Za-z0-9_-]+/g;

/**
 * @summary Feed and roster wire reads, degradation routing, connection observation/publication,
 * read bounding, reason redaction, and roster reconciliation for the fleet cockpit's liveness owner.
 *
 * Lifted beside {@link AgentOS.view.fleet.cockpit.LivenessController} so the controller stays below
 * the app-file size ceiling with zero additional inheritance hops. Every internal seam routes back
 * through `owner` when present so `Neo.overwrites`, subclasses, and controller unit stubs continue
 * to intercept every step.
 *
 * @class AgentOS.util.LivenessFeedRead
 * @extends Neo.core.Base
 * @singleton
 */
class LivenessFeedRead extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.LivenessFeedRead'
         * @protected
         */
        className: 'AgentOS.util.LivenessFeedRead',
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

    /**
     * @summary Bound one liveness read so it may fail, but never hang an in-flight slot.
     *
     * The wire's own settlement releases the slot (`onWireSettled`); a timed-out wrapper does not
     * free the socket the read still holds. The race's loser is not aborted because the owner's
     * generation fence already makes a late arrival unable to write.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner              The liveness owner.
     * @param {Object}                                        [data={}]          Read-bound options.
     * @param {Function}                                      data.onWireSettled Releases the surface's in-flight slot.
     * @param {Promise}                                       data.read          The underlying wire read promise.
     * @returns {Promise} Settles with the read, or rejects with a timeout error.
     * @protected
     */
    boundedRead(owner, {onWireSettled, read}={}) {
        let timeout = owner.component.livenessReadTimeout,
            timerId;

        read.then(onWireSettled, onWireSettled);

        return Promise.race([
            read.finally(() => clearTimeout(timerId)),
            new Promise((resolve, reject) => {
                timerId = setTimeout(() => reject(Object.assign(new Error(`fleet read exceeded ${timeout}ms`), {
                    fleetConnectionState: 'timeout'
                })), timeout)
            })
        ])
    }

    /**
     * @summary Retain only a finite producer classification and its safe reason for this read.
     *
     * Message text never determines the class; unknown errors preserve ordinary fallback copy.
     * @param {AgentOS.view.fleet.cockpit.LivenessController|null} owner The liveness owner providing redaction hooks.
     * @param {*}                                                  error The bridge failure or locally produced read-bound error.
     * @returns {{reason: String|null, state: String|null}} Typed connection observation.
     * @protected
     */
    connectionObservation(owner, error) {
        let state = ['refused', 'unreachable', 'timeout', 'failed-upstream'].includes(error?.fleetConnectionState)
            ? error.fleetConnectionState : null;

        return {
            state,
            reason: state ? (owner?.toSafeDegradedReason ? owner.toSafeDegradedReason(error) : this.toSafeDegradedReason(error)) : null
        }
    }

    /**
     * @summary Advance one wired surface to its degraded truth and retain its safe reason.
     *
     * A surface that never reached `live` stays `cold` — advancing it to `stale` would claim
     * last-known data that never existed — and a transport failure retracts any answered-state
     * cause it retained. The current read's typed connection observation keeps its own sanitized
     * reason on either path.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner                The liveness owner.
     * @param {Object}                                        [data={}]            Degradation options.
     * @param {Neo.component.Base|null}                       [data.consumer=null] Held child whose badge mirrors the state.
     * @param {*}                                             [data.error=null]    The untrusted transport failure.
     * @param {String}                                        data.surface         Surface key (`'grid'` or `'stream'`).
     * @returns {void}
     * @protected
     */
    degradeWiredSurface(owner, {consumer=null, error=null, surface}={}) {
        let provider = owner.component.getStateProvider(),
            stateKey = surface === 'grid' ? 'gridAdapterState' : 'streamAdapterState',
            causeKey = surface === 'grid' ? 'gridDegradedReason' : 'streamDegradedReason',
            guidance, payload, reason, state;

        if (!provider) {
            return
        }

        state    = provider.getData(stateKey) === 'cold' ? 'cold' : 'stale';
        guidance = surface === 'stream' ? FleetAdmission.blankActivityGuidance() : null;
        reason   = state === 'cold' ? null : (owner.toSafeDegradedReason ? owner.toSafeDegradedReason(error) : this.toSafeDegradedReason(error));
        payload  = {
            ...(guidance ? {activityGuidance: guidance} : {}),
            [stateKey]: state,
            [causeKey]: reason
        };

        FleetAdmission.recordSurfaceDegradation(owner, surface, state, reason);

        owner.publishConnection
            ? owner.publishConnection(surface, {data: payload, error})
            : this.publishConnection(owner, {data: payload, error, surface});

        consumer && guidance && (consumer.guidance = guidance);
        consumer && state === 'stale' && (consumer.adapterState = 'stale')
    }

    /**
     * @summary Bind the activity stream to the live feed and route its honest capability state.
     *
     * `wired` resolves to `live` (a wired-but-quiet feed stays live, never cold), `degraded`
     * resolves to `partial` when usable events survive and otherwise `stale`, an answered
     * `not-wired` retains its cause while staying cold, and a torn answer keeps the cold surface
     * silent. Observer modes forward their selector and always admit degraded answers so an empty
     * A2A half empties the expansion instead of staling it.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner The liveness owner.
     * @returns {Promise<void>}
     * @protected
     */
    async loadActivity(owner) {
        let me         = this,
            store      = owner.resolveFleetActivityEventsStore(),
            stream     = owner.getReference('activity-stream'),
            {bridge}   = owner,
            provider   = owner.component.getStateProvider(),
            generation = ++owner.streamReadGeneration,
            profileId  = bridge?.profileId ?? null,
            selector   = ActivityObserver.selectorOf(owner),
            data, guidance, message, onWireSettled, partialEvents, read, reason, result;

        if (!store || typeof bridge?.fleetActivity !== 'function') {
            data = provider?.getData('streamAdapterState') === 'cold'
                ? {activityGuidance: FleetAdmission.blankActivityGuidance(), streamDegradedReason: null}
                : {};
            owner.publishConnection
                ? owner.publishConnection('stream', {data})
                : me.publishConnection(owner, {data, surface: 'stream'});
            return
        }

        TargetBinding.retireActivity(owner, {profileId, store, stream});

        try {
            owner.publishConnection
                ? owner.publishConnection('stream', {pending: true})
                : me.publishConnection(owner, {pending: true, surface: 'stream'});

            owner.streamReadInFlight++;
            read          = Promise.resolve().then(() => selector ? bridge.fleetActivity({observer: selector}) : bridge.fleetActivity());
            onWireSettled = () => { owner.streamReadInFlight-- };
            result        = await (owner.boundedRead
                ? owner.boundedRead(read, onWireSettled)
                : me.boundedRead(owner, {onWireSettled, read})) ?? {};

            if (generation !== owner.streamReadGeneration || owner.isDestroyed) {
                return
            }

            let {a2a, capability, counts, events} = result;

            if (capability?.state === 'wired') {
                owner.admitActivity({a2a, capability, counts, events, profileId, selector})
            } else if (capability?.state === 'degraded') {
                partialEvents = FleetAdmission.partialActivityEvents(events);
                reason        = owner.toSafeDegradedReason
                    ? owner.toSafeDegradedReason(capability.reason)
                    : me.toSafeDegradedReason(capability.reason);

                if (partialEvents.length || selector) {
                    owner.admitActivity({a2a, capability, counts, events: partialEvents, partial: true, profileId, reason, selector});
                    return
                }

                guidance = FleetAdmission.blankActivityGuidance();
                data     = {activityGuidance: guidance, streamAdapterState: 'stale', streamDegradedReason: reason};
                owner.publishConnection
                    ? owner.publishConnection('stream', {data})
                    : me.publishConnection(owner, {data, surface: 'stream'});
                stream && (stream.adapterState = 'stale', stream.guidance = guidance)
            } else if (capability) {
                if (owner.activityWired) {
                    message = capability.reason ?? 'Activity source unavailable';
                    owner.degradeWiredSurface
                        ? owner.degradeWiredSurface('stream', message, stream)
                        : me.degradeWiredSurface(owner, {consumer: stream, error: message, surface: 'stream'});
                    return
                }

                reason = owner.toSafeDegradedReason
                    ? owner.toSafeDegradedReason(capability.reason)
                    : me.toSafeDegradedReason(capability.reason);
                data   = {activityGuidance: FleetAdmission.blankActivityGuidance(), streamDegradedReason: reason};
                owner.publishConnection
                    ? owner.publishConnection('stream', {data})
                    : me.publishConnection(owner, {data, surface: 'stream'})
            } else {
                data = owner.activityWired ? {} : {activityGuidance: FleetAdmission.blankActivityGuidance()};
                owner.publishConnection
                    ? owner.publishConnection('stream', {data})
                    : me.publishConnection(owner, {data, surface: 'stream'})
            }
        } catch (error) {
            if (generation === owner.streamReadGeneration && !owner.isDestroyed) {
                owner.degradeWiredSurface
                    ? owner.degradeWiredSurface('stream', error, stream)
                    : me.degradeWiredSurface(owner, {consumer: stream, error, surface: 'stream'})
            }
        }
    }

    /**
     * @summary Bind the fleet roster to the running fleet and route its snapshot into the store.
     *
     * Every answered snapshot is authoritative (first replaces, later reconciles; an empty answer
     * renders the roster's empty state). Absence, throws, or malformed rows fail closed while
     * preserving the last-known roster and marking a previously live surface stale.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner The liveness owner.
     * @returns {Promise<void>}
     * @protected
     */
    async loadRoster(owner) {
        let me                 = this,
            store              = owner.resolveFleetRosterStore(),
            grid               = owner.getReference('fleet-grid'),
            {bridge}           = owner,
            cockpit            = owner.component,
            provider           = cockpit.getStateProvider(),
            generation         = ++owner.gridReadGeneration,
            profileId          = bridge?.profileId ?? null,
            data, initialShellRead, livenessGeneration, mapped, onWireSettled, read, result;

        if (!store || typeof bridge?.fleetRoster !== 'function') {
            data = provider?.getData('gridAdapterState') === 'cold' ? {gridDegradedReason: null} : {};
            owner.publishConnection
                ? owner.publishConnection('grid', {data})
                : me.publishConnection(owner, {data, surface: 'grid'});
            return
        }

        TargetBinding.retireRoster(owner, {grid, profileId, store}) && owner.onRosterRetired?.();

        initialShellRead   = generation === 1 && !owner.rosterWired && bridge.credentialIngress === 'shell';
        livenessGeneration = owner.livenessGeneration + (owner.livenessTimerId === null ? 1 : 0);

        try {
            owner.publishConnection
                ? owner.publishConnection('grid', {pending: true})
                : me.publishConnection(owner, {pending: true, surface: 'grid'});

            owner.gridReadInFlight++;
            read          = Promise.resolve().then(() => bridge.fleetRoster());
            onWireSettled = () => { owner.gridReadInFlight-- };
            result        = await (owner.boundedRead
                ? owner.boundedRead(read, onWireSettled)
                : me.boundedRead(owner, {onWireSettled, read})) ?? {};

            if (generation !== owner.gridReadGeneration || owner.isDestroyed) {
                return
            }

            let {asleep, capabilities, harnessGenerations, operatorPresence, rows, startGate} = result;

            if (!Array.isArray(rows)) {
                owner.degradeWiredSurface
                    ? owner.degradeWiredSurface('grid', 'Roster answer was malformed', grid)
                    : me.degradeWiredSurface(owner, {consumer: grid, error: 'Roster answer was malformed', surface: 'grid'});
                return
            }

            mapped = rows.filter(row => row?.id).map(row => owner.mapRosterRow(row, asleep));

            owner.admitRoster({capabilities, harnessGenerations, operatorPresence, profileId, rows: mapped, startGate})
        } catch (error) {
            if (generation === owner.gridReadGeneration && !owner.isDestroyed) {
                owner.degradeWiredSurface
                    ? owner.degradeWiredSurface('grid', error, grid)
                    : me.degradeWiredSurface(owner, {consumer: grid, error, surface: 'grid'});

                if (initialShellRead && error?.fleetConnectionState === 'timeout') {
                    owner.recoverInitialRoster
                        ? owner.recoverInitialRoster(read, {bridge, generation, livenessGeneration, profileId})
                        : me.recoverInitialRoster(owner, {bridge, generation, livenessGeneration, profileId, read})
                }

                PlaneCredentialCheck.ask(owner, error?.fleetConnectionState)
            }
        }
    }

    /**
     * @summary Publish one read owner's observation with its other state in one provider batch.
     *
     * The caller must pass its generation fence first; each surface declares its own provider
     * leaves and reuses this path without sharing another surface's connection or reason.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner                   The liveness owner.
     * @param {Object}                                        [options={}]            Publication options.
     * @param {Object}                                        [options.data={}]       Additional validated state from this read owner.
     * @param {*}                                             [options.error=null]    Terminal failure, or `null` to clear the observation.
     * @param {Boolean}                                       [options.pending=false] True while the admitted read is still in flight.
     * @param {String}                                        options.surface         Surface key (e.g. `'grid'`, `'stream'`, `'system'`).
     * @returns {void}
     * @protected
     */
    publishConnection(owner, {data={}, error=null, pending=false, surface}={}) {
        let observation = pending
            ? {state: 'connecting', reason: null}
            : (owner.connectionObservation ? owner.connectionObservation(error) : this.connectionObservation(owner, error));

        owner.component.getStateProvider()?.setData({
            ...data,
            [`${surface}Connection`]: observation
        })
    }

    /**
     * @summary Reconcile an authoritative roster snapshot onto the provider-owned store.
     *
     * Known residents update in place (`record.set`, preserving active round-trip `controlReason`
     * and in-flight `pendingAction` over row-mapped reasons), joiners batch in, and departed
     * residents are removed under the owner's `reconcilingRoster` latch. Membership is read from
     * `store.allItems ?? store` so filtered-out residents remain tracked, and selection reconciles
     * afterward.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner      The liveness owner.
     * @param {Object}                                        [data={}]  Reconciliation inputs.
     * @param {Object[]}                                      data.rows  Mapped snapshot rows keyed by `agentId`.
     * @param {Neo.data.Store}                                data.store Provider-owned roster store.
     * @returns {void}
     * @protected
     */
    reconcileRoster(owner, {rows=[], store}={}) {
        let snapshotIds = new Set(rows.map(row => row.agentId)),
            departed    = (store.allItems ?? store).items.map(record => record.agentId).filter(agentId => !snapshotIds.has(agentId)),
            joiners     = [];

        owner.reconcilingRoster = true;

        try {
            rows.forEach(row => {
                let record = store.get(row.agentId) ?? store.allItems?.get(row.agentId),
                    next;

                if (record) {
                    next = {...row};

                    if (!next.controlReason && SourceHealth.isRowControlReasonKind(record.controlReason?.kind)) {
                        next.controlReason = null
                    } else if (SourceHealth.isRowControlReasonKind(next.controlReason?.kind) && (record.pendingAction || (record.controlReason && !SourceHealth.isRowControlReasonKind(record.controlReason.kind)))) {
                        delete next.controlReason
                    }

                    record.set(next)
                } else {
                    joiners.push(row)
                }
            });

            joiners.length  > 0 && store.add(joiners);
            departed.length > 0 && store.remove(departed)
        } finally {
            owner.reconcilingRoster = false
        }

        owner.reconcileSelection?.()
    }

    /**
     * @summary Wake one fresh roster read when a timed-out initial shell read later resolves validly.
     *
     * Expired rows stay discarded; the fresh read consumes the initial generation so a second
     * timeout cannot loop. The captured lifetime includes the first liveness start following the
     * construction-time roster request.
     * @param {AgentOS.view.fleet.cockpit.LivenessController} owner                   The liveness owner.
     * @param {Object}                                        [data={}]               Captured recovery authority.
     * @param {Object}                                        data.bridge             Bridge identity captured when the initial read started.
     * @param {Number}                                        data.generation         Roster read generation captured for the initial read.
     * @param {Number}                                        data.livenessGeneration Expected liveness generation for the active cockpit.
     * @param {String|null}                                   data.profileId          Profile id captured for the initial read.
     * @param {Promise}                                       data.read               Original wire read owning its in-flight slot until settlement.
     * @returns {void}
     * @protected
     */
    recoverInitialRoster(owner, {bridge, generation, livenessGeneration, profileId, read}={}) {
        read.then(answer => {
            if (
                !Array.isArray(answer?.rows) ||
                owner.isDestroyed ||
                owner.rosterWired ||
                owner.livenessHidden ||
                generation !== owner.gridReadGeneration ||
                owner.bridge !== bridge ||
                (bridge.profileId ?? null) !== profileId ||
                owner.livenessTimerId === null ||
                owner.livenessGeneration !== livenessGeneration ||
                owner.gridReadInFlight >= owner.component.maxReadsInFlight
            ) {
                return
            }

            return owner.loadRoster ? owner.loadRoster() : this.loadRoster(owner)
        }, () => {})
    }

    /**
     * @summary Reduce an untrusted transport failure to one safe, operator-readable clause.
     *
     * Redacts credential-bearing forms and bounds the length before the string can render on
     * shell chrome.
     * @param {*} error An Error, a string reason, or any other thrown value.
     * @returns {String|null} Sanitized reason string, or `null` when the cause is unknowable.
     * @protected
     */
    toSafeDegradedReason(error) {
        let raw = typeof error === 'string' ? error : error?.message,
            safe;

        if (typeof raw !== 'string' || !raw.trim()) {
            return null
        }

        safe = raw
            .replace(bearerSchemeRegex, 'authorization=[redacted]')
            .replace(credentialPairRegex, '$1=[redacted]')
            .replace(githubTokenRegex, '[redacted-token]')
            .replace(gitlabTokenRegex, '[redacted-token]')
            .replace(/\s+/g, ' ')
            .trim();

        return safe ? safe.slice(0, maxDegradedReasonLength) : null
    }
}

export default Neo.setupClass(LivenessFeedRead);
