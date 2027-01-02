import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary Pure CSR graph-partitioning algorithms for the Observatory: Louvain communities, density and strategic wells.
 *
 * Stateless and deterministic over compressed-sparse-row graphs for {@link AgentOS.util.ObservatorySceneLayout}.
 * @class AgentOS.util.ObservatoryGraphPartition
 * @extends Neo.core.Base
 * @singleton
 */
class ObservatoryGraphPartition extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.ObservatoryGraphPartition'
         * @protected
         */
        className: 'AgentOS.util.ObservatoryGraphPartition',
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

    /**
     * @summary The graph of the communities: one node each, the weights between two summed, a community's
     * internal weight kept as its self weight.
     * @param {Object}      graph       See {@link #moveLocally}
     * @param {Uint32Array} community   The level's community per node
     * @param {Number}      communities
     * @returns {Object} The next level's graph
     */
    aggregate({count, offsets, targets, weights, selfWeights}, community, communities) {
        const inner = new Float64Array(communities), links = Array.from({length: communities}, () => new Map());

        for (let node = 0; node < count; node++) {
            const own = community[node];

            inner[own] += selfWeights[node];

            for (let k = offsets[node]; k < offsets[node + 1]; k++) {
                const other = community[targets[k]];

                // an inner edge is visited from both ends
                other === own ? inner[own] += weights[k] / 2 : links[own].set(other, (links[own].get(other) ?? 0) + weights[k])
            }
        }

        const next = new Uint32Array(communities + 1);

        links.forEach((map, own) => next[own + 1] = next[own] + map.size);

        const nextTargets = new Uint32Array(next[communities]), nextWeights = new Float64Array(next[communities]);

        links.forEach((map, own) => {
            let k = next[own];

            for (const [other, weight] of map) {
                nextTargets[k]   = other;
                nextWeights[k++] = weight
            }
        });

        return {count: communities, offsets: next, targets: nextTargets, weights: nextWeights, selfWeights: inner}
    }

    /**
     * @summary The communities of a graph in compressed rows, by modularity (Louvain): local moving on each level
     * ({@link #moveLocally}), then the communities aggregate into the next level's nodes ({@link #aggregate}),
     * until a level moves nothing. A node without an edge joins the one community of unlinked nodes. Communities
     * are numbered by their first member, so the result depends on the nodes' order and the edges alone.
     * @param {Number}      count   The nodes
     * @param {Uint32Array} offsets `count + 1` row starts into `targets`
     * @param {Uint32Array} targets Neighbour positions
     * @param {Object}      [search={levels: 12, passes: 24}] Bounds of the search: `{levels, passes}`
     * @returns {{communities: Number, of: Uint32Array, unlinked: Number|null}} `unlinked` is the community of the
     *     nodes without an edge, `null` when every node has one
     */
    communitiesOf(count, offsets, targets, search = {levels: 12, passes: 24}) {
        const me = this, member = Uint32Array.from({length: count}, (item, node) => node);
        let graph = {count, offsets, targets, weights: new Float64Array(targets.length).fill(1), selfWeights: new Float64Array(count)};

        for (let level = 0; level < (search.levels ?? 12); level++) {
            const {moved, community, communities} = me.moveLocally(graph, search.passes);

            if (!moved) {
                break
            }

            member.forEach((node, original) => member[original] = community[node]);
            graph = me.aggregate(graph, community, communities)
        }

        const of = new Uint32Array(count), numbering = new Map();

        for (let node = 0; node < count; node++) {
            // `count` names no community, so it is free for the unlinked one
            const label = offsets[node] === offsets[node + 1] ? count : member[node];

            numbering.has(label) || numbering.set(label, numbering.size);
            of[node] = numbering.get(label)
        }

        return {communities: numbering.size, of, unlinked: numbering.has(count) ? numbering.get(count) : null}
    }

    /**
     * @summary One level of modularity local moving: each node, in order, joins the neighbouring community that gains
     * the most modularity, staying on a tie with its own and preferring the smaller index on any other tie, until a
     * pass moves nothing. Weights are integer sums, so the arithmetic is exact and the result depends on the nodes'
     * order and the graph alone.
     * @param {Object} graph `{count, offsets, targets, weights, selfWeights}`, weighted compressed rows
     * @param {Number} [passes=24] Maximum local-moving passes on this level
     * @returns {{moved: Boolean, community: Uint32Array, communities: Number}}
     */
    moveLocally({count, offsets, targets, weights, selfWeights}, passes = 24) {
        const
            degree    = new Float64Array(count),
            total     = new Float64Array(count),
            community = Uint32Array.from({length: count}, (item, node) => node),
            linkTo    = new Float64Array(count),
            touched   = [];
        let moved = false, twiceM = 0;

        for (let node = 0; node < count; node++) {
            let sum = 2 * selfWeights[node];

            for (let k = offsets[node]; k < offsets[node + 1]; k++) {
                sum += weights[k]
            }

            degree[node] = total[node] = sum;
            twiceM += sum
        }

        for (let pass = 0; twiceM && pass < passes; pass++) {
            let changes = 0;

            for (let node = 0; node < count; node++) {
                const own = community[node], share = degree[node] / twiceM;

                for (let k = offsets[node]; k < offsets[node + 1]; k++) {
                    const target = community[targets[k]];

                    linkTo[target] === 0 && touched.push(target);
                    linkTo[target] += weights[k]
                }

                total[own] -= degree[node];

                let best = own, bestGain = linkTo[own] - total[own] * share;

                for (const candidate of touched) {
                    const gain = linkTo[candidate] - total[candidate] * share;

                    if (gain > bestGain || gain === bestGain && best !== own && candidate < best) {
                        best     = candidate;
                        bestGain = gain
                    }
                }

                total[best] += degree[node];

                if (best !== own) {
                    community[node] = best;
                    changes++
                }

                for (const candidate of touched) {
                    linkTo[candidate] = 0
                }

                touched.length = 0
            }

            if (!changes) {
                break
            }

            moved = true
        }

        const numbering = new Map();

        community.forEach((label, node) => {
            numbering.has(label) || numbering.set(label, numbering.size);
            community[node] = numbering.get(label)
        });

        return {moved, community, communities: numbering.size}
    }

    /**
     * @summary Numbers the wells of a walk by size, largest first and by rank on a tie: shared by {@link #wellsOf} and {@link #strategicWellsOf}.
     * @param {Number[]} anchors The anchor of each well, by rank
     * @param {Object}   walk    {@link #walkWells}' `{well, hop}`
     * @returns {{wells: Number, of: Int32Array, hop: Int32Array, hubs: Number[], sizes: Number[]}}
     */
    numberWells(anchors, {well, hop}) {
        const sizes = new Uint32Array(anchors.length), renumber = new Int32Array(anchors.length);

        well.forEach(rank => rank >= 0 && sizes[rank]++);

        const bySize = anchors.map((node, rank) => rank).sort((a, b) => sizes[b] - sizes[a] || a - b);

        bySize.forEach((rank, position) => renumber[rank] = position);

        return {
            wells: anchors.length,
            of   : well.map(rank => rank < 0 ? -1 : renumber[rank]),
            hop,
            hubs : bySize.map(rank => anchors[rank]),
            sizes: bySize.map(rank => sizes[rank])
        }
    }

    /**
     * @summary The nodes a breadth-first walk from the anchors reaches, and how many: the walk without its wells,
     * one flag per node. What an uncapped walk would put in a well, it reaches.
     * @param {Number}      count   The nodes
     * @param {Uint32Array} offsets `count + 1` row starts into `targets`
     * @param {Uint32Array} targets Neighbour positions
     * @param {Number[]}    anchors Where the walk starts
     * @returns {{reached: Uint8Array, count: Number}} `reached` is 1 for each node the walk reaches, anchors included
     */
    reachOf(count, offsets, targets, anchors) {
        const reached = new Uint8Array(count), queue = new Uint32Array(count);
        let tail = 0;

        for (const node of anchors) {
            if (!reached[node]) {
                reached[node]  = 1;
                queue[tail++] = node
            }
        }

        for (let head = 0; head < tail; head++) {
            const node = queue[head];

            for (let k = offsets[node]; k < offsets[node + 1]; k++) {
                if (!reached[targets[k]]) {
                    reached[targets[k]] = 1;
                    queue[tail++]      = targets[k]
                }
            }
        }

        return {reached, count: tail}
    }

    /**
     * @summary The strategic wells of a graph in compressed rows: at most `anchors` of the nodes with a pull attract, the
     * strongest first (then by degree, then position), and the walk gives each node the well that reaches it first, as in
     * {@link #wellsOf}, except that a well holds at most `cap` nodes. The cap is `maxShare` times the mean size the uncapped
     * walk gives each well, so it scales with the read. A full well stops growing, a node it no longer takes stays open to a
     * well with room, and a node no well takes is in no well. Wells are numbered by size, the largest first.
     * @param {Number}       count   The nodes
     * @param {Uint32Array}  offsets `count + 1` row starts into `targets`
     * @param {Uint32Array}  targets Neighbour positions
     * @param {Float64Array} pull    Per node, its pull when it may anchor a well, negative otherwise
     * @param {Object}       [geometry={anchors: 48, maxShare: 4}] `{anchors, maxShare}`
     * @returns {{wells: Number, of: Int32Array, hop: Int32Array, hubs: Number[], sizes: Number[], cap: Number, reached: Uint8Array}}
     *     `reached` flags every node the anchors reach ({@link #reachOf}), so a node it flags in no well is one the cap refused
     */
    strategicWellsOf(count, offsets, targets, pull, {anchors = 48, maxShare = 4} = {}) {
        const
            me     = this,
            chosen = Array.from({length: count}, (item, node) => node)
                .filter(node => pull[node] >= 0)
                .sort((a, b) => pull[b] - pull[a] || (offsets[b + 1] - offsets[b]) - (offsets[a + 1] - offsets[a]) || a - b)
                .slice(0, anchors),
            reach  = me.reachOf(count, offsets, targets, chosen),
            cap    = Math.max(1, Math.ceil(maxShare * reach.count / Math.max(1, chosen.length)));

        return {...me.numberWells(chosen, me.walkWells(count, offsets, targets, chosen, cap)), cap, reached: reach.reached}
    }

    /**
     * @summary A breadth-first walk from every anchor at once, which gives each node the well that reaches it
     * first and its hop distance. A well that holds `cap` nodes stops growing.
     * @param {Number}      count   The nodes
     * @param {Uint32Array} offsets `count + 1` row starts into `targets`
     * @param {Uint32Array} targets Neighbour positions
     * @param {Number[]}    anchors The anchor of each well, by rank
     * @param {Number}      [cap=Infinity] The most nodes a well holds
     * @returns {{well: Int32Array, hop: Int32Array}} A well rank and a hop per node, `-1` for none
     */
    walkWells(count, offsets, targets, anchors, cap = Infinity) {
        const well = new Int32Array(count).fill(-1), hop = new Int32Array(count).fill(-1), sizes = new Uint32Array(anchors.length);

        anchors.forEach((node, rank) => {
            well[node]  = rank;
            hop[node]   = 0;
            sizes[rank] = 1
        });

        // every level of the walk holds its nodes in well rank order (the anchors start it in rank order, and each
        // level is discovered from the one before in that order), so the first well to reach a node is the best
        // ranked of those reaching it in that step, whatever the order of a node's rows
        for (let frontier = anchors, step = 1; frontier.length; step++) {
            const next = [];

            for (const node of frontier) {
                const rank = well[node];

                for (let k = offsets[node]; k < offsets[node + 1] && sizes[rank] < cap; k++) {
                    const other = targets[k];

                    if (hop[other] < 0) {
                        hop[other]  = step;
                        well[other] = rank;
                        sizes[rank]++;
                        next.push(other)
                    }
                }
            }

            frontier = next
        }

        return {well, hop}
    }

    /**
     * @summary The density wells of a graph in compressed rows: the `hubs` best-connected nodes (degree, then position)
     * attract, never a leaf, since a node with one relation is no centre, so a small graph gets no wells of one. A
     * breadth-first walk from all hubs at once gives every node the hub it reaches first, with its hop distance. A node
     * that two wells reach in the same step joins the one that ranks first, so the result depends on the graph alone, never
     * on the order of its rows. A node no hub reaches, and a node without an edge, is in no well. Wells are numbered by size, the largest first.
     * @param {Number}      count   The nodes
     * @param {Uint32Array} offsets `count + 1` row starts into `targets`
     * @param {Uint32Array} targets Neighbour positions
     * @param {Number}      [hubs=48] The most wells
     * @returns {{wells: Number, of: Int32Array, hop: Int32Array, hubs: Number[], sizes: Number[]}} `of` is a
     *     well per node, `-1` for none; `hubs` and `sizes` are by well
     */
    wellsOf(count, offsets, targets, hubs = 48) {
        const
            degreeOf = node => offsets[node + 1] - offsets[node],
            anchors  = Array.from({length: count}, (item, node) => node)
                .filter(node => degreeOf(node) > 1)
                .sort((a, b) => degreeOf(b) - degreeOf(a) || a - b)
                .slice(0, hubs);

        return this.numberWells(anchors, this.walkWells(count, offsets, targets, anchors))
    }
}

export default Neo.setupClass(ObservatoryGraphPartition);
