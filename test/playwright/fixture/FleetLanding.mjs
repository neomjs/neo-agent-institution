import Base               from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import {isDescriptor}     from '../../../node_modules/neo.mjs/src/core/ConfigSymbols.mjs';
import {installFleetBridge} from '../../../apps/agentos/fleet/installFleetBridge.mjs';
import {
    createFleetWireResponse,
    FLEET_WIRE_RESPONSE_STATES,
    selectFleetWireContract
} from '../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';

/**
 * @summary The tests' fleet landing: loaded INTO the App worker through `Neo.worker.App.loadModule`,
 * it keeps one instance under a fixed id whose reactive configs a spec sets from the page through
 * `Neo.worker.App.setConfigs` — no remote of the App worker lands rows otherwise. A landed roster,
 * activity, or tasks envelope is handed to the cockpit owner's own admission. Roster and activity
 * follow the liveness admission used by their reads; tasks follow `Controller.admitTasks`, which
 * invalidates an older in-flight read, open work follows `Controller.admitOpenWork` the same way, and the shown
 * seat's recent turns `Controller.admitRecentTurns`. Every set lands — the configs compare nothing — so a spec
 * re-lands the same facts at will. Loading the module again (a fresh `t`) finds the instance. A set
 * mailbox is served as the bridge's `fleetActivity`, so the cockpit's own reads page it. Landed
 * definitions replace the Viewport provider's `agentDefinitions` Store, the Accounts view's source. A
 * landed Brain-health answer reaches the owner's `applyBrainHealth`, where the shell's lifecycle answer lands.
 *
 * @see apps/agentos/view/fleet/cockpit/LivenessController.mjs (`admitRoster`, `admitActivity`, `applyBrainHealth`)
 * @see apps/agentos/view/fleet/cockpit/Controller.mjs (`admitTasks`)
 */
class FleetLanding extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.test.FleetLanding'
         * @protected
         */
        className: 'AgentOS.test.FleetLanding',
        /**
         * The roster to land, `{rows}` shaped like the store's records.
         * @member {Object|null} roster_=null
         */
        roster_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * Same-profile roster refresh failure to push through `degradeWiredSurface('grid', ...)`, `{message}`.
         * @member {Object|null} rosterError_=null
         */
        rosterError_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * The activity to land, `{events}` shaped like the stream's snapshot.
         * @member {Object|null} activity_=null
         */
        activity_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * The shell's Brain-health answer to land, `{response}`: `{state, cause: {source, detail}}`.
         * @member {Object|null} brainHealth_=null
         */
        brainHealth_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * One `fleetTasks` envelope to land as the owner's answer.
         * @member {Object|null} tasks_=null
         */
        tasks_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * One `fleetOpenWork` envelope to land as the owner's answer, `{snapshot}`.
         * @member {Object|null} openWork_=null
         */
        openWork_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * One `fleetRecentTurns` envelope to land as the owner's answer for the shown seat, `{snapshot}`.
         * @member {Object|null} recentTurns_=null
         */
        recentTurns_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * A mailbox the cockpit reads, `{events, observers?}` newest first: set, it becomes the bridge's
         * `fleetActivity`. `observers` maps an observer scope to its population, which an observer read pages.
         * @member {Object|null} mailbox_=null
         */
        mailbox_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * Agent definitions to land, `{rows}` shaped like the registry's public definitions.
         * @member {Object|null} definitions_=null
         */
        definitions_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * External peers to land, `{peers, exchanges}` (`fleetSample.mjs`'s `sampleExternalPeers`): served in place of
         * the shell's preload and as the bridge's tagged observer read, then read by the cockpit's own read.
         * @member {Object|null} externalPeers_=null
         */
        externalPeers_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * One `/fleet/probe` plane-admission envelope to land as the owner's answer, `{snapshot}`.
         * @member {Object|null} planeAdmission_=null
         */
        planeAdmission_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * ACP gallery fixture `{catalog, icons?, inspectDetails?, delayCatalog?}` served through
         * `AgentOS.fleet.registryBridge` (`listAcpRegistryAgents`, `inspectAcpRegistryAgent`,
         * `getAcpRegistryIcon`) and pushed into any mounted `AddAgentForm`.
         * @member {Object|null} acpGallery_=null
         */
        acpGallery_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * Resolves a pending delayed `listAcpRegistryAgents` call armed via `acpGallery.delayCatalog`.
         * @member {Boolean|null} releaseAcpGallery_=null
         */
        releaseAcpGallery_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * Seat conversation fixture `{sessionsBySeat, entriesBySession}` served through
         * `AgentOS.fleet.registryBridge` (`listTranscripts`, `readTranscript`, `openSeatStream`).
         * @member {Object|null} seatConversation_=null
         */
        seatConversation_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * Live seat-stream frame `{seatId, event, data, id?}` pushed to a subscribed seat's
         * `openSeatStream` handler (including stale handles to verify switch fencing).
         * @member {Object|null} seatStreamFrame_=null
         */
        seatStreamFrame_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * Stateful Brain window-placement fixture served through `installFleetBridge`,
         * `{rows, displays?, seatTargets?, seatPlacements?, adoptPlan?, applyPlan?, supported?, degraded?, reason?, unsupported?}`.
         * @member {Object|null} seatWindow_=null
         */
        seatWindow_: {[isDescriptor]: true, value: null, isEqual: () => false},
        /**
         * Live host-state patch applied to the active `seatWindow_` server (e.g. disconnecting a monitor
         * or injecting a placement refusal) without clearing persisted targets.
         * @member {Object|null} seatWindowHost_=null
         */
        seatWindowHost_: {[isDescriptor]: true, value: null, isEqual: () => false}
    }

    /**
     * Active and recently closed seat-stream subscribers keyed by `seatId` for test frame pushes.
     * @member {Map<String, Object>} seatStreamSubscribers
     */
    seatStreamSubscribers = new Map()

    /**
     * Recorded `listAcpRegistryAgents` call params on the landed ACP gallery bridge.
     * @member {Array<Object|null>} acpCatalogCalls=[]
     */
    acpCatalogCalls = []
    /**
     * Recorded `inspectAcpRegistryAgent` call params on the landed ACP gallery bridge.
     * @member {Array<Object|null>} acpInspectCalls=[]
     */
    acpInspectCalls = []
    /**
     * Resolver callback for a delayed `listAcpRegistryAgents` promise, or null.
     * @member {Function|null} pendingAcpGalleryResolve=null
     */
    pendingAcpGalleryResolve = null

    /**
     * The params of every read the mailbox answered, in order; `null` for a read that passed none.
     * @member {Array<Object|null>} mailboxReads=[]
     */
    mailboxReads = []
    /**
     * The params of every message read the observed mailbox answered, in order.
     * @member {Object[]} messageReads=[]
     */
    messageReads = []
    /**
     * Recorded transcript, stream, and lifecycle calls served by `serveSeatConversation`.
     * @member {Object} seatConversationStats
     */
    seatConversationStats = {
        openStreamCalls    : [],
        readTranscriptCalls: [],
        startCalls         : [],
        stopCalls          : []
    }
    /**
     * Recorded window-target Fleet wire calls `{method, params}` served by `seatWindow_`.
     * @member {Object[]} seatWindowCalls=[]
     */
    seatWindowCalls = []
    /**
     * Active mutable state backing the `seatWindow_` mock Fleet server.
     * @member {Object|null} seatWindowServer=null
     */
    seatWindowServer = null

    /**
     * @summary The admission a served observer population answers under, shaped as the Brain's.
     * @param {String} scope
     * @returns {Object}
     */
    static observationOf(scope) {
        return {admissionKey: `e2e-${scope}`, clamped: false, planeId: 'plane-e2e', policy: 'team', scope, viewer: '@operator'}
    }

    /**
     * @summary One page of a served observer population, shaped as the Brain's composed answer: its rows, the
     * population's complete count, and the canonical continuation through the A2A slot.
     * @param {Object[]} population Newest first
     * @param {String} scope
     * @param {Object} page `{limit, offset}`
     * @returns {Object}
     */
    static observedPage(population, scope, {limit, offset}) {
        const
            rows = population.slice(offset, offset + limit),
            next = offset + rows.length < population.length ? offset + rows.length : null;

        return {
            capability: {state: 'wired'},
            counts    : [{source: 'memory-core:mailbox', scope: 'total', value: population.length, complete: true, capturedAt: new Date().toISOString()}],
            events    : rows,
            a2a       : {
                observation : FleetLanding.observationOf(scope),
                page        : {limit, nextOffset: next, offset, totalCount: population.length, truncated: next !== null},
                continuation: next === null ? null : {slots: ['a2a'], offset: next}
            }
        }
    }

    /**
     * The mounted cockpit's liveness owner.
     * @member {AgentOS.view.fleet.cockpit.LivenessController} owner
     */
    get owner() {
        const owner = Neo.manager.Component.findFirst('ntype', 'fm-fleet-cockpit')?.getController();

        if (!owner) {
            throw new Error('FleetLanding: no fm-fleet-cockpit with its controller is mounted')
        }

        return owner
    }

    /**
     * The Viewport provider's `setupRun` as plain leaves, for a spec to read from the page through
     * `Neo.worker.App.getConfigs`; `null` while no Viewport holds a provider.
     * @member {Object|null} setupRun
     */
    get setupRun() {
        const provider = Neo.manager.Component.findFirst('className', 'AgentOS.view.Viewport')?.getStateProvider();

        return provider ? Object.fromEntries(['dataRoot', 'decisions', 'manualActions', 'planeId', 'preset', 'runId'].map(key => [key, provider.getData(`setupRun.${key}`)])) : null
    }

    /**
     * @param {Object|null} value
     */
    afterSetAcpGallery(value) {
        value && this.landAcpGallery(value)
    }

    /**
     * @param {Boolean|null} value
     */
    afterSetReleaseAcpGallery(value) {
        if (value && typeof this.pendingAcpGalleryResolve === 'function') {
            const resolve = this.pendingAcpGalleryResolve;

            this.pendingAcpGalleryResolve = null;
            resolve()
        }
    }

    /**
     * @param {Object|null} value
     */
    afterSetActivity(value) {
        value && this.landActivity(value.events)
    }

    /**
     * @param {Object|null} value
     */
    afterSetBrainHealth(value) {
        value && this.owner.applyBrainHealth(value.response)
    }

    /**
     * @param {Object|null} value
     */
    afterSetDefinitions(value) {
        value && this.landDefinitions(value.rows)
    }

    /**
     * @param {Object|null} value
     */
    afterSetExternalPeers(value) {
        value && this.landExternalPeers(value)
    }

    /**
     * @param {Object|null} value
     */
    afterSetMailbox(value) {
        value && this.serveMailbox(value.events, value.observers)
    }

    /**
     * @param {Object|null} value
     */
    afterSetOpenWork(value) {
        value && this.owner.admitOpenWork(value.snapshot)
    }

    /**
     * @param {Object|null} value
     */
    afterSetPlaneAdmission(value) {
        value && this.owner.applyPlaneAdmission(value.snapshot)
    }

    /**
     * @param {Object|null} value
     */
    afterSetRecentTurns(value) {
        value && this.owner.admitRecentTurns(value.snapshot)
    }

    /**
     * @param {Object|null} value
     */
    afterSetRoster(value) {
        value && this.landRoster(value.rows, value.harnessGenerations)
    }

    /**
     * @param {Object|null} value
     */
    afterSetRosterError(value) {
        if (value) {
            const {owner} = this;
            owner.degradeWiredSurface('grid', new Error(value.message || 'roster refresh failed'), owner.getReference('fleet-grid'))
        }
    }

    /**
     * @param {Object|null} value
     */
    afterSetTasks(value) {
        value && this.landTasks(value.snapshot)
    }

    /**
     * @param {Object|null} value
     */
    afterSetSeatConversation(value) {
        value && this.serveSeatConversation(value)
    }

    /**
     * @param {Object|null} value
     */
    afterSetSeatStreamFrame(value) {
        value && this.pushSeatStreamFrame(value)
    }

    /**
     * @param {Object|null} value
     */
    afterSetSeatWindow(value) {
        value && this.landSeatWindow(value)
    }

    /**
     * @param {Object|null} value
     */
    afterSetSeatWindowHost(value) {
        if (value && this.seatWindowServer) {
            if (Object.hasOwn(value, 'displays'))     this.seatWindowServer.displays     = structuredClone(value.displays);
            if (Object.hasOwn(value, 'adoptPlan'))    this.seatWindowServer.adoptPlan    = structuredClone(value.adoptPlan);
            if (Object.hasOwn(value, 'applyPlan'))    this.seatWindowServer.applyPlan    = structuredClone(value.applyPlan);
            if (Object.hasOwn(value, 'currentRects')) Object.assign(this.seatWindowServer.currentRects, structuredClone(value.currentRects));
            if (Object.hasOwn(value, 'placements'))   Object.assign(this.seatWindowServer.placements,   structuredClone(value.placements));
            if (Object.hasOwn(value, 'targets'))      Object.assign(this.seatWindowServer.targets,      structuredClone(value.targets));
            if (Object.hasOwn(value, 'rows'))         this.seatWindowServer.rows         = structuredClone(value.rows);
            if (Object.hasOwn(value, 'supported'))    this.seatWindowServer.supported    = Boolean(value.supported);
            if (Object.hasOwn(value, 'degraded'))     this.seatWindowServer.degraded     = Boolean(value.degraded);
            if (Object.hasOwn(value, 'reason'))       this.seatWindowServer.reason       = value.reason ?? null;
            if (value.reloadRoster)                   this.owner.loadRoster()
        }
    }

    /**
     * @summary Current persisted window targets and placements on the landed `seatWindow_` server.
     * @member {Object|null} seatWindowSnapshot
     */
    get seatWindowSnapshot() {
        return this.seatWindowServer ? {
            placements: structuredClone(this.seatWindowServer.placements),
            targets   : structuredClone(this.seatWindowServer.targets)
        } : null
    }

    /**
     * @summary Wires `listAcpRegistryAgents`, `inspectAcpRegistryAgent`, and `getAcpRegistryIcon`
     * onto `AgentOS.fleet.registryBridge` from a test-owned catalog + inspect + icon map. When
     * `delayCatalog` is false, also pushes the catalog into any already-mounted `AddAgentForm`.
     * @param {Object} data
     * @param {Object} data.catalog `listAcpRegistryAgents` envelope (`{agents, fetchedAt, source, stale, lastError}`)
     * @param {Boolean} [data.delayCatalog=false] Hold `listAcpRegistryAgents` until `releaseAcpGallery` is set
     * @param {Object} [data.icons={}] Map of agentId -> `getAcpRegistryIcon` envelope
     * @param {Object} [data.inspectDetails={}] Map of agentId -> `{sizeBytes, sizeKnown, sourceUrl}`
     */
    landAcpGallery({catalog, delayCatalog = false, icons = {}, inspectDetails = {}} = {}) {
        const
            me       = this,
            bridge   = AgentOS.fleet?.registryBridge,
            byId     = new Map((catalog?.agents ?? []).map(agent => [agent.id, agent])),
            existing = bridge ?? {};

        me.acpCatalogCalls          = [];
        me.acpInspectCalls          = [];
        me.pendingAcpGalleryResolve = null;

        let catalogGate = null;

        if (delayCatalog) {
            catalogGate = new Promise(resolve => {
                me.pendingAcpGalleryResolve = resolve
            })
        }

        (AgentOS.fleet ??= {}).registryBridge = {
            ...existing,
            profileId              : existing.profileId ?? null,
            listAcpRegistryAgents  : async params => {
                me.acpCatalogCalls.push(params ?? null);

                if (catalogGate) {
                    await catalogGate
                }

                return structuredClone(catalog)
            },
            inspectAcpRegistryAgent: async ({agentId, probeSize = false} = {}) => {
                me.acpInspectCalls.push({agentId: agentId ?? null, probeSize: Boolean(probeSize)});

                const agent  = byId.get(agentId),
                      detail = inspectDetails[agentId] ?? {sizeBytes: null, sizeKnown: false, sourceUrl: null};

                return agent
                    ? {
                        agentId  : agent.id,
                        found    : true,
                        ...structuredClone(agent),
                        sizeBytes: probeSize ? detail.sizeBytes : null,
                        sizeKnown: probeSize ? Boolean(detail.sizeKnown) : false,
                        sourceUrl: detail.sourceUrl
                    }
                    : {agentId: agentId ?? '', found: false}
            },
            getAcpRegistryIcon     : async ({agentId} = {}) => {
                const reply = icons[agentId];

                return reply ? structuredClone(reply) : {agentId: agentId ?? '', available: false, reason: 'no-icon'}
            }
        };

        if (!delayCatalog) {
            for (const component of Neo.manager.Component.items) {
                if (component?.ntype === 'fm-add-agent-form' && !component.isDestroyed) {
                    component.applyGalleryCatalog(catalog)
                }
            }
        }
    }

    /**
     * The events, admitted as a wired answer of the bridge in hand.
     * @param {Object[]} events
     */
    landActivity(events) {
        const {owner} = this;

        owner.admitActivity({events, profileId: owner.bridge?.profileId ?? null})
    }

    /**
     * @summary The definitions, as the registry's answer: they replace the provider's
     * `agentDefinitions` Store, which the Accounts list and card read.
     * @param {Object[]} rows
     */
    landDefinitions(rows) {
        const store = Neo.manager.Component.findFirst('className', 'AgentOS.view.Viewport')?.getStateProvider()?.getStore('agentDefinitions');

        if (!store) {
            throw new Error('FleetLanding: no Viewport with an agentDefinitions store is mounted')
        }

        store.data = rows
    }

    /**
     * @summary Serves the declaration in place of the shell's preload (the App worker's `ShellPlane` remote, for the
     * rest of this page) and each alias's newest record as the bridge's tagged observer read, then runs the
     * cockpit's own `loadExternalPeers`, so the rows take the production path from declaration to card.
     * @param {Object} data
     * @param {Object[]} data.peers The declaration, as main answers it.
     * @param {Object} [data.exchanges={}] Alias → the newest compact record row.
     * @returns {Promise<Object[]|null>}
     */
    landExternalPeers({exchanges = {}, peers}) {
        const
            {owner} = this,
            bridge  = AgentOS.fleet?.registryBridge;

        Neo.ns('Neo.main.addon.ShellPlane', true).externalPeers = async () => ({peers});

        (AgentOS.fleet ??= {}).registryBridge = {
            ...bridge,
            profileId         : bridge?.profileId ?? null,
            fleetMailboxMirror: async ({taggedConcepts = []}) => {
                const row = exchanges[taggedConcepts.find(tag => tag.startsWith('external-peer:'))?.slice('external-peer:'.length)];

                return {messages: row ? [row] : [], totalCount: row ? 1 : 0, truncated: false}
            }
        };

        return owner.loadExternalPeers()
    }

    /**
     * @summary Installs a real `installFleetBridge` backed by a stateful in-memory Brain wire
     * responder for the four seat-window verbs plus `fleetRoster`, then reloads the cockpit roster.
     * @param {Object} config
     */
    landSeatWindow(config = {}) {
        const
            me     = this,
            server = {
                adoptPlan   : structuredClone(config.adoptPlan ?? {}),
                applyPlan   : structuredClone(config.applyPlan ?? {}),
                clockMs     : Date.parse('2027-01-02T03:00:00.000Z'),
                currentRects: structuredClone(config.currentRects ?? {}),
                degraded    : Boolean(config.degraded),
                displays    : structuredClone(config.displays ?? []),
                placements  : structuredClone(config.seatPlacements ?? {}),
                reason      : config.reason ?? null,
                rows        : structuredClone(config.rows ?? []),
                supported   : config.supported !== false,
                targets     : structuredClone(config.seatTargets ?? {}),
                unsupported : Boolean(config.unsupported)
            };

        me.seatWindowCalls  = [];
        me.seatWindowServer = server;

        const
            desktopHarnesses = new Set(['antigravity', 'claude-desktop', 'codex-desktop']),
            nextIso          = () => new Date((server.clockMs += 1000)).toISOString(),
            wireDisplay      = display => ({
                ...structuredClone(display),
                displayId: display.displayId == null ? null : String(display.displayId)
            }),
            toDesktopRect    = (relRect, display) => {
                const area   = display?.workArea ?? display?.bounds ?? {x: 0, y: 0, width: 1728, height: 1117},
                      width  = Math.min(Math.round(relRect.width), area.width),
                      height = Math.min(Math.round(relRect.height), area.height),
                      x      = area.x + Math.max(0, Math.min(Math.round(relRect.x), area.width - width)),
                      y      = area.y + Math.max(0, Math.min(Math.round(relRect.y), area.height - height));

                return {x, y, width, height}
            },
            sameRect         = (a, b) => Boolean(a && b) && ['x', 'y', 'width', 'height'].every(key => Math.round(a[key]) === Math.round(b[key])),
            buildState       = agentId => {
                const row = server.rows.find(entry => entry.id === agentId);

                if (!row) {
                    return {status: 'rejected', reason: `Unknown agent '${agentId}'.`}
                }

                if (!desktopHarnesses.has(row.harnessType)) {
                    return {
                        agentId,
                        supported      : false,
                        reason         : 'This seat does not have a managed desktop window.',
                        displays       : [],
                        target         : null,
                        lastCaptured   : null,
                        windowPlacement: null
                    }
                }

                return {
                    agentId,
                    supported      : server.supported,
                    ...(server.degraded ? {degraded: true} : {}),
                    ...(server.reason   ? {reason: server.reason} : {}),
                    displays       : server.displays.map(wireDisplay),
                    target         : structuredClone(server.targets[agentId] ?? null),
                    lastCaptured   : null,
                    windowPlacement: structuredClone(server.placements[agentId] ?? null)
                }
            },
            fetchImpl        = async (_url, init) => {
                const
                    request   = JSON.parse(init.body),
                    selection = selectFleetWireContract(request.protocol),
                    ok        = result => ({
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {
                            protocol: selection.protocol,
                            result
                        })
                    }),
                    unsupported = method => ({
                        json: async () => createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.unsupportedMethod, {
                            error   : `fleet: method '${method}' is not on the control surface`,
                            protocol: selection.protocol
                        })
                    });

                if (['getSeatWindowState', 'setSeatWindowTarget', 'adoptSeatWindowTarget', 'applySeatWindowTarget'].includes(request.method)) {
                    me.seatWindowCalls.push({method: request.method, params: structuredClone(request.params ?? null)});

                    if (server.unsupported) {
                        return unsupported(request.method)
                    }
                }

                switch (request.method) {
                    case 'fleetRoster':
                        return ok({
                            rows: server.rows.map(row => ({
                                ...structuredClone(row),
                                windowPlacement: structuredClone(server.placements[row.id] ?? null),
                                windowTarget   : structuredClone(server.targets[row.id] ?? null)
                            }))
                        });

                    case 'getSeatWindowState':
                        return ok(buildState(request.params?.agentId));

                    case 'adoptSeatWindowTarget': {
                        const
                            agentId = request.params?.agentId,
                            row     = server.rows.find(entry => entry.id === agentId),
                            plan    = server.adoptPlan[agentId];

                        if (plan?.refused) {
                            return ok({
                                status : plan.status ?? 'refused',
                                reason : plan.reason,
                                agentId,
                                target : structuredClone(server.targets[agentId] ?? null)
                            })
                        }

                        if (!server.supported) {
                            return ok({
                                status : 'unavailable',
                                reason : server.reason ?? 'Window placement is not supported on linux.',
                                agentId,
                                target : structuredClone(server.targets[agentId] ?? null)
                            })
                        }

                        if (row?.lifecycle?.state !== 'running') {
                            return ok({
                                status : 'refused',
                                reason : 'The seat is not running.',
                                agentId,
                                target : structuredClone(server.targets[agentId] ?? null)
                            })
                        }

                        const
                            display = server.displays.find(d => d.displayUuid === plan?.displayUuid) ?? server.displays[0] ?? null;

                        if (!display) {
                            return ok({
                                status : 'refused',
                                reason : 'Could not match the window to a connected display.',
                                agentId,
                                target : structuredClone(server.targets[agentId] ?? null)
                            })
                        }

                        const relRect = structuredClone(plan?.rect ?? {x: 80, y: 60, width: 1120, height: 780});

                        server.targets[agentId] = {
                            displayUuid: display.displayUuid,
                            rect       : relRect,
                            setAt      : plan?.setAt ?? nextIso()
                        };
                        server.currentRects[agentId] = toDesktopRect(relRect, display);

                        return ok({status: 'adopted', ...buildState(agentId)})
                    }

                    case 'applySeatWindowTarget': {
                        const
                            agentId = request.params?.agentId,
                            row     = server.rows.find(entry => entry.id === agentId),
                            target  = structuredClone(server.targets[agentId] ?? null),
                            plan    = server.applyPlan[agentId],
                            nowIso  = nextIso();

                        if (!target) {
                            return ok({
                                state      : 'refused',
                                source     : 'target',
                                reason     : 'No saved window target is set for this seat.',
                                displayUuid: null,
                                target     : null,
                                rect       : null,
                                at         : nowIso
                            })
                        }

                        if (row?.lifecycle?.state !== 'running') {
                            const placement = {
                                state      : 'refused',
                                source     : 'target',
                                reason     : 'The seat is not running.',
                                displayUuid: target.displayUuid,
                                rect       : null,
                                at         : nowIso
                            };

                            server.placements[agentId] = placement;

                            return ok({...placement, target})
                        }

                        if (plan?.refused) {
                            const placement = {
                                state      : plan.state ?? 'refused',
                                source     : 'target',
                                reason     : plan.reason,
                                displayUuid: target.displayUuid,
                                rect       : null,
                                at         : nowIso
                            };

                            server.placements[agentId] = placement;

                            return ok({...placement, target})
                        }

                        const matched = server.displays.find(d => d.displayUuid === target.displayUuid);

                        if (!matched) {
                            const placement = {
                                state      : 'refused',
                                source     : 'target',
                                reason     : 'The target display is not currently connected.',
                                displayUuid: target.displayUuid,
                                rect       : null,
                                at         : nowIso
                            };

                            server.placements[agentId] = placement;

                            return ok({...placement, target})
                        }

                        const
                            desktopRect  = toDesktopRect(target.rect, matched),
                            alreadyThere = plan?.alreadyThere === true
                                || (plan?.alreadyThere !== false && sameRect(server.currentRects[agentId], desktopRect)),
                            placement    = {
                                state      : alreadyThere ? 'kept' : 'applied',
                                source     : 'target',
                                reason     : null,
                                displayUuid: target.displayUuid,
                                rect       : desktopRect,
                                at         : nowIso
                            };

                        server.currentRects[agentId] = desktopRect;
                        server.placements[agentId]   = placement;

                        return ok({...placement, target})
                    }

                    case 'setSeatWindowTarget': {
                        const agentId = request.params?.agentId;

                        server.targets[agentId] = request.params?.target
                            ? {...structuredClone(request.params.target), setAt: nextIso()}
                            : null;

                        return ok({status: 'accepted', ...buildState(agentId)})
                    }

                    case 'fleetOpenWork':
                        return ok({state: 'ok', coverage: 'complete', seats: {}});

                    case 'fleetActivity':
                        return ok({capability: {state: 'wired'}, counts: [], events: []});

                    case 'readPublishSwitches':
                        return ok({status: 'not-wired'});

                    default:
                        return ok([])
                }
            };

        installFleetBridge({
            bearerToken: 'A'.repeat(43),
            fetchImpl,
            profileId  : 'e2e-seat-window',
            selected   : true,
            url        : 'http://127.0.0.1:9191/fleet'
        });

        return me.owner.loadRoster()
    }

    /**
     * The rows (and optional harnessGenerations), admitted as an answer of the bridge in hand.
     * @param {Object[]} rows
     * @param {Object[]|null} [harnessGenerations]
     */
    landRoster(rows, harnessGenerations) {
        const {owner} = this;

        owner.admitRoster({harnessGenerations, profileId: owner.bridge?.profileId ?? null, rows})
    }

    /**
     * @summary Land a task envelope or an explicit unobserved state through the cockpit owner.
     * @param {Object|null} snapshot
     */
    landTasks(snapshot) {
        this.owner.admitTasks(snapshot)
    }

    /**
     * @summary Serves the events as the bridge's one verb: each read answers, wired, the page at its `offset`,
     * so the live read (no params) gets the newest page and an older-page read the rows below. With
     * `observers`, an observer read pages its scope's population instead ({@link #observedPage}), and the
     * bridge answers its message reads in full under the same admission. The cockpit guards every other verb,
     * so they stay absent.
     * @param {Object[]} events Newest first.
     * @param {Object|null} [observers=null] Observer scope → population, newest first
     */
    serveMailbox(events, observers = null) {
        const me = this;

        me.mailboxReads = [];
        me.messageReads = [];

        (AgentOS.fleet ??= {}).registryBridge = {
            profileId    : me.owner.bridge?.profileId ?? null,
            fleetActivity: async params => {
                const {limit = 50, observer, offset = 0} = params ?? {};

                me.mailboxReads.push(params ?? null);

                return observer && observers
                    ? FleetLanding.observedPage(observers[observer.scope] ?? [], observer.scope, {limit, offset})
                    : {capability: {state: 'wired'}, counts: [], events: events.slice(offset, offset + limit)}
            },
            ...(observers && {
                fleetOwnMessage: async params => {
                    const row = Object.values(observers).flat().find(event => event.payload?.messageId === params.messageId);

                    me.messageReads.push(params);

                    return row
                        ? {...row.payload, body: `the words of ${row.payload.subject}`, observation: FleetLanding.observationOf(params.observer?.scope)}
                        : {reason: 'no such message', status: 'rejected'}
                }
            })
        }
    }

    /**
     * @summary Wires `listTranscripts`, `readTranscript`, and `openSeatStream` (plus optional
     * stateful `fleetRoster`, `startAgent`, and `stopAgent` lifecycle support when `rosterRows` is
     * supplied) onto `AgentOS.fleet.registryBridge` from a test-owned session + transcript entry map.
     * @param {Object} data
     * @param {Object<String, Object[]>} [data.sessionsBySeat={}]
     * @param {Object<String, Object[]>} [data.entriesBySession={}]
     * @param {Object<String, Number>}   [data.failTranscriptOnce={}]
     * @param {Object[]|null}            [data.rosterRows=null]
     * @param {Object<String, Object>}   [data.startRefusals={}]
     * @param {Object<String, Object>}   [data.stopEntriesBySeat={}]
     */
    serveSeatConversation({
        entriesBySession   = {},
        failTranscriptOnce = {},
        rosterRows         = null,
        sessionsBySeat     = {},
        startRefusals      = {},
        stopEntriesBySeat  = {}
    } = {}) {
        const
            me                   = this,
            existing             = AgentOS.fleet?.registryBridge ?? {},
            failCount            = {...failTranscriptOnce},
            liveEntriesBySession = structuredClone(entriesBySession),
            liveRows             = Array.isArray(rosterRows) ? structuredClone(rosterRows) : null,
            liveSessionsBySeat   = structuredClone(sessionsBySeat),
            pendingStopEntries   = structuredClone(stopEntriesBySeat),
            refusalState         = Object.fromEntries(Object.entries(startRefusals).map(([id, cfg]) => [
                id,
                typeof cfg === 'string'
                    ? {count: 1, lifecycleFailure: false, reason: cfg}
                    : {count: cfg?.count ?? 1, lifecycleFailure: Boolean(cfg?.lifecycleFailure), reason: cfg?.reason ?? 'Start refused by Fleet'}
            ]));

        me.seatStreamSubscribers.clear();
        me.seatConversationStats = {
            openStreamCalls    : [],
            readTranscriptCalls: [],
            startCalls         : [],
            stopCalls          : []
        };

        (AgentOS.fleet ??= {}).registryBridge = {
            ...existing,
            profileId      : existing.profileId ?? null,
            ...(liveRows ? {
                fleetRoster: async () => ({rows: structuredClone(liveRows)}),
                startAgent : async param => {
                    const
                        agentId = typeof param === 'string' ? param : param?.agentId,
                        row     = liveRows.find(entry => entry.id === agentId);

                    me.seatConversationStats.startCalls.push(agentId);

                    if (refusalState[agentId]?.count > 0) {
                        const refusal = refusalState[agentId];

                        refusal.count--;

                        if (refusal.lifecycleFailure && row) {
                            row.lifecycle = {
                                confidence   : row.lifecycle?.confidence ?? 'observed',
                                failureReason: refusal.reason,
                                source       : row.lifecycle?.source ?? 'fleet:runtimeStatus',
                                state        : 'failed'
                            };
                            return {id: agentId, state: 'failed'}
                        }

                        return {reason: refusal.reason, status: 'rejected'}
                    }

                    if (row) {
                        row.lifecycle     = {
                            confidence: row.lifecycle?.confidence ?? 'observed',
                            source    : row.lifecycle?.source ?? 'fleet:runtimeStatus',
                            state     : 'running'
                        };
                        row.exitReason    = null;
                        row.failureReason = null
                    }

                    return {id: agentId, state: 'running'}
                },
                stopAgent  : async param => {
                    const agentId = typeof param === 'string' ? param : param?.agentId;

                    me.seatConversationStats.stopCalls.push(agentId);

                    const queued = pendingStopEntries[agentId];

                    if (queued) {
                        const batch = Array.isArray(queued) ? queued.shift() : queued;

                        if (!Array.isArray(queued)) delete pendingStopEntries[agentId];

                        if (batch?.sessionId && Array.isArray(batch.entries) && batch.entries.length > 0) {
                            const target = liveEntriesBySession[batch.sessionId] ??= [];

                            target.push(...batch.entries);

                            const seatSessions = liveSessionsBySeat[agentId] ??= [];

                            if (!seatSessions.some(session => session.sessionId === batch.sessionId)) {
                                seatSessions.unshift({sessionId: batch.sessionId, title: batch.title ?? null})
                            }
                        }
                    }

                    const row = liveRows.find(entry => entry.id === agentId);

                    if (row) {
                        row.lifecycle = {
                            confidence: row.lifecycle?.confidence ?? 'observed',
                            source    : row.lifecycle?.source ?? 'fleet:runtimeStatus',
                            state     : 'stopped'
                        }
                    }

                    return {id: agentId, state: 'stopped'}
                }
            } : {}),
            listTranscripts: async ({agentId} = {}) => {
                if (failCount[agentId] && failCount[agentId] > 0) {
                    failCount[agentId]--;
                    throw new Error('Fleet bridge did not answer the transcript request')
                }

                return {
                    agentId,
                    sessions: structuredClone(liveSessionsBySeat[agentId] ?? [])
                }
            },
            readTranscript : async ({agentId, before = null, limit = 100, sessionId} = {}) => {
                me.seatConversationStats.readTranscriptCalls.push({agentId, before, limit, sessionId});

                const all = structuredClone(liveEntriesBySession[sessionId] ?? []);
                let slice;

                if (Number.isInteger(before)) {
                    const earlier = all.filter(entry => entry.seq < before);

                    slice = earlier.slice(-limit);
                    return {
                        agentId,
                        entries : slice,
                        firstSeq: slice[0]?.seq ?? null,
                        hasMore : earlier.length > slice.length,
                        lastSeq : slice.at(-1)?.seq ?? null,
                        sessionId
                    }
                }

                slice = all.slice(-limit);

                return {
                    agentId,
                    entries : slice,
                    firstSeq: slice[0]?.seq ?? null,
                    hasMore : all.length > slice.length,
                    lastSeq : slice.at(-1)?.seq ?? null,
                    sessionId
                }
            },
            openSeatStream : (seatId, {after = 0, onEvent, sessionId = null} = {}) => {
                const sub = {after, closed: false, onEvent, seatId, sessionId};

                me.seatConversationStats.openStreamCalls.push({after, seatId, sessionId});
                me.seatStreamSubscribers.set(seatId, sub);

                return {
                    close() {
                        sub.closed = true
                    }
                }
            }
        };

        if (liveRows) {
            return me.owner.loadRoster()
        }
    }

    /**
     * @summary Pushes one live `{kind: 'seat-stream', ...}` frame to the recorded `openSeatStream`
     * callback for `seatId` (intentionally delivering even after `close()` when `force` is true so
     * specs can prove controller-side fencing against late frames from a departed seat).
     * @param {Object} data
     * @param {String} data.seatId
     * @param {String} data.event
     * @param {*}      [data.data=null]
     * @param {String|null} [data.id=null]
     * @param {Boolean} [data.force=false]
     */
    pushSeatStreamFrame({data = null, event, force = false, id = null, seatId} = {}) {
        const sub = this.seatStreamSubscribers.get(seatId);

        if (!sub || (sub.closed && !force)) return;

        sub.onEvent?.({
            data,
            event,
            id,
            kind      : 'seat-stream',
            receivedAt: Date.now(),
            seatId
        })
    }

    /**
     * @summary The reads the mailbox answered, for a spec to read over the Neural Link.
     * @returns {Array<Object|null>}
     */
    readMailboxReads() {
        return this.mailboxReads
    }
}

export default Neo.setupClass(FleetLanding);

Neo.get('fm-fleet-landing') || Neo.create(FleetLanding, {id: 'fm-fleet-landing'});
