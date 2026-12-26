import {setup} from '../../../../setup.mjs';

setup({
    appConfig: {
        name: 'HomeFieldRendererTest'
    }
});

import {test, expect}    from '@playwright/test';
import Neo               from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core         from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import Home              from '../../../../../../apps/agentos/canvas/Home.mjs';
import {PALETTES}        from '../../../../../../apps/agentos/canvas/fmPalette.mjs';
import HomeFieldRenderer from '../../../../../../apps/agentos/util/HomeFieldRenderer.mjs';

const HomeProto = Object.getPrototypeOf(Home);

const
    DEFAULT_FIELD = Object.freeze({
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
    }),
    DEFAULT_STYLE = Object.freeze({
        dark : {glow: 0.55, haze: 0.08, link: 0.34, motes: [0.3,  0.5, 0.75]},
        light: {glow: 0.35, haze: 0.06, link: 0.4,  motes: [0.24, 0.4, 0.6]}
    });

/**
 * @summary Builds a recording mock 2D rendering context that logs every drawing call and state snapshot.
 * @returns {Object} Recording mock implementing the `CanvasRenderingContext2D` surface used by HomeFieldRenderer
 */
function createRecordingContext() {
    const
        calls     = [],
        gradients = [],
        state     = {
            fillStyle               : null,
            filter                  : 'none',
            globalAlpha             : 1,
            globalCompositeOperation: 'source-over',
            lineWidth               : 1,
            strokeStyle             : null
        },
        snapshot  = () => ({...state}),
        record    = name => (...args) => calls.push({args, name, state: snapshot()});

    const ctx = {
        calls,
        canvas              : {height: 0, width: 0},
        gradients,
        arc                 : record('arc'),
        beginPath           : record('beginPath'),
        clearRect           : record('clearRect'),
        createRadialGradient: (...args) => {
            const gradient = {args, stops: [], addColorStop(offset, color) {this.stops.push([offset, color])}};

            gradients.push(gradient);
            calls.push({args, name: 'createRadialGradient', state: snapshot()});

            return gradient
        },
        drawImage           : record('drawImage'),
        fill                : record('fill'),
        fillRect            : record('fillRect'),
        lineTo              : record('lineTo'),
        moveTo              : record('moveTo'),
        setTransform        : record('setTransform'),
        stroke              : record('stroke')
    };

    for (const prop of Object.keys(state)) {
        Object.defineProperty(ctx, prop, {
            enumerable: true,
            get       : () => state[prop],
            set       : value => {
                state[prop] = value;
                calls.push({name: `set:${prop}`, value})
            }
        })
    }

    return ctx
}

/**
 * @summary Builds a lightweight drawFrame owner borrowing the five paint hooks from `AgentOS.canvas.Home`.
 * @param {Object} state Field buffers and metadata read by the borrowed paint methods
 * @returns {Object}
 */
function makeOwner(state) {
    return {
        drawLinks  : HomeProto.drawLinks,
        drawMarks  : HomeProto.drawMarks,
        drawMotes  : HomeProto.drawMotes,
        drawQuiet  : HomeProto.drawQuiet,
        drawRipples: HomeProto.drawRipples,
        ...state
    }
}

/**
 * @summary Resets the `AgentOS.canvas.Home` singleton between isolated Home-level overwrite tests without relying
 * on `clearGraph`.
 */
function resetHome() {
    clearTimeout(Home.animationId);
    Home.set({
        animationId: null,
        canvasId   : null,
        canvasSize : null,
        context    : null,
        drawn      : null,
        frames     : 0,
        glow       : null,
        gradients  : {},
        lastTime   : 0,
        markAngles : null,
        markXY     : null,
        moteCount  : 0,
        motes      : null,
        quiet      : [],
        ring       : null,
        still      : true,
        team       : null,
        theme      : 'light',
        time       : 0,
        windowId   : null
    });
    Home.offsets.fill(0);
    Home.parting.fill(0);
    Home.ripples.fill(-1)
}

test.describe('AgentOS.util.HomeFieldRenderer', () => {
    test('registers as a Neo.core.Base singleton with the expected geometry and buffer defaults', () => {
        expect(HomeFieldRenderer.className).toBe('AgentOS.util.HomeFieldRenderer');
        expect(HomeFieldRenderer.singleton).toBe(true);
        expect(HomeFieldRenderer.buckets).toBe(4);
        expect(HomeFieldRenderer.glowSize).toBe(64);
        expect(HomeFieldRenderer.layers).toBe(3);
        expect(HomeFieldRenderer.pairsPerBucket).toBe(1024);
        expect(HomeFieldRenderer.ripples).toBe(4);
        expect(HomeFieldRenderer.stride).toBe(6)
    });

    test('computeRing places the ring right of the hero on wide surfaces and below it on narrow surfaces with radius caps', () => {
        const wide    = HomeFieldRenderer.computeRing({width: 900,  height: 600}),
              capped  = HomeFieldRenderer.computeRing({width: 2400, height: 1400}),
              narrow  = HomeFieldRenderer.computeRing({width: 899,  height: 600}),
              compact = HomeFieldRenderer.computeRing({width: 300,  height: 200});

        expect(wide).toMatchObject({cx: 648, cy: 300, rx: 180});
        expect(wide.ry).toBeCloseTo(168);
        expect(capped).toEqual({cx: 1728, cy: 700, rx: 300, ry: 190});
        expect(narrow.cx).toBeCloseTo(449.5);
        expect(narrow.cy).toBeCloseTo(444);
        expect(narrow.rx).toBe(300);
        expect(narrow.ry).toBeCloseTo(96);
        expect(compact.cx).toBe(150);
        expect(compact.cy).toBeCloseTo(148);
        expect(compact.rx).toBeCloseTo(114);
        expect(compact.ry).toBeCloseTo(32)
    });

    test('computeMoteCount scales by area, clamps visible target to [moteMin, moteMax], and respects moteCap and zero area', () => {
        expect(HomeFieldRenderer.computeMoteCount({field: DEFAULT_FIELD, width: 900,  height: 600})).toBe(160);
        expect(HomeFieldRenderer.computeMoteCount({field: DEFAULT_FIELD, width: 4000, height: 3000})).toBe(229);
        expect(HomeFieldRenderer.computeMoteCount({field: DEFAULT_FIELD, width: 300,  height: 200})).toBe(238);
        expect(HomeFieldRenderer.computeMoteCount({field: DEFAULT_FIELD, width: 300,  height: 1})).toBe(DEFAULT_FIELD.moteCap);
        expect(HomeFieldRenderer.computeMoteCount({field: DEFAULT_FIELD, width: 0,    height: 600})).toBe(0);
        expect(HomeFieldRenderer.computeMoteCount({field: DEFAULT_FIELD, width: 900,  height: 0})).toBe(0)
    });

    test('createPrng produces a deterministic sequence in [0, 1) per seed', () => {
        const first  = HomeFieldRenderer.createPrng(0x5eed),
              second = HomeFieldRenderer.createPrng(0x5eed),
              other  = HomeFieldRenderer.createPrng(0x1234),
              seqA   = Array.from({length: 12}, () => first()),
              seqB   = Array.from({length: 12}, () => second()),
              seqC   = Array.from({length: 12}, () => other());

        expect(seqA).toEqual(seqB);
        expect(seqA).not.toEqual(seqC);
        for (const value of seqA) {
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThan(1)
        }
    });

    test('seedField lays out deterministic interleaved motes across the wrap domain and reuses buffers when large enough', () => {
        const first  = HomeFieldRenderer.seedField({drawn: null, field: DEFAULT_FIELD, height: 600, motes: null, width: 900}),
              margin = DEFAULT_FIELD.link,
              stride = HomeFieldRenderer.stride;

        expect(first.moteCount).toBe(160);
        expect(first.ring).toMatchObject({cx: 648, cy: 300, rx: 180});
        expect(first.ring.ry).toBeCloseTo(168);
        expect(first.motes.length).toBe(160 * stride);
        expect(first.drawn.length).toBe(320);

        for (let i = 0; i < first.moteCount; i++) {
            const o = i * stride;

            expect(first.motes[o]).toBeGreaterThanOrEqual(-margin);
            expect(first.motes[o]).toBeLessThanOrEqual(900 + margin);
            expect(first.motes[o + 1]).toBeGreaterThanOrEqual(-margin);
            expect(first.motes[o + 1]).toBeLessThanOrEqual(600 + margin);
            expect(first.motes[o + 2]).toBe(0);
            expect(first.motes[o + 3]).toBe(0);
            expect(first.motes[o + 4]).toBe(i % HomeFieldRenderer.layers);
            expect(first.motes[o + 5]).toBeGreaterThanOrEqual(0);
            expect(first.motes[o + 5]).toBeLessThan(Math.PI * 2)
        }

        const snapshot = first.motes.slice(),
              reused   = HomeFieldRenderer.seedField({drawn: first.drawn, field: DEFAULT_FIELD, height: 600, motes: first.motes, width: 900});

        expect(reused.motes).toBe(first.motes);
        expect(reused.drawn).toBe(first.drawn);
        expect(reused.motes).toEqual(snapshot);

        const grown = HomeFieldRenderer.seedField({drawn: first.drawn, field: DEFAULT_FIELD, height: 3000, motes: first.motes, width: 4000});

        expect(grown.motes).not.toBe(first.motes);
        expect(grown.drawn).not.toBe(first.drawn);
        expect(grown.moteCount).toBe(229)
    });

    test('countVisible counts drawn coordinates inside [0, width] × [0, height] inclusive and handles null inputs', () => {
        const drawn = new Float32Array([
            0, 0,
            100, 50,
            200, 100,
            -1, 50,
            201, 50,
            50, -0.5,
            50, 100.5
        ]);

        expect(HomeFieldRenderer.countVisible({canvasSize: {width: 200, height: 100}, drawn, moteCount: 7})).toBe(3);
        expect(HomeFieldRenderer.countVisible({canvasSize: null, drawn, moteCount: 7})).toBe(0);
        expect(HomeFieldRenderer.countVisible({canvasSize: {width: 200, height: 100}, drawn: null, moteCount: 7})).toBe(0)
    });

    test('isLit, markRadius, syncTeam, and placeMarks manage team marks and smooth angle transitions', () => {
        expect(Array.from({length: 5}, (_, index) => HomeFieldRenderer.isLit({index, total: 5, up: 2}))).toEqual([false, false, true, false, true]);
        expect(Array.from({length: 4}, (_, index) => HomeFieldRenderer.isLit({index, total: 4, up: 0}))).toEqual([false, false, false, false]);
        expect(Array.from({length: 4}, (_, index) => HomeFieldRenderer.isLit({index, total: 4, up: 4}))).toEqual([true, true, true, true]);

        expect(HomeFieldRenderer.markRadius(1)).toBe(5.5);
        expect(HomeFieldRenderer.markRadius(100)).toBeCloseTo(4.4);
        expect(HomeFieldRenderer.markRadius(1000)).toBe(2.5);

        const initial = HomeFieldRenderer.syncTeam({markAngles: null, markXY: null, orbit: 0.035, still: true, team: {total: 4, up: 2}, time: 10});

        expect(initial.team).toEqual({total: 4, up: 2});
        expect(initial.markAngles.length).toBe(4);
        expect(initial.markXY.length).toBe(8);
        expect(initial.markAngles[1]).toBeCloseTo(Math.PI / 2);

        // Same total preserves typed array instances and clamps `up` to `total`
        const clamped = HomeFieldRenderer.syncTeam({
            markAngles: initial.markAngles,
            markXY    : initial.markXY,
            orbit     : 0.035,
            still     : true,
            team      : {total: 4, up: 9},
            time      : 10
        });

        expect(clamped.team).toEqual({total: 4, up: 4});
        expect(clamped.markAngles).toBe(initial.markAngles);
        expect(clamped.markXY).toBe(initial.markXY);

        // Growing team preserves existing angles and initializes new marks from spin
        initial.markAngles[0] = 0.25;
        const grown = HomeFieldRenderer.syncTeam({
            markAngles: initial.markAngles,
            markXY    : initial.markXY,
            orbit     : 0.1,
            still     : false,
            team      : {total: 5, up: 3},
            time      : 2
        });

        expect(grown.markAngles[0]).toBeCloseTo(0.25);
        expect(grown.markAngles[4]).toBeCloseTo(0.2 + 4 * Math.PI * 2 / 5);

        // Invalid or empty team clears buffers
        expect(HomeFieldRenderer.syncTeam({markAngles: grown.markAngles, markXY: grown.markXY, orbit: 0.1, still: true, team: {total: 0, up: 0}, time: 0}))
            .toEqual({markAngles: null, markXY: null, team: null});
        expect(HomeFieldRenderer.syncTeam({markAngles: grown.markAngles, markXY: grown.markXY, orbit: 0.1, still: true, team: null, time: 0}))
            .toEqual({markAngles: null, markXY: null, team: null});

        // placeMarks sets marks at rest with near-layer parallax and eases when dt > 0
        const ring    = {cx: 500, cy: 300, rx: 100, ry: 50},
              offsets = new Float32Array([1, 2, 3, 4, 10, -5]);

        HomeFieldRenderer.placeMarks({
            dt        : 0,
            field     : DEFAULT_FIELD,
            markAngles: initial.markAngles,
            markXY    : initial.markXY,
            offsets,
            ring,
            still     : true,
            team      : {total: 4, up: 2},
            time      : 0
        });
        expect(initial.markAngles[0]).toBeCloseTo(0);
        expect(initial.markXY[0]).toBeCloseTo(500 + 100 + 10);
        expect(initial.markXY[1]).toBeCloseTo(300 - 5);

        initial.markAngles[0] = 1;
        HomeFieldRenderer.placeMarks({
            dt        : 0.25,
            field     : DEFAULT_FIELD,
            markAngles: initial.markAngles,
            markXY    : initial.markXY,
            offsets,
            ring,
            still     : false,
            team      : {total: 4, up: 2},
            time      : 0
        });
        expect(initial.markAngles[0]).toBeCloseTo(0.5);
    });

    test('normalizeQuietRects filters out non-positive rects and returns detached copies', () => {
        const source = [
                  {x: 10, y: 20, width: 100, height: 30, fontSize: 18, extra: 'ignored'},
                  {x: 10, y: 60, width: 0,   height: 30, fontSize: 18},
                  {x: 10, y: 90, width: 100, height: 0,  fontSize: 18},
                  null
              ],
              result = HomeFieldRenderer.normalizeQuietRects(source);

        expect(result).toEqual([{fontSize: 18, height: 30, width: 100, x: 10, y: 20}]);
        expect(result[0]).not.toBe(source[0]);
        expect(HomeFieldRenderer.normalizeQuietRects()).toEqual([])
    });

    test('resolveTheme, rgba, createHazeGradient, and drawGlowSprite derive dark/light palette ink cleanly', () => {
        expect(HomeFieldRenderer.rgba('#4ad3c2', 0.5)).toBe('rgba(74,211,194,0.5)');
        expect(HomeFieldRenderer.rgba('#16796e', 0)).toBe('rgba(22,121,110,0)');

        expect(HomeFieldRenderer.resolveTheme({fieldStyle: DEFAULT_STYLE, theme: 'dark'})).toEqual({
            palette: PALETTES.dark,
            style  : DEFAULT_STYLE.dark
        });
        expect(HomeFieldRenderer.resolveTheme({fieldStyle: DEFAULT_STYLE, theme: 'light'})).toEqual({
            palette: PALETTES.light,
            style  : DEFAULT_STYLE.light
        });
        expect(HomeFieldRenderer.resolveTheme({fieldStyle: DEFAULT_STYLE, theme: 'unknown'})).toEqual({
            palette: PALETTES.dark,
            style  : DEFAULT_STYLE.dark
        });

        const ctx  = createRecordingContext(),
              ring = {cx: 648, cy: 300, rx: 180, ry: 168},
              haze = HomeFieldRenderer.createHazeGradient({
                  ctx,
                  height : 600,
                  palette: PALETTES.light,
                  ring,
                  style  : DEFAULT_STYLE.light,
                  width  : 900
              });

        expect(haze).toBe(ctx.gradients[0]);
        expect(haze.args).toEqual([648, 300, 0, 648, 300, 450]);
        expect(haze.stops).toEqual([
            [0, 'rgba(22,121,110,0.06)'],
            [1, 'rgba(22,121,110,0)']
        ]);
        expect(HomeFieldRenderer.createHazeGradient({ctx: null, height: 600, palette: PALETTES.dark, ring, style: DEFAULT_STYLE.dark, width: 900})).toBeNull();
        expect(HomeFieldRenderer.createHazeGradient({ctx, height: 600, palette: PALETTES.dark, ring: null, style: DEFAULT_STYLE.dark, width: 900})).toBeNull();

        const glowCtx = createRecordingContext();

        HomeFieldRenderer.drawGlowSprite({ctx: glowCtx, palette: PALETTES.dark});

        expect(glowCtx.gradients).toHaveLength(1);
        expect(glowCtx.gradients[0].args).toEqual([32, 32, 0, 32, 32, 32]);
        expect(glowCtx.gradients[0].stops).toEqual([
            [0,    'rgba(74,211,194,0.9)'],
            [0.35, 'rgba(74,211,194,0.35)'],
            [1,    'rgba(74,211,194,0)']
        ]);
        expect(glowCtx.calls.find(call => call.name === 'clearRect')?.args).toEqual([0, 0, 64, 64]);
        expect(glowCtx.calls.find(call => call.name === 'fillRect')?.args).toEqual([0, 0, 64, 64])
    });

    test('addRipple fills free slots first and overwrites the oldest active ripple once full', () => {
        const ripples = new Float32Array(HomeFieldRenderer.ripples * 3).fill(-1);

        expect(HomeFieldRenderer.addRipple({ripples, x: 10, y: 20})).toBe(0);
        ripples[2] = 0.2;
        expect(HomeFieldRenderer.addRipple({ripples, x: 30, y: 40})).toBe(1);
        ripples[5] = 0.9;
        expect(HomeFieldRenderer.addRipple({ripples, x: 50, y: 60})).toBe(2);
        ripples[8] = 0.5;
        expect(HomeFieldRenderer.addRipple({ripples, x: 70, y: 80})).toBe(3);
        ripples[11] = 0.1;

        // Slot 1 has the largest age (0.9) and must be recycled
        expect(HomeFieldRenderer.addRipple({ripples, x: 99, y: 88})).toBe(1);
        expect(Array.from(ripples.slice(3, 6))).toEqual([99, 88, 0])
    });

    test('placeMotes displaces drawn coordinates by parallax, pointer parting, and ripple lift without mutating motes', () => {
        const motes   = new Float32Array([
                  100, 100, 0, 0, 0, 0, // near pointer (50 px east)
                  300, 100, 0, 0, 1, 0, // beyond pointer reach, on ripple band
                  600, 600, 0, 0, 2, 0  // far from pointer & ripple
              ]),
              before  = motes.slice(),
              drawn   = new Float32Array(6),
              offsets = new Float32Array([2, -2, 5, -5, 10, -10]),
              parting = new Float32Array([1, 52, 98]),
              ripples = new Float32Array(HomeFieldRenderer.ripples * 3).fill(-1);

        // Ripple centered at (200, 95) with age 0.5 → ring radius 130 px; mote 1 is at (305, 95) → distance 105 (within band 26)
        ripples[0] = 200;
        ripples[1] = 95;
        ripples[2] = 0.5;

        HomeFieldRenderer.placeMotes({drawn, field: DEFAULT_FIELD, moteCount: 3, motes, offsets, parting, ripples});

        // Underlying mote coordinates are never altered (click-heal guarantee)
        expect(motes).toEqual(before);

        // Mote 0 was parted radially outward past the cleared core (0.5 * 130 = 65 px)
        expect(drawn[0] - 52).toBeGreaterThan(65);
        expect(drawn[0] - 52).toBeLessThan(130);
        expect(drawn[1]).toBeCloseTo(98);

        // Mote 1 was lifted outward along +x by the ripple band
        expect(drawn[2]).toBeGreaterThan(305);
        expect(drawn[3]).toBeCloseTo(95);

        // Mote 2 took only its layer-2 parallax shift
        expect(drawn[4]).toBeCloseTo(610);
        expect(drawn[5]).toBeCloseTo(590)
    });

    test('stepField eases parallax/parting, expires ripples, wraps motes, and preserves visible density and click-heal', () => {
        const size    = {width: 1392, height: 850},
              seeded  = HomeFieldRenderer.seedField({drawn: null, field: DEFAULT_FIELD, height: size.height, motes: null, width: size.width}),
              offsets = new Float32Array(HomeFieldRenderer.layers * 2),
              parting = new Float32Array(3),
              ripples = new Float32Array(HomeFieldRenderer.ripples * 3).fill(-1),
              mouse   = {x: 700, y: 400};

        HomeFieldRenderer.addRipple({ripples, x: 700, y: 400});

        let time = 0;

        for (let frame = 0; frame < 60; frame++) {
            time = HomeFieldRenderer.stepField({
                canvasSize: size,
                dt        : 1 / 60,
                field     : DEFAULT_FIELD,
                moteCount : seeded.moteCount,
                motes     : seeded.motes,
                mouse,
                offsets,
                parting,
                ripples,
                time
            })
        }

        expect(time).toBeCloseTo(1, 5);
        expect(parting[0]).toBeGreaterThan(0.9);
        expect([parting[1], parting[2]]).toEqual([700, 400]);
        expect(ripples[2]).toBeCloseTo(1, 4);

        // Leave pointer and advance another second: parting eases near zero and ripple expires past life (1.6 s)
        for (let frame = 0; frame < 60; frame++) {
            time = HomeFieldRenderer.stepField({
                canvasSize: size,
                dt        : 1 / 60,
                field     : DEFAULT_FIELD,
                moteCount : seeded.moteCount,
                motes     : seeded.motes,
                mouse     : {x: -1000, y: -1000},
                offsets,
                parting,
                ripples,
                time
            })
        }

        expect(parting[0]).toBeLessThan(0.06);
        expect(ripples[2]).toBe(-1);

        // Density stays within 15 % of design target after stepping
        HomeFieldRenderer.placeMotes({
            drawn    : seeded.drawn,
            field    : DEFAULT_FIELD,
            moteCount: seeded.moteCount,
            motes    : seeded.motes,
            offsets,
            parting,
            ripples
        });

        const design    = size.width * size.height / DEFAULT_FIELD.density,
              visible   = HomeFieldRenderer.countVisible({canvasSize: size, drawn: seeded.drawn, moteCount: seeded.moteCount}),
              deviation = Math.abs(visible - design) / design;

        expect(deviation).toBeLessThanOrEqual(0.15)
    });

    test('drawLinks buckets nearby motes on same/adjacent layers and skips distant or far-layer pairs', () => {
        const ctx        = createRecordingContext(),
              motes      = new Float32Array([
                  0, 0, 0, 0, 0, 0, // layer 0
                  0, 0, 0, 0, 1, 0, // layer 1 — links with 0 (distance 20 → top bucket)
                  0, 0, 0, 0, 2, 0, // layer 2 — skips 0 (|0-2| === 2), links with 1 (distance 100 → bucket 0)
                  0, 0, 0, 0, 1, 0  // layer 1 — too far (500 px)
              ]),
              drawn      = new Float32Array([10, 10, 30, 10, 130, 10, 600, 600]),
              pairCounts = new Uint16Array(HomeFieldRenderer.buckets),
              pairs      = new Uint16Array(HomeFieldRenderer.buckets * HomeFieldRenderer.pairsPerBucket * 2);

        HomeFieldRenderer.drawLinks({
            ctx,
            drawn,
            field    : DEFAULT_FIELD,
            moteCount: 4,
            motes,
            pairCounts,
            pairs,
            palette  : PALETTES.dark,
            style    : DEFAULT_STYLE.dark
        });

        const strokes = ctx.calls.filter(call => call.name === 'stroke');

        expect(Array.from(pairCounts)).toEqual([1, 0, 0, 1]);
        expect(strokes).toHaveLength(2);
        expect(strokes[0].state.strokeStyle).toBe(PALETTES.dark.inkDim);
        expect(strokes[0].state.lineWidth).toBe(0.7);
        expect(strokes[0].state.globalAlpha).toBeCloseTo(DEFAULT_STYLE.dark.link * 1 / 4);
        expect(strokes[1].state.globalAlpha).toBeCloseTo(DEFAULT_STYLE.dark.link)
    });

    test('drawMotes batches one fill per depth layer using inkDim for far/mid layers and full ink for the near layer', () => {
        const ctx   = createRecordingContext(),
              drawn = new Float32Array([10, 10, 20, 20, 30, 30, 40, 40]);

        HomeFieldRenderer.drawMotes({
            ctx,
            drawn,
            field    : DEFAULT_FIELD,
            moteCount: 4,
            palette  : PALETTES.light,
            style    : DEFAULT_STYLE.light
        });

        const fills = ctx.calls.filter(call => call.name === 'fill'),
              arcs  = ctx.calls.filter(call => call.name === 'arc');

        expect(fills).toHaveLength(3);
        expect(fills.map(call => call.state.fillStyle)).toEqual([PALETTES.light.inkDim, PALETTES.light.inkDim, PALETTES.light.ink]);
        expect(fills.map(call => call.state.globalAlpha)).toEqual(DEFAULT_STYLE.light.motes);
        expect(arcs.map(call => call.args[2])).toEqual([0.9, 0.9, 1.4, 2.1])
    });

    test('drawRipples, drawQuiet, drawHaze, and drawMarks emit expected 2D commands across dark and light themes', () => {
        const rippleCtx = createRecordingContext(),
              ripples   = new Float32Array(HomeFieldRenderer.ripples * 3).fill(-1);

        ripples[0] = 120;
        ripples[1] = 240;
        ripples[2] = 0.8; // half of 1.6s life

        HomeFieldRenderer.drawRipples({ctx: rippleCtx, field: DEFAULT_FIELD, palette: PALETTES.dark, ripples});

        const rippleArc = rippleCtx.calls.find(call => call.name === 'arc');

        expect(rippleArc.args[0]).toBe(120);
        expect(rippleArc.args[1]).toBe(240);
        expect(rippleArc.args[2]).toBeCloseTo(0.8 * 260, 4);
        expect(rippleArc.args[3]).toBe(0);
        expect(rippleArc.args[4]).toBeCloseTo(Math.PI * 2);
        expect(rippleArc.state.strokeStyle).toBe(PALETTES.dark.signal);
        expect(rippleArc.state.globalAlpha).toBeCloseTo(0.175);

        const quietCtx = createRecordingContext();

        HomeFieldRenderer.drawQuiet({
            ctx  : quietCtx,
            field: DEFAULT_FIELD,
            quiet: [
                {x: 40, y: 80,  width: 300, height: 40, fontSize: 20},
                {x: 40, y: 180, width: 280, height: 60, fontSize: 50}
            ]
        });

        const erases = quietCtx.calls.filter(call => call.name === 'fillRect');

        expect(erases.map(call => [call.state.globalCompositeOperation, call.state.filter, ...call.args])).toEqual([
            ['destination-out', 'blur(2px)', 36, 76, 308, 48],
            ['destination-out', 'blur(5px)', 30, 170, 300, 80]
        ]);
        expect(quietCtx.filter).toBe('none');
        expect(quietCtx.globalCompositeOperation).toBe('source-over');

        const hazeCtx = createRecordingContext(),
              haze    = {mockGradient: true};

        HomeFieldRenderer.drawHaze({canvasSize: {width: 900, height: 600}, ctx: hazeCtx, haze});

        const hazeFill = hazeCtx.calls.find(call => call.name === 'fillRect');

        expect(hazeFill.state.globalCompositeOperation).toBe('destination-over');
        expect(hazeFill.state.fillStyle).toBe(haze);
        expect(hazeFill.args).toEqual([0, 0, 900, 600]);
        expect(hazeCtx.globalCompositeOperation).toBe('source-over');

        // Marks: dark uses 'lighter' glow blend, light uses 'source-over'; lit fills at radius, unlit strokes at radius - 0.8
        const darkMarksCtx  = createRecordingContext(),
              lightMarksCtx = createRecordingContext(),
              glowSprite    = {mockGlow: true},
              drawn         = new Float32Array([110, 100]), // 10 px from mark 1 at (100, 100)
              markXY        = new Float32Array([20, 20, 100, 100]); // total 2, up 1 → index 0 unlit, index 1 lit

        HomeFieldRenderer.drawMarks({
            ctx      : darkMarksCtx,
            drawn,
            field    : DEFAULT_FIELD,
            glow     : glowSprite,
            markXY,
            moteCount: 1,
            palette  : PALETTES.dark,
            style    : DEFAULT_STYLE.dark,
            team     : {total: 2, up: 1},
            theme    : 'dark',
            time     : 0
        });
        HomeFieldRenderer.drawMarks({
            ctx      : lightMarksCtx,
            drawn,
            field    : DEFAULT_FIELD,
            glow     : glowSprite,
            markXY,
            moteCount: 1,
            palette  : PALETTES.light,
            style    : DEFAULT_STYLE.light,
            team     : {total: 2, up: 1},
            theme    : 'light',
            time     : 0
        });

        const darkGlow  = darkMarksCtx.calls.find(call => call.name === 'drawImage'),
              lightGlow = lightMarksCtx.calls.find(call => call.name === 'drawImage'),
              markArcs  = darkMarksCtx.calls.filter(call => call.name === 'arc'),
              radius    = HomeFieldRenderer.markRadius(2);

        expect(darkGlow.state.globalCompositeOperation).toBe('lighter');
        expect(lightGlow.state.globalCompositeOperation).toBe('source-over');
        expect(markArcs).toHaveLength(2);
        expect(markArcs[0].args[2]).toBeCloseTo(radius - 0.8); // unlit hollow mark
        expect(markArcs[1].args[2]).toBeCloseTo(radius);       // lit solid mark
        expect(darkMarksCtx.calls.filter(call => call.name === 'fill')).toHaveLength(1);
        expect(darkMarksCtx.calls.filter(call => call.name === 'stroke')).toHaveLength(2) // 1 reach link + 1 hollow ring
    });

    test('drawFrame executes transform, clear, links, motes, ripples, quiet erase, haze, marks, and resets composite state in order', () => {
        const ctx        = createRecordingContext(),
              canvasSize = {width: 900, height: 600, devicePixelRatio: 2},
              seeded     = HomeFieldRenderer.seedField({drawn: null, field: DEFAULT_FIELD, height: 600, motes: null, width: 900}),
              offsets    = new Float32Array(HomeFieldRenderer.layers * 2),
              parting    = new Float32Array(3),
              ripples    = new Float32Array(HomeFieldRenderer.ripples * 3).fill(-1),
              pairCounts = new Uint16Array(HomeFieldRenderer.buckets),
              pairs      = new Uint16Array(HomeFieldRenderer.buckets * HomeFieldRenderer.pairsPerBucket * 2),
              synced     = HomeFieldRenderer.syncTeam({markAngles: null, markXY: null, orbit: DEFAULT_FIELD.orbit, still: true, team: {total: 3, up: 1}, time: 0}),
              haze       = {mockHaze: true};

        HomeFieldRenderer.placeMotes({drawn: seeded.drawn, field: DEFAULT_FIELD, moteCount: seeded.moteCount, motes: seeded.motes, offsets, parting, ripples});
        HomeFieldRenderer.placeMarks({
            dt        : 0,
            field     : DEFAULT_FIELD,
            markAngles: synced.markAngles,
            markXY    : synced.markXY,
            offsets,
            ring      : seeded.ring,
            still     : true,
            team      : synced.team,
            time      : 0
        });

        const quiet = [{x: 40, y: 80, width: 300, height: 40, fontSize: 20}],
              owner = makeOwner({
                  drawn    : seeded.drawn,
                  field    : DEFAULT_FIELD,
                  glow     : null,
                  markXY   : synced.markXY,
                  moteCount: seeded.moteCount,
                  motes    : seeded.motes,
                  pairCounts,
                  pairs,
                  quiet,
                  ripples,
                  team     : synced.team,
                  theme    : 'dark',
                  time     : 0
              });

        HomeFieldRenderer.drawFrame({
            canvasSize,
            ctx,
            fieldStyle: DEFAULT_STYLE,
            haze,
            owner,
            quiet,
            team      : synced.team,
            theme     : 'dark'
        });

        const setTransform = ctx.calls.findIndex(call => call.name === 'setTransform'),
              clearRect    = ctx.calls.findIndex(call => call.name === 'clearRect'),
              quietErase   = ctx.calls.findIndex(call => call.name === 'set:globalCompositeOperation' && call.value === 'destination-out'),
              hazeUnder    = ctx.calls.findIndex(call => call.name === 'set:globalCompositeOperation' && call.value === 'destination-over'),
              lastMarkArc  = ctx.calls.findLastIndex(call => call.name === 'arc');

        expect(setTransform).toBe(0);
        expect(ctx.calls[setTransform].args).toEqual([2, 0, 0, 2, 0, 0]);
        expect(clearRect).toBe(1);
        expect(ctx.calls[clearRect].args).toEqual([0, 0, 900, 600]);
        expect(quietErase).toBeGreaterThan(clearRect);
        expect(hazeUnder).toBeGreaterThan(quietErase);
        expect(lastMarkArc).toBeGreaterThan(hazeUnder);
        expect(ctx.globalAlpha).toBe(1);
        expect(ctx.globalCompositeOperation).toBe('source-over')
    })
});

test.describe('AgentOS.canvas.Home — paint-pass overwrite seam (#1344)', () => {
    test.afterEach(() => {
        resetHome()
    });

    test('preserves the five Home paint-method signatures and dispatches drawLinks overwrite with original 3 args while keeping default path identical', () => {
        expect(Object.hasOwn(HomeProto, 'drawLinks')).toBe(true);
        expect(Object.hasOwn(HomeProto, 'drawMarks')).toBe(true);
        expect(Object.hasOwn(HomeProto, 'drawMotes')).toBe(true);
        expect(Object.hasOwn(HomeProto, 'drawQuiet')).toBe(true);
        expect(Object.hasOwn(HomeProto, 'drawRipples')).toBe(true);
        expect(HomeProto.drawLinks.length).toBe(3);
        expect(HomeProto.drawMarks.length).toBe(3);
        expect(HomeProto.drawMotes.length).toBe(3);
        expect(HomeProto.drawQuiet.length).toBe(1);
        expect(HomeProto.drawRipples.length).toBe(2);

        const setupCtx = createRecordingContext();

        resetHome();
        Home.theme   = 'dark';
        Home.context = setupCtx;
        Home.updateSize({width: 900, height: 600, devicePixelRatio: 1});
        Home.setTeam({team: {total: 3, up: 1}});
        Home.setQuiet({rects: [{x: 40, y: 80, width: 300, height: 40, fontSize: 20}]});

        const defaultCtx = createRecordingContext();

        Home.context = defaultCtx;
        Home.draw();

        const isDefaultLinkStroke = call =>
            call.name === 'stroke' &&
            call.state.lineWidth === 0.7 &&
            call.state.strokeStyle === PALETTES.dark.inkDim;

        expect(defaultCtx.calls.filter(isDefaultLinkStroke).length).toBeGreaterThan(0);

        const originalDrawLinks = HomeProto.drawLinks,
              overwriteCtx      = createRecordingContext(),
              intercepted       = [];

        HomeProto.drawLinks = function(ctx, palette, style) {
            intercepted.push({argCount: arguments.length, args: [ctx, palette, style], receiver: this});
            ctx.lineWidth   = 3;
            ctx.strokeStyle = '#ff00ff';
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(10, 10);
            ctx.stroke()
        };

        try {
            Home.context = overwriteCtx;
            Home.draw()
        } finally {
            HomeProto.drawLinks = originalDrawLinks
        }

        expect(intercepted).toHaveLength(1);
        expect(intercepted[0].receiver).toBe(Home);
        expect(intercepted[0].argCount).toBe(3);
        expect(intercepted[0].args[0]).toBe(overwriteCtx);
        expect(intercepted[0].args[1]).toBe(PALETTES.dark);
        expect(intercepted[0].args[2]).toBe(Home.fieldStyle.dark);

        // Overwrite suppressed default link buckets and painted its own custom stroke
        expect(overwriteCtx.calls.filter(isDefaultLinkStroke)).toHaveLength(0);
        expect(overwriteCtx.calls.filter(call => call.name === 'stroke' && call.state.lineWidth === 3 && call.state.strokeStyle === '#ff00ff')).toHaveLength(1);

        // Remaining passes (motes, quiet erase, haze, marks) still ran
        expect(overwriteCtx.calls.filter(call => call.name === 'fill').length).toBeGreaterThan(0);
        expect(overwriteCtx.calls.some(call => call.name === 'set:globalCompositeOperation' && call.value === 'destination-out')).toBe(true);
        expect(overwriteCtx.calls.some(call => call.name === 'set:globalCompositeOperation' && call.value === 'destination-over')).toBe(true);

        // Restored default path produces an identical frame command sequence
        const restoredCtx = createRecordingContext();

        Home.context = restoredCtx;
        Home.draw();

        expect(restoredCtx.calls).toEqual(defaultCtx.calls)
    });

    test('dispatches all five Home paint hooks in order with exact original arguments and respects quiet/team guards', () => {
        const setupCtx = createRecordingContext();

        resetHome();
        Home.theme   = 'dark';
        Home.context = setupCtx;
        Home.updateSize({width: 900, height: 600, devicePixelRatio: 1});
        Home.setTeam({team: {total: 3, up: 1}});
        Home.setQuiet({rects: [{x: 40, y: 80, width: 300, height: 40, fontSize: 20}]});
        Home.ripples[0] = 200;
        Home.ripples[1] = 200;
        Home.ripples[2] = 0.25;

        const hookNames = ['drawLinks', 'drawMotes', 'drawRipples', 'drawQuiet', 'drawMarks'],
              originals = Object.fromEntries(hookNames.map(name => [name, HomeProto[name]])),
              calls     = [];

        for (const name of hookNames) {
            HomeProto[name] = function(...args) {
                calls.push({args, name, receiver: this});
                return originals[name].apply(this, args)
            }
        }

        const frameCtx = createRecordingContext(),
              emptyCtx = createRecordingContext();

        try {
            Home.context = frameCtx;
            Home.draw();

            expect(calls.map(entry => entry.name)).toEqual(['drawLinks', 'drawMotes', 'drawRipples', 'drawQuiet', 'drawMarks']);

            for (const entry of calls) {
                expect(entry.receiver).toBe(Home)
            }

            expect(calls[0].args).toEqual([frameCtx, PALETTES.dark, Home.fieldStyle.dark]);
            expect(calls[1].args).toEqual([frameCtx, PALETTES.dark, Home.fieldStyle.dark]);
            expect(calls[2].args).toEqual([frameCtx, PALETTES.dark]);
            expect(calls[3].args).toEqual([frameCtx]);
            expect(calls[4].args).toEqual([frameCtx, PALETTES.dark, Home.fieldStyle.dark]);

            // When quiet is empty and team is null, drawQuiet and drawMarks are skipped
            Home.setQuiet({rects: []});
            Home.setTeam({team: null});
            calls.length = 0;
            Home.context = emptyCtx;
            Home.draw();

            expect(calls.map(entry => entry.name)).toEqual(['drawLinks', 'drawMotes', 'drawRipples'])
        } finally {
            for (const name of hookNames) {
                HomeProto[name] = originals[name]
            }
        }
    })
});
