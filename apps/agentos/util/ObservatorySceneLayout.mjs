import Base                      from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import ObservatoryGraphPartition from './ObservatoryGraphPartition.mjs';

/**
 * @summary Pure scene builder for the observatory pane: derives the scene a canvas-worker renderer
 * draws — nodes with a cluster and unit-space positions, edges as node index pairs — from the landed
 * `fleetGraphScene` envelope ({@link AgentOS.util.GraphSceneEnvelope}). The feed carries neither clusters
 * nor coordinates, so those are the only derived facts: nothing here merges or caches, and the same read
 * yields the same scene on every run.
 *
 * Three geographies place the nodes. Topology communities (Louvain) answer no question by design; density
 * wells, where the best-connected nodes attract, show what is central; strategic wells, around the Brain's own
 * strategic anchors, show where the roadmap's weight lies, and fall back to density on a read without anchors.
 * Mail can leave the scene, and the nodes in no well can sit in an outer halo or leave it too; the scene counts
 * what it hid.
 *
 * Every tunable value is a config and every step a method, so `Neo.overwrites` or a subclass changes either.
 * @class AgentOS.util.ObservatorySceneLayout
 * @extends Neo.core.Base
 * @singleton
 */
class ObservatorySceneLayout extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.ObservatorySceneLayout'
         * @protected
         */
        className: 'AgentOS.util.ObservatorySceneLayout',
        /**
         * The stated window of attention: a node changed within it reads as recently changed in the team lens, and
         * the heat of an attention event falls from full at its instant to none at the window's end. A node of a
         * kind without a source takes `spread` of its hottest neighbour's heat.
         * @member {Object} attention={spread: 0.5, windowMs: 259200000}
         */
        attention: {spread: 0.5, windowMs: 259200000},
        /**
         * The heat overlay's named attention events, per node kind that carries a source (the Brain's
         * `activitySources`): whether that field records attention (`true`), a change that is not (`false`: a
         * message is volume, not attention, and a file's mtime moves with every checkout), or attention only while
         * the item is open (`'open'`, read through {@link #workStates}). A kind this map does not name takes
         * `spread` of its hottest neighbour's heat ({@link #attention}).
         * @member {Object} heatEvents
         */
        heatEvents: {AGENT_MEMORY: true, DIRECTORY: false, DISCUSSION: 'open', FILE: false, ISSUE: 'open', KB_GAP: true, MESSAGE: false, PULL_REQUEST: 'open', RETROSPECTIVE: true, TOOLING_GAP: true},
        /**
         * The work-item states the heat can interpret, as the Brain's ingestion stores them: an `open` item heats by
         * its recency, and a `retired` one reads cold however recent. A state this map does not name is one the
         * read cannot interpret, so its heat is unknown, as if it were missing.
         * @member {Object} workStates={CLOSED: 'retired', MERGED: 'retired', OPEN: 'open'}
         */
        workStates: {CLOSED: 'retired', MERGED: 'retired', OPEN: 'open'},
        /**
         * Geometry of the communities geography in unit space; the camera orbits the origin a few units out.
         * Community centres lie on a sphere of `radius`. The largest community fills a ball of at most `spread`,
         * less when many communities share the sphere, and a smaller one shrinks with the cube root of its
         * share, down to `minSpread`.
         * @member {Object} geometry={minSpread: 0.05, radius: 1, spread: 0.32}
         */
        geometry: {minSpread: 0.05, radius: 1, spread: 0.32},
        /**
         * The outer halo of the nodes in no well: a shell from `radius` to `radius + depth`, cut into
         * `bands` × `around` sectors. Each sector is a cluster of its own, so a drawn-back camera shows the
         * halo's centroids on the shell, never one centroid at the centre of the sky.
         * @member {Object} haloGeometry={around: 8, bands: 3, depth: 0.4, radius: 1.9}
         */
        haloGeometry: {around: 8, bands: 3, depth: 0.4, radius: 1.9},
        /**
         * The node kinds that are the Brain's registered identities, the team: a node of one names its identity by
         * its local id (`<origin>#@login`), the form the read's attribution uses. An outside contributor has none.
         * @member {String[]} identityKinds=['AgentIdentity']
         */
        identityKinds: ['AgentIdentity'],
        /**
         * The node kinds that are mail: agent messages and their broadcast sentinels. Dropping the mail
         * relations alone does not free the geography, because a message stays attached to the concepts it
         * names through `TAGGED_CONCEPT`.
         * @member {String[]} mailKinds=['BroadcastSentinel', 'MESSAGE']
         */
        mailKinds: ['BroadcastSentinel', 'MESSAGE'],
        /**
         * The relation types that route mail, dropped with it even between two nodes that are not mail.
         * @member {String[]} mailTypes=['DELIVERED_TO', 'SENT_BY', 'SENT_TO']
         */
        mailTypes: ['DELIVERED_TO', 'SENT_BY', 'SENT_TO'],
        /**
         * Bounds of the community search: the levels it aggregates and the passes a level makes. A clustered
         * graph settles in a few of each, so the caps only bound a pathological read.
         * @member {Object} search={levels: 12, passes: 24}
         */
        search: {levels: 12, passes: 24},
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true,
        /**
         * Strategic wells: at most `anchors` of the Brain's strategic anchors attract, and a well holds at most
         * `maxShare` times the mean size the uncapped walk would give each well. One concept can reach most of a
         * graph, so without the cap a single well swallows the reached nodes; what a full well cannot take, a
         * well with room claims, or it sits in the halo. Placement follows {@link #wellGeometry}.
         * @member {Object} strategicGeometry={anchors: 48, maxShare: 4}
         */
        strategicGeometry: {anchors: 48, maxShare: 4},
        /**
         * Density wells: at most `hubs` of the best-connected nodes attract. Well centres lie on a sphere of
         * `radius`; a hub sits at its centre and a member steps outward with its hop distance, up to `maxHop`
         * steps.
         * @member {Object} wellGeometry={hubs: 48, maxHop: 4, radius: 1.25}
         */
        wellGeometry: {hubs: 48, maxHop: 4, radius: 1.25}
    }

    /**
     * @summary Delegates Louvain community partitioning to
     * {@link AgentOS.util.ObservatoryGraphPartition#communitiesOf} using this layout's {@link #search} bounds.
     * @param {Number}      count   The nodes
     * @param {Uint32Array} offsets `count + 1` row starts into `targets`
     * @param {Uint32Array} targets Neighbour positions
     * @returns {{communities: Number, of: Uint32Array, unlinked: Number|null}}
     */
    communitiesOf(count, offsets, targets) {
        return ObservatoryGraphPartition.communitiesOf(count, offsets, targets, this.search)
    }

    /**
     * @summary The scene of a `fleetGraphScene` read: every node in its cluster, and the feed's own edges.
     * The `geography` places the nodes. `communities` finds them from the edges ({@link #communitiesOf},
     * visiting the nodes by id), their centres on a golden-angle sphere and each node at a point its id draws
     * inside its community's ball. `density` gathers them into wells ({@link #wellsOf}): the hub at a well's
     * centre, a member stepping outward with its hop distance. `strategic` does the same around the Brain's
     * strategic anchors ({@link #strategicWellsOf}), and a read without an anchor lays out as `density`, which the
     * returned `geography` then names. Positions and clusters depend only on the ids
     * and the edges: two reads of one snapshot, or the same rows in any order, lay out identically, and the
     * route never moves a node, so the pane can draw it as an overlay or leave it out.
     *
     * With `mail` off, the {@link #mailKinds} nodes and the {@link #mailTypes} relations leave the scene
     * before it is laid out. `halo` places the nodes in no well (no edge, or no path to a hub): `true` on an
     * outer shell cut into sector clusters, `false` out of the scene, `null` as the communities geography always
     * has, in one community of their own (the density geography treats `null` as `true`). Neither filter hides a
     * route seed: a seed in no well keeps its place on the shell, so the route never skips an item. `hidden`
     * counts what left the scene, so the line above it can say so. `identities` names the read's
     * {@link #identityKinds} nodes before either filter, so a view never changes who is on the team.
     *
     * The route's seeds come first in route order and carry their position as `rank`; a node's `hop` is its
     * distance to the nearest seed, `null` for a node no seed reaches. An edge with an absent endpoint is
     * dropped, a repeated one kept once, and a missing relation type stays `null`. `unavailable` or a read
     * without a scene draws nothing; `degraded` draws what the read holds; `completeness` says whether a budget
     * cut it.
     * @param {Object|null} envelope The landed `fleetGraphScene` envelope, as plain data.
     * @param {Object} [options]
     * @param {String} [options.geography='communities'] `communities`, `density` or `strategic`
     * @param {Boolean|null} [options.halo=null] Where the nodes in no well go (see above)
     * @param {Boolean} [options.mail=true] Whether mail stays in the scene
     * @returns {Object} `{currency, empty, geography, nodes, edges, edgeTypes, seeds, index, communities,
     *     haloFrom, halo, hidden, wells, wellCap, overCap, identities, completeness, snapshotId}`: `nodes[]` = `{id, kind, label, rank,
     *     hop, cluster, x, y, z, authoredBy, assignedTo, memoryOf, state, lastActivityAt}`, the seeds first in route
     *     order, then by id, the last five as the read carries them (`null` where it does not); `edges[]` pairs index into `nodes`,
     *     `edgeTypes[]` aligned; `seeds[]` indexes the seeds in route order. `communities` counts the
     *     geography's clusters; halo sectors are the clusters from `haloFrom` on (`null` without a halo), and
     *     `halo` counts their nodes. `hidden` is `{mail: {nodes, edges}, halo: {nodes, edges}}`; `wells[]` is
     *     `{id, label, size}` per well, largest first; `wellCap` is the strategic walk's cap, `null` otherwise, and
     *     `overCap` counts the nodes in no well that an anchor reached, the ones only a full well could have taken,
     *     so the rest of the halo is what no well reached. `identities[]` holds the identity nodes' local ids, sorted.
     */
    fromGraphScene(envelope, {geography = 'communities', halo = null, mail = true} = {}) {
        const
            me            = this,
            currency      = envelope?.capability?.state ?? 'unobserved',
            scene         = envelope?.scene ?? null,
            snapshotId    = envelope?.snapshotId ?? null,
            byId          = new Map(),
            hidden        = {mail: {nodes: 0, edges: 0}, halo: {nodes: 0, edges: 0}},
            identities    = new Set(),
            identityKinds = new Set(me.identityKinds),
            mailIds       = new Set(),
            mailKinds     = new Set(me.mailKinds),
            mailTypes     = new Set(me.mailTypes),
            routeAt       = new Map();

        if (currency === 'unavailable' || !Array.isArray(scene?.nodes)) {
            return {currency, empty: true, geography, nodes: [], edges: [], edgeTypes: [], seeds: [], index: {}, communities: 0, haloFrom: null, halo: 0, hidden, wells: [], wellCap: null, overCap: 0, identities: [], completeness: scene?.completeness ?? null, snapshotId}
        }

        // the seeds are known before either filter runs: a view filter hides dust, never the route
        for (const id of Array.isArray(scene.route) ? scene.route : []) {
            routeAt.has(id) || routeAt.set(id, routeAt.size)
        }

        for (const node of scene.nodes) {
            if (typeof node?.id === 'string' && !byId.has(node.id) && !mailIds.has(node.id)) {
                identityKinds.has(node.kind) && identities.add(node.id.slice(node.id.indexOf('#') + 1));
                !mail && mailKinds.has(node.kind) && !routeAt.has(node.id) ? mailIds.add(node.id) : byId.set(node.id, node)
            }
        }

        hidden.mail.nodes = mailIds.size;

        const
            compare = (a, b) => a < b ? -1 : a > b ? 1 : 0,
            ids     = [...byId.keys()].sort(compare),
            count   = ids.length,
            at      = new Map(ids.map((id, position) => [id, position])),
            seen    = new Set(),
            links   = [],
            pairs   = new Set();

        for (const edge of Array.isArray(scene.edges) ? scene.edges : []) {
            const {from, to} = edge ?? {}, type = edge?.type ?? null;

            if (!mail && (mailTypes.has(type) || mailIds.has(from) || mailIds.has(to))) {
                hidden.mail.edges++;
                continue
            }

            if (at.has(from) && at.has(to) && !seen.has(`${from}\u0000${to}\u0000${type}`)) {
                const a = at.get(from), b = at.get(to);

                seen.add(`${from}\u0000${to}\u0000${type}`);
                links.push({from, to, type});
                // an undirected neighbour pair, once, whatever its types; a self-loop joins no one
                a !== b && pairs.add(a < b ? a * count + b : b * count + a)
            }
        }

        // the neighbours in compressed rows, by id position
        const offsets = new Uint32Array(count + 1), targets = new Uint32Array(pairs.size * 2), fill = new Uint32Array(count);

        for (const pair of pairs) {
            offsets[Math.floor(pair / count) + 1]++;
            offsets[pair % count + 1]++
        }

        for (let node = 0; node < count; node++) {
            offsets[node + 1] += offsets[node]
        }

        for (const pair of pairs) {
            const a = Math.floor(pair / count), b = pair % count;

            targets[offsets[a] + fill[a]++] = b;
            targets[offsets[b] + fill[b]++] = a
        }

        // an anchor's pull: the Brain's strategic weight, damped by how connected the anchor is in this read
        const pull = new Float64Array(count).fill(-1);
        let anchored = false;

        if (geography === 'strategic') {
            ids.forEach((id, position) => {
                const node = byId.get(id), degree = offsets[position + 1] - offsets[position];

                if (node.gravityWell === true && degree > 0) {
                    pull[position] = (Number.isFinite(node.strategicWeight) ? node.strategicWeight : 0) * Math.log1p(degree);
                    anchored       = true
                }
            })
        }

        const
            golden    = Math.PI * (3 - Math.sqrt(5)),
            // a read without an anchor has no strategic wells, so it lays out as density
            effective = geography === 'strategic' && !anchored ? 'density' : geography,
            density   = effective === 'density' || effective === 'strategic',
            // the well geographies have no community of the unlinked to fall back on
            haloMode  = density && halo === null ? true : halo,
            units    = ids.map(id => me.unitsOf(id)),
            cluster  = new Int32Array(count),
            spot     = new Float64Array(count * 3),
            shown    = new Uint8Array(count).fill(1),
            hops     = new Int32Array(count).fill(-1),
            seeds    = [...routeAt.keys()].filter(id => at.has(id)),
            sphereAt = (slot, slots, radius) => {
                if (slots === 1) {
                    return [0, 0, 0]
                }

                const y = 1 - (slot + 0.5) / slots * 2, ring = Math.sqrt(1 - y * y), theta = golden * slot;

                return [Math.cos(theta) * ring * radius, y * radius, Math.sin(theta) * ring * radius]
            },
            // a point its id draws at `reach` from a centre
            place    = (position, [cx, cy, cz], reach) => {
                const [u, v] = units[position], lift = 2 * u - 1, around = Math.sqrt(1 - lift * lift), phi = 2 * Math.PI * v;

                spot[position * 3]     = cx + reach * around * Math.cos(phi);
                spot[position * 3 + 1] = cy + reach * lift;
                spot[position * 3 + 2] = cz + reach * around * Math.sin(phi)
            };

        let communities, wells = [], outside = [], wellCap = null, overCap = 0;

        if (density) {
            const
                {maxHop, radius}                              = me.wellGeometry,
                walk                                          = effective === 'strategic' ? me.strategicWellsOf(count, offsets, targets, pull) : me.wellsOf(count, offsets, targets),
                {hop, hubs, of, reached, sizes, wells: found} = walk,
                largest                                       = Math.max(1, sizes[0] ?? 1);

            communities = found;
            wellCap     = walk.cap ?? null;
            wells       = hubs.map((position, well) => ({id: ids[position], label: byId.get(ids[position]).label ?? null, size: sizes[well]}));

            of.forEach((well, position) => {
                if (well < 0) {
                    // reached yet in no well: only a full well could have taken it
                    reached?.[position] && overCap++;
                    outside.push(position);
                    return
                }

                // spread the ranks over the sphere, so the largest wells do not stack at one pole
                const
                    slot  = (well * 7919 + 13) % communities,
                    steps = Math.min(hop[position], maxHop),
                    reach = steps === 0 ? 0 : (0.07 + 0.3 * Math.cbrt(sizes[well] / largest)) * (0.16 + 0.21 * steps) * (0.7 + 0.6 * units[position][2]);

                cluster[position] = well;
                place(position, sphereAt(slot, communities, radius), reach)
            })
        } else {
            const
                {communities: found, of, unlinked} = me.communitiesOf(count, offsets, targets),
                {minSpread, radius, spread}        = me.geometry,
                // with a halo, the community of the unlinked leaves the geography
                apart                              = haloMode !== null && unlinked !== null,
                sizes                              = new Uint32Array(found);

            communities = apart ? found - 1 : found;

            of.forEach((community, position) => {
                if (apart && community === unlinked) {
                    outside.push(position)
                } else {
                    cluster[position] = apart && community > unlinked ? community - 1 : community;
                    sizes[cluster[position]]++
                }
            });

            const largest = sizes.reduce((most, size) => Math.max(most, size), 1), ballOf = Math.min(spread, 0.45 * Math.sqrt(4 * Math.PI / Math.max(1, communities)));

            for (let position = 0; position < count; position++) {
                if (!apart || of[position] !== unlinked) {
                    const community = cluster[position];

                    place(position, sphereAt(community, communities, radius), Math.max(minSpread, ballOf * Math.cbrt(sizes[community] / largest)) * Math.cbrt(units[position][2]))
                }
            }
        }

        const {around, bands, depth, radius: shell} = me.haloGeometry;

        for (const position of outside) {
            if (haloMode === false && !routeAt.has(ids[position])) {
                shown[position] = 0
            } else {
                const [u, v, w] = units[position];

                cluster[position] = communities + Math.min(bands - 1, Math.floor(u * bands)) * around + Math.min(around - 1, Math.floor(v * around));
                place(position, [0, 0, 0], shell + depth * w)
            }
        }

        const haloed = outside.filter(position => shown[position] === 1).length;

        hidden.halo.nodes = outside.length - haloed;

        // breadth-first from every seed at once
        let frontier = seeds.map(id => at.get(id));

        frontier.forEach(node => hops[node] = 0);

        for (let hop = 1; frontier.length; hop++) {
            const next = [];

            for (const node of frontier) {
                for (let k = offsets[node]; k < offsets[node + 1]; k++) {
                    if (hops[targets[k]] < 0) {
                        hops[targets[k]] = hop;
                        next.push(targets[k])
                    }
                }
            }

            frontier = next
        }

        const
            visible = id => shown[at.get(id)] === 1,
            drawn   = seeds.filter(visible),
            order   = [...drawn, ...ids.filter(id => !routeAt.has(id) && visible(id))],
            index   = Object.fromEntries(order.map((id, position) => [id, position])),
            nodes   = order.map(id => {
                const position = at.get(id), node = byId.get(id);

                return {
                    id,
                    kind          : node.kind  ?? null,
                    label         : node.label ?? null,
                    rank          : routeAt.has(id) ? routeAt.get(id) + 1 : null,
                    hop           : hops[position] < 0 ? null : hops[position],
                    cluster       : cluster[position],
                    x             : spot[position * 3],
                    y             : spot[position * 3 + 1],
                    z             : spot[position * 3 + 2],
                    // the read's own attribution, state and recency ride along for the lens and the heat
                    authoredBy    : node.authoredBy ?? null,
                    assignedTo    : Array.isArray(node.assignedTo) ? node.assignedTo : null,
                    memoryOf      : node.memoryOf ?? null,
                    state         : node.state ?? null,
                    lastActivityAt: Number.isFinite(node.lastActivityAt) ? node.lastActivityAt : null
                }
            }),
            // a hidden node takes its relations with it
            edges   = links
                .filter(link => Object.hasOwn(index, link.from) && Object.hasOwn(index, link.to))
                .map(link => ({pair: [index[link.from], index[link.to]], type: link.type}))
                .sort((a, b) => a.pair[0] - b.pair[0] || a.pair[1] - b.pair[1] || compare(String(a.type), String(b.type)));

        hidden.halo.edges = links.length - edges.length;

        return {
            currency,
            empty       : nodes.length === 0,
            geography   : effective,
            nodes,
            edges       : edges.map(edge => edge.pair),
            edgeTypes   : edges.map(edge => edge.type),
            seeds       : drawn.map((id, position) => position),
            index,
            communities,
            haloFrom    : haloMode === true || haloed > 0 ? communities : null,
            halo        : haloed,
            hidden,
            wells,
            wellCap,
            overCap,
            identities  : [...identities].sort(compare),
            completeness: scene.completeness ?? null,
            snapshotId
        }
    }

    /**
     * @summary The heat overlay over a scene: per node, how much attention it drew within the
     * {@link #attention} window, by the named events of {@link #heatEvents}, which also name the kinds that carry
     * a source. An event's heat falls from 1 at its instant to 0 at the window's end. An open work item heats, and
     * a merged or closed one retires to 0, by {@link #workStates}. Its state and its time are what the Brain's last
     * ingestion stored, and the read does not say how fresh that is, so an item merged since still heats until the
     * next ingestion. This is a work item's lifecycle, never a task's. A node of a kind the events do not name takes
     * a share of its hottest neighbour's heat. Heat is unknown (`NaN`) where the read cannot say: a read that carries
     * no activity time at all (an older Brain), a node without its time, or a work item whose state the read omits
     * or cannot interpret. The heat moves no node; it is a channel beside the positions.
     * @param {Object} scene A {@link #fromGraphScene} scene
     * @param {Number} [now=Date.now()] Epoch ms
     * @returns {Float32Array} Per node, 0…1, or `NaN` for unknown
     */
    heatOf(scene, now = Date.now()) {
        const
            me                 = this,
            {nodes, edges}     = scene,
            {spread, windowMs} = me.attention,
            heat               = new Float32Array(nodes.length).fill(NaN),
            fade               = at => at === null ? NaN : Math.max(0, Math.min(1, 1 - (now - at) / windowMs)),
            derived            = [];

        if (!nodes.some(node => node.lastActivityAt !== null)) {
            return heat
        }

        nodes.forEach((node, index) => {
            const event = me.heatEvents[node.kind];

            if (event === undefined) {
                derived.push(index)
            } else if (event === false) {
                heat[index] = 0
            } else if (event === 'open') {
                const state = me.workStates[node.state];

                heat[index] = state === 'open' ? fade(node.lastActivityAt) : state === 'retired' ? 0 : NaN
            } else if (event === true) {
                heat[index] = fade(node.lastActivityAt)
            }
        });

        if (derived.length) {
            const
                hottest = new Float32Array(nodes.length).fill(-1),
                unknown = new Uint8Array(nodes.length),
                sourced = new Uint8Array(nodes.length).fill(1);

            derived.forEach(index => sourced[index] = 0);

            // one hop from the nodes with a source, read before any derived heat lands, so the order of the rows
            // never matters and a derived node lends nothing
            for (const [a, b] of edges) {
                for (const [from, to] of [[a, b], [b, a]]) {
                    if (sourced[from]) {
                        Number.isNaN(heat[from]) ? unknown[to] = 1 : hottest[to] = Math.max(hottest[to], heat[from])
                    }
                }
            }

            for (const index of derived) {
                heat[index] = hottest[index] >= 0 ? hottest[index] * spread : unknown[index] ? NaN : 0
            }
        }

        return heat
    }

    /**
     * @summary The team lens over a scene: per node, the checked peer it belongs to by the read's attribution —
     * the author or an assignee of an issue or PR, the identity of a memory. A node two checked peers share belongs
     * to the one checked first. The lens moves no node; it is a channel beside the positions.
     * @param {Object}   scene   A {@link #fromGraphScene} scene
     * @param {String[]} checked The checked peers' identities, in the order their hues are listed
     * @returns {Uint16Array|null} Per node, 1 + its peer's index in `checked`, 0 for none; `null` with no peer checked
     */
    lensOf(scene, checked) {
        if (!checked?.length) {
            return null
        }

        const rank = new Map(checked.map((id, index) => [id, index + 1])), lens = new Uint16Array(scene.nodes.length);

        scene.nodes.forEach((node, index) => {
            for (const id of [node.authoredBy, ...(node.assignedTo ?? []), node.memoryOf]) {
                const at = rank.get(id);

                if (at && (lens[index] === 0 || at < lens[index])) {
                    lens[index] = at
                }
            }
        });

        return lens
    }

    /**
     * @summary The peers a scene attributes nodes to — the authors and assignees of issues and PRs, the identities
     * of memories — each with the count of its nodes and whether it is on the team (the read holds its identity,
     * {@link #fromGraphScene}'s `identities`), busiest first and by identity on a tie. The registry need not know
     * them: the lens reads the graph's own attribution.
     * @param {Object|null} scene A {@link #fromGraphScene} scene
     * @returns {{id: String, nodes: Number, team: Boolean}[]}
     */
    peersOf(scene) {
        const counts = new Map(), team = new Set(scene?.identities);

        for (const node of scene?.nodes ?? []) {
            new Set([node.authoredBy, ...(node.assignedTo ?? []), node.memoryOf].filter(Boolean)).forEach(id => counts.set(id, (counts.get(id) ?? 0) + 1))
        }

        return [...counts]
            .map(([id, nodes]) => ({id, nodes, team: team.has(id)}))
            .sort((a, b) => b.nodes - a.nodes || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    }

    /**
     * @summary What a node is to the first checked peer it belongs to: `authored`, `assigned` or `memory`, with
     * `changed recently` beside it when the node changed within the {@link #attention} window. Attribution is
     * history, so an old assignment never reads as current work: nothing here says who works on it now.
     * @param {Object}   node    A {@link #fromGraphScene} node
     * @param {String[]} checked The checked peers' identities, in check order
     * @param {Number}   [now=Date.now()] Epoch ms
     * @returns {{peer: String, role: String}|null}
     */
    roleOf(node, checked, now = Date.now()) {
        for (const peer of checked ?? []) {
            const role = node.authoredBy === peer ? 'authored' : node.assignedTo?.includes(peer) ? 'assigned' : node.memoryOf === peer ? 'memory' : null;

            if (role) {
                return {peer, role: node.lastActivityAt !== null && now - node.lastActivityAt <= this.attention.windowMs ? `${role} · changed recently` : role}
            }
        }

        return null
    }

    /**
     * @summary Delegates capped strategic-well partitioning to
     * {@link AgentOS.util.ObservatoryGraphPartition#strategicWellsOf} using this layout's
     * {@link #strategicGeometry} defaults.
     * @param {Number}       count   The nodes
     * @param {Uint32Array}  offsets `count + 1` row starts into `targets`
     * @param {Uint32Array}  targets Neighbour positions
     * @param {Float64Array} pull    Per node, its pull when it may anchor a well, negative otherwise
     * @param {Object}       [geometry=this.strategicGeometry] `{anchors, maxShare}`
     * @returns {{wells: Number, of: Int32Array, hop: Int32Array, hubs: Number[], sizes: Number[], cap: Number, reached: Uint8Array}}
     */
    strategicWellsOf(count, offsets, targets, pull, geometry = this.strategicGeometry) {
        return ObservatoryGraphPartition.strategicWellsOf(count, offsets, targets, pull, {...this.strategicGeometry, ...geometry})
    }

    /**
     * @summary Three unit floats drawn from an id, the same on every run: an FNV-1a hash seeds a mulberry32 draw.
     * @param {String} id
     * @returns {Number[]} `[u, v, w]`, each in `[0, 1)`
     */
    unitsOf(id) {
        let hash = 2166136261;

        for (let i = 0; i < id.length; i++) {
            hash = Math.imul(hash ^ id.charCodeAt(i), 16777619)
        }

        const draw = () => {
            hash = hash + 0x6D2B79F5 | 0;

            let t = Math.imul(hash ^ hash >>> 15, 1 | hash);

            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;

            return ((t ^ t >>> 14) >>> 0) / 4294967296
        };

        return [draw(), draw(), draw()]
    }

    /**
     * @summary Delegates density-well partitioning to
     * {@link AgentOS.util.ObservatoryGraphPartition#wellsOf} using this layout's {@link #wellGeometry} hub cap.
     * @param {Number}      count   The nodes
     * @param {Uint32Array} offsets `count + 1` row starts into `targets`
     * @param {Uint32Array} targets Neighbour positions
     * @param {Number}      [hubs=this.wellGeometry.hubs] The most wells
     * @returns {{wells: Number, of: Int32Array, hop: Int32Array, hubs: Number[], sizes: Number[]}}
     */
    wellsOf(count, offsets, targets, hubs = this.wellGeometry.hubs) {
        return ObservatoryGraphPartition.wellsOf(count, offsets, targets, hubs)
    }

    /**
     * @summary A scene as the canvas worker takes it: typed arrays by node index, and no node objects or ids.
     * A read of any size crosses the worker boundary as a few buffers, where 100k node objects cost a quarter
     * of a second to clone on every read. The renderer answers indices, and the App Worker resolves them
     * against the scene it holds. Text crosses only as names: one per well, and one per node for the engine's
     * near look, which picks the nodes nearest the camera's target on every frame. A node whose label is only its
     * id, as a tag concept's is, stays unnamed.
     * @param {Object|null} scene A {@link #fromGraphScene} scene
     * @returns {Object|null} `{communities, completeness, count, currency, empty, haloFrom, snapshotId}` with
     * `positions` (`x, y, z` per node), `clusters` (a cluster per node), `edges` (index pairs), `seeds`
     * (node indices in route order), `ranks` (one per seed), `names` (a label per node, `''` for none; `null`
     * while no node has one) and `wells`, largest first: `nodes` (each well's hub), `sizes` (its node count) and
     * `texts` (its label, else the hub's id)
     */
    wire(scene) {
        if (!scene) {
            return null
        }

        const
            {edges, nodes, seeds} = scene,
            count     = nodes.length,
            positions = new Float32Array(count * 3),
            clusters  = new Uint32Array(count),
            pairs     = new Uint32Array(edges.length * 2),
            // an id is qualified as `origin#id`, and a label equal to what follows the `#` names nothing
            names     = nodes.map(({id, label}) => label && label !== id.slice(id.indexOf('#') + 1) ? label : ''),
            wells     = (scene.wells ?? []).filter(well => Object.hasOwn(scene.index, well.id));

        nodes.forEach(({cluster, x, y, z}, index) => {
            positions.set([x, y, z], index * 3);
            clusters[index] = cluster
        });

        edges.forEach((pair, index) => pairs.set(pair, index * 2));

        return {
            clusters,
            communities : scene.communities,
            completeness: scene.completeness,
            count,
            currency    : scene.currency,
            edges       : pairs,
            empty       : scene.empty,
            haloFrom    : scene.haloFrom ?? null,
            names       : names.some(Boolean) ? names : null,
            positions,
            ranks       : Uint32Array.from(seeds, index => nodes[index].rank),
            seeds       : Uint32Array.from(seeds),
            snapshotId  : scene.snapshotId,
            wells       : {
                nodes: Uint32Array.from(wells, well => scene.index[well.id]),
                sizes: Uint32Array.from(wells, well => well.size),
                texts: wells.map(well => well.label ?? well.id)
            }
        }
    }
}

export default Neo.setupClass(ObservatorySceneLayout);
