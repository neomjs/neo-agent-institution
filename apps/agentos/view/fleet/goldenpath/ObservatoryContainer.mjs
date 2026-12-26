import Container                from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import GraphSceneEnvelope       from '../../../util/GraphSceneEnvelope.mjs';
import GraphSceneNodes          from '../../../store/GraphSceneNodes.mjs';
import GraphSceneRelations      from '../../../store/GraphSceneRelations.mjs';
import ObservatoryBrief         from '../../../util/ObservatoryBrief.mjs';
import ObservatoryCanvas        from './ObservatoryCanvas.mjs';
import ObservatoryHeadComponent from './ObservatoryHeadComponent.mjs';
import ObservatorySceneLayout   from '../../../util/ObservatorySceneLayout.mjs';
import ObservatorySideContainer from './ObservatorySideContainer.mjs';
import Splitter                 from '../../../../../node_modules/neo.mjs/src/component/Splitter.mjs';
import {peerHues}               from '../../../canvas/fmPalette.mjs';

/**
 * @summary The Observatory keeper-view — the graph read in its wells, as a navigable 3D scene on the canvas
 * worker beside a side panel ({@link AgentOS.view.fleet.goldenpath.ObservatorySideContainer}) that reads, top to
 * bottom, the view, the team, the wells, the nodes and the selected node.
 * The {@link #geography} is strategic wells by default, the Brain's strategic anchors drawing the
 * rest around them, and density wells on a read that carries no anchor; mail stays out of the scene until the
 * View section brings it in, and the nodes in no well sit in an outer halo it can hide. The head
 * ({@link AgentOS.view.fleet.goldenpath.ObservatoryHeadComponent}) opens with the team's sentence
 * ({@link AgentOS.util.ObservatoryBrief#line}), keeps the read's counts behind Details
 * ({@link AgentOS.util.GraphSceneEnvelope#describe}) and names the node under the pointer. The pane binds the
 * shell's `graphSceneEnvelope` leaf, which the cockpit's graph read writes, derives the scene once
 * ({@link AgentOS.util.ObservatorySceneLayout#fromGraphScene}) and hands it to the canvas and the side panel. The
 * Golden Path leaf only qualifies the line and the route's control: its route's admission is not the graph
 * read's to report, so a withheld route is named beside the graph read's own words.
 *
 * Two overlays draw over whatever geography is chosen, and neither moves a node: the team lens draws checked peers'
 * nodes in their hues and names each node's role ({@link AgentOS.util.ObservatorySceneLayout#roleOf}); Attention
 * brightens what drew attention within the stated window ({@link AgentOS.util.ObservatorySceneLayout#heatOf}), and
 * the line says how much of it is unknown. A focus always has a way back: the Team head's Clear lifts the lens, the
 * selected node's Clear drops the selection, and Escape anywhere in the pane backs out one step, the selection
 * first, then the lens.
 *
 * Selection is one origin-qualified id, never a draw index, and every path reaches the same one: a click on a
 * node, a row of the node list (the arrow keys move it), a row of the selected node's relations (which moves
 * to the node at the other end) and the shell's `graphSelectionId` leaf. A
 * click on the empty surface clears it, and a new read keeps it while the read still holds the id; a read that
 * lost the id clears the selection and the selected node's section says why. Without a canvas worker the side
 * panel is the whole view.
 *
 * @class AgentOS.view.fleet.goldenpath.ObservatoryContainer
 * @extends Neo.container.Base
 */
class ObservatoryContainer extends Container {
    /**
     * Valid values for {@link #geography}.
     * @member {String[]} geographies=['communities', 'density', 'strategic']
     * @protected
     * @static
     */
    static geographies = ['communities', 'density', 'strategic']
    /**
     * The side panel's sections that open to its remaining height; the View section always shows.
     * @member {String[]} sections=['nodes','selected','team','wells']
     * @static
     */
    static sections = ['nodes', 'selected', 'team', 'wells']

    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.goldenpath.ObservatoryContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.goldenpath.ObservatoryContainer',
        /**
         * @member {String} ntype='fm-observatory-pane'
         * @protected
         */
        ntype: 'fm-observatory-pane',
        /**
         * @member {String[]} baseCls=['fm-observatory-pane']
         */
        baseCls: ['fm-observatory-pane'],
        /**
         * The `fleetGraphScene` envelope, bound from the Viewport provider's `graphSceneEnvelope` leaf.
         * @member {Object|null} envelope_=null
         * @reactive
         */
        envelope_: null,
        /**
         * How the scene places its nodes: `strategic` (wells around the Brain's strategic anchors, each held to a
         * cap), `density` (wells around the read's most connected nodes) or `communities` (the topology's Louvain
         * communities). A read without an anchor lays `strategic` out as `density`, and the scene's own `geography`
         * names what was drawn. Switching moves the nodes and keeps the selection.
         * @member {String} geography_='strategic'
         * @reactive
         */
        geography_: 'strategic',
        /**
         * Whether the nodes in no well (no edge, or no path to a hub) are drawn in an outer halo; the View
         * section's Outside wells control flips it, and the line counts them either way.
         * @member {Boolean} halo_=true
         * @reactive
         */
        halo_: true,
        /**
         * Whether the heat overlay is drawn: what drew attention within the stated window brightens and grows, the
         * cold fades and the unknown greys. The View section's Attention control flips it; nothing moves.
         * @member {Boolean} heatOverlay_=false
         * @reactive
         */
        heatOverlay_: false,
        /**
         * Escape backs out of a focus: a key bubbles here from the lists and the controls.
         * @member {Object} keys={Escape: 'onEscape'}
         */
        keys: {Escape: 'onEscape'},
        /**
         * The head (title, the read's line, the hovered node) and the body: the side panel with the View section
         * on top, where the lens controls never move, then the team lens's peers, the wells, the node list and the
         * selected node's section, which the canvas joins in {@link #onConstructed} where a canvas worker exists. A
         * selection never resizes the canvas.
         * @member {Object[]} items
         */
        items: [{
            module   : ObservatoryHeadComponent,
            brief    : {attention: null, lead: GraphSceneEnvelope.describe(null).text, tail: null},
            flex     : 'none',
            reference: 'observatory-head'
        }, {
            ntype    : 'container',
            cls      : ['fm-observatory-body'],
            flex     : 1,
            layout   : {ntype: 'hbox', align: 'stretch'},
            reference: 'observatory-body',
            items    : [{
                module   : ObservatorySideContainer,
                flex     : 'none',
                reference: 'observatory-side'
            }]
        }],
        /**
         * Whether mail (agent messages, their broadcast sentinels and the relations routing them) stays in the
         * scene; the View section's Messages control flips it, and the line counts what it hides.
         * @member {Boolean} mail_=false
         * @reactive
         */
        mail_: false,
        /**
         * The identities the team lens shows, in the order they were checked: their nodes take their hues, a node two
         * of them share takes the first one's, and the rest fades. A peer a new read no longer lists stays checked
         * and matches nothing until it returns. Nothing moves.
         * @member {String[]} lensPeers_=[]
         * @reactive
         */
        lensPeers_: [],
        /**
         * Active filter over the Nodes list (`{query, kind}` or `null`), narrowing the scene before {@link #listBudget}.
         * @member {Object|null} nodeFilter_=null
         * @reactive
         */
        nodeFilter_: null,
        /**
         * The Nodes list's order ({@link AgentOS.view.fleet.goldenpath.ObservatoryNodeList#orderOf}): `changed` leads
         * with what changed in the attention window, `relations` with the most related. Session view state; the
         * Nodes head's toggle flips it.
         * @member {'changed'|'relations'} nodeOrder_='changed'
         * @reactive
         */
        nodeOrder_: 'changed',
        /**
         * The side panel's open section (`team`, `wells`, `nodes` or `selected`): it takes the panel's remaining height
         * and the others collapse to their heads, each still naming its count. Selecting a node opens `selected`,
         * unless the viewer is browsing `nodes`: the list stays open above while `selected` opens below it.
         * `wells` opens only when the viewer chooses it.
         * @member {String} openSection_='team'
         * @reactive
         */
        openSection_: 'team',
        /**
         * The `fleetGoldenPath` envelope, bound from the Viewport provider's `goldenPathEnvelope` leaf. Only its
         * currency is read: a withheld route qualifies the line and reads unavailable in its control.
         * @member {Object|null} routeEnvelope_=null
         * @reactive
         */
        routeEnvelope_: null,
        /**
         * Whether the route is drawn over the graph; the View section's Route control flips it.
         * @member {Boolean} routeOverlay_=true
         * @reactive
         */
        routeOverlay_: true,
        /**
         * The selected node's origin-qualified id, or `null`. The Viewport binds it both ways to the shared
         * `graphSelectionId` leaf.
         * @member {String|null} selectedId_=null
         * @reactive
         */
        selectedId_: null
    }

    /**
     * The most rows either list holds: a read up to it lists whole, a larger one lists the route's seeds first
     * and then by id, and the relations reach the rest.
     * @member {Number} listBudget=500
     */
    listBudget = 500
    /**
     * The id of the one node-list row beyond the budget: the selection, while the listed nodes lack it.
     * @member {String|null} extraId=null
     */
    extraId = null
    /**
     * The nodes of the current scene, one record each, in the layout's order.
     * @member {AgentOS.store.GraphSceneNodes|null} nodeStore=null
     */
    nodeStore = null
    /**
     * The overlays last handed to the canvas, by the current scene's node indices ({@link #channels}).
     * @member {Object} overlays={heat: null, lens: null}
     */
    overlays = {heat: null, lens: null}
    /**
     * Each node's relations in the current read, by layout index.
     * @member {Uint32Array|null} relationCounts=null
     */
    relationCounts = null
    /**
     * The relations of the selected node.
     * @member {AgentOS.store.GraphSceneRelations|null} relationStore=null
     */
    relationStore = null
    /**
     * The scene of the current envelope, as the layout derived it.
     * @member {Object} scene
     */
    scene = ObservatorySceneLayout.fromGraphScene(null)
    /**
     * Whether the viewer has opened a section, by its head or a selection; until then a read opens Team only
     * when it lists peers, and Nodes otherwise, so no default opens an empty section.
     * @member {Boolean} sectionChosen=false
     */
    sectionChosen = false
    /**
     * Why the selection last cleared itself, until the next selection or click.
     * @member {String|null} selectionNote=null
     */
    selectionNote = null

    /**
     * The projection stores exist before the configs apply, so an envelope in the config fills them.
     * @param {Object} config
     */
    construct(config) {
        const me = this;

        me.nodeStore     = Neo.create(GraphSceneNodes);
        me.relationStore = Neo.create(GraphSceneRelations);

        super.construct(config)
    }

    /**
     * @summary Wires the projection stores, section listeners, View controls, Nodes head filter/order/keyboard
     * flow, and optional canvas + splitter (when `useCanvasWorker` is enabled outside `unitTestMode`), then syncs
     * the initial envelope across the head and side panel.
     */
    onConstructed() {
        super.onConstructed();

        const me = this, side = me.getReference('observatory-side');

        side.wirePanel(me);
        me.getReference('observatory-head').on('attentionSelect', ({id}) => me.onNodeSelect({node: {id}}));

        if (Neo.config.useCanvasWorker && !Neo.config.unitTestMode) {
            me.getReference('observatory-body').insert(0, [{
                module      : ObservatoryCanvas,
                flex        : 1,
                reference   : 'observatory-canvas',
                routeOverlay: me.routeOverlay,
                scene       : me.scene,
                selectedId  : me.selectedId,
                ...me.channels(),
                listeners   : {nodeHover: me.onNodeHover, nodeSelect: me.onNodeSelect, scope: me}
            }, {
                module      : Splitter,
                cls         : ['fm-observatory-splitter'],
                reference   : 'observatory-splitter',
                resizeTarget: 'next',
                size        : 6
            }])
        } else {
            // no surface: the panel is the whole body; the layout already copied its flex into the style
            side.set({flex: 1, style: {...side.style, flex: '1 1 0%'}})
        }

        me.updateLine();
        me.updateView();
        me.syncSceneViews()
    }

    /**
     * The stores go after the lists that render them.
     * @param {...*} args
     */
    destroy(...args) {
        const {nodeStore, relationStore} = this;

        super.destroy(...args);
        nodeStore?.destroy();
        relationStore?.destroy()
    }

    /**
     * Triggered after the envelope config got changed: the scene is derived again from the new read.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetEnvelope(value, oldValue) {
        this.applyScene(this.layOut(value), 'read');
        // a read with roadmap anchors and one without draw different wells; the View section says which
        this.updateView()
    }

    /**
     * Triggered after the geography config got changed: the same read is laid out again, the selection stays
     * with its node, and the View section says which wells are drawn. The first value is the one the envelope's
     * layout already read.
     * @param {String} value
     * @param {String|undefined} oldValue
     * @protected
     */
    afterSetGeography(value, oldValue) {
        this.relayoutView(oldValue)
    }

    /**
     * Triggered after the halo config got changed: the nodes in no well join or leave the scene, and the View
     * section says which.
     * @param {Boolean} value
     * @param {Boolean|undefined} oldValue
     * @protected
     */
    afterSetHalo(value, oldValue) {
        this.relayoutView(oldValue)
    }

    /**
     * Triggered after the heatOverlay config got changed: the canvas draws or drops the heat, the View section
     * says which, and the line says what the heat could not read. Nothing moves.
     * @param {Boolean} value
     * @param {Boolean|undefined} oldValue
     * @protected
     */
    afterSetHeatOverlay(value, oldValue) {
        const me = this;

        if (oldValue !== undefined) {
            // read before the canvas, which a pane without a canvas worker lacks: the line counts the heat either way
            const {heat} = me.channels();

            me.getReference('observatory-canvas')?.set({heat});
            me.updateView();
            me.updateLine()
        }
    }

    /**
     * Triggered after the lensPeers config got changed: the canvas draws the checked peers' nodes in their hues,
     * the node list names what each node is to its peer, and the line counts the lens. Nothing moves.
     * @param {String[]} value
     * @param {String[]|undefined} oldValue
     * @protected
     */
    afterSetLensPeers(value, oldValue) {
        const me = this;

        if (oldValue !== undefined) {
            const {lens} = me.channels();

            me.getReference('observatory-canvas')?.set({lens});
            me.syncTeam(false);
            me.fillNodeList();
            me.syncLists();
            me.updateLine()
        }
    }

    /**
     * Triggered after the mail config got changed: mail joins or leaves the scene, and the View section says which.
     * @param {Boolean} value
     * @param {Boolean|undefined} oldValue
     * @protected
     */
    afterSetMail(value, oldValue) {
        this.relayoutView(oldValue)
    }

    /**
     * Triggered after the Nodes filter changed: the head reflects it and the list re-projects over the scene.
     * @param {Object|null} value
     * @param {Object|null|undefined} oldValue
     * @protected
     */
    afterSetNodeFilter(value, oldValue) {
        this.syncNodeProjection({oldValue, prop: 'filter', value})
    }

    /**
     * Triggered after the Nodes order changed: the head says which order reads, and the list reorders, keeping the
     * selection.
     * @param {String} value
     * @param {String|undefined} oldValue
     * @protected
     */
    afterSetNodeOrder(value, oldValue) {
        this.syncNodeProjection({oldValue, prop: 'order', value})
    }

    /**
     * Triggered after the routeEnvelope config got changed: the line and the route's control follow the route's
     * currency.
     * @param {Object|null} value
     * @param {Object|null} oldValue
     * @protected
     */
    afterSetRouteEnvelope(value, oldValue) {
        this.updateLine();
        this.updateView()
    }

    /**
     * Triggered after the routeOverlay config got changed: the canvas draws or drops the route, and the View
     * section says which. Nothing moves.
     * @param {Boolean} value
     * @param {Boolean} oldValue
     * @protected
     */
    afterSetRouteOverlay(value, oldValue) {
        this.getReference('observatory-canvas')?.set({routeOverlay: value});
        this.updateView()
    }

    /**
     * Triggered after the selectedId config got changed: the canvas inks it, the lists follow and the selected
     * node's section names it.
     * @param {String|null} value
     * @param {String|null} oldValue
     * @protected
     */
    afterSetSelectedId(value, oldValue) {
        const me = this;

        me.getReference('observatory-canvas')?.set({selectedId: value});
        me.syncLists();
        me.updateSelection();

        if (me.openSection === 'nodes') {
            me.syncSections(true)
        } else if (value) {
            me.chooseSection('selected')
        }
    }

    /**
     * Triggered after the openSection config got changed: the side panel opens that section, Nodes with the selection in view.
     * @param {String} value
     * @param {String|undefined} oldValue
     * @protected
     */
    afterSetOpenSection(value, oldValue) {
        oldValue !== undefined && this.syncSections(value === 'nodes')
    }

    /**
     * @summary Hands a freshly laid-out scene to the head, the canvas and the lists. A selection the scene no
     * longer holds clears with its reason: a new read that lost the id says so, a view that hides it says that.
     * @param {Object} scene A {@link AgentOS.util.ObservatorySceneLayout#fromGraphScene} scene
     * @param {String} cause `read` when a new read replaced the scene, `view` when the View section did
     * @protected
     */
    applyScene(scene, cause) {
        const me = this, {selectedId} = me;

        me.scene          = scene;
        me.relationCounts = null;
        me.channels();
        me.updateLine();

        if (selectedId && !Object.hasOwn(scene.index, selectedId)) {
            me.selectionNote = ObservatoryBrief.selectionClearedNote({cause, scene, selectedId});
            me.selectedId    = null
        }

        // the overlays are indexed by the new scene's nodes, so they cross with it in one batch
        me.getReference('observatory-canvas')?.set({scene, selectedId: me.selectedId, ...me.overlays});
        me.syncSceneViews()
    }

    /**
     * Triggered before the geography config gets changed: only a known geography applies.
     * @param {String} value
     * @param {String} oldValue
     * @returns {String|undefined}
     * @protected
     */
    beforeSetGeography(value, oldValue) {
        return this.beforeSetEnumValue(value, oldValue, 'geography', ObservatoryContainer.geographies)
    }

    /**
     * Triggered before the openSection config gets changed: only a known section opens.
     * @param {String} value
     * @param {String} oldValue
     * @returns {String|undefined}
     * @protected
     */
    beforeSetOpenSection(value, oldValue) {
        return this.beforeSetEnumValue(value, oldValue, 'openSection', ObservatoryContainer.sections)
    }

    /**
     * @summary The two overlays over the current scene, by its node indices, kept in {@link #overlays}: the heat
     * while Attention is on, and the lens with one hue per checked peer while a peer is checked; each `null`
     * otherwise.
     * @returns {{heat: Float32Array|null, lens: Object|null}}
     * @protected
     */
    channels() {
        const me = this, {heatOverlay, lensPeers, scene} = me, lens = ObservatorySceneLayout.lensOf(scene, lensPeers);

        return me.overlays = {
            heat: heatOverlay ? ObservatorySceneLayout.heatOf(scene) : null,
            lens: lens && {lens, hues: Float32Array.from(peerHues(lensPeers))}
        }
    }

    /**
     * @summary Projects the current scene through {@link #nodeFilter} and {@link #nodeOrder}
     * ({@link AgentOS.view.fleet.goldenpath.ObservatoryNodeList#projectOf}) up to {@link #listBudget} rows, and
     * updates the section head's counts, filter and available kinds.
     * @protected
     */
    fillNodeList() {
        this.getReference('observatory-side')?.fillNodeList(this)
    }

    /**
     * @summary The hue a peer is drawn in: while checked, its place among the lens's hues, where a peer checked
     * before it may hold its own; otherwise its own place in the palette.
     * @param {String} identity
     * @returns {Number} Degrees
     * @protected
     */
    hueOf(identity) {
        const {lensPeers} = this, at = lensPeers.indexOf(identity);

        return at < 0 ? peerHues([identity])[0] : peerHues(lensPeers)[at]
    }

    /**
     * @summary The scene of a read as this view places it: its geography, and mail and the halo as the View
     * section has them.
     * @param {Object|null} envelope The bound envelope
     * @returns {Object} A {@link AgentOS.util.ObservatorySceneLayout#fromGraphScene} scene
     * @protected
     */
    layOut(envelope) {
        const {geography, halo, mail} = this;

        // the bound value is the provider's tracking proxy; the layout reads the plain projection
        return ObservatorySceneLayout.fromGraphScene(GraphSceneEnvelope.plain(envelope), {geography, halo, mail})
    }

    /**
     * @summary Escape in the pane backs out one step: from inside Selected while Nodes is split open it returns focus
     * to the selected row; otherwise a selection drops first, then the lens lifts.
     * @param {Object} [data]
     */
    onEscape(data) {
        const me = this, selected = me.getReference('observatory-selected');

        if (me.selectedId && me.openSection === 'nodes' && (selected?.containsFocus || data?.path?.some(node => node.id === selected?.id))) {
            me.getReference('observatory-nodes')?.updateItemFocus(me.nodeStore.get(me.selectedId))
        } else if (me.selectedId) {
            me.onSelectionClear()
        } else if (me.lensPeers.length) {
            me.lensPeers = []
        }
    }

    /**
     * @summary A row of the node list became selected — by a click or by the arrow keys.
     * @param {Object} data
     * @param {Object[]} data.records
     */
    onNodeListSelect({records}) {
        const id = records?.[0]?.id;

        id && id !== this.selectedId && this.onNodeSelect({node: {id}})
    }

    /**
     * @summary Names the node under the pointer in the head — its label, kind, and its route rank or its
     * distance from the route — and returns the gesture hint when the pointer rests on no node.
     * @param {Object} data
     * @param {Object|null} data.node
     */
    onNodeHover({node}) {
        const head = this.getReference('observatory-head');

        head && (head.hover = ObservatoryBrief.hoverText(node))
    }

    /**
     * @summary A choice of a node — a canvas click, a list row — becomes the selection, or the empty surface
     * clears it. Either way the last automatic clearing is no longer news. Only an id the current read holds
     * can be selected: an answer about a replaced read changes nothing, and its clearing reason stays.
     * @param {Object} data
     * @param {Object|null} data.node
     */
    onNodeSelect({node}) {
        const me = this, id = node?.id ?? null;

        if (id && !Object.hasOwn(me.scene.index, id)) {
            return
        }

        me.selectionNote = null;
        me.selectedId    = id;
        me.updateSelection()
    }

    /**
     * @summary A relation row was chosen: the selection moves to the node at its other end.
     * @param {Object} data
     * @param {Object[]} data.records
     */
    onRelationListSelect({records}) {
        const otherId = records?.[0]?.otherId;

        otherId && this.onNodeSelect({node: {id: otherId}})
    }

    /**
     * @summary The selected node's Clear, or Escape: the selection drops, and the scene takes its own colours
     * again.
     */
    onSelectionClear() {
        this.selectedId && this.onNodeSelect({node: null})
    }

    /**
     * @summary The selected node's Open action named a session: the pane hands it to the shell as `sessionOpen`,
     * which opens that session's Memories drill in the cockpit.
     * @param {Object}      data
     * @param {String}      data.sessionId
     * @param {String|null} data.title The node's label, the drill's title
     */
    onSessionOpen({sessionId, title}) {
        this.fire('sessionOpen', {sessionId, title})
    }

    /**
     * @summary Re-lays out the current envelope after a View-section change (`geography`, `halo` or `mail`),
     * leaving initial config setup to the envelope's own layout, and refreshes the View section.
     * @param {*} oldValue Previous config value; `undefined` on initial config setup
     * @protected
     */
    relayoutView(oldValue) {
        if (oldValue !== undefined) {
            this.applyScene(this.layOut(this.envelope), 'view');
            this.updateView()
        }
    }

    /**
     * @summary A node of the current scene as a node-list row, with its relations in the read and, under the
     * lens, what it is to its peer and that peer's hue.
     * @param {Object} node A layout node
     * @returns {Object}
     * @protected
     */
    rowOf(node) {
        return ObservatorySideContainer.rowOf(this, node)
    }

    /**
     * @summary Puts the node list's selection on the selected node — a matching node beyond the budget joins it
     * — and fills the relation list from {@link AgentOS.view.fleet.goldenpath.ObservatoryRelationList#rowsOf}.
     * @protected
     */
    syncLists() {
        this.getReference('observatory-side')?.syncLists(this)
    }

    /**
     * @summary Reflects a Nodes-head projection change (`filter` or `order`) onto the head and re-projects the node
     * list over the current scene once construction has finished.
     * @param {Object} data
     * @param {*}      data.oldValue Previous config value; `undefined` skips re-projection
     * @param {String} data.prop     Target Nodes-head config (`'filter'` or `'order'`)
     * @param {*}      data.value    New config value
     * @protected
     */
    syncNodeProjection({oldValue, prop, value}) {
        const me = this, head = me.getReference('observatory-nodes-head');

        head && (head[prop] = value);

        if (oldValue !== undefined && me.scene) {
            me.fillNodeList();
            me.syncLists()
        }
    }

    /**
     * @summary Syncs all scene-derived side-panel sections — Team, Wells, Nodes, relations, Selected and section
     * collapse state — from {@link #scene}.
     * @protected
     */
    syncSceneViews() {
        const me = this;

        me.syncTeam(true);
        me.getReference('observatory-side')?.syncWells(me.scene);
        me.fillNodeList();
        me.syncLists();
        me.updateSelection();
        me.syncSections()
    }

    /**
     * @summary The viewer opened a section, by its head or a selection: from now on a new read keeps it open.
     * @param {String} section One of {@link #sections}
     * @protected
     */
    chooseSection(section) {
        this.sectionChosen = true;
        this.openSection   = section
    }

    /**
     * @summary Opens {@link #openSection} to the side panel's remaining height and collapses the others to their
     * heads; while `nodes` is open with a selection, `selected` opens below it up to half the panel. The View section always shows.
     * With `reveal`, the split then keeps the selection's row in view; a new read passes none, never pulling the list away.
     * @param {Boolean} [reveal=false]
     * @protected
     */
    syncSections(reveal = false) {
        const me = this;

        me.getReference('observatory-side')?.syncSections({host: me, nodeStore: me.nodeStore, openSection: me.openSection, reveal, selectedId: me.selectedId})
    }

    /**
     * @summary Hands the Team section the scene's peers, each in the hue it is drawn in, and the lens: a new
     * scene refills the list, a changed lens only recolours it and puts its checks back.
     * @param {Boolean} refill `true` for a new scene
     * @protected
     */
    syncTeam(refill) {
        const me = this, peerCount = me.getReference('observatory-side')?.syncTeam({hueOf: id => me.hueOf(id), lensPeers: me.lensPeers, refill, scene: me.scene});

        peerCount !== undefined && !me.sectionChosen && (me.openSection = peerCount ? 'team' : 'nodes')
    }

    /**
     * @summary Writes the head: the title names the view and the geography the scene drew, once it drew a node; the
     * first line is the team's sentence ({@link AgentOS.util.ObservatoryBrief#line}), stamped in the viewer's own
     * clock the way the Golden Path text pane stamps it; Details holds the read's counts, a withheld route (the
     * Golden Path leaf alone knows whether the route expired), the lens's nodes and peers, and the heat's window
     * with how many nodes it could not read.
     * @protected
     */
    updateLine() {
        const {envelope, lensPeers, overlays, routeEnvelope, scene} = this;

        this.getReference('observatory-head')?.set(ObservatoryBrief.headState({
            envelope, geographyTitle: ObservatorySideContainer.geographyTitle(scene?.geography), lensPeers, overlays, routeEnvelope, scene
        }))
    }

    /**
     * @summary Hands the selected node's section its facts, or, without a selection, why it last cleared.
     * @protected
     */
    updateSelection() {
        this.getReference('observatory-side')?.syncSelection(this)
    }

    /**
     * @summary Hands the View section the pane's state: the geography chosen and the one drawn, each overlay, the
     * attention window, and why the Golden Path read withholds the route while it does.
     * @protected
     */
    updateView() {
        const {geography, halo, heatOverlay, mail, routeEnvelope, routeOverlay, scene} = this;

        this.getReference('observatory-side')?.syncView({geography, halo, heatOverlay, mail, routeEnvelope, routeOverlay, scene})
    }
}

export default Neo.setupClass(ObservatoryContainer);
