import Container                     from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import GoldenPathEnvelope            from '../../../util/GoldenPathEnvelope.mjs';
import ObservatoryNodeList           from './ObservatoryNodeList.mjs';
import ObservatoryNodesHeadContainer from './ObservatoryNodesHeadContainer.mjs';
import ObservatoryRelationList       from './ObservatoryRelationList.mjs';
import ObservatorySceneLayout        from '../../../util/ObservatorySceneLayout.mjs';
import ObservatorySelectionContainer from './ObservatorySelectionContainer.mjs';
import ObservatoryTeamContainer      from './ObservatoryTeamContainer.mjs';
import ObservatoryViewContainer      from './ObservatoryViewContainer.mjs';
import ObservatoryWellsContainer     from './ObservatoryWellsContainer.mjs';

/**
 * @summary The Observatory's side panel — a column beside the canvas surface (or the whole body without a canvas
 * worker) reading, top to bottom, the View controls, the team lens, the wells, the node list and the selected node.
 *
 * The View section ({@link AgentOS.view.fleet.goldenpath.ObservatoryViewContainer}) stays open on top where the lens
 * controls never move. Below it, one accordion section opens to the panel's remaining height while the others
 * collapse to their heads, each still naming its count: the team lens
 * ({@link AgentOS.view.fleet.goldenpath.ObservatoryTeamContainer}), the Wells section
 * ({@link AgentOS.view.fleet.goldenpath.ObservatoryWellsContainer}, every well the canvas labels, largest first,
 * turning only the camera on row selection), the node list
 * ({@link AgentOS.view.fleet.goldenpath.ObservatoryNodeList}, up to `listBudget` nodes with route seeds first and
 * the selection always reachable) and the selected node
 * ({@link AgentOS.view.fleet.goldenpath.ObservatorySelectionContainer}, carrying its scene facts, source action and
 * grouped relations, opening in split mode below Nodes while browsing the list).
 *
 * {@link AgentOS.view.fleet.goldenpath.ObservatoryContainer} owns the scene, reactive view configs and projection
 * stores; this container owns the panel layout, control wiring, accordion state and section sync.
 *
 * @class AgentOS.view.fleet.goldenpath.ObservatorySideContainer
 * @extends Neo.container.Base
 */
class ObservatorySideContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.goldenpath.ObservatorySideContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.goldenpath.ObservatorySideContainer',
        /**
         * @member {String} ntype='fm-observatory-side'
         * @protected
         */
        ntype: 'fm-observatory-side',
        /**
         * Keeps `neo-container` alongside `fm-observatory-side` so the shell's transparent container rule
         * (`Viewport.css`) and `.fm-observatory-side` styles both apply with zero visual drift.
         * @member {String[]} baseCls=['fm-observatory-side','neo-container']
         */
        baseCls: ['fm-observatory-side', 'neo-container'],
        /**
         * The View controls, Team lens, Wells list, Nodes head & list, and Selected node section.
         * @member {Object[]} items
         */
        items: [{
            module   : ObservatoryViewContainer,
            flex     : 'none',
            reference: 'observatory-view-section'
        }, {
            module   : ObservatoryTeamContainer,
            flex     : 'none',
            reference: 'observatory-team'
        }, {
            module   : ObservatoryWellsContainer,
            flex     : 'none',
            reference: 'observatory-wells'
        }, {
            module   : ObservatoryNodesHeadContainer,
            flex     : 'none',
            reference: 'observatory-nodes-head'
        }, {
            module   : ObservatoryNodeList,
            flex     : 1,
            reference: 'observatory-nodes'
        }, {
            module   : ObservatorySelectionContainer,
            flex     : 1,
            reference: 'observatory-selected'
        }]
    }

    /**
     * The id of the one node-list row beyond the budget: the selection, while the listed nodes lack it.
     * @member {String|null} extraId=null
     */
    extraId = null

    /**
     * @summary Returns the head's geography label via {@link AgentOS.view.fleet.goldenpath.ObservatoryViewContainer#titleOf}.
     * @param {String|null} geography The scene's drawn geography
     * @returns {String|null}
     */
    static geographyTitle(geography) {
        return ObservatoryViewContainer.titleOf(geography)
    }

    /**
     * @summary Projects the host's scene through its active filter and order up to `listBudget` rows and updates
     * the Nodes head's counts, filter and available kinds.
     * @param {AgentOS.view.fleet.goldenpath.ObservatoryContainer} host
     */
    fillNodeList(host) {
        const
            me                                         = this,
            {listBudget, nodeFilter, nodeStore, scene} = host,
            counts                                     = host.relationCounts ??= ObservatoryNodeList.relationsOf(scene),
            {indices, matched, total}                  = ObservatoryNodeList.projectOf(scene, host.nodeOrder, counts, nodeFilter, listBudget),
            listed                                     = indices.map(index => scene.nodes[index]);

        me.extraId = null;
        nodeStore.clear();
        listed.length && nodeStore.add(listed.map(node => me.rowOf(host, node)));
        me.getReference('observatory-nodes-head')?.set({counts: {listed: listed.length, matched, total}, filter: nodeFilter, kinds: ObservatoryNodeList.kindsOf(scene, nodeFilter?.kind)})
    }

    /**
     * @summary Builds a node-list row for `node` with its relation count and, under the team lens, its peer role
     * and hue.
     * @param {AgentOS.view.fleet.goldenpath.ObservatoryContainer} host
     * @param {Object} node A layout node
     * @returns {Object}
     * @protected
     */
    rowOf(host, node) {
        const {hop, id, kind, label, rank} = node, lens = ObservatorySceneLayout.roleOf(node, host.lensPeers);

        return {hop, id, kind, label, rank, relations: host.relationCounts?.[host.scene.index[id]] ?? 0, role: lens?.role ?? null, roleHue: lens ? host.hueOf(lens.peer) : null}
    }

    /**
     * @summary Keeps the node list's selection in sync with `host.selectedId` (admitting at most one extra row
     * beyond `listBudget` while the selection matches the active filter) and populates the relation list.
     * @param {AgentOS.view.fleet.goldenpath.ObservatoryContainer} host
     */
    syncLists(host) {
        const
            me                             = this,
            {nodeStore, scene, selectedId} = host,
            nodes                          = me.getReference('observatory-nodes'),
            index                          = selectedId && Object.hasOwn(scene.index, selectedId) ? scene.index[selectedId] : -1,
            matchesSelection               = index >= 0 && ObservatoryNodeList.matchesNode(scene.nodes[index], host.nodeFilter),
            rows                           = ObservatoryRelationList.rowsOf(host);

        // one row beyond the budget at most: the selection, while it matches the filter and the listed nodes lack it
        if (me.extraId && (me.extraId !== selectedId || !matchesSelection)) {
            nodeStore.remove(me.extraId);
            me.extraId = null
        }

        if (matchesSelection && !nodeStore.get(selectedId)) {
            nodeStore.add(me.rowOf(host, scene.nodes[index]));
            me.extraId = selectedId
        }

        host.relationStore.clear();
        rows.length && host.relationStore.add(rows);

        const record = index < 0 ? null : nodeStore.get(selectedId);

        if (nodes?.selectionModel) {
            nodes.selectionModel.deselectAll(true);
            record && nodes.selectItem(record)
        }
    }

    /**
     * @summary Opens `openSection` to the panel's remaining height and collapses the others to their heads; while
     * `nodes` is open with a selection, `selected` opens below it in split mode up to half the panel. With `reveal`,
     * scrolls the selected row into view once Selected and its relations settle.
     * @param {Object}  data
     * @param {AgentOS.view.fleet.goldenpath.ObservatoryContainer} data.host
     * @param {AgentOS.store.GraphSceneNodes}                      data.nodeStore
     * @param {String}                                             data.openSection
     * @param {Boolean}                                            [data.reveal=false]
     * @param {String|null}                                        data.selectedId
     */
    syncSections({host, nodeStore, openSection, reveal = false, selectedId}) {
        const me = this, split = openSection === 'nodes' && Boolean(selectedId);

        if (!me.getReference('observatory-selected')) {
            return
        }

        [['team', 'observatory-team', 'observatory-peers-title'],
         ['wells', 'observatory-wells', 'observatory-wells-title'],
         ['nodes', 'observatory-nodes', 'observatory-nodes-title'],
         ['selected', 'observatory-selected', 'selected-section-head']].forEach(([section, body, head]) => {
            const isOpen = section === openSection, isSplit = section === 'selected' && split, expanded = isOpen || isSplit,
                  flex = isOpen ? 1 : isSplit ? '0 1 auto' : 'none', component = me.getReference(body), button = me.getReference(head);

            // the layout copied flex into the style when it placed the section, so a change must reach the style
            component.set({
                flex,
                ...(section === 'selected' && {split: isSplit}),
                style: {...component.style, flex: isOpen ? '1 1 0%' : flex}
            });
            component.toggleCls('is-collapsed', !expanded);
            button.pressed               = expanded;
            button.vdom['aria-expanded'] = String(expanded);
            button.update()
        });

        // the list's bounds move with Selected and its relations, so the reveal measures once both settled
        reveal && split && host.mounted && !Neo.config.unitTestMode && host.trap(Promise.all([me.getReference('observatory-selected').promiseUpdate(), me.getReference('observatory-relations').promiseUpdate()]))
            .then(() => host.selectedId === selectedId && host.openSection === 'nodes' && me.getReference('observatory-nodes').revealRecord(nodeStore.get(selectedId)))
    }

    /**
     * @summary Hands the selected node's section its facts from the host pane, or why it last cleared.
     * @param {AgentOS.view.fleet.goldenpath.ObservatoryContainer} host
     */
    syncSelection(host) {
        this.getReference('observatory-selected')?.set({facts: ObservatorySelectionContainer.factsOf(host), note: host.selectionNote})
    }

    /**
     * @summary Hands the Team section the scene's peers, each in its hue, and the checked lens; returns the peer
     * count so the host pane can open Team only when peers exist.
     * @param {Object}   data
     * @param {Function} data.hueOf
     * @param {String[]} data.lensPeers
     * @param {Boolean}  data.refill `true` for a new scene
     * @param {Object}   data.scene
     * @returns {Number}
     */
    syncTeam({hueOf, lensPeers, refill, scene}) {
        const peers = ObservatorySceneLayout.peersOf(scene);

        this.getReference('observatory-team')?.sync({
            lensPeers,
            named: scene.identities.length > 0,
            peers: peers.map(peer => ({...peer, hue: hueOf(peer.id)})),
            refill
        });

        return peers.length
    }

    /**
     * @summary Hands the View section the pane's geography, overlays, attention window and Golden Path route currency.
     * @param {Object}      state
     * @param {String}      state.geography
     * @param {Boolean}     state.halo
     * @param {Boolean}     state.heatOverlay
     * @param {Boolean}     state.mail
     * @param {Object|null} state.routeEnvelope
     * @param {Boolean}     state.routeOverlay
     * @param {Object|null} state.scene
     */
    syncView({geography, halo, heatOverlay, mail, routeEnvelope, routeOverlay, scene}) {
        this.getReference('observatory-view-section')?.sync({
            drawn        : scene?.nodes.length ? scene.geography : null,
            geography,
            halo,
            heat         : heatOverlay,
            heatDays     : ObservatorySceneLayout.attention.windowMs / 86400000,
            mail,
            route        : routeOverlay,
            routeWithheld: GoldenPathEnvelope.currency(routeEnvelope) === 'withheld' ? GoldenPathEnvelope.withheldReason(routeEnvelope) || 'no reason given' : null
        })
    }

    /**
     * @summary Hands the Wells section the current scene's wells.
     * @param {Object} scene A {@link AgentOS.util.ObservatorySceneLayout#fromGraphScene} scene
     */
    syncWells(scene) {
        this.getReference('observatory-wells')?.sync(scene)
    }

    /**
     * @summary Wires the host pane's projection stores, section listeners, accordion heads and declarative View
     * controls across all six side-panel children.
     * @param {AgentOS.view.fleet.goldenpath.ObservatoryContainer} host
     */
    wirePanel(host) {
        const
            me        = this,
            nodes     = me.getReference('observatory-nodes'),
            nodesHead = me.getReference('observatory-nodes-head'),
            relations = me.getReference('observatory-relations');

        nodes.store     = host.nodeStore;
        relations.store = host.relationStore;
        nodes    .on({headFocus: () => me.getReference('observatory-nodes-title')?.focus(undefined, false, true, 'keyboard'), itemAction: () => me.getReference('observatory-selected')?.focusFirstAction(), select: host.onNodeListSelect, scope: host});
        relations.on('select', host.onRelationListSelect, host);
        // a well's row turns the camera alone: no node moves and the selection stays
        me.getReference('observatory-wells').on('wellSelect', ({id}) => host.getReference('observatory-canvas')?.flyTo(id));
        me.getReference('observatory-team').on('lensChange', ({lensPeers}) => host.lensPeers = lensPeers);
        me.getReference('observatory-selected').on({selectionClear: host.onSelectionClear, sessionOpen: host.onSessionOpen, scope: host});
        nodesHead.order = host.nodeOrder;
        nodesHead.on({filterChange: ({filter}) => host.nodeFilter = filter, listEnter: () => { host.openSection !== 'nodes' && host.chooseSection('nodes'); nodes.enterFromHead(host.selectedId) }, orderChange: ({order}) => host.nodeOrder = order});

        ['observatory-wells', 'observatory-nodes-head', 'observatory-team', 'observatory-selected'].forEach(reference => {
            me.getReference(reference).on('sectionHeadClick', ({section}) => host.chooseSection(section))
        });

        [
            ['geography-density',   () => host.geography    = 'density'],
            ['geography-strategic', () => host.geography    = 'strategic'],
            ['halo-toggle',         () => host.halo         = !host.halo],
            ['heat-toggle',         () => host.heatOverlay  = !host.heatOverlay],
            ['mail-toggle',         () => host.mail         = !host.mail],
            ['route-toggle',        () => host.routeOverlay = !host.routeOverlay]
        ].forEach(([reference, handler]) => me.getReference(reference).set({handler, handlerScope: host}))
    }
}

export default Neo.setupClass(ObservatorySideContainer);
