import AcpGalleryFlow              from '../../../util/AcpGalleryFlow.mjs';
import AcpRegistryAgents           from '../../../store/AcpRegistryAgents.mjs';
import AgentGalleryController      from './AgentGalleryController.mjs';
import AgentGalleryDetailContainer from './AgentGalleryDetailContainer.mjs';
import AgentGalleryList            from './AgentGalleryList.mjs';
import Button                      from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Component                   from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import Container                   from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import StateProvider               from '../../../../../node_modules/neo.mjs/src/state/Provider.mjs';
import TextField                   from '../../../../../node_modules/neo.mjs/src/form/field/Text.mjs';
import {isDescriptor, mergeFrom}   from '../../../../../node_modules/neo.mjs/src/core/ConfigSymbols.mjs';

/**
 * @summary First-step ACP coding-agent gallery preceding {@link AgentOS.view.fleet.instances.AddAgentForm}.
 *
 * Hosts a `Neo.state.Provider` owning the {@link AgentOS.store.AcpRegistryAgents} store and
 * reactive `selectedAgent` / `galleryMeta` state. Exposes declarative `[isDescriptor]` / `[mergeFrom]`
 * child hooks (`searchFieldConfig_`, `listConfig_`, `detailConfig_`) so sibling views or subclasses
 * can specialize any region without copying methods.
 *
 * @class AgentOS.view.fleet.instances.AgentGalleryContainer
 * @extends Neo.container.Base
 */
class AgentGalleryContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.instances.AgentGalleryContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.instances.AgentGalleryContainer',
        /**
         * @member {String} ntype='fm-agent-gallery'
         * @protected
         */
        ntype: 'fm-agent-gallery',
        /**
         * Shows the quiet secondary button allowing operators to jump directly to built-in harnesses.
         * @member {Boolean} allowSkip_=true
         * @reactive
         */
        allowSkip_: true,
        /**
         * @member {String[]} baseCls=['fm-agent-gallery']
         */
        baseCls: ['fm-agent-gallery'],
        /**
         * Optional Fleet-Registry-bridge resolver (DI seam); null falls back to `AgentOS.fleet.registryBridge`.
         * @member {Function|null} bridgeResolver=null
         */
        bridgeResolver: null,
        /**
         * @member {AgentOS.view.fleet.instances.AgentGalleryController} controller=AgentGalleryController
         * @reactive
         */
        controller: AgentGalleryController,
        /**
         * Child override config merged onto the detail inspector panel via `[mergeFrom]`.
         * @member {Object|null} detailConfig_=null
         * @reactive
         */
        detailConfig_: {
            [isDescriptor]: true,
            merge         : 'deep',
            value         : null
        },
        /**
         * Optional pre-seeded catalog snapshot (`{agents, fetchedAt, source, stale}`) applied at construct.
         * @member {Object|null} initialCatalog=null
         */
        initialCatalog: null,
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * Child override config merged onto the card list via `[mergeFrom]`.
         * @member {Object|null} listConfig_=null
         * @reactive
         */
        listConfig_: {
            [isDescriptor]: true,
            merge         : 'deep',
            value         : null
        },
        /**
         * Child override config merged onto the filter-as-you-type search field via `[mergeFrom]`.
         * @member {Object} searchFieldConfig_
         * @reactive
         */
        searchFieldConfig_: {
            [isDescriptor]: true,
            merge         : 'deep',
            value         : {
                clearable      : true,
                labelPosition  : 'inline',
                labelText      : 'Search agents',
                name           : 'gallerySearch',
                placeholderText: 'Filter by name, maker or description…'
            }
        },
        /**
         * Gallery-scoped state provider owning the sorted/filtered store and active choice.
         * @member {Object} stateProvider
         * @reactive
         */
        stateProvider: {
            module: StateProvider,
            data  : {
                galleryMeta: {
                    count      : 0,
                    fetchedAt  : null,
                    filtered   : 0,
                    isOffline  : false,
                    offlineLine: '',
                    query      : '',
                    stale      : false
                },
                selectedAgent: AcpGalleryFlow.blankSelectedAgent()
            },
            stores: {
                acpRegistryAgents: {
                    module: AcpRegistryAgents
                }
            }
        },
        /**
         * Declarative keyed gallery anatomy: header, offline notice, search input, card grid + detail body.
         * @member {Object} items
         * @reactive
         */
        items: {
            [isDescriptor]: true,
            clone         : 'deep',
            merge         : 'deep',
            value         : {
                'gallery-head': {
                    ntype : 'container',
                    cls   : ['fm-gallery-head'],
                    flex  : 'none',
                    layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},

                    items: [{
                        module: Component,
                        cls   : ['fm-pane-title', 'fm-gallery-title'],
                        flex  : 'none',
                        text  : 'Choose an agent'
                    }, {
                        module   : Component,
                        bind     : {
                            text: data => {
                                let count    = data.galleryMeta?.count ?? 0,
                                    filtered = data.galleryMeta?.filtered ?? 0,
                                    query    = data.galleryMeta?.query || '';

                                if (!count) {
                                    return ''
                                }

                                return query.trim()
                                    ? `${filtered} of ${count} agents`
                                    : `${count} ${count === 1 ? 'agent' : 'agents'}`
                            }
                        },
                        cls      : ['fm-gallery-count'],
                        flex     : 1,
                        reference: 'gallery-count'
                    }, {
                        module   : Button,
                        cls      : ['fm-gallery-skip', 'neo-button-ghost'],
                        flex     : 'none',
                        handler  : 'onSkipGalleryClick',
                        reference: 'skip-gallery-button',
                        text     : 'Built-in harnesses'
                    }]
                },
                'gallery-offline-banner': {
                    module   : Component,
                    bind     : {
                        hidden: data => !data.galleryMeta?.isOffline,
                        text  : data => data.galleryMeta?.offlineLine || ''
                    },
                    cls      : ['fm-gallery-offline'],
                    flex     : 'none',
                    hidden   : true,
                    role     : 'status'
                },
                'gallery-search': {
                    module     : TextField,
                    [mergeFrom]: 'searchFieldConfig',
                    cls        : ['fm-gallery-search'],
                    flex       : 'none',
                    listeners  : {change: 'onSearchChange'}
                },
                'gallery-body': {
                    ntype : 'container',
                    cls   : ['fm-gallery-body'],
                    flex  : 1,

                    items: [{
                        ntype : 'container',
                        cls   : ['fm-gallery-list-wrap'],
                        flex  : 1,
                        layout: {ntype: 'vbox', align: 'stretch'},

                        items: [{
                            module     : AgentGalleryList,
                            [mergeFrom]: 'listConfig',
                            bind       : {store: 'stores.acpRegistryAgents'},
                            flex       : 1,
                            listeners  : {
                                itemClick: 'onGalleryCardSelect',
                                select   : 'onGalleryCardSelect'
                            },
                            reference  : 'gallery-list'
                        }, {
                            module   : Component,
                            bind     : {
                                hidden: data => (data.galleryMeta?.count ?? 0) === 0 || (data.galleryMeta?.filtered ?? 0) > 0
                            },
                            cls      : ['fm-gallery-empty'],
                            flex     : 'none',
                            hidden   : true,
                            reference: 'gallery-empty',
                            text     : 'No agents match your search.'
                        }]
                    }, {
                        module     : AgentGalleryDetailContainer,
                        [mergeFrom]: 'detailConfig',
                        flex       : 'none',
                        reference  : 'gallery-detail'
                    }]
                }
            }
        }
    }

    /**
     * @summary Shows or hides the built-in-harnesses skip button when `allowSkip` changes.
     * @param {Boolean} value    New allowSkip value
     * @param {Boolean} oldValue Previous allowSkip value
     * @protected
     */
    afterSetAllowSkip(value, oldValue) {
        if (oldValue !== undefined) {
            let button = this.getReference('skip-gallery-button');

            button && (button.hidden = !value)
        }
    }

    /**
     * @summary Delegates catalog application to the gallery controller.
     * @param {Object} catalog Raw or normalized catalog envelope
     * @returns {Number} Count of loaded agent records
     */
    applyCatalog(catalog) {
        return this.controller?.applyCatalog(catalog) ?? 0
    }

    /**
     * @summary Focuses the gallery's filter-as-you-type search field.
     */
    focusSearch() {
        this.getReference('gallery-search')?.focus()
    }

    /**
     * @summary Delegates live Fleet catalog loading to the gallery controller.
     * @param {Object} [options={}] Load options (`{refresh}`)
     * @returns {Promise<Object>} Catalog load outcome
     */
    loadCatalog(options={}) {
        return this.controller?.loadCatalog(options) ?? Promise.resolve({agents: [], state: 'unavailable'})
    }

    /**
     * @summary Syncs initial skip-button visibility after child creation.
     * @param {...*} args Arguments passed to `super.onConstructed`
     */
    onConstructed(...args) {
        super.onConstructed(...args);

        let button = this.getReference('skip-gallery-button');

        if (button) {
            button.hidden = !this.allowSkip
        }
    }
}

export default Neo.setupClass(AgentGalleryContainer);
