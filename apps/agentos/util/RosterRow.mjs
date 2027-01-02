import Base         from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import SeatSleep    from './SeatSleep.mjs';
import SourceHealth from './SourceHealth.mjs';

/**
 * @summary The one mapping from a cockpit roster DTO row onto the `FleetAgent` record contract.
 *
 * Identity facts and launch-derived truths flow through tri-state (`null` = the row carried no
 * fact — never guessed), the runtime lifecycle maps onto the session-state vocabulary only when
 * the runtime source is usable ({@link AgentOS.util.SourceHealth}), and the lane claim fields pass
 * through from the roster DTO just like the other roster-owned facts.
 * The liveness controller delegates here; the row shape is the Brain's cockpit DTO assembler's.
 *
 * @class AgentOS.util.RosterRow
 * @extends Neo.core.Base
 */
class RosterRow extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.RosterRow'
         * @protected
         */
        className: 'AgentOS.util.RosterRow'
    }

    /**
     * @summary Map one assembler DTO row onto the FleetAgent record contract.
     * @param {Object} row One cockpit DTO row.
     * @param {Object|null} [asleepMap=null] Optional top-level `{[identity]: wakeAt}` fallback map.
     * @returns {Object} FleetAgent record field values.
     */
    static mapRosterRow(row, asleepMap = null) {
        const
            cleanupUnresolved = Boolean(row.cleanupUnresolved || row.lifecycle?.cleanupUnresolved),
            failureReason     = row.failureReason ?? row.lifecycle?.failureReason ?? null,
            lifecycle         = row.lifecycle && typeof row.lifecycle === 'object' && !Array.isArray(row.lifecycle) && (cleanupUnresolved || failureReason !== null)
                ? {...row.lifecycle, cleanupUnresolved, failureReason}
                : row.lifecycle,
            sessionHealth     = SourceHealth.mapFleetSessionHealth(lifecycle, row.sources);

        const
            authRequired           = typeof row.authRequired === 'boolean'
                ? row.authRequired
                : (row.lifecycle?.authRequired === true || row.lifecycle?.state === 'login' ? true : undefined),
            pendingPermissionCount = Number.isInteger(row.pendingPermissionCount)
                ? row.pendingPermissionCount
                : (Number.isInteger(row.pendingPermissions) ? row.pendingPermissions : undefined);

        return {
            agentId    : row.id,
            authMode   : row.authMode ?? null,
            ...(authRequired !== undefined ? {authRequired} : {}),
            avatarUrl  : row.avatarUrl ?? null,
            displayName: row.displayName ?? null,
            ...(pendingPermissionCount !== undefined ? {pendingPermissionCount} : {}),
            // the resident's MAILBOX identity authority, preserved from the DTO — the registry id
            // is a Fleet key (`vega`), a mailbox subject is an AgentIdentity node id
            // (`@neo-opus-vega`); comparing the wrong kind would never match, or match the wrong
            // resident. `null` = no identity authority: an honest "cannot verify"
            githubUsername: row.githubUsername ?? null,
            engineTag     : row.engineTag ?? null,
            family        : row.family ?? null,
            // the launch-side facts the card's clone-path line reads: the harness key as the
            // registry holds it, and the working repository the Fleet derived before any launch.
            // `repoStatus` is null on a row the repo producer did not cover — honest null, no line
            harnessType: row.harnessType ?? null,
            repoSlug   : row.repoStatus?.repoSlug ?? null,
            repoPath   : row.repoStatus?.repoPath ?? null,
            repoStatus : row.repoStatus ?? null,
            // the last start's outcome per other repository, from the Fleet's launch record
            repoOutcomes       : row.repoOutcomes ?? null,
            // each checkout's dependency row from the latest start that reached its install
            dependencyOutcomes : row.dependencyOutcomes ?? null,
            // the commit identity the last start resolved, from the same record
            gitIdentity        : row.gitIdentity ?? null,
            // what the last start found of the declared model in the harness's catalog, from the same record
            seatModel          : row.seatModel ?? null,
            // the model and effort a Codex seat's config is set to now
            harnessSettings    : row.harnessSettings ?? null,
            // where a running desktop seat's session opened, from the same record
            sessionFolder        : row.sessionFolder ?? null,
            // why a supervised seat exited without a Stop from Fleet Manager
            exitReason           : row.exitReason ?? null,
            launchAdmission      : row.launchAdmission ?? null,
            nativeWakeSetup       : row.nativeWakeSetup ?? null,
            runtimeGeneration        : row.runtimeGeneration ?? null,
            installedGeneration      : row.installedGeneration ?? null,
            nextRuntimeGeneration    : row.nextRuntimeGeneration ?? null,
            harnessGeneration        : row.harnessGeneration ?? null,
            selectedHarnessGeneration: row.selectedHarnessGeneration ?? null,
            harnessUpdateAvailable   : row.harnessUpdateAvailable === true,
            windowPlacement          : row.windowPlacement ?? null,
            windowTarget             : row.windowTarget ?? null,
            mcpSettings          : row.agent && row.agent.id === row.id && Object.hasOwn(row.agent, 'mcpServers')
                ? {forge: row.agent.forge, mcpServers: row.agent.mcpServers} : null,
            launchable         : row.launchable ?? null,
            openLaneCount      : row.openLaneCount ?? null,
            laneLine           : row.laneLine ?? null,
            laneClaimedAt      : row.laneClaimedAt ?? null,
            lastActivityAt     : row.lastActivityAt ?? null,
            participationStatus: row.participationStatus ?? null,
            // the operator's reason and date for that status, and whether the identity node's read answered,
            // from the same presence report; and why Start refuses the seat, in the Fleet's words
            participationReason: row.participationReason ?? null,
            participationSince : row.participationSince ?? null,
            participationRead  : row.participationRead ?? null,
            launchRefusal      : row.launchRefusal ?? null,
            cleanupUnresolved,
            ...(sessionHealth.controlReason ? {controlReason: sessionHealth.controlReason} : {}),
            sources            : sessionHealth.sources,
            state              : sessionHealth.state,
            presence           : row.presence ?? null,
            sleep              : SeatSleep.resolveRowSleep(row, asleepMap),
            throttle           : row.throttle ?? null,
            wake               : row.wake ?? null
        }
    }
}

export default Neo.setupClass(RosterRow);
