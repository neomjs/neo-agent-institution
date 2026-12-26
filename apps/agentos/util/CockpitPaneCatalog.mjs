import ActivityStream      from '../view/fleet/activity/Container.mjs';
import AgentDetail         from '../view/fleet/detail/Container.mjs';
import Base                from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import CatchUpPane         from '../view/fleet/catchup/Container.mjs';
import CockpitPerspectives from './CockpitPerspectives.mjs';
import FleetGrid           from '../view/fleet/roster/Container.mjs';
import GoldenPathPane      from '../view/fleet/goldenpath/Container.mjs';
import MemoriesPane        from '../view/fleet/memories/Container.mjs';
import OperatorMailbox     from '../view/fleet/mailbox/OperatorContainer.mjs';
import StageWindow         from './StageWindow.mjs';
import TasksPane           from '../view/fleet/tasks/Container.mjs';
import {boundAgentOsBind}  from '../view/fleet/instances/MenuList.mjs';

/**
 * @summary The Fleet Cockpit's dock-pane catalog: static pane metadata, dock-pane descriptor
 * builders, instance-bound pane seed builders, and pure lookup and normalization helpers.
 *
 * Keeps `AgentOS.view.fleet.cockpit.Container` focused on dock-workspace orchestration while
 * preserving one authoritative catalog of pane references, titles, closability, auto-hide
 * posture, provider-hosted store wiring, and rail-preservation policy. Every descriptor builder
 * returns fresh objects so independent cockpit instances never alias mutable bindings or listener
 * maps.
 *
 * @class AgentOS.util.CockpitPaneCatalog
 * @extends Neo.core.Base
 * @singleton
 */
class CockpitPaneCatalog extends Base {
    /**
     * Per-pane instance seed builders keyed by stable dock item id, defined once so
     * {@link #buildPaneSeeds} allocates no closures per lookup.
     * @member {Object<String, Function>} seedBuilders
     * @protected
     * @static
     */
    static seedBuilders = Object.freeze({
        catchUp: ({controller}) => ({
            markOutcome     : controller.catchUpMarkOutcome,
            partitionOptions: controller.buildCatchUpPartitionOptions(),
            snapshot        : controller.catchUpSnapshot
        }),
        detail: ({controller, host}) => ({
            recentTurns     : controller.recentTurnsReader?.snapshot ?? null,
            record          : host.detailRecord,
            rosterObservedAt: controller.rosterObservedAt,
            rosterState     : host.getStateProvider?.()?.getData?.('gridAdapterState') ?? null,
            shellTools      : [host.buildDetailWindowToggle()]
        }),
        fleet: ({host}) => ({
            stageEnabled: !!StageWindow.entryUrl(Neo.windowConfigs?.[host?.windowId] || Neo.config)
        }),
        memories: ({controller, host}) => ({
            activeAgent  : controller.memoriesTarget ?? controller.memoriesSnapshot?.target ?? null,
            drillSession : controller.memoriesDrillSession,
            drillSnapshot: controller.memoriesDrillSnapshot,
            shellTools   : [host.buildMemoriesWindowToggle()],
            snapshot     : controller.memoriesSnapshot
        }),
        operator: ({controller}) => ({
            identityPosture : controller.operatorIdentityPosture,
            recipientOptions: controller.buildOperatorRecipientOptions(),
            record          : controller.operatorRecord,
            snapshot        : controller.operatorSnapshot
        }),
        stream: ({controller}) => ({
            actorDirectory: controller.buildActivityActorDirectory()
        }),
        tasks: ({controller}) => ({
            snapshot: controller.tasksSnapshot
        }),
        wakeRoutes: ({controller}) => ({
            snapshot: controller.wakeRoutesSnapshot
        })
    })

    static config = {
        /**
         * @member {String} className='AgentOS.util.CockpitPaneCatalog'
         * @protected
         */
        className: 'AgentOS.util.CockpitPaneCatalog',
        /**
         * Single authoritative pane definition table keyed by stable dock item id. Every entry
         * pairs static catalog metadata (`autoHidden`, `closable`, `reference`, `title`) with its
         * view module, provider bindings, and string listener map.
         * @member {Object<String, Object>} paneDefinitions
         * @protected
         */
        paneDefinitions: Object.freeze({
            catchUp: Object.freeze({
                autoHidden: false,
                closable  : true,
                listeners : Object.freeze({
                    historyRequest     : 'onCatchUpHistoryRequest',
                    liveSurfaceRequest : 'onCatchUpLiveSurfaceRequest',
                    markCaughtUpRequest: 'onCatchUpMarkRequest'
                }),
                module    : CatchUpPane,
                reference : 'catch-up',
                title     : 'Catch up'
            }),
            defineAgent: Object.freeze({
                autoHidden: true,
                bind      : Object.freeze({...boundAgentOsBind}),
                closable  : true,
                listeners : Object.freeze({agentDefinitionAccepted: 'up.onAgentDefinitionAccepted'}),
                module    : () => import('../view/fleet/instances/AddAgentForm.mjs'),
                reference : 'define-agent',
                title     : 'Add agent'
            }),
            detail: Object.freeze({
                // Eager by contract: the vessel layer adopts and re-adopts this live instance
                // synchronously across park, window, and reattach transitions.
                autoHidden: true,
                bind      : Object.freeze({...boundAgentOsBind, rosterState: data => data.gridAdapterState}),
                closable  : false,
                listeners : Object.freeze({
                    lifecycleIntent : 'onAgentLifecycleIntent',
                    seatRenamed     : 'onSeatRenamed',
                    seatSleepChanged: 'loadRoster'
                }),
                module    : AgentDetail,
                reference : 'agent-detail',
                title     : 'Agent detail'
            }),
            fleet: Object.freeze({
                autoHidden: false,
                bind      : Object.freeze({
                    adapterState      : data => data.gridAdapterState,
                    daemonFault       : data => data.daemonFault,
                    harnessGenerations: data => data.harnessGenerations,
                    openWork          : data => data.openWork,
                    planeAdmission    : data => data.planeAdmission,
                    presenceCapability: data => data.presenceCapability,
                    stageOutcome      : data => data.stageLaunch,
                    store             : 'stores.fleetRoster'
                }),
                closable  : false,
                listeners : Object.freeze({
                    addAgentRequest: 'onAddAgentRequest',
                    agentSelect    : 'onAgentSelect',
                    stageRequest   : 'onStageRequest'
                }),
                module    : FleetGrid,
                reference : 'fleet-grid',
                title     : 'Fleet'
            }),
            goldenPath: Object.freeze({
                autoHidden: false,
                bind      : Object.freeze({envelope: data => data.goldenPathEnvelope}),
                closable  : true,
                listeners : Object.freeze({goldenPathRequest: 'onGoldenPathRequest'}),
                module    : GoldenPathPane,
                reference : 'golden-path',
                title     : 'Golden Path'
            }),
            memories: Object.freeze({
                autoHidden: false,
                closable  : true,
                listeners : Object.freeze({
                    memoriesRequest     : 'onMemoriesRequest',
                    sessionDetailClosed : 'onSessionDetailClosed',
                    sessionDetailRequest: 'onSessionDetailRequest'
                }),
                module    : MemoriesPane,
                reference : 'memories',
                title     : 'Memories'
            }),
            operator: Object.freeze({
                autoHidden: false,
                bind      : Object.freeze({questionCount: data => data.questions}),
                closable  : true,
                listeners : Object.freeze({
                    approvePublishRequest: 'onOperatorApprovePublish',
                    compose              : 'onOperatorCompose',
                    dropPublishRequest   : 'onOperatorDropPublish',
                    editPublishRequest   : 'onOperatorEditPublish',
                    inboxPageRequest     : 'onOperatorInboxPageRequest',
                    markReadRequest      : 'onOperatorMarkRead',
                    messageOpen          : 'onOperatorMessageOpen',
                    openPublishSwitch    : 'onOperatorOpenPublishSwitch',
                    resolveRequest       : 'onOperatorResolve'
                }),
                module    : OperatorMailbox,
                reference : 'operator-mailbox',
                title     : 'Mailbox'
            }),
            perspectives: Object.freeze({
                autoHidden: true,
                bind      : Object.freeze({
                    activePerspective: data => data.dock.perspective.active,
                    perspectives     : data => data.perspectives
                }),
                closable  : true,
                listeners : Object.freeze({perspectiveRequest: 'onPerspectiveRequest'}),
                module    : () => import('../view/fleet/perspectives/Container.mjs'),
                reference : 'perspectives',
                title     : 'Perspectives'
            }),
            stream: Object.freeze({
                autoHidden: false,
                bind      : Object.freeze({
                    adapterState    : data => data.streamAdapterState,
                    counts          : data => data.activityCounts,
                    guidance        : data => data.activityGuidance,
                    historyExhausted: data => data.streamHistoryExhausted,
                    mode            : data => data.activityMode,
                    observation     : data => data.activityObservation,
                    store           : 'stores.fleetActivityEvents'
                }),
                closable  : true,
                listeners : Object.freeze({
                    historyRequest: 'onActivityHistoryRequest',
                    messageOpen   : 'onActivityMessageOpen',
                    modeChange    : 'onActivityModeChange'
                }),
                module    : ActivityStream,
                reference : 'activity-stream',
                title     : 'Activity'
            }),
            tasks: Object.freeze({
                autoHidden: false,
                closable  : true,
                listeners : Object.freeze({tasksRequest: 'onTasksRequest'}),
                module    : TasksPane,
                reference : 'tasks',
                title     : 'Tasks'
            }),
            wakeRoutes: Object.freeze({
                autoHidden: true,
                bind      : Object.freeze({viewerWake: data => data.viewerWake}),
                closable  : true,
                listeners : Object.freeze({wakeRoutesRequest: 'onWakeRoutesRequest'}),
                module    : () => import('../view/fleet/wake/Container.mjs'),
                reference : 'wakeRoutes',
                title     : 'Wake routes'
            })
        }),
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

    /**
     * Canonical declaration order of cockpit pane item ids.
     * @member {String[]} paneOrder
     * @protected
     */
    paneOrder = Object.freeze([
        'fleet',
        'stream',
        'memories',
        'tasks',
        'operator',
        'catchUp',
        'goldenPath',
        'detail',
        'perspectives',
        'defineAgent',
        'wakeRoutes'
    ])
    /**
     * Optional provider-hosted stores wired imperatively per pane (`{itemId: {paneConfig: storeName}}`).
     * Shared by pane seeding and host reconnect so initial start and reload reclaim never drift.
     * @member {Object<String, Object<String, String>>} paneStores
     * @protected
     */
    paneStores = Object.freeze({
        defineAgent: Object.freeze({instanceStore: 'fleetInstances'}),
        detail     : Object.freeze({agentDefinitions: 'agentDefinitions', fleetTenants: 'fleetTenants', instanceStore: 'fleetInstances'}),
        fleet      : Object.freeze({mergeQueueStore: 'fleetAwaitingMerge', peerStore: 'externalPeers'})
    })
    /**
     * Declared rail panes parked by the projection when they leave the tree (returned as the
     * same live instance rather than rebuilt across perspective switches or reveal cycles).
     * @member {String[]} preservedItemIds
     * @protected
     */
    preservedItemIds = Object.freeze(['detail', 'perspectives', 'defineAgent', 'wakeRoutes'])
    /**
     * Panes whose string listeners stay unscoped: the roster resolves through its own
     * controller chain and `defineAgent` walks the component chain (`up.`).
     * @member {String[]} unscopedListenerItemIds
     * @protected
     */
    unscopedListenerItemIds = Object.freeze(['fleet', 'defineAgent'])

    /**
     * @summary Builds one fresh dock-pane component descriptor for a declared `itemId`, or `null`
     * when `itemId` is not in the catalog.
     * @param {String} itemId Stable dock item id from the cockpit pane catalog.
     * @returns {Object|null} Fresh pane descriptor, or `null` for unknown ids.
     */
    buildPaneDescriptor(itemId) {
        let def = typeof itemId === 'string' && Object.hasOwn(this.paneDefinitions, itemId)
            ? this.paneDefinitions[itemId]
            : null;

        if (!def) {
            return null
        }

        let descriptor = {
            module   : def.module,
            header   : {text: def.title},
            reference: def.reference
        };

        if (def.closable === false) {
            descriptor.closable = false
        }

        if (def.autoHidden === true) {
            descriptor.autoHidden = true
        }

        if (def.bind) {
            descriptor.bind = {...def.bind}
        }

        if (def.listeners) {
            descriptor.listeners = {...def.listeners}
        }

        return descriptor
    }

    /**
     * @summary Builds the instance-bound seed config object for a newly materializing pane, or
     * `null` when the pane needs no owner-held seeds.
     * @param {Object} data            Seed resolution inputs.
     * @param {Object} data.controller The cockpit controller holding pane snapshots and builders.
     * @param {Object} data.host       The owning cockpit container (or compatible test double).
     * @param {String} data.itemId     Stable dock item id being materialized.
     * @returns {Object|null} Instance-bound seed properties, or `null`.
     */
    buildPaneSeeds({controller, host, itemId}={}) {
        let builders = this.constructor.seedBuilders,
            builder  = typeof itemId === 'string' && Object.hasOwn(builders, itemId) ? builders[itemId] : null;

        return builder ? builder({controller, host}) : null
    }

    /**
     * @summary Builds the stand-in component descriptor shown in a dock slot while a pane is owned
     * by or pending admission into its own vessel window.
     * @param {Object}      [data={}]        Placeholder descriptor inputs.
     * @param {Object|null} [data.item=null] Persisted dock item record.
     * @param {String}      [data.itemId]    Stable dock item id.
     * @returns {Object} Component config for the vessel stand-in placeholder.
     */
    buildVesselPlaceholder({item=null, itemId}={}) {
        let label = item?.title ?? item?.reference ?? itemId;

        return {
            ntype: 'component',
            cls  : ['fm-pane-placeholder'],
            html : `${label} is open in its own window`
        }
    }

    /**
     * @summary Builds the complete Fleet Cockpit pane catalog keyed by stable dock item id in
     * canonical declaration order. Every call returns fresh descriptors so instances never share
     * mutable bindings or listener maps.
     * @returns {Object<String, Object>} Fresh `panes` config map for `AgentOS.view.fleet.cockpit.Container`.
     */
    declare() {
        let me    = this,
            panes = {};

        for (let itemId of me.paneOrder) {
            panes[itemId] = me.buildPaneDescriptor(itemId)
        }

        return panes
    }

    /**
     * @summary Reverse-looks up the canonical dock item id for a declared pane `reference`.
     * @param {String|null} reference Pane component reference (for example `'agent-detail'`).
     * @returns {String|null} Canonical dock item id, or `null` when unknown.
     */
    findItemIdByReference(reference) {
        if (typeof reference !== 'string') {
            return null
        }

        let me         = this,
            normalized = reference.trim();

        if (!normalized) {
            return null
        }

        for (let itemId of me.paneOrder) {
            if (me.paneDefinitions[itemId]?.reference === normalized) {
                return itemId
            }
        }

        return null
    }

    /**
     * @summary Returns a fresh copy of all declared dock item ids in canonical catalog order.
     * @returns {String[]} Declared dock item ids.
     */
    getPaneIds() {
        return [...this.paneOrder]
    }

    /**
     * @summary Looks up the static metadata projection for one declared dock item id.
     * @param {String|null} itemId Stable dock item id.
     * @returns {{autoHidden: Boolean, closable: Boolean, reference: String, title: String}|null}
     */
    getPaneMetadata(itemId) {
        let def = typeof itemId === 'string' && Object.hasOwn(this.paneDefinitions, itemId)
            ? this.paneDefinitions[itemId]
            : null;

        return def ? {
            autoHidden: def.autoHidden,
            closable  : def.closable,
            reference : def.reference,
            title     : def.title
        } : null
    }

    /**
     * @summary Returns the declared component `reference` for one dock item id, or `null`.
     * @param {String|null} itemId Stable dock item id.
     * @returns {String|null}
     */
    getPaneReference(itemId) {
        return this.getPaneMetadata(itemId)?.reference ?? null
    }

    /**
     * @summary Returns the frozen provider-hosted store mapping for one dock item id, or `null`.
     * @param {String|null} itemId Stable dock item id.
     * @returns {Object<String, String>|null}
     */
    getPaneStores(itemId) {
        return typeof itemId === 'string' && Object.hasOwn(this.paneStores, itemId)
            ? this.paneStores[itemId]
            : null
    }

    /**
     * @summary Returns the declared header title for one dock item id, or `null`.
     * @param {String|null} itemId Stable dock item id.
     * @returns {String|null}
     */
    getPaneTitle(itemId) {
        return this.getPaneMetadata(itemId)?.title ?? null
    }

    /**
     * @summary Checks whether `itemId` is a declared own entry of the cockpit pane catalog.
     * @param {String|null} itemId Candidate dock item id.
     * @returns {Boolean}
     */
    hasPane(itemId) {
        return typeof itemId === 'string' && Object.hasOwn(this.paneDefinitions, itemId)
    }

    /**
     * @summary Checks whether `itemId` is one of the rail-parked panes preserved across projection
     * switches and reveal/hide cycles.
     * @param {String|null} itemId Candidate dock item id.
     * @returns {Boolean}
     */
    isPreservedItemId(itemId) {
        return typeof itemId === 'string' && this.preservedItemIds.includes(itemId)
    }

    /**
     * @summary Normalizes either a declared dock item id or a declared pane `reference` into its
     * canonical dock item id, returning `null` for blank, non-string, or unrecognized values.
     * @param {String|null} value Candidate item id or pane reference.
     * @returns {String|null} Canonical dock item id, or `null`.
     */
    normalizePaneId(value) {
        if (typeof value !== 'string') {
            return null
        }

        let me      = this,
            trimmed = value.trim();

        if (!trimmed) {
            return null
        }

        return me.hasPane(trimmed) ? trimmed : me.findItemIdByReference(trimmed)
    }

    /**
     * @summary Normalizes a restored or captured dock document against the host's declared pane
     * catalog: retires items no longer declared, refuses layouts missing a declared Fleet roster
     * pane, and enforces the declared `fleet.closable` policy without mutating the caller's input.
     * @param {Object}      data          Normalization inputs.
     * @param {Object}      data.document Restored `neo.dock.zone.v1` dock document.
     * @param {Object|null} data.panes    Host's declared pane catalog, or `null` when catalog-free.
     * @returns {{document: Object, errors: String[]}} Normalized document and any refusal errors.
     */
    normalizeRestoredDocument({document, panes}={}) {
        let normalized = panes
            ? CockpitPerspectives.retireUndeclaredItems(document, Object.keys(panes))
            : document;

        if (panes?.fleet) {
            if (!normalized?.items?.fleet) {
                return {
                    document: normalized,
                    errors  : ['This layout has no Fleet roster. Choose Overview, Focus or Review.']
                }
            }

            if (normalized.items.fleet.closable !== panes.fleet.closable) {
                normalized = {
                    ...normalized,
                    items: {
                        ...normalized.items,
                        fleet: {...normalized.items.fleet, closable: panes.fleet.closable}
                    }
                }
            }
        }

        return {document: normalized, errors: []}
    }

    /**
     * @summary Checks whether string listeners on `itemId` require an explicit controller `scope`
     * so vessel-detached panes keep resolving handlers without an ancestor controller chain.
     * @param {String|null} itemId Stable dock item id.
     * @returns {Boolean}
     */
    requiresControllerScope(itemId) {
        return !this.unscopedListenerItemIds.includes(itemId)
    }

    /**
     * @summary Resolves the subset of preserved rail pane ids currently present in `dockModel`.
     * @param {Object|null} dockModel Committed `neo.dock.zone.v1` dock document.
     * @returns {String[]} Preserved dock item ids present in `dockModel.items`.
     */
    resolvePreservedItemIds(dockModel) {
        return this.preservedItemIds.filter(itemId => dockModel?.items?.[itemId])
    }

    /**
     * @summary Applies instance-bound pane stores, owner-held seeds, and explicit controller
     * listener scoping onto a fresh plain-object pane config candidate. Live instances (parked or
     * projected) and non-object candidates pass through untouched.
     * @param {Object}                    data           Seeding inputs.
     * @param {Object|Neo.component.Base} data.candidate Engine-resolved pane config or live instance.
     * @param {Object}                    data.host      Owning cockpit container (or compatible test double).
     * @param {String}                    data.itemId    Stable dock item id.
     * @returns {Object|Neo.component.Base} The seeded candidate or untouched live instance.
     */
    seedCandidate({candidate, host, itemId}={}) {
        if (!candidate || candidate.constructor !== Object) {
            return candidate
        }

        let me         = this,
            controller = host.getController(),
            paneStores = host.resolvePaneStores(itemId),
            seeds      = me.buildPaneSeeds({controller, host, itemId});

        (paneStores || seeds) && Object.assign(candidate, paneStores, seeds);

        if (candidate.listeners && me.requiresControllerScope(itemId)) {
            candidate.listeners = {...candidate.listeners, scope: controller}
        }

        return candidate
    }
}

export default Neo.setupClass(CockpitPaneCatalog);
