import ActivityStream      from '../view/fleet/activity/Container.mjs';
import AgentDetail         from '../view/fleet/detail/Container.mjs';
import Base                from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import CatchUpPane         from '../view/fleet/catchup/Container.mjs';
import CockpitPerspectives from './CockpitPerspectives.mjs';
import ConversationPane    from '../view/fleet/conversation/Container.mjs';
import FleetGrid           from '../view/fleet/roster/Container.mjs';
import GoldenPathPane      from '../view/fleet/goldenpath/Container.mjs';
import MemoriesPane        from '../view/fleet/memories/Container.mjs';
import OperatorMailbox     from '../view/fleet/mailbox/OperatorContainer.mjs';
import StageWindow         from './StageWindow.mjs';
import TasksPane           from '../view/fleet/tasks/Container.mjs';
import {boundAgentOsBind}  from '../view/fleet/instances/MenuList.mjs';

/**
 * @summary The Fleet Cockpit's dock-pane catalog: declared pane configs, instance-bound pane
 * seed builders, vessel stand-in descriptors, restored-document catalog normalization, and
 * rail-preservation policy.
 *
 * Keeps `AgentOS.view.fleet.cockpit.Container` focused on dock-workspace orchestration while
 * preserving one authoritative catalog of pane configs, provider-hosted store wiring, and
 * rail-preservation policy. {@link #declare} returns fresh literal objects on every call so
 * independent cockpit instances never alias mutable bindings or listener maps.
 *
 * @class AgentOS.util.CockpitPaneCatalog
 * @extends Neo.core.Base
 * @singleton
 */
class CockpitPaneCatalog extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.CockpitPaneCatalog'
         * @protected
         */
        className: 'AgentOS.util.CockpitPaneCatalog',
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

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
     * Declared rail panes parked by the projection when they leave the tree — kept and returned
     * as the same live instance rather than rebuilt across perspective switches or reveal/hide
     * cycles: the rail's inspector and invoked tools. The south reading surfaces rematerialize
     * from their seeds instead: their engine grids repaint the row pool they last painted when a
     * parked pane remounts after its store emptied (grid remount, defect-noted), so until that
     * lands a closed reading surface is rebuilt on reopen and seeded by {@link #seedCandidate}.
     * The engine merges the tear-out owner's held panes separately, so a vesseled pane stays
     * preserved regardless.
     * @member {String[]} preservedItemIds
     * @protected
     */
    preservedItemIds = Object.freeze(['detail', 'perspectives', 'defineAgent', 'wakeRoutes'])
    /**
     * Panes whose string listeners stay unscoped: the roster's intents resolve through its own
     * controller chain and `defineAgent` walks the component chain (`up.`).
     * @member {String[]} unscopedListenerItemIds
     * @protected
     */
    unscopedListenerItemIds = Object.freeze(['fleet', 'defineAgent'])

    /**
     * @summary Builds the instance-bound seed config object for a newly materializing pane, or
     * `null` when the pane needs no owner-held seeds.
     * @param {Object} [data={}]       Seed resolution inputs.
     * @param {Object} data.controller The cockpit controller holding pane snapshots and builders.
     * @param {Object} data.host       The owning cockpit container (or compatible test double).
     * @param {String} data.itemId     Stable dock item id being materialized.
     * @returns {Object|null} Instance-bound seed properties, or `null`.
     */
    buildPaneSeeds({controller, host, itemId}={}) {
        switch (itemId) {
            case 'fleet':
                return {stageEnabled: !!StageWindow.entryUrl(Neo.windowConfigs?.[host?.windowId] || Neo.config)};
            case 'stream':
                return {actorDirectory: controller.buildActivityActorDirectory()};
            case 'conversation':
                return {record: host.detailRecord};
            case 'detail':
                // Destination scalars stay live through the pane binding; the selected resident is
                // OWNER-held so a pane created from true absence never drops the selection; the return
                // verb (away phases only) is SHELL-owned config through the `shellTools` slot
                return {
                    // the owner-held recent-turns answer: a pane projected after the read landed shows
                    // the seat's stream at once instead of waiting for the next cadence pass
                    recentTurns     : controller.recentTurnsReader?.snapshot ?? null,
                    record          : host.detailRecord,
                    // the roster admission instant the owner holds: a pane projected after the
                    // roster landed ages its roster-read panes from the real observation
                    rosterObservedAt: controller.rosterObservedAt,
                    rosterState     : host.getStateProvider?.()?.getData?.('gridAdapterState') ?? null,
                    shellTools      : [host.buildDetailWindowToggle()]
                };
            case 'operator':
                return {
                    identityPosture : controller.operatorIdentityPosture,
                    recipientOptions: controller.buildOperatorRecipientOptions(),
                    record          : controller.operatorRecord,
                    snapshot        : controller.operatorSnapshot
                };
            case 'catchUp':
                return {
                    markOutcome     : controller.catchUpMarkOutcome,
                    partitionOptions: controller.buildCatchUpPartitionOptions(),
                    snapshot        : controller.catchUpSnapshot
                };
            case 'memories':
                // the selected target travels WITH the snapshot (one coherent state key), so a
                // rematerialized pane never shows cards no selection points at; the target is the
                // roster SELECTION's write-through ({@link AgentOS.view.fleet.cockpit.Controller#applySelection}),
                // the cockpit's one picker
                return {
                    activeAgent  : controller.memoriesTarget ?? controller.memoriesSnapshot?.target ?? null,
                    drillSession : controller.memoriesDrillSession,
                    drillSnapshot: controller.memoriesDrillSnapshot,
                    shellTools   : [host.buildMemoriesWindowToggle()],
                    snapshot     : controller.memoriesSnapshot
                };
            case 'wakeRoutes':
                return {snapshot: controller.wakeRoutesSnapshot};
            case 'tasks':
                return {snapshot: controller.tasksSnapshot};
            default:
                return null
        }
    }

    /**
     * @summary Builds the stand-in component descriptor shown in a dock slot while a vesseled
     * item's live pane is owner-held (mid-gesture, mid-admission, or adopted into its window), so
     * a preset restore or NL addTab re-treeing the item while away never steals or duplicates the
     * instance; the engine's return hands the same live pane back when the vessel dies.
     * @param {Object}      [data={}]        Placeholder descriptor inputs.
     * @param {Object|null} [data.item=null] Persisted dock item record.
     * @param {String}      [data.itemId]    Stable dock item id.
     * @returns {Object} Component config for the vessel stand-in placeholder.
     */
    buildVesselPlaceholder({item=null, itemId}={}) {
        return {
            ntype: 'component',
            cls  : ['fm-pane-placeholder'],
            html : `${item?.title ?? item?.reference ?? itemId} is open in its own window`
        }
    }

    /**
     * @summary Returns the cockpit's declared pane catalog: one component config per stable dock
     * item id. The engine lowers the catalog fields (`reference`, `header.text` → `title`,
     * `autoHidden`) into the dock document, instantiates a pane the first time the projection
     * needs it, and parks one that leaves the tree (a released reveal, a perspective switch) —
     * returned, never re-created. `reference` is the record's own name, lowered onto the pane.
     *
     * Static by construction: modules, provider bindings and string handlers. Every call returns
     * fresh literal objects so independent cockpit instances never share mutable bindings or
     * listener maps. What a pane needs only at its FIRST creation is instance-bound and joins
     * through {@link #seedCandidate}.
     * @returns {Object<String, Object>} Fresh `panes` config map for `AgentOS.view.fleet.cockpit.Container`.
     */
    declare() {
        return {
            fleet: {
                module   : FleetGrid,
                closable : false,
                header   : {text: 'Fleet'},
                reference: 'fleet-grid',
                bind     : {
                    adapterState      : data => data.gridAdapterState,
                    daemonFault       : data => data.daemonFault,
                    harnessGenerations: data => data.harnessGenerations,
                    openWork          : data => data.openWork,
                    planeAdmission    : data => data.planeAdmission,
                    presenceCapability: data => data.presenceCapability,
                    stageOutcome      : data => data.stageLaunch,
                    store             : 'stores.fleetRoster'
                },
                // the bootstrap CTA (an empty fleet's path to its first agent) and the selection
                // seam's drill (the roster controller wrote the provider truth pair; this listener
                // drives the detail reveal)
                listeners: {addAgentRequest: 'onAddAgentRequest', agentSelect: 'onAgentSelect', stageRequest: 'onStageRequest'}
            },
            stream: {
                module   : ActivityStream,
                header   : {text: 'Activity'},
                reference: 'activity-stream',
                bind     : {
                    adapterState    : data => data.streamAdapterState,
                    counts          : data => data.activityCounts,
                    guidance        : data => data.activityGuidance,
                    historyExhausted: data => data.streamHistoryExhausted,
                    mode            : data => data.activityMode,
                    observation     : data => data.activityObservation,
                    store           : 'stores.fleetActivityEvents'
                },
                listeners: {historyRequest: 'onActivityHistoryRequest', messageOpen: 'onActivityMessageOpen', modeChange: 'onActivityModeChange'}
            },
            conversation: {
                module   : ConversationPane,
                header   : {text: 'Conversation'},
                listeners: {lifecycleIntent: 'onAgentLifecycleIntent'},
                reference: 'seat-conversation'
            },
            // south reading surfaces: per-agent session-summary recall, the WHAT axis of mission
            // control, the operator's own mailbox + compose surface, and the historical Bird-View
            // complement to the bounded Activity stream — resident tabs beside it, never rail-squeezed
            memories: {
                module   : MemoriesPane,
                header   : {text: 'Memories'},
                reference: 'memories',
                listeners: {
                    memoriesRequest     : 'onMemoriesRequest',
                    sessionDetailClosed : 'onSessionDetailClosed',
                    sessionDetailRequest: 'onSessionDetailRequest'
                }
            },
            tasks: {
                module   : TasksPane,
                header   : {text: 'Tasks'},
                reference: 'tasks',
                listeners: {tasksRequest: 'onTasksRequest'}
            },
            operator: {
                module   : OperatorMailbox,
                header   : {text: 'Mailbox'},
                reference: 'operator-mailbox',
                bind     : {questionCount: data => data.questions},
                listeners: {
                    approvePublishRequest: 'onOperatorApprovePublish',
                    compose              : 'onOperatorCompose',
                    dropPublishRequest   : 'onOperatorDropPublish',
                    editPublishRequest   : 'onOperatorEditPublish',
                    inboxPageRequest     : 'onOperatorInboxPageRequest',
                    markReadRequest      : 'onOperatorMarkRead',
                    messageOpen          : 'onOperatorMessageOpen',
                    openPublishSwitch    : 'onOperatorOpenPublishSwitch',
                    resolveRequest       : 'onOperatorResolve'
                }
            },
            catchUp: {
                module   : CatchUpPane,
                header   : {text: 'Catch up'},
                reference: 'catch-up',
                listeners: {
                    historyRequest     : 'onCatchUpHistoryRequest',
                    liveSurfaceRequest : 'onCatchUpLiveSurfaceRequest',
                    markCaughtUpRequest: 'onCatchUpMarkRequest'
                }
            },
            goldenPath: {
                module   : GoldenPathPane,
                header   : {text: 'Golden Path'},
                reference: 'golden-path',
                bind     : {envelope: data => data.goldenPathEnvelope},
                listeners: {goldenPathRequest: 'onGoldenPathRequest'}
            },
            // the inspector and the invoked tools: auto-hidden onto the right edge's rail
            detail: {
                // EAGER by contract: the vessel layer adopts and re-adopts THIS live instance
                // synchronously (park → window → reattach); a lazy module resolves through an async
                // placeholder the vessel flow cannot carry
                module    : AgentDetail,
                autoHidden: true,
                bind      : {...boundAgentOsBind, rosterState: data => data.gridAdapterState},
                // the selection and the pin are its lifecycle; a closed inspector would strand it
                closable  : false,
                header    : {text: 'Agent detail'},
                listeners : {
                    lifecycleIntent        : 'onAgentLifecycleIntent',
                    seatRenamed            : 'onSeatRenamed',
                    seatSleepChanged       : 'loadRoster',
                    seatWindowTargetChanged: 'loadRoster'
                },
                reference : 'agent-detail'
            },
            perspectives: {
                module    : () => import('../view/fleet/perspectives/Container.mjs'),
                autoHidden: true,
                bind      : {
                    activePerspective: data => data.dock.perspective.active,
                    perspectives     : data => data.perspectives
                },
                header    : {text: 'Perspectives'},
                listeners : {perspectiveRequest: 'onPerspectiveRequest'},
                reference : 'perspectives'
            },
            // S5 define-agent (design ruling on record: rail placement, invoked-not-ambient) — the
            // add-agent flow rides the same autoHidden tool chrome as perspectives; the pane answers
            // to the record's own name, the former `add-agent-form` alias is gone with the resolver
            defineAgent: {
                module    : () => import('../view/fleet/instances/AddAgentForm.mjs'),
                autoHidden: true,
                bind      : {...boundAgentOsBind},
                header    : {text: 'Add agent'},
                listeners : {agentDefinitionAccepted: 'up.onAgentDefinitionAccepted'},
                reference : 'define-agent'
            },
            wakeRoutes: {
                module    : () => import('../view/fleet/wake/Container.mjs'),
                autoHidden: true,
                bind      : {viewerWake: data => data.viewerWake},
                header    : {text: 'Wake routes'},
                listeners : {wakeRoutesRequest: 'onWakeRoutesRequest'},
                reference : 'wakeRoutes'
            }
        }
    }

    /**
     * @summary Normalizes a restored or captured dock document against the host's declared pane
     * catalog: retires items no longer declared, refuses layouts missing a declared Fleet roster
     * pane, and enforces the declared `fleet.closable` policy without mutating the caller's input.
     * @param {Object}      [data={}]     Normalization inputs.
     * @param {Object}      data.document Restored `neo.dock.zone.v1` dock document.
     * @param {Object|null} data.panes    Host's declared pane catalog, or `null` when catalog-free.
     * @returns {{document: Object, errors: String[]}} Normalized document and any refusal errors.
     */
    normalizeRestoredDocument({document, panes}={}) {
        // a host without a pane catalog has nothing to retire against, so it keeps every item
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
     * @summary Resolves the subset of preserved rail pane ids currently present in `dockModel`.
     * @param {Object|null} dockModel Committed `neo.dock.zone.v1` dock document.
     * @returns {String[]} Preserved dock item ids present in `dockModel.items`.
     */
    resolvePreservedItemIds(dockModel) {
        return this.preservedItemIds.filter(itemId => dockModel?.items?.[itemId])
    }

    /**
     * @summary Applies the instance-bound half of a declared pane's config onto a fresh
     * plain-object candidate only (a live instance, parked or projected, keeps its own state):
     * the owner-held snapshots a pane reopens on — never a blank claim —, the selected resident,
     * the inspector's stores, the shell-owned window toggles, and the listener scope. The scope
     * is load-bearing: a vesseled pane (click pop-out / gesture tear-out) has no controller above
     * it, so an unscoped string handler resolves dead there (a TypeError per fire). The roster's
     * intents resolve through its own controller chain and `defineAgent` walks the component
     * chain (`up.`), so those two stay unscoped.
     * @param {Object}                    [data={}]      Seeding inputs.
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

        if (candidate.listeners && !me.unscopedListenerItemIds.includes(itemId)) {
            candidate.listeners = {...candidate.listeners, scope: controller}
        }

        return candidate
    }
}

export default Neo.setupClass(CockpitPaneCatalog);
