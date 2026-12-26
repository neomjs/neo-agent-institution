import Base            from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import {PALETTES, rgb} from '../canvas/fmPalette.mjs';

const TAU = Math.PI * 2;

/**
 * @summary Pure field geometry, density/healing simulation, theme color derivation, and 2D drawing routines for
 * {@link AgentOS.canvas.Home}.
 *
 * Stateless and Canvas-worker-safe: every method operates strictly on passed typed buffers, geometry configs, and
 * 2D rendering contexts without referencing DOM or window globals. Separating the pure simulation and drawing passes
 * from the Canvas Worker lifecycle shell keeps the renderer testable in Node and overridable through `Neo.overwrites`.
 *
 * @class AgentOS.util.HomeFieldRenderer
 * @extends Neo.core.Base
 * @singleton
 */
class HomeFieldRenderer extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.util.HomeFieldRenderer'
         * @protected
         */
        className: 'AgentOS.util.HomeFieldRenderer',
        /**
         * Alpha quantization steps a mote link fades through, stroked once per bucket.
         * @member {Number} buckets=4
         */
        buckets: 4,
        /**
         * Edge length in CSS pixels of a lit mark's cached radial glow sprite.
         * @member {Number} glowSize=64
         */
        glowSize: 64,
        /**
         * Depth layers from far to near.
         * @member {Number} layers=3
         */
        layers: 3,
        /**
         * Maximum link pairs stored per alpha bucket per frame.
         * @member {Number} pairsPerBucket=1024
         */
        pairsPerBucket: 1024,
        /**
         * Maximum concurrent click ripples tracked in the ripple buffer.
         * @member {Number} ripples=4
         */
        ripples: 4,
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true,
        /**
         * Float32 stride per mote: `x, y, vx, vy, layer, phase`.
         * @member {Number} stride=6
         */
        stride: 6
    }

    /**
     * @summary Inserts a new click ripple at `(x, y)` into the first free slot (`age < 0`), or overwrites the oldest
     * active ripple when every slot is occupied.
     * @param {Object}       data         Ripple insertion parameters
     * @param {Float32Array} data.ripples Packed ripple buffer (`x, y, age` triples)
     * @param {Number}       data.x       Canvas-relative click x coordinate in CSS pixels
     * @param {Number}       data.y       Canvas-relative click y coordinate in CSS pixels
     * @returns {Number} The chosen slot index
     */
    addRipple({ripples, x, y}) {
        let count = this.ripples,
            slot  = 0,
            r;

        for (r = 0; r < count; r++) {
            if (ripples[r * 3 + 2] < 0) {
                slot = r;
                break
            }

            ripples[r * 3 + 2] > ripples[slot * 3 + 2] && (slot = r)
        }

        ripples[slot * 3]     = x;
        ripples[slot * 3 + 1] = y;
        ripples[slot * 3 + 2] = 0;

        return slot
    }

    /**
     * @summary Computes the wrap-domain mote count for a viewport size so visible density matches `field.density`
     * clamped to `[moteMin, moteMax]` and total pairwise work never exceeds `field.moteCap`.
     * @param {Object} data        Count calculation inputs
     * @param {Object} data.field  Field geometry configuration
     * @param {Number} data.height Surface height in CSS pixels
     * @param {Number} data.width  Surface width in CSS pixels
     * @returns {Number} Number of motes to seed across the wrap domain (`0` when area is non-positive)
     */
    computeMoteCount({field, height, width}) {
        let area    = width * height,
            margin  = field.link,
            domainW = width  + margin * 2,
            domainH = height + margin * 2,
            visible = Math.min(field.moteMax, Math.max(field.moteMin, area / field.density));

        return area > 0 ? Math.min(field.moteCap, Math.round(visible * domainW * domainH / area)) : 0
    }

    /**
     * @summary Computes the team ring ellipse for a surface size: right of the hero column on wide viewports
     * (`width >= 900`) and below it on narrow viewports.
     * @param {Object} data        Surface dimensions
     * @param {Number} data.height Surface height in CSS pixels
     * @param {Number} data.width  Surface width in CSS pixels
     * @returns {{cx: Number, cy: Number, rx: Number, ry: Number}}
     */
    computeRing({height, width}) {
        let wide = width >= 900;

        return {
            cx: width  * (wide ? 0.72 : 0.5),
            cy: height * (wide ? 0.5  : 0.74),
            rx: Math.min(width  * (wide ? 0.2  : 0.38), 300),
            ry: Math.min(height * (wide ? 0.28 : 0.16), 190)
        }
    }

    /**
     * @summary Counts how many drawn motes currently fall inside the visible canvas bounds.
     * @param {Object}            data            Visibility count inputs
     * @param {Object|null}       data.canvasSize `{width, height}` in CSS pixels
     * @param {Float32Array|null} data.drawn      Packed `(x, y)` drawn mote coordinates
     * @param {Number}            data.moteCount  Active mote count
     * @returns {Number} Number of motes within `[0, width] × [0, height]`
     */
    countVisible({canvasSize, drawn, moteCount}) {
        let count = 0,
            i, x, y;

        if (drawn && canvasSize) {
            for (i = 0; i < moteCount; i++) {
                x = drawn[i * 2];
                y = drawn[i * 2 + 1];

                x >= 0 && x <= canvasSize.width && y >= 0 && y <= canvasSize.height && count++
            }
        }

        return count
    }

    /**
     * @summary Builds the radial signal haze gradient centered on the team ring, or `null` without a context or ring.
     * @param {Object}                                  data         Haze gradient inputs
     * @param {OffscreenCanvasRenderingContext2D|null}  data.ctx     2D rendering context
     * @param {Number}                                  data.height  Surface height in CSS pixels
     * @param {Object}                                  data.palette Resolved theme palette
     * @param {Object|null}                             data.ring    Ring center `{cx, cy, rx, ry}`
     * @param {Object}                                  data.style   Resolved theme field style
     * @param {Number}                                  data.width   Surface width in CSS pixels
     * @returns {CanvasGradient|null}
     */
    createHazeGradient({ctx, height, palette, ring, style, width}) {
        let me = this,
            haze;

        if (!ctx || !ring) {
            return null
        }

        haze = ctx.createRadialGradient(ring.cx, ring.cy, 0, ring.cx, ring.cy, Math.max(width, height) * 0.5);
        haze.addColorStop(0, me.rgba(palette.signal, style.haze));
        haze.addColorStop(1, me.rgba(palette.signal, 0));

        return haze
    }

    /**
     * @summary Returns a seeded mulberry32 PRNG producing deterministic floats in `[0, 1)` so a rest layout is a pure
     * function of viewport size and seed.
     * @param {Number} seed Initial 32-bit integer seed
     * @returns {Function} Zero-argument generator returning floats in `[0, 1)`
     */
    createPrng(seed) {
        let state = seed;

        return () => {
            state = state + 0x6D2B79F5 | 0;

            let t = Math.imul(state ^ state >>> 15, 1 | state);

            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;

            return ((t ^ t >>> 14) >>> 0) / 4294967296
        }
    }

    /**
     * @summary Renders one complete Home field frame: clears at device pixel ratio, draws links, motes, ripples,
     * quiet-zone erasures, background haze, and foreground team marks, then resets composite state.
     * @param {Object}                                 data            Complete frame rendering payload
     * @param {Object}                                 data.canvasSize `{width, height, devicePixelRatio}`
     * @param {OffscreenCanvasRenderingContext2D}      data.ctx        Target 2D context
     * @param {Float32Array}                           data.drawn      Displaced mote coordinates `(x, y)`
     * @param {Object}                                 data.field      Field geometry config
     * @param {Object}                                 data.fieldStyle Per-theme alpha and glow table
     * @param {OffscreenCanvas|null}                   data.glow       Cached lit-mark glow sprite
     * @param {CanvasGradient|null}                    data.haze       Cached radial haze gradient
     * @param {Float32Array|null}                      data.markXY     Mark coordinates `(x, y)`
     * @param {Number}                                 data.moteCount  Active mote count
     * @param {Float32Array}                           data.motes      Packed mote state buffer
     * @param {Uint16Array}                            data.pairCounts Reusable per-bucket pair counters
     * @param {Uint16Array}                            data.pairs      Reusable link pair scratch buffer
     * @param {Object[]}                               data.quiet      Quiet exclusion rects
     * @param {Float32Array}                           data.ripples    Active ripple buffer
     * @param {Object|null}                            data.team       Team summary `{total, up}` or `null`
     * @param {String}                                 data.theme      Active skin (`'dark'` or `'light'`)
     * @param {Number}                                 data.time       Elapsed simulation time in seconds
     */
    drawFrame({canvasSize, ctx, drawn, field, fieldStyle, glow, haze, markXY, moteCount, motes, pairCounts, pairs, quiet, ripples, team, theme, time}) {
        let me               = this,
            {palette, style} = me.resolveTheme({fieldStyle, theme}),
            ratio            = canvasSize.devicePixelRatio || 1;

        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);

        me.drawLinks({ctx, drawn, field, moteCount, motes, pairCounts, pairs, palette, style});
        me.drawMotes({ctx, drawn, field, moteCount, palette, style});
        me.drawRipples({ctx, field, palette, ripples});
        quiet.length && me.drawQuiet({ctx, field, quiet});
        haze && me.drawHaze({canvasSize, ctx, haze});
        team && me.drawMarks({ctx, drawn, field, glow, markXY, moteCount, palette, style, team, theme, time});

        ctx.globalAlpha              = 1;
        ctx.globalCompositeOperation = 'source-over'
    }

    /**
     * @summary Paints the cached radial glow sprite for lit team marks in the active theme's signal colour.
     * @param {Object}                            data         Sprite painting inputs
     * @param {OffscreenCanvasRenderingContext2D} data.ctx     2D context of the `glowSize × glowSize` sprite canvas
     * @param {Object}                            data.palette Resolved theme palette
     */
    drawGlowSprite({ctx, palette}) {
        let me       = this,
            size     = me.glowSize,
            half     = size / 2,
            gradient = ctx.createRadialGradient(half, half, 0, half, half, half);

        gradient.addColorStop(0,    me.rgba(palette.signal, 0.9));
        gradient.addColorStop(0.35, me.rgba(palette.signal, 0.35));
        gradient.addColorStop(1,    me.rgba(palette.signal, 0));

        ctx.clearRect(0, 0, size, size);
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, size, size)
    }

    /**
     * @summary Lays the radial signal haze behind the already-erased field using `destination-over` compositing.
     * @param {Object}                            data            Haze pass inputs
     * @param {Object}                            data.canvasSize `{width, height}` in CSS pixels
     * @param {OffscreenCanvasRenderingContext2D} data.ctx        Target 2D context
     * @param {CanvasGradient}                    data.haze       Cached radial haze gradient
     */
    drawHaze({canvasSize, ctx, haze}) {
        ctx.globalAlpha              = 1;
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle                = haze;
        ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
        ctx.globalCompositeOperation = 'source-over'
    }

    /**
     * @summary Connects nearby motes on the same or adjacent depth layer, quantizing link opacity into alpha buckets
     * so each bucket strokes in a single path.
     * @param {Object}                            data            Link pass inputs
     * @param {OffscreenCanvasRenderingContext2D} data.ctx        Target 2D context
     * @param {Float32Array}                      data.drawn      Displaced mote coordinates `(x, y)`
     * @param {Object}                            data.field      Field geometry config
     * @param {Number}                            data.moteCount  Active mote count
     * @param {Float32Array}                      data.motes      Packed mote buffer
     * @param {Uint16Array}                       data.pairCounts Scratch counts per bucket
     * @param {Uint16Array}                       data.pairs      Scratch index pairs per bucket
     * @param {Object}                            data.palette    Resolved theme palette
     * @param {Object}                            data.style      Resolved theme field style
     */
    drawLinks({ctx, drawn, field, moteCount, motes, pairCounts, pairs, palette, style}) {
        let me             = this,
            buckets        = me.buckets,
            pairsPerBucket = me.pairsPerBucket,
            stride         = me.stride,
            link2          = field.link * field.link,
            a, ax, ay, b, bucket, count, d2, dx, dy, i, j, la, lb, n;

        pairCounts.fill(0);

        for (i = 0; i < moteCount; i++) {
            la = motes[i * stride + 4];
            ax = drawn[i * 2];
            ay = drawn[i * 2 + 1];

            for (j = i + 1; j < moteCount; j++) {
                lb = motes[j * stride + 4];

                if (Math.abs(la - lb) < 2) {
                    dx = drawn[j * 2]     - ax;
                    dy = drawn[j * 2 + 1] - ay;
                    d2 = dx * dx + dy * dy;

                    if (d2 < link2) {
                        bucket = Math.min(buckets - 1, (1 - Math.sqrt(d2) / field.link) * buckets | 0);
                        n      = pairCounts[bucket];

                        if (n < pairsPerBucket) {
                            pairs[(bucket * pairsPerBucket + n) * 2]     = i;
                            pairs[(bucket * pairsPerBucket + n) * 2 + 1] = j;
                            pairCounts[bucket]                           = n + 1
                        }
                    }
                }
            }
        }

        ctx.lineWidth   = 0.7;
        ctx.strokeStyle = palette.inkDim;

        for (bucket = 0; bucket < buckets; bucket++) {
            count = pairCounts[bucket];

            if (count) {
                ctx.globalAlpha = style.link * (bucket + 1) / buckets;
                ctx.beginPath();

                for (n = 0; n < count; n++) {
                    a = pairs[(bucket * pairsPerBucket + n) * 2]     * 2;
                    b = pairs[(bucket * pairsPerBucket + n) * 2 + 1] * 2;

                    ctx.moveTo(drawn[a], drawn[a + 1]);
                    ctx.lineTo(drawn[b], drawn[b + 1])
                }

                ctx.stroke()
            }
        }
    }

    /**
     * @summary Draws the team marks above the haze: signal reaches from lit marks to nearby motes, pulsing glow
     * sprites on lit marks, solid signal cores for lit agents, and equal-diameter hollow rings for unlit agents.
     * @param {Object}                            data           Mark pass inputs
     * @param {OffscreenCanvasRenderingContext2D} data.ctx       Target 2D context
     * @param {Float32Array}                      data.drawn     Displaced mote coordinates `(x, y)`
     * @param {Object}                            data.field     Field geometry config
     * @param {OffscreenCanvas|null}              data.glow      Cached lit-mark glow sprite
     * @param {Float32Array}                      data.markXY    Mark coordinates `(x, y)`
     * @param {Number}                            data.moteCount Active mote count
     * @param {Object}                            data.palette   Resolved theme palette
     * @param {Object}                            data.style     Resolved theme field style
     * @param {Object}                            data.team      Team summary `{total, up}`
     * @param {String}                            data.theme     Active skin (`'dark'` or `'light'`)
     * @param {Number}                            data.time      Elapsed simulation time in seconds
     */
    drawMarks({ctx, drawn, field, glow, markXY, moteCount, palette, style, team, theme, time}) {
        let me          = this,
            {total, up} = team,
            reach2      = field.markLink * field.markLink,
            radius      = me.markRadius(total),
            d2, dx, dy, i, m, side, x, y;

        ctx.lineWidth   = 0.8;
        ctx.strokeStyle = palette.signal;

        for (i = 0; i < total; i++) {
            if (me.isLit({index: i, total, up})) {
                x = markXY[i * 2];
                y = markXY[i * 2 + 1];

                for (m = 0; m < moteCount; m++) {
                    dx = drawn[m * 2]     - x;
                    dy = drawn[m * 2 + 1] - y;
                    d2 = dx * dx + dy * dy;

                    if (d2 < reach2) {
                        ctx.globalAlpha = 0.5 * (1 - Math.sqrt(d2) / field.markLink);
                        ctx.beginPath();
                        ctx.moveTo(x, y);
                        ctx.lineTo(x + dx, y + dy);
                        ctx.stroke()
                    }
                }
            }
        }

        ctx.globalCompositeOperation = theme === 'light' ? 'source-over' : 'lighter';

        for (i = 0; glow && i < total; i++) {
            if (me.isLit({index: i, total, up})) {
                side = radius * 7;

                ctx.globalAlpha = style.glow * (0.8 + 0.2 * Math.sin(time * 1.7 + i * 1.3));
                ctx.drawImage(glow, markXY[i * 2] - side / 2, markXY[i * 2 + 1] - side / 2, side, side)
            }
        }

        ctx.globalAlpha              = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle                = palette.signal;
        ctx.lineWidth                = 1.6;
        ctx.strokeStyle              = palette.inkDim;

        for (i = 0; i < total; i++) {
            x = markXY[i * 2];
            y = markXY[i * 2 + 1];

            ctx.beginPath();

            if (me.isLit({index: i, total, up})) {
                ctx.arc(x, y, radius, 0, TAU);
                ctx.fill()
            } else {
                // inset by half the stroke, so a hollow mark spans exactly a lit one
                ctx.arc(x, y, radius - 0.8, 0, TAU);
                ctx.stroke()
            }
        }
    }

    /**
     * @summary Draws all motes in one batched fill path per depth layer, from far dim motes to near full-ink motes.
     * @param {Object}                            data           Mote pass inputs
     * @param {OffscreenCanvasRenderingContext2D} data.ctx       Target 2D context
     * @param {Float32Array}                      data.drawn     Displaced mote coordinates `(x, y)`
     * @param {Object}                            data.field     Field geometry config
     * @param {Number}                            data.moteCount Active mote count
     * @param {Object}                            data.palette   Resolved theme palette
     * @param {Object}                            data.style     Resolved theme field style
     */
    drawMotes({ctx, drawn, field, moteCount, palette, style}) {
        let layers = this.layers,
            i, layer, radius, x, y;

        for (layer = 0; layer < layers; layer++) {
            radius = field.radius[layer];

            ctx.fillStyle   = layer === layers - 1 ? palette.ink : palette.inkDim;
            ctx.globalAlpha = style.motes[layer];
            ctx.beginPath();

            // the motes interleave by layer at seed time: every layers-th mote from `layer` is this layer's
            for (i = layer; i < moteCount; i += layers) {
                x = drawn[i * 2];
                y = drawn[i * 2 + 1];

                ctx.moveTo(x + radius, y);
                ctx.arc(x, y, radius, 0, TAU)
            }

            ctx.fill()
        }
    }

    /**
     * @summary Erases the field beneath the hero's quiet rects using `destination-out` with per-line font-size
     * feathering and blur so typography stays legible.
     * @param {Object}                            data       Quiet-zone erasure inputs
     * @param {OffscreenCanvasRenderingContext2D} data.ctx   Target 2D context
     * @param {Object}                            data.field Field geometry config (`feather`)
     * @param {Object[]}                          data.quiet Quiet rects `{fontSize, height, width, x, y}`
     */
    drawQuiet({ctx, field, quiet}) {
        let {feather} = field,
            soft;

        ctx.globalAlpha              = 1;
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle                = '#000';

        for (let {fontSize, height, width, x, y} of quiet) {
            soft = fontSize * feather;

            ctx.filter = `blur(${soft / 4}px)`;
            ctx.fillRect(x - soft / 2, y - soft / 2, width + soft, height + soft)
        }

        ctx.filter                   = 'none';
        ctx.globalCompositeOperation = 'source-over'
    }

    /**
     * @summary Strokes every active click ripple as a widening, fading signal ring.
     * @param {Object}                            data         Ripple pass inputs
     * @param {OffscreenCanvasRenderingContext2D} data.ctx     Target 2D context
     * @param {Object}                            data.field   Field geometry config (`ripple`)
     * @param {Object}                            data.palette Resolved theme palette
     * @param {Float32Array}                      data.ripples Packed ripple buffer (`x, y, age` triples)
     */
    drawRipples({ctx, field, palette, ripples}) {
        let count    = this.ripples,
            {ripple} = field,
            age, r;

        ctx.lineWidth   = 1;
        ctx.strokeStyle = palette.signal;

        for (r = 0; r < count; r++) {
            age = ripples[r * 3 + 2];

            if (age >= 0) {
                ctx.globalAlpha = 0.35 * (1 - age / ripple.life);
                ctx.beginPath();
                ctx.arc(ripples[r * 3], ripples[r * 3 + 1], age * ripple.speed, 0, TAU);
                ctx.stroke()
            }
        }
    }

    /**
     * @summary Determines whether the mark at ring slot `index` is lit when `up` of `total` agents are active,
     * distributing lit marks evenly around the ring via Bresenham-style floor steps.
     * @param {Object} data       Mark lighting inputs
     * @param {Number} data.index Zero-based ring slot index
     * @param {Number} data.total Total rostered agents
     * @param {Number} data.up    Count of active agents
     * @returns {Boolean}
     */
    isLit({index, total, up}) {
        return Math.floor((index + 1) * up / total) > Math.floor(index * up / total)
    }

    /**
     * @summary Computes a mark's radius in CSS pixels, shrinking smoothly with team size so large rings never crowd.
     * @param {Number} total Total rostered agents
     * @returns {Number} Radius in CSS pixels clamped to `[2.5, 5.5]`
     */
    markRadius(total) {
        return Math.min(5.5, Math.max(2.5, 44 / Math.sqrt(total)))
    }

    /**
     * @summary Filters out empty/hidden quiet rects and copies `{fontSize, height, width, x, y}` for storage.
     * @param {Object[]} [rects=[]] Raw canvas-relative rects
     * @returns {Object[]} Positive-area quiet rect snapshots
     */
    normalizeQuietRects(rects=[]) {
        return rects
            .filter(rect => rect?.width > 0 && rect?.height > 0)
            .map(({fontSize, height, width, x, y}) => ({fontSize, height, width, x, y}))
    }

    /**
     * @summary Positions team marks around the ring on the near parallax layer, easing smoothly toward target angles
     * when moving (`dt > 0`) or snapping to rest when still (`dt === 0`).
     * @param {Object}            data            Mark placement inputs
     * @param {Number}            data.dt         Seconds since last frame (`0` sets marks at rest)
     * @param {Object}            data.field      Field geometry config (`orbit`)
     * @param {Float32Array|null} data.markAngles Mutable per-mark angle buffer
     * @param {Float32Array|null} data.markXY     Mutable per-mark `(x, y)` output buffer
     * @param {Float32Array}      data.offsets    Per-layer parallax offsets
     * @param {Object|null}       data.ring       Ring geometry `{cx, cy, rx, ry}`
     * @param {Boolean}           data.still      Whether motion is suppressed
     * @param {Object|null}       data.team       Team summary `{total, up}` or `null`
     * @param {Number}            data.time       Elapsed simulation time in seconds
     */
    placeMarks({dt, field, markAngles, markXY, offsets, ring, still, team, time}) {
        let nearOffset = (this.layers - 1) * 2,
            angle, cx, cy, delta, ease, i, rx, ry, spin, target, wobble;

        if (!team || !ring) {
            return
        }

        ({cx, cy, rx, ry} = ring);
        spin = still ? 0 : time * field.orbit;
        ease = Math.min(1, dt * 2);

        for (i = 0; i < team.total; i++) {
            target = spin + i * TAU / team.total;
            delta  = ((target - markAngles[i] + Math.PI) % TAU + TAU) % TAU - Math.PI;
            angle  = dt ? markAngles[i] + delta * ease : target;
            wobble = 1 + 0.05 * Math.sin(time * 0.6 + i * 1.7);

            markAngles[i]     = angle;
            markXY[i * 2]     = cx + Math.cos(angle) * rx * wobble + offsets[nearOffset];
            markXY[i * 2 + 1] = cy + Math.sin(angle) * ry * wobble + offsets[nearOffset + 1]
        }
    }

    /**
     * @summary Computes each mote's drawn `(x, y)` coordinates from its rest/drifting position plus layer parallax,
     * area-preserving pointer parting, and ripple-band lift without mutating `motes` so the field heals cleanly.
     * @param {Object}       data           Mote displacement inputs
     * @param {Float32Array} data.drawn     Mutable output `(x, y)` buffer
     * @param {Object}       data.field     Field geometry config (`part`, `reach`, `ripple`)
     * @param {Number}       data.moteCount Active mote count
     * @param {Float32Array} data.motes     Packed mote state buffer
     * @param {Float32Array} data.offsets   Per-layer parallax offsets
     * @param {Float32Array} data.parting   Pointer parting state `[strength, x, y]`
     * @param {Float32Array} data.ripples   Active ripple buffer (`x, y, age` triples)
     */
    placeMotes({drawn, field, moteCount, motes, offsets, parting, ripples}) {
        let me                 = this,
            rippleCount        = me.ripples,
            stride             = me.stride,
            {reach, ripple}    = field,
            [strength, px, py] = parting,
            core               = strength * field.part * reach,
            // the disc maps onto the ring outside the core by area, so every mote keeps its share and none pile at the rim
            keep               = 1 - core * core / (reach * reach),
            age, d, d2, dx, dy, edge, i, layer, lift, o, r, scale, x, y;

        for (i = 0, o = 0; i < moteCount; i++, o += stride) {
            layer = motes[o + 4];
            x     = motes[o]     + offsets[layer * 2];
            y     = motes[o + 1] + offsets[layer * 2 + 1];

            if (strength > 0) {
                dx = x - px;
                dy = y - py;
                d2 = dx * dx + dy * dy;

                if (d2 < reach * reach && d2 > 1) {
                    scale = Math.sqrt((core * core + d2 * keep) / d2);

                    x = px + dx * scale;
                    y = py + dy * scale
                }
            }

            for (r = 0; r < rippleCount; r++) {
                age = ripples[r * 3 + 2];

                if (age >= 0) {
                    dx   = x - ripples[r * 3];
                    dy   = y - ripples[r * 3 + 1];
                    d    = Math.sqrt(dx * dx + dy * dy);
                    edge = Math.abs(d - age * ripple.speed);

                    if (edge < ripple.band && d > 1) {
                        lift = (1 - edge / ripple.band) * (1 - age / ripple.life) * ripple.lift / d;

                        x += dx * lift;
                        y += dy * lift
                    }
                }
            }

            drawn[i * 2]     = x;
            drawn[i * 2 + 1] = y
        }
    }

    /**
     * @summary Resolves the active cockpit ink palette and per-theme field alpha style, defaulting to `'dark'`.
     * @param {Object} data            Theme resolution inputs
     * @param {Object} data.fieldStyle Per-theme style map (`{dark, light}`)
     * @param {String} data.theme      Active skin name
     * @returns {{palette: Object, style: Object}}
     */
    resolveTheme({fieldStyle, theme}) {
        return {
            palette: PALETTES[theme] || PALETTES.dark,
            style  : fieldStyle[theme] || fieldStyle.dark
        }
    }

    /**
     * @summary Formats a `#rrggbb` hex colour at the given alpha as a CSS `rgba(...)` string.
     * @param {String} hex   Six-digit hex colour string (`#rrggbb`)
     * @param {Number} alpha Opacity in `[0, 1]`
     * @returns {String}
     */
    rgba(hex, alpha) {
        let [r, g, b] = rgb(hex).map(channel => Math.round(channel * 255));

        return `rgba(${r},${g},${b},${alpha})`
    }

    /**
     * @summary Seeds the rest layout for a surface size: computes ring geometry and mote count, grows typed buffers
     * only when needed, and places every mote deterministically across the link-margin wrap domain.
     * @param {Object}            data        Field seeding inputs
     * @param {Float32Array|null} data.drawn  Existing drawn buffer (reused when large enough)
     * @param {Object}            data.field  Field geometry config
     * @param {Number}            data.height Surface height in CSS pixels
     * @param {Float32Array|null} data.motes  Existing mote buffer (reused when large enough)
     * @param {Number}            data.width  Surface width in CSS pixels
     * @returns {{drawn: Float32Array, moteCount: Number, motes: Float32Array, ring: Object}}
     */
    seedField({drawn, field, height, motes, width}) {
        let me      = this,
            layers  = me.layers,
            stride  = me.stride,
            margin  = field.link,
            domainW = width  + margin * 2,
            domainH = height + margin * 2,
            random  = me.createPrng(field.seed),
            count   = me.computeMoteCount({field, height, width}),
            ring    = me.computeRing({height, width}),
            i, o;

        if (!motes || motes.length < count * stride) {
            motes = new Float32Array(count * stride);
            drawn = new Float32Array(count * 2)
        }

        for (i = 0, o = 0; i < count; i++, o += stride) {
            motes[o]     = random() * domainW - margin;
            motes[o + 1] = random() * domainH - margin;
            motes[o + 2] = 0;
            motes[o + 3] = 0;
            motes[o + 4] = i % layers;
            motes[o + 5] = random() * TAU
        }

        return {drawn, moteCount: count, motes, ring}
    }

    /**
     * @summary Advances the field simulation by `dt` seconds: eases layer parallax and pointer parting, ages and
     * expires ripples, steers every mote along the flow field, and wraps motes across the link-margin domain.
     * @param {Object}       data            Simulation step inputs
     * @param {Object}       data.canvasSize `{width, height}` in CSS pixels
     * @param {Number}       data.dt         Timestep in seconds
     * @param {Object}       data.field      Field geometry config
     * @param {Number}       data.moteCount  Active mote count
     * @param {Float32Array} data.motes      Mutable packed mote buffer
     * @param {Object}       data.mouse      Current pointer state `{x, y}`
     * @param {Float32Array} data.offsets    Mutable per-layer parallax offsets
     * @param {Float32Array} data.parting    Mutable pointer parting state `[strength, x, y]`
     * @param {Float32Array} data.ripples    Mutable ripple buffer (`x, y, age` triples)
     * @param {Number}       data.time       Elapsed simulation time before this step
     * @returns {Number} Updated simulation time (`time + dt`)
     */
    stepField({canvasSize, dt, field, moteCount, motes, mouse, offsets, parting, ripples, time}) {
        let me              = this,
            layers          = me.layers,
            rippleCount     = me.ripples,
            stride          = me.stride,
            {height, width} = canvasSize,
            active          = mouse.x > -1000,
            ease            = Math.min(1, dt * 3),
            pull            = Math.min(1, dt * 0.8),
            margin          = field.link,
            {ripple}        = field,
            t               = time + dt,
            angle, depth, i, layer, o, r, speed, vx, vy, x, y;

        for (layer = 0; layer < layers; layer++) {
            depth = field.parallax[layer];

            offsets[layer * 2]     += ((active ? (mouse.x / width  - 0.5) * 2 * depth : 0) - offsets[layer * 2])     * ease;
            offsets[layer * 2 + 1] += ((active ? (mouse.y / height - 0.5) * 2 * depth : 0) - offsets[layer * 2 + 1]) * ease
        }

        parting[0] += ((active ? 1 : 0) - parting[0]) * ease;

        if (active) {
            parting[1] = mouse.x;
            parting[2] = mouse.y
        }

        for (r = 0; r < rippleCount; r++) {
            if (ripples[r * 3 + 2] >= 0) {
                ripples[r * 3 + 2] += dt;
                ripples[r * 3 + 2] > ripple.life && (ripples[r * 3 + 2] = -1)
            }
        }

        for (i = 0, o = 0; i < moteCount; i++, o += stride) {
            layer = motes[o + 4];
            speed = field.speed[layer];
            // the current: a slow flow field over position and time, one heading per point
            angle = (Math.sin(motes[o] * 0.0041 + t * 0.13 + motes[o + 5]) + Math.cos(motes[o + 1] * 0.0053 - t * 0.11)) * Math.PI;
            x     = motes[o];
            y     = motes[o + 1];
            vx    = motes[o + 2] + (Math.cos(angle) * speed - motes[o + 2]) * pull;
            vy    = motes[o + 3] + (Math.sin(angle) * speed - motes[o + 3]) * pull;

            x += vx * dt;
            y += vy * dt;

            motes[o]     = x < -margin ? x + width  + margin * 2 : x > width  + margin ? x - width  - margin * 2 : x;
            motes[o + 1] = y < -margin ? y + height + margin * 2 : y > height + margin ? y - height - margin * 2 : y;
            motes[o + 2] = vx;
            motes[o + 3] = vy
        }

        return t
    }

    /**
     * @summary Normalizes a `{total, up}` team payload and sizes the mark angle/position buffers while preserving
     * existing mark angles so roster growth or shrinkage eases cleanly.
     * @param {Object}            data            Team synchronization inputs
     * @param {Float32Array|null} data.markAngles Current mark angles buffer
     * @param {Float32Array|null} data.markXY     Current mark coordinates buffer
     * @param {Number}            data.orbit      Ring angular speed in rad/s
     * @param {Boolean}           data.still      Whether motion is suppressed
     * @param {Object|null}       data.team       Incoming team `{total, up}` or `null`
     * @param {Number}            data.time       Elapsed simulation time in seconds
     * @returns {{markAngles: Float32Array|null, markXY: Float32Array|null, team: Object|null}}
     */
    syncTeam({markAngles, markXY, orbit, still, team, time}) {
        let total = Number.isInteger(team?.total) && team.total > 0 ? team.total : 0,
            old   = markAngles,
            spin  = still ? 0 : time * orbit,
            next  = total ? {total, up: Math.max(0, Math.min(total, team.up | 0))} : null,
            i, nextAngles, nextXY;

        if (total !== (old?.length ?? 0)) {
            nextAngles = total ? new Float32Array(total) : null;
            nextXY     = total ? new Float32Array(total * 2) : null;

            for (i = 0; i < total; i++) {
                nextAngles[i] = old && i < old.length ? old[i] : spin + i * TAU / total
            }

            return {markAngles: nextAngles, markXY: nextXY, team: next}
        }

        return {markAngles, markXY, team: next}
    }
}

export default Neo.setupClass(HomeFieldRenderer);
