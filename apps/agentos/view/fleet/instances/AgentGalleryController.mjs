import AcpGalleryFlow      from '../../../util/AcpGalleryFlow.mjs';
import ComponentController from '../../../../../node_modules/neo.mjs/src/controller/Component.mjs';

const ICON_FETCH_CONCURRENCY = 6;

/**
 * @summary Coordinates catalog loading, bounded Fleet icon fetching, filter-as-you-type search,
 * detail inspection, and selection state for {@link AgentOS.view.fleet.instances.AgentGalleryContainer}.
 *
 * All network reads run exclusively through the injected Fleet bridge (`listAcpRegistryAgents`,
 * `inspectAcpRegistryAgent`, `getAcpRegistryIcon`). Every async step is fenced by a monotonic
 * generation counter and liveness guard so stale replies after search changes, catalog reloads, or
 * destroy paint nothing.
 *
 * @class AgentOS.view.fleet.instances.AgentGalleryController
 * @extends Neo.controller.Component
 */
class AgentGalleryController extends ComponentController {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.instances.AgentGalleryController'
         * @protected
         */
        className: 'AgentOS.view.fleet.instances.AgentGalleryController'
    }

    /**
     * Monotonic fence for catalog + icon load generations.
     * @member {Number} catalogGeneration=0
     * @protected
     */
    catalogGeneration = 0
    /**
     * Monotonic fence for per-agent `inspectAcpRegistryAgent` calls.
     * @member {Number} inspectGeneration=0
     * @protected
     */
    inspectGeneration = 0
    /**
     * Last successfully loaded catalog retained in memory if a subsequent refresh fails offline.
     * @member {Object|null} lastKnownCatalog=null
     * @protected
     */
    lastKnownCatalog = null
    /**
     * Agent IDs whose icon fetch has already been queued or resolved in the current generation.
     * @member {Set<String>} loadedIcons
     * @protected
     */
    loadedIcons = new Set()
    /**
     * In-flight background `{refresh: true}` promise triggered after a stale catalog load, or null.
     * @member {Promise<Object>|null} pendingRefresh=null
     * @protected
     */
    pendingRefresh = null

    /**
     * @summary Applies a normalized catalog snapshot onto the store and state provider, then kicks
     * off bounded Fleet icon fetches for agents lacking an inline sanitized icon.
     * @param {Object} rawCatalog Raw or normalized catalog envelope (`{agents, fetchedAt, source, stale, lastError}`)
     * @returns {Number} Count of loaded agent records
     */
    applyCatalog(rawCatalog) {
        let me         = this,
            view       = me.component,
            provider   = view?.getStateProvider(),
            store      = provider?.getStore('acpRegistryAgents'),
            normalized, generation, selectedId, selectedRecord;

        if (!me.isAlive() || !store) {
            return 0
        }

        normalized          = AcpGalleryFlow.normalizeCatalog(rawCatalog);
        generation          = ++me.catalogGeneration;
        me.lastKnownCatalog = normalized;
        me.loadedIcons.clear();

        store.data = normalized.agents;

        selectedId     = provider.getData('selectedAgent.id');
        selectedRecord = selectedId ? store.get(selectedId) : null;

        provider.setData({
            galleryMeta: {
                count      : store.allItems?.getCount?.() ?? store.getCount(),
                fetchedAt  : normalized.fetchedAt,
                filtered   : store.getCount(),
                isOffline  : normalized.isOffline,
                offlineLine: normalized.offlineLine,
                query      : provider.getData('galleryMeta.query') || '',
                stale      : normalized.stale
            },
            selectedAgent: AcpGalleryFlow.projectSelectedAgent(selectedRecord)
        });

        me.syncFilterState();
        void me.fetchMissingIcons(generation);

        return normalized.agents.length
    }

    /**
     * @summary Cancels in-flight catalog, icon, and inspection requests on teardown.
     * @param {...*} args Arguments passed to `super.destroy()`
     */
    destroy(...args) {
        let me = this;

        me.catalogGeneration++;
        me.inspectGeneration++;
        me.loadedIcons.clear();
        me.pendingRefresh = null;

        super.destroy(...args)
    }

    /**
     * @summary Loads sanitized SVG icons through the Fleet bridge (`getAcpRegistryIcon`) with
     * bounded concurrency so zero foreign requests leave the page.
     * @param {Number} generation Active catalog generation fence
     * @returns {Promise<void>}
     * @protected
     */
    async fetchMissingIcons(generation) {
        let me       = this,
            view     = me.component,
            store    = view?.getStateProvider()?.getStore('acpRegistryAgents'),
            allItems = store?.allItems?.items ?? store?.items ?? [],
            pending  = allItems.filter(record => record?.id && !record.iconDataUri && record.hasIcon !== false),
            cursor   = 0,
            worker   = async () => {
                while (cursor < pending.length) {
                    if (!me.isAlive() || generation !== me.catalogGeneration) {
                        return
                    }

                    let record  = pending[cursor++],
                        agentId = record?.id,
                        safeUri;

                    if (!agentId || me.loadedIcons.has(agentId)) {
                        continue
                    }

                    me.loadedIcons.add(agentId);
                    safeUri = await AcpGalleryFlow.loadIcon({
                        agentId,
                        bridgeResolver: view.bridgeResolver
                    });

                    if (!me.isAlive() || generation !== me.catalogGeneration || !safeUri) {
                        continue
                    }

                    let liveRecord = store.get(agentId) ?? store.allItems?.get?.(agentId);

                    if (liveRecord) {
                        liveRecord.iconDataUri = safeUri;

                        if (view.getStateProvider()?.getData('selectedAgent.id') === agentId) {
                            view.getStateProvider().setData({
                                selectedAgent: AcpGalleryFlow.projectSelectedAgent(liveRecord)
                            })
                        }
                    }
                }
            },
            workers  = [],
            limit    = Math.min(ICON_FETCH_CONCURRENCY, pending.length),
            i        = 0;

        for (; i < limit; i++) {
            workers.push(worker())
        }

        await Promise.all(workers)
    }

    /**
     * @summary Whether this controller and its owning gallery container are still live.
     * @returns {Boolean}
     * @protected
     */
    isAlive() {
        let me   = this,
            view = me.component;

        return !me.isDestroyed && !me.isDestroying && Boolean(view && !view.isDestroyed && !view.isDestroying)
    }

    /**
     * @summary Reads the ACP catalog from the Fleet bridge, falling back to the last known list
     * with its cached date if offline. When a non-refresh catalog arrives marked `stale: true`,
     * schedules a single `{refresh: true}` follow-up request so the list updates automatically
     * without blocking initial paint or looping.
     * @param {Object}  [options={}]
     * @param {Boolean} [options.refresh=false] Request a fresh registry fetch on the Fleet
     * @returns {Promise<Object>} Catalog load outcome
     */
    async loadCatalog({refresh=false}={}) {
        let me         = this,
            view       = me.component,
            generation = ++me.catalogGeneration,
            outcome;

        if (!me.isAlive()) {
            return {agents: [], state: 'unavailable'}
        }

        outcome = await AcpGalleryFlow.loadCatalog({
            bridgeResolver: view.bridgeResolver,
            refresh
        });

        if (!me.isAlive() || generation !== me.catalogGeneration) {
            return outcome
        }

        if (outcome.state === 'loaded' && outcome.agents.length > 0) {
            me.applyCatalog(outcome);

            if (!refresh && outcome.stale) {
                me.pendingRefresh = me.refreshStaleCatalog(me.catalogGeneration)
            }

            return outcome
        }

        if (outcome.state === 'offline' && me.lastKnownCatalog?.agents?.length > 0) {
            let dateLabel = AcpGalleryFlow.formatCachedDate(me.lastKnownCatalog.fetchedAt),
                fallback  = {
                    ...me.lastKnownCatalog,
                    isOffline  : true,
                    lastError  : outcome.lastError || 'Could not reach the fleet.',
                    offlineLine: dateLabel
                        ? `Offline · showing last known list from ${dateLabel}`
                        : 'Offline · showing last known list',
                    stale      : true
                };

            me.applyCatalog(fallback);
            return fallback
        }

        return outcome
    }

    /**
     * @summary Executes one bounded `{refresh: true}` follow-up after a stale catalog load and
     * applies the refreshed snapshot if no newer catalog generation superseded it.
     * @param {Number} expectedGeneration Generation active right after the stale catalog applied
     * @returns {Promise<Object|null>} Refreshed catalog outcome, or null when superseded/destroyed
     * @protected
     */
    async refreshStaleCatalog(expectedGeneration) {
        let me   = this,
            view = me.component,
            refreshed;

        try {
            refreshed = await AcpGalleryFlow.loadCatalog({
                bridgeResolver: view.bridgeResolver,
                refresh       : true
            });

            if (!me.isAlive() || expectedGeneration !== me.catalogGeneration) {
                return null
            }

            if (refreshed.state === 'loaded' && refreshed.agents.length > 0) {
                me.applyCatalog(refreshed);
                return refreshed
            }

            if (refreshed.state === 'offline' && me.lastKnownCatalog?.agents?.length > 0) {
                let fallback = {
                    ...me.lastKnownCatalog,
                    lastError: refreshed.lastError || 'Could not reach the fleet.'
                };

                me.applyCatalog(fallback);
                return fallback
            }

            return refreshed
        } finally {
            me.pendingRefresh = null
        }
    }

    /**
     * @summary Wires store filter listeners and keyboard forwarding from the search field once built.
     */
    onComponentConstructed() {
        let me     = this,
            view   = me.component,
            search = me.getReference('gallery-search');

        search?.addDomListeners({
            keydown: me.onSearchKeyDown,
            scope  : me
        });

        if (view.initialCatalog) {
            me.applyCatalog(view.initialCatalog)
        }
    }

    /**
     * @summary Selects one gallery card, projects its state into the provider, and fetches detailed
     * pre-download facts (`inspectAcpRegistryAgent`) without blocking the initial paint.
     * @param {Object} data        Selection or click payload
     * @param {Object} [data.record]  Clicked record
     * @param {Object[]} [data.records] Selected records array from list `select` event
     */
    onGalleryCardSelect(data={}) {
        let me     = this,
            view   = me.component,
            record = data.record ?? data.records?.[0] ?? null,
            provider, generation, agentId;

        if (!me.isAlive()) {
            return
        }

        provider = view.getStateProvider();
        provider?.setData({selectedAgent: AcpGalleryFlow.projectSelectedAgent(record)});

        if (!record?.id) {
            return
        }

        agentId    = record.id;
        generation = ++me.inspectGeneration;

        void AcpGalleryFlow.inspectAgent({
            agentId,
            bridgeResolver: view.bridgeResolver
        }).then(detail => {
            if (!me.isAlive() || generation !== me.inspectGeneration || !detail) {
                return
            }

            let store      = provider?.getStore('acpRegistryAgents'),
                liveRecord = store?.get(agentId) ?? store?.allItems?.get?.(agentId),
                patch      = {};

            Object.entries(detail).forEach(([key, value]) => {
                if (value !== undefined) {
                    patch[key] = value
                }
            });

            if (liveRecord && Object.keys(patch).length > 0) {
                liveRecord.set(patch)
            }

            if (provider?.getData('selectedAgent.id') === agentId) {
                provider.setData({
                    selectedAgent: AcpGalleryFlow.projectSelectedAgent(liveRecord || {...record, ...patch})
                })
            }
        })
    }

    /**
     * @summary Fires `agentChosen` for the currently selected runnable agent when the operator
     * clicks "Give it a seat".
     */
    onGiveSeatClick() {
        let me       = this,
            view     = me.component,
            provider = view?.getStateProvider(),
            selected = provider?.getData('selectedAgent'),
            store    = provider?.getStore('acpRegistryAgents'),
            record;

        if (!me.isAlive() || !selected?.id || selected.runnable === false) {
            return
        }

        record = store?.get(selected.id) ?? store?.allItems?.get?.(selected.id) ?? selected;

        view.fire('agentChosen', {
            agent: {
                description: record.description || '',
                iconDataUri: AcpGalleryFlow.normalizeIconDataUri(record.iconDataUri || selected.iconDataUri),
                id         : record.id,
                maker      : record.maker || selected.maker || '',
                name       : record.name || record.id,
                version    : record.version || ''
            }
        })
    }

    /**
     * @summary Filters the bound `AcpRegistryAgents` store live as the operator types.
     * @param {Object} data       TextField change payload
     * @param {String} data.value Current search text
     */
    onSearchChange({value}={}) {
        let me       = this,
            view     = me.component,
            provider = view?.getStateProvider(),
            store    = provider?.getStore('acpRegistryAgents'),
            query    = String(value ?? '');

        if (!me.isAlive() || !store) {
            return
        }

        store.setSearchQuery(query);
        provider.setData({'galleryMeta.query': query});
        me.syncFilterState()
    }

    /**
     * @summary Moves focus from the search input directly onto the first visible card on ArrowDown.
     * @param {Object} data Serialized DOM keydown event
     * @protected
     */
    onSearchKeyDown(data) {
        if (data?.key === 'ArrowDown') {
            this.getReference('gallery-list')?.focusFirstItem()
        }
    }

    /**
     * @summary Fires `skipGallery` so the operator can jump directly to built-in harnesses.
     */
    onSkipGalleryClick() {
        this.isAlive() && this.component.fire('skipGallery', {})
    }

    /**
     * @summary Updates the provider's filtered/total counts and empty-search state.
     * @protected
     */
    syncFilterState() {
        let me       = this,
            view     = me.component,
            provider = view?.getStateProvider(),
            store    = provider?.getStore('acpRegistryAgents'),
            total, filtered;

        if (!me.isAlive() || !store || !provider) {
            return
        }

        total    = store.allItems?.getCount?.() ?? store.getCount();
        filtered = store.getCount();

        provider.setData({
            'galleryMeta.count'   : total,
            'galleryMeta.filtered': filtered
        })
    }
}

export default Neo.setupClass(AgentGalleryController);
