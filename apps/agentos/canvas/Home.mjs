import Base              from '../../../node_modules/neo.mjs/src/canvas/Base.mjs';
import HomeFieldRenderer from '../util/HomeFieldRenderer.mjs';

const hasRaf = typeof requestAnimationFrame === 'function';

/**
 * @summary Home's field, drawn on the canvas worker in the cockpit's ink. Motes on three depth layers drift on a
 * slow current and link where they pass close; the pointer parts them and shifts the layers apart, and a click
 * sends a ripple through them. The field claims nothing: it stays ambient until the App Worker hands it the team
 * the roster read answers, `{total, up}`. Then one mark per rostered agent rides a ring through the field, the marks
 * of the agents that are up spread evenly around it, glowing and reaching into the motes they pass.
 *
 * A still field, the host's reduced-motion preference, is one frame at its seeded rest layout, drawn again only when
 * an input changes (the size, the theme, the team); a moving field runs the loop. `getStats` answers what the specs
 * read: the frames drawn, the motes, the marks, stillness, the theme and the size. Pure geometry, density/healing
 * simulation, theme ink derivation, and 2D drawing routines live in {@link AgentOS.util.HomeFieldRenderer}.
 *
 * @class AgentOS.canvas.Home
 * @extends Neo.canvas.Base
 * @singleton
 */
class Home extends Base {
    static config = {
        /**
         * @member {String} className='AgentOS.canvas.Home'
         * @protected
         */
        className: 'AgentOS.canvas.Home',
        /**
         * The field's geometry, in CSS pixels and seconds: one mote per `density` px² on screen, a visible target
         * clamped to `moteMin`..`moteMax`, seeded across the whole wrap domain so the current carries as many motes in
         * as out; the count on screen drifts around that target rather than holding it on every frame. Never more
         * than `moteCap` in all, which bounds the links' pairwise work, and none on a surface without area. Motes link
         * within `link`, a lit mark reaches `markLink`; the current carries each layer at its `speed`, draws it at
         * its `radius` and shifts it by up to its `parallax` with the pointer; the pointer parts the motes within
         * `reach`, clearing a core of the `part` share of it and spreading them evenly over the rest; the ring turns
         * `orbit` rad/s; a ripple runs at `speed` for `life`, lifting what its `band` crosses by up to `lift`.
         * Parting and ripples move where a mote is drawn, never where it is, so neither leaves a hole behind. The
         * field goes quiet under the lines the host names, fully at each line's box and fading over `feather` em of
         * that line's font size beyond it.
         * @member {Object} field
         */
        field: {
            density : 6000,
            feather : 0.4,
            link    : 120,
            markLink: 140,
            moteCap : 320,
            moteMax : 200,
            moteMin : 60,
            orbit   : 0.035,
            parallax: [4, 9, 16],
            part    : 0.5,
            radius  : [0.9, 1.4, 2.1],
            reach   : 130,
            ripple  : {band: 26, life: 1.6, lift: 22, speed: 260},
            seed    : 0x5eed,
            speed   : [5, 9, 15]
        },
        /**
         * The field's ink per skin: the links' strongest alpha, the motes' alpha by layer (far to near), the
         * strength of a lit mark's glow, and of the signal's haze at the ring's heart. The dark skin adds light
         * where marks glow, the light skin lays it over.
         * @member {Object} fieldStyle
         */
        fieldStyle: {
            dark : {glow: 0.55, haze: 0.08, link: 0.34, motes: [0.3,  0.5, 0.75]},
            light: {glow: 0.35, haze: 0.06, link: 0.4,  motes: [0.24, 0.4, 0.6]}
        },
        /**
         * Remote method access: the base's set plus the team, the motion preference, the quiet rects and the stats.
         * @member {Object} remote={app: ['getStats', 'setMotion', 'setQuiet', 'setTeam']}
         * @protected
         * @reactive
         */
        remote: {
            app: ['getStats', 'setMotion', 'setQuiet', 'setTeam']
        },
        /**
         * @member {Boolean} singleton=true
         * @protected
         */
        singleton: true
    }

    /**
     * Where each mote is drawn this frame, `x, y` per mote: its place plus its layer's parallax, the pointer's parting
     * and the ripples' lift.
     * @member {Float32Array|null} drawn=null
     */
    drawn = null
    /**
     * Frames drawn since the worker loaded the renderer.
     * @member {Number} frames=0
     */
    frames = 0
    /**
     * A lit mark's glow, drawn once per theme, or `null` on a host without `OffscreenCanvas`.
     * @member {OffscreenCanvas|null} glow=null
     */
    glow = null
    /**
     * When the last frame stepped, or `0` when the next one steps by nothing.
     * @member {Number} lastTime=0
     */
    lastTime = 0
    /**
     * Each mark's angle on the ring.
     * @member {Float32Array|null} markAngles=null
     */
    markAngles = null
    /**
     * Each mark's drawn position, `x, y` per mark.
     * @member {Float32Array|null} markXY=null
     */
    markXY = null
    /**
     * The motes the field holds.
     * @member {Number} moteCount=0
     */
    moteCount = 0
    /**
     * The motes, {@link AgentOS.util.HomeFieldRenderer#stride} floats each: `x, y, vx, vy, layer, phase`.
     * @member {Float32Array|null} motes=null
     */
    motes = null
    /**
     * Each layer's parallax shift, `x, y` per layer.
     * @member {Float32Array} offsets
     */
    offsets = new Float32Array(HomeFieldRenderer.layers * 2)
    /**
     * How many pairs each bucket holds.
     * @member {Uint16Array} pairCounts
     */
    pairCounts = new Uint16Array(HomeFieldRenderer.buckets)
    /**
     * The links of the frame being drawn, by alpha bucket: pairs of indices.
     * @member {Uint16Array} pairs
     */
    pairs = new Uint16Array(HomeFieldRenderer.buckets * HomeFieldRenderer.pairsPerBucket * 2)
    /**
     * How strongly the pointer parts the field, easing to `1` while it is over the surface and back to `0` after it
     * leaves, around the last place it was: `strength, x, y`.
     * @member {Float32Array} parting
     */
    parting = new Float32Array(3)
    /**
     * The rects the field stays out of, canvas-relative in CSS pixels: the hero's lines, so no mote or link sits in
     * their letters or their leading.
     * @member {Object[]} quiet=[]
     */
    quiet = []
    /**
     * The ring the marks ride and the haze centres on, for the current size: `{cx, cy, rx, ry}`.
     * @member {Object|null} ring=null
     */
    ring = null
    /**
     * The ripples, `x, y, age` each; a negative age is a free slot.
     * @member {Float32Array} ripples
     */
    ripples = new Float32Array(HomeFieldRenderer.ripples * 3).fill(-1)
    /**
     * Whether the field is still: `true` until the host says it allows motion.
     * @member {Boolean} still=true
     */
    still = true
    /**
     * The team the marks draw, `{total, up}`, or `null` while the roster has not answered.
     * @member {Object|null} team=null
     */
    team = null

    /**
     * @summary Whether the mark at a ring place is lit: `up` of `total` places, spread evenly around the ring.
     * @param {Number} index Zero-based ring slot index
     * @param {Number} total Total rostered agents
     * @param {Number} up    Active agent count
     * @returns {Boolean}
     */
    static isLit(index, total, up) {
        return HomeFieldRenderer.isLit({index, total, up})
    }

    /**
     * @summary A mark's radius: a small team draws large marks, a large one smaller, so the ring never crowds.
     * @param {Number} total Total rostered agents
     * @returns {Number} CSS pixels
     */
    static markRadius(total) {
        return HomeFieldRenderer.markRadius(total)
    }

    /**
     * @summary Forgets the field with the canvas; the host hands its inputs over again once a canvas returns.
     * A `data` payload whose `canvasId` or `windowId` does not match the owned graph is a no-op.
     * @param {Object} [data]          Optional canvas/window guard payload
     * @param {String} [data.canvasId] Target canvas id
     * @param {String} [data.windowId] Target window id
     */
    clearGraph(data) {
        let me = this;

        if (!me.matchesGraph(data)) {
            return
        }

        super.clearGraph(data);
        me.set({
            drawn     : null,
            lastTime  : 0,
            markAngles: null,
            markXY    : null,
            moteCount : 0,
            motes     : null,
            quiet     : [],
            ring      : null,
            still     : true,
            team      : null
        });
        me.parting.fill(0);
        me.ripples.fill(-1)
    }

    /**
     * @summary How many motes the last frame drew inside the surface.
     * @returns {Number}
     */
    countVisible() {
        let me = this;

        return HomeFieldRenderer.countVisible({
            canvasSize: me.canvasSize,
            drawn     : me.drawn,
            moteCount : me.moteCount
        })
    }

    /**
     * @summary Draws one frame at the motes' drawn places: the links, the motes by layer and the ripples. Then the
     * field goes quiet under the hero's lines, the haze fills in beneath it, and the marks go on top, so no mark is
     * dimmed.
     */
    draw() {
        let me = this;

        me.placeMotes();
        HomeFieldRenderer.drawFrame({
            canvasSize: me.canvasSize,
            ctx       : me.context,
            fieldStyle: me.fieldStyle,
            haze      : me.gradients.haze,
            owner     : me,
            quiet     : me.quiet,
            team      : me.team,
            theme     : me.theme
        });
        me.frames++
    }

    /**
     * @summary Links the motes that pass close, on the same layer or a neighbouring one, fading with distance: the
     * pairs gather into alpha buckets first, so a frame strokes once per bucket.
     * @param {OffscreenCanvasRenderingContext2D} ctx
     * @param {Object} palette
     * @param {Object} style
     */
    drawLinks(ctx, palette, style) {
        let me = this;

        HomeFieldRenderer.drawLinks({
            ctx,
            drawn     : me.drawn,
            field     : me.field,
            moteCount : me.moteCount,
            motes     : me.motes,
            pairCounts: me.pairCounts,
            pairs     : me.pairs,
            palette,
            style
        })
    }

    /**
     * @summary The team's marks: each lit mark reaches into the motes within its reach, glows and holds a solid
     * core; the others are hollow rings of the same size, so the eye counts every rostered agent.
     * @param {OffscreenCanvasRenderingContext2D} ctx
     * @param {Object} palette
     * @param {Object} style
     */
    drawMarks(ctx, palette, style) {
        let me = this;

        HomeFieldRenderer.drawMarks({
            ctx,
            drawn    : me.drawn,
            field    : me.field,
            glow     : me.glow,
            markXY   : me.markXY,
            moteCount: me.moteCount,
            palette,
            style,
            team     : me.team,
            theme    : me.theme,
            time     : me.time
        })
    }

    /**
     * @summary The motes, one path per layer: the far layers small and dim, the near one larger, in the full ink.
     * @param {OffscreenCanvasRenderingContext2D} ctx
     * @param {Object} palette
     * @param {Object} style
     */
    drawMotes(ctx, palette, style) {
        let me = this;

        HomeFieldRenderer.drawMotes({
            ctx,
            drawn    : me.drawn,
            field    : me.field,
            moteCount: me.moteCount,
            palette,
            style
        })
    }

    /**
     * @summary Erases the field under the quiet rects, so no mote, link or ripple sits in a line's letters or its
     * leading. Each rect grows by half its feather and blurs by a quarter of it: the erase is full at the line's box
     * and gone one feather beyond it, so a large line breathes as much as a small one, in its own measure.
     * @param {OffscreenCanvasRenderingContext2D} ctx
     */
    drawQuiet(ctx) {
        let me = this;

        HomeFieldRenderer.drawQuiet({
            ctx,
            field: me.field,
            quiet: me.quiet
        })
    }

    /**
     * @summary Each live ripple as a ring that widens and fades.
     * @param {OffscreenCanvasRenderingContext2D} ctx
     * @param {Object} palette
     */
    drawRipples(ctx, palette) {
        let me = this;

        HomeFieldRenderer.drawRipples({
            ctx,
            field  : me.field,
            palette,
            ripples: me.ripples
        })
    }

    /**
     * @summary Remote entry for the specs: what the field holds, how many of its motes are on screen, the rects it is
     * quiet under, and how many frames it drew.
     * @returns {Object} `{frames, marks, motes, quiet, size, still, theme, visible}`; `marks` is `{total, up}` or `null`,
     * `quiet` lists `{x, y, width, height, fontSize}` canvas-relative, and `visible` counts the motes drawn inside the
     * surface
     */
    getStats() {
        let me                 = this,
            {canvasSize, team} = me;

        return {
            frames : me.frames,
            marks  : team && {...team},
            motes  : me.moteCount,
            quiet  : me.quiet.map(rect => ({...rect})),
            size   : canvasSize && {height: canvasSize.height, width: canvasSize.width},
            still  : me.still,
            theme  : me.theme,
            visible: me.countVisible()
        }
    }

    /**
     * @summary A click sends a ripple from where it landed, into a free slot or over the oldest ripple. A still
     * field takes no ripple.
     * @param {Object} data     Click payload
     * @param {Number} [data.x] Canvas-relative x coordinate
     * @param {Number} [data.y] Canvas-relative y coordinate
     */
    onMouseClick({x, y}) {
        let me = this;

        if (!me.still && x !== undefined && y !== undefined) {
            HomeFieldRenderer.addRipple({ripples: me.ripples, x, y})
        }
    }

    /**
     * @summary Places the marks on the ring, on the near layer's parallax. A moving field eases each mark toward
     * its place, so a team that grows or shrinks re-spaces without a jump; a still field sets them at rest.
     * @param {Number} dt Seconds since the last frame, `0` to set the marks at rest
     */
    placeMarks(dt) {
        let me = this;

        HomeFieldRenderer.placeMarks({
            dt,
            field     : me.field,
            markAngles: me.markAngles,
            markXY    : me.markXY,
            offsets   : me.offsets,
            ring      : me.ring,
            still     : me.still,
            team      : me.team,
            time      : me.time
        })
    }

    /**
     * @summary Where each mote is drawn this frame: its place shifted by its layer's parallax, parted away from the
     * pointer, and lifted outward by every ripple whose band crosses it. None of this moves a mote, so once the
     * pointer has left and a ripple's life has passed, the field is drawn as if neither had been there.
     */
    placeMotes() {
        let me = this;

        HomeFieldRenderer.placeMotes({
            drawn    : me.drawn,
            field    : me.field,
            moteCount: me.moteCount,
            motes    : me.motes,
            offsets  : me.offsets,
            parting  : me.parting,
            ripples  : me.ripples
        })
    }

    /**
     * @summary An input changed: a moving field shows it on its next frame, a still one draws it now.
     */
    refresh() {
        let me = this;

        (me.still || !me.animationId) && me.render()
    }

    /**
     * @summary One frame: a moving field steps by the time since the last one, then draws, then schedules the next;
     * a still field draws and stops.
     */
    render() {
        let me = this,
            dt, now;

        me.animationId = null;

        if (!me.canRender || !me.motes) {
            return
        }

        now = performance.now();
        dt  = me.lastTime ? Math.min(now - me.lastTime, 50) / 1000 : 0;

        me.lastTime = now;
        me.still || me.step(dt);
        me.placeMarks(me.still ? 0 : dt);
        me.draw();

        if (!me.still) {
            me.animationId = hasRaf ? requestAnimationFrame(me.renderLoop) : setTimeout(me.renderLoop, 1000 / 60)
        }
    }

    /**
     * @summary Lays the field out at rest for a size. The motes fill the whole wrap domain, a link's length beyond
     * every edge, at the density the surface shows, so the current carries as many in as out. The layers interleave,
     * the seeded generator places every mote where it placed it last time at this size, and the ring sits right of
     * the hero's column on a wide surface, below it on a narrow one.
     * @param {Number} width  Surface width in CSS pixels
     * @param {Number} height Surface height in CSS pixels
     */
    seed(width, height) {
        let me     = this,
            seeded = HomeFieldRenderer.seedField({
                drawn : me.drawn,
                field : me.field,
                height,
                motes : me.motes,
                width
            });

        me.set({
            drawn    : seeded.drawn,
            lastTime : 0,
            moteCount: seeded.moteCount,
            motes    : seeded.motes,
            ring     : seeded.ring,
            time     : 0
        });
        me.offsets.fill(0);
        me.parting.fill(0);
        me.ripples.fill(-1)
    }

    /**
     * @summary Remote entry: whether the field is still, the host's reduced-motion preference. Anything but an
     * explicit `false` is still. A field that turns still returns to its rest layout.
     * @param {Object}  data            Motion update payload
     * @param {Boolean} data.still      True to hold a single static frame
     * @param {String}  [data.windowId] Owning browser window id
     */
    setMotion({still}) {
        let me           = this,
            next         = still !== false,
            {canvasSize} = me;

        if (next !== me.still) {
            me.still    = next;
            me.lastTime = 0;
            next && canvasSize && me.motes && me.seed(canvasSize.width, canvasSize.height);
            me.refresh()
        }
    }

    /**
     * @summary Remote entry: the lines the field stays out of, canvas-relative in CSS pixels, each with its font size,
     * which measures its feather. A rect without a positive size, a hidden line, is left out.
     * @param {Object}   data            Quiet-zone update payload
     * @param {Object[]} [data.rects=[]] `{x, y, width, height, fontSize}` each
     * @param {String}   [data.windowId] Owning browser window id
     */
    setQuiet({rects=[]}) {
        let me = this;

        me.quiet = HomeFieldRenderer.normalizeQuietRects(rects);
        me.refresh()
    }

    /**
     * @summary Remote entry: the team the roster read answers, `{total, up}`, or `null` while it has not answered.
     * A team of none draws no marks. Marks that stay keep their angle and ease to the new spacing, new ones start
     * at their place.
     * @param {Object}      data            Team update payload
     * @param {Object|null} data.team       Team summary `{total, up}` or `null`
     * @param {String}      [data.windowId] Owning browser window id
     */
    setTeam({team=null}) {
        let me     = this,
            synced = HomeFieldRenderer.syncTeam({
                markAngles: me.markAngles,
                markXY    : me.markXY,
                orbit     : me.field.orbit,
                still     : me.still,
                team,
                time      : me.time
            });

        me.set(synced);
        me.refresh()
    }

    /**
     * @summary Advances the field by `dt` seconds: the layers ease toward the pointer's parallax, the pointer's
     * parting eases in or out, the ripples age, the current steers every mote, and a mote that leaves the surface by
     * more than a link's length comes back on the other side, where no link shows the jump.
     * @param {Number} dt Timestep in seconds
     */
    step(dt) {
        let me = this;

        me.time = HomeFieldRenderer.stepField({
            canvasSize: me.canvasSize,
            dt,
            field     : me.field,
            moteCount : me.moteCount,
            motes     : me.motes,
            mouse     : me.mouse,
            offsets   : me.offsets,
            parting   : me.parting,
            ripples   : me.ripples,
            time      : me.time
        })
    }

    /**
     * @summary The theme changed or the surface did: the haze and the glow are drawn again in the skin's signal,
     * then the field.
     * @param {Number} width  Surface width in CSS pixels
     * @param {Number} height Surface height in CSS pixels
     */
    updateResources(width, height) {
        let me               = this,
            {palette, style} = HomeFieldRenderer.resolveTheme({fieldStyle: me.fieldStyle, theme: me.theme}),
            haze             = HomeFieldRenderer.createHazeGradient({
                ctx   : me.context,
                height,
                palette,
                ring  : me.ring,
                style,
                width
            }),
            glowSize, sprite;

        if (haze) {
            me.gradients.haze = haze
        }

        if (typeof OffscreenCanvas === 'function') {
            glowSize = HomeFieldRenderer.glowSize;
            sprite   = me.glow ??= new OffscreenCanvas(glowSize, glowSize);

            HomeFieldRenderer.drawGlowSprite({
                ctx: sprite.getContext('2d'),
                palette
            })
        }

        me.refresh()
    }

    /**
     * @summary Sizes the backing store at the host's pixel ratio, so the lines stay crisp, and lays the field out
     * again at rest for the new size. A report of the size already drawn changes nothing: resizing the backing
     * store would clear the field.
     * @param {Object} size                      Measured canvas size
     * @param {Number} size.height               CSS pixels
     * @param {Number} size.width                CSS pixels
     * @param {Number} [size.devicePixelRatio=1] Device pixel ratio
     */
    updateSize(size) {
        let me    = this,
            drawn = me.canvasSize,
            ratio;

        if (me.motes && drawn?.width === size.width && drawn.height === size.height && (drawn.devicePixelRatio || 1) === (size.devicePixelRatio || 1)) {
            return
        }

        me.canvasSize = size;

        if (me.context) {
            ratio = size.devicePixelRatio || 1;

            me.context.canvas.width  = Math.round(size.width  * ratio);
            me.context.canvas.height = Math.round(size.height * ratio);
            me.seed(size.width, size.height);
            me.updateResources(size.width, size.height)
        }
    }
}

export default Neo.setupClass(Home);
