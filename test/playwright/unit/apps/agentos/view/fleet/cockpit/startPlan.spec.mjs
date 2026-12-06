import {setup} from '../../../../../../setup.mjs';

const appName = 'FleetStartPlanTest';

setup({
    neoConfig: {
        unitTestMode: true
    },
    appConfig: {
        name             : appName,
        isMounted        : () => true,
        vnodeInitialising: false
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

import FleetStartPlan from '../../../../../../../../apps/agentos/util/FleetStartPlan.mjs';

/**
 * @summary Tests for the fleet-start plan helpers — the pure half of the fleet-level
 * bring-up: wire-derived eligibility partition (excluded-with-reason, never silently
 * skipped) and the honest outcome summary (started / unknown / rejected / excluded).
 */

/** A usable three-source collection: the runtime axis is WIRED with real confidence. */
const wiredRuntime = (confidence = 'observed') => ({
    roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
    repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
    runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence}
});

test.describe('fleetStartPlan — the staged fleet bring-up (pure half)', () => {

    test('live state keeps Stop uncertainty distinct from a family that cannot Start', () => {
        const record  = {agentId: 'native-up', state: 'ok', sources: wiredRuntime(), launchable: false, pendingAction: 'stop'};
        const pending = FleetStartPlan.renderFleetState([record]);

        expect(pending.text).toBe('0\u00a0started · 1\u00a0pending');
        expect(pending.detail).toContain("'stop' round-trip");
        expect(pending.detail).not.toContain('not launchable');

        record.pendingAction = null;
        record.controlReason = {kind: 'timeout', action: 'stop'};
        const unknown = FleetStartPlan.renderFleetState([record]);

        expect(unknown.text).toBe('0\u00a0started · 1\u00a0UNKNOWN');
        expect(unknown.detail).toContain("'stop' outcome unknown");
        expect(unknown.detail).not.toContain('not launchable');

        record.controlReason = null;
        expect(FleetStartPlan.renderFleetState([record]).text).toBe('1\u00a0started')
    });

    test('partition: every exclusion is wire-derived and carries its reason; the down fleet is what starts', () => {
        const records = [
            {agentId: 'vega',   state: 'off',  sources: wiredRuntime()},                // eligible — wired down
            {agentId: 'ada',    state: 'ok',   sources: wiredRuntime()},                // up
            {agentId: 'grace',  state: 'idle', sources: wiredRuntime()},                // up (idle is alive)
            {agentId: 'native', state: 'off', launchable: false, family: 'native-neo'}, // no template
            {agentId: 'euclid', state: 'off', pendingAction: 'restart'},                // verb in flight
            {state: 'off'}                                                              // guest — no definition
        ];

        const {eligible, excluded} = FleetStartPlan.partitionFleetStart(records);

        expect(eligible.map(record => record.agentId)).toEqual(['vega']);
        expect(excluded.map(({agentId, reason}) => ({agentId, hasReason: reason.length > 0}))).toEqual([
            {agentId: 'ada',    hasReason: true},
            {agentId: 'grace',  hasReason: true},
            {agentId: 'native', hasReason: true},
            {agentId: 'euclid', hasReason: true},
            {agentId: null,     hasReason: true}
        ]);
        expect(excluded.find(entry => entry.agentId === 'native').reason).toContain('native-neo');
        expect(excluded.find(entry => entry.agentId === 'euclid').reason).toContain('restart');
        expect(excluded.find(entry => entry.agentId === null).reason).toContain('guest')
    });

    test('tri-state honesty: launchable null (not read back) stays ELIGIBLE — the bridge owns the real refusal', () => {
        const {eligible, excluded} = FleetStartPlan.partitionFleetStart([
            {agentId: 'vega', state: 'off', launchable: null, sources: wiredRuntime()},
            {agentId: 'ada',  state: 'off', sources: wiredRuntime()}   // launchable absent entirely
        ]);

        expect(eligible).toHaveLength(2);
        expect(excluded).toHaveLength(0)
    });

    test('authority rule: every KNOWN non-active participationStatus is excluded — the wake/heartbeat hard-gate reading; null stays eligible (open set)', () => {
        const {eligible, excluded} = FleetStartPlan.partitionFleetStart([
            // the live-registry shape: defined, launchable, wired, down — and benched
            {agentId: 'gemini', state: 'off', launchable: true, sources: wiredRuntime(), participationStatus: 'operator_benched'},
            // active passes; null (no identity root) passes — unknown/custom residents are the
            // open-set case, an absent root is not a recorded prohibition
            {agentId: 'vega',      state: 'off', sources: wiredRuntime(), participationStatus: 'active'},
            {agentId: 'guest-def', state: 'off', sources: wiredRuntime(), participationStatus: null},
            // temporarily_unreachable is a KNOWN non-active status — the wake-subscription
            // liveness gate and heartbeat target discovery both exclude it, and lifecycle
            // fan-out follows the same authority
            {agentId: 'ada', state: 'off', sources: wiredRuntime(), participationStatus: 'temporarily_unreachable'},
            // a NOVEL non-null status fails closed too: any recorded non-active value is an
            // exclusion until eligibility is deliberately widened
            {agentId: 'future', state: 'off', sources: wiredRuntime(), participationStatus: 'hibernating'}
        ]);

        expect(eligible.map(record => record.agentId)).toEqual(['vega', 'guest-def']);
        expect(excluded.map(entry => entry.agentId)).toEqual(['gemini', 'ada', 'future']);
        expect(excluded[0].reason).toContain('operator_benched');
        expect(excluded[1].reason).toContain('temporarily_unreachable');
        expect(excluded[2].reason).toContain('hibernating')
    });

    test('a null participation whose read did not answer is unobserved, never "no node": excluded with the read\'s reason; a read that answered, or a Brain that reports no read, keeps the open-set rule (#568)', () => {
        const {eligible, excluded} = FleetStartPlan.partitionFleetStart([
            {agentId: 'iris',   state: 'off', sources: wiredRuntime(), participationStatus: null, participationRead: {state: 'unread', reason: 'presence unreadable'}},
            {agentId: 'quiet',  state: 'off', sources: wiredRuntime(), participationStatus: null, participationRead: {state: 'unread'}},
            {agentId: 'fork',   state: 'off', sources: wiredRuntime(), participationStatus: null, participationRead: {state: 'read'}},
            {agentId: 'legacy', state: 'off', sources: wiredRuntime(), participationStatus: null, participationRead: null},
            // a known status outranks the read: the node's recorded fact excludes as before
            {agentId: 'eos',    state: 'off', sources: wiredRuntime(), participationStatus: 'operator_benched', participationRead: {state: 'read'}}
        ]);

        expect(eligible.map(record => record.agentId)).toEqual(['fork', 'legacy']);
        expect(excluded.map(({agentId, reason}) => [agentId, reason])).toEqual([
            ['iris',  'unobserved — the participation read did not answer: presence unreadable'],
            ['quiet', 'unobserved — the participation read did not answer'],
            ['eos',   'not active — authoritative participation status \'operator_benched\'']
        ])
    });

    test("authority rule: unusable runtime provenance fails a start closed — projected 'off' is display fallback, not a stopped runtime", () => {
        const partitionOne = record => FleetStartPlan.partitionFleetStart([record]);

        // the direct probe shape: not-wired/none must never be eligible
        let {eligible, excluded} = partitionOne({
            agentId: 'ghost', state: 'off',
            sources: {...wiredRuntime(), runtime: {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none'}}
        });
        expect(eligible).toHaveLength(0);
        expect(excluded[0].reason).toContain("runtime source 'not-wired'");

        // a missing-state fact OMITTING its confidence field is an incomplete answer under the
        // airtight vocabulary (missing/not-wired pair only with an explicit `none`) → it reads
        // `invalid` — and the start STILL fails closed, which is this rule's actual authority
        ({eligible, excluded} = partitionOne({
            agentId: 'gone', state: 'off',
            sources: {...wiredRuntime(), runtime: {source: 'fleet:runtimeStatus', state: 'missing'}}
        }));
        expect(eligible).toHaveLength(0);
        expect(excluded[0].reason).toContain("runtime source 'invalid'");

        // the complete declared shape keeps its own name in the exclusion
        ({eligible, excluded} = partitionOne({
            agentId: 'gone-2', state: 'off',
            sources: {...wiredRuntime(), runtime: {source: 'fleet:runtimeStatus', state: 'missing', confidence: 'none'}}
        }));
        expect(eligible).toHaveLength(0);
        expect(excluded[0].reason).toContain("runtime source 'missing'");

        // no sources at all → the normalizer fails the whole collection closed
        ({eligible, excluded} = partitionOne({agentId: 'bare', state: 'off'}));
        expect(eligible).toHaveLength(0);
        expect(excluded[0].reason).toContain('no usable lifecycle evidence');

        // a malformed fact (wrong producer literal) normalizes closed — cross-axis facts are not evidence
        ({eligible, excluded} = partitionOne({
            agentId: 'crossed', state: 'off',
            sources: {...wiredRuntime(), runtime: {source: 'fleet:fleetStatus', state: 'wired', confidence: 'observed'}}
        }));
        expect(eligible).toHaveLength(0);

        // the preserve side: genuinely WIRED stopped records are the fleet start's exact target
        expect(partitionOne({agentId: 'observed-down', state: 'off', sources: wiredRuntime('observed')}).eligible).toHaveLength(1);
        expect(partitionOne({agentId: 'inferred-down', state: 'off', sources: wiredRuntime('inferred')}).eligible).toHaveLength(1)
    });

    test('launch ownership reaches the plan only through the runtime record: a fleet that has run a seat starts it, whatever its owner reads now', () => {
        const
            unmanaged            = {...wiredRuntime(), runtime: {source: 'fleet:runtimeStatus', state: 'not-wired', confidence: 'none'}},
            {eligible, excluded} = FleetStartPlan.partitionFleetStart([
                {agentId: 'external-never-run', state: 'off', sources: unmanaged},              // no record, its own harness: `unmanaged`
                {agentId: 'fleet-never-run',    state: 'off', sources: wiredRuntime('inferred')}, // no record, fleet-owned: stopped, inferred
                {agentId: 'released-after-run', state: 'off', sources: wiredRuntime('observed')}  // the fleet ran it, then it was released
            ]);

        expect(eligible.map(record => record.agentId)).toEqual(['fleet-never-run', 'released-after-run']);
        expect(excluded.map(entry => entry.agentId)).toEqual(['external-never-run'])
    });

    test('unknown timeout state is not silently retried by a later fleet activation; explicit non-timeout failures remain eligible', () => {
        const {eligible, excluded} = FleetStartPlan.partitionFleetStart([
            {
                agentId      : 'euclid',
                controlReason: {action: 'start', kind: 'timeout', reason: 'start timed out after 30000ms'},
                sources      : wiredRuntime(),
                state        : 'off'
            },
            {
                agentId      : 'ada',
                controlReason: {action: 'start', kind: 'rejected', reason: 'harness offline'},
                sources      : wiredRuntime(),
                state        : 'off'
            }
        ]);

        expect(eligible.map(record => record.agentId)).toEqual(['ada']);
        expect(excluded).toHaveLength(1);
        expect(excluded[0].agentId).toBe('euclid');
        expect(excluded[0].reason).toContain('outcome unknown');
        expect(excluded[0].reason).toContain('explicit card control')
    });

    test('mixed settle/reject: the summary counts honestly and keeps every terminal kind visible', () => {
        const partition = FleetStartPlan.partitionFleetStart([
            {agentId: 'vega',   state: 'off', sources: wiredRuntime()},
            {agentId: 'ada',    state: 'off', sources: wiredRuntime()},
            {agentId: 'euclid', state: 'off', sources: wiredRuntime()},
            {agentId: 'up',     state: 'ok',  sources: wiredRuntime()}
        ]);

        // index-aligned per-eligible results in the C2 adapter's vocabulary
        const summary = FleetStartPlan.summarizeFleetStart(partition, [
            {ok: true,  status: 'settled'},
            {ok: false, status: 'rejected', controlReason: {reason: 'missing credential'}},
            {ok: false, status: 'timeout',  controlReason: {reason: 'start timed out after 30000ms'}}
        ]);

        expect(summary.started).toBe(1);
        expect(summary.attempted).toBe(3);
        expect(summary.total).toBe(4);
        expect(summary.rejected).toEqual([{agentId: 'ada', reason: 'missing credential'}]);
        expect(summary.unknown).toEqual([
            {agentId: 'euclid', reason: 'timeout: start timed out after 30000ms'}
        ]);
        expect(summary.excluded).toEqual([{agentId: 'up', reason: "already up — session state 'ok'"}])
    });

    test('all-reject: zero started renders honestly — partial success is the normal case, total failure is too', () => {
        const partition = FleetStartPlan.partitionFleetStart([
            {agentId: 'vega', state: 'off', sources: wiredRuntime()},
            {agentId: 'ada',  state: 'off', sources: wiredRuntime()}
        ]);

        const summary = FleetStartPlan.summarizeFleetStart(partition, [
            {ok: false, status: 'unauthorized', controlReason: {reason: 'Fleet Registry bridge unavailable'}},
            {ok: false, status: 'unauthorized', controlReason: {reason: 'Fleet Registry bridge unavailable'}}
        ]);

        expect(summary.started).toBe(0);
        expect(summary.rejected).toHaveLength(2);
        expect(summary.unknown).toHaveLength(0);
        expect(summary.rejected[0].reason).toContain('unauthorized:')
    });

    test('FleetStartPlan.renderFleetStartSummary: the at-a-glance counts line + every reason reachable in the detail', () => {
        const {text, detail} = FleetStartPlan.renderFleetStartSummary({
            attempted: 3,
            excluded : [{agentId: null, reason: 'guest — no fleet definition to start'}],
            rejected : [{agentId: 'ada', reason: 'missing credential'}],
            started  : 2,
            total    : 5,
            unknown  : [{agentId: 'euclid', reason: 'timeout: start timed out after 30000ms'}]
        });

        expect(text).toBe('2\u00a0started · 1\u00a0UNKNOWN · 1\u00a0rejected · 1\u00a0excluded');
        expect(detail).toContain('euclid: timeout: start timed out after 30000ms');
        expect(detail).toContain('ada: missing credential');
        expect(detail).toContain('(guest): guest — no fleet definition to start');

        // the quiet batch: everything started, nothing to explain
        const clean = FleetStartPlan.renderFleetStartSummary({attempted: 2, excluded: [], rejected: [], started: 2, total: 2, unknown: []});

        expect(clean.text).toBe('2\u00a0started');
        expect(clean.detail).toBe('')
    });

    test('the stop partition is the mirror: the UP eligible fleet stops; down, benched, pending, unwired and guest rows are excluded with reasons (#618)', () => {
        const {eligible, excluded} = FleetStartPlan.partitionFleetStop([
            {agentId: 'ada',    state: 'ok',   sources: wiredRuntime()},
            {agentId: 'grace',  state: 'idle', sources: wiredRuntime()},
            {agentId: 'vega',   state: 'off',  sources: wiredRuntime()},
            {agentId: 'gemini', state: 'ok',   sources: wiredRuntime(), participationStatus: 'operator_benched'},
            {agentId: 'euclid', state: 'ok',   sources: wiredRuntime(), pendingAction: 'stop'},
            {agentId: 'sophie', state: 'ok'},
            {state: 'ok'}
        ]);

        expect(eligible.map(record => record.agentId)).toEqual(['ada', 'grace']);
        expect(excluded.map(({agentId, reason}) => [agentId, reason])).toEqual([
            ['vega',   expect.stringContaining('already down')],
            ['gemini', expect.stringContaining('operator_benched')],
            ['euclid', expect.stringContaining('stop')],
            ['sophie', expect.stringContaining('runtime source')],
            [null,     expect.stringContaining('guest')]
        ])
    });

    test('the fleet button reads the plan it would run: Start fleet · n while anything eligible is down, Stop fleet · n only when nothing is left to start, the plain label with its reason when no plan can be computed (#618 AC-1)', () => {
        const
            up    = id => ({agentId: id, state: 'ok',  sources: wiredRuntime()}),
            down  = id => ({agentId: id, state: 'off', sources: wiredRuntime()}),
            eight = ['ada', 'grace', 'vega', 'sophie', 'emmy', 'euclid', 'clio', 'fable'];

        expect(FleetStartPlan.describeFleetButtons([...eight.slice(0, 4).map(up), ...eight.slice(4).map(down)]))
            .toEqual({
                start: {action: 'start', count: 4, hidden: false, text: 'Start fleet · 4', title: null},
                stop : {action: 'stop',  count: 4, hidden: false, text: 'Stop fleet · 4',  title: null}
            });
        // a benched seat never counts in either direction
        expect(FleetStartPlan.describeFleetButtons([...eight.map(up), {agentId: 'gemini', state: 'off', sources: wiredRuntime(), participationStatus: 'operator_benched'}]))
            .toEqual({
                start: {action: null,   count: 0, hidden: true,  text: 'Start fleet',    title: null},
                stop : {action: 'stop', count: 8, hidden: false, text: 'Stop fleet · 8', title: null}
            });
        // the roster unobserved: the plain label, the reason in the title, no count the partition did not produce
        expect(FleetStartPlan.describeFleetButtons([]).start).toMatchObject({action: null, count: 0, hidden: false, text: 'Start fleet', title: expect.stringContaining('roster')});
        expect(FleetStartPlan.describeFleetButtons(null).start).toMatchObject({action: null, hidden: false, text: 'Start fleet'});
        // every row unwired: nothing can be planned — still the plain label, the reason names the source
        expect(FleetStartPlan.describeFleetButtons([{agentId: 'ada', state: 'off'}, {agentId: 'vega', state: 'ok'}]).start).toMatchObject({action: null, hidden: false, text: 'Start fleet', title: expect.stringContaining('wired')});
        // every row benched: nothing to start or stop — the reasons reachable in the title
        expect(FleetStartPlan.describeFleetButtons([{agentId: 'gemini', state: 'ok', sources: wiredRuntime(), participationStatus: 'operator_benched'}]).start).toMatchObject({action: null, hidden: false, text: 'Start fleet', title: expect.stringContaining('operator_benched')})
    });

    test('describeFleetButtons exposes independent start and stop descriptors across split (4 up / 4 down, 1 up / 9 down), all-down, all-up, and 0/0 fallback states (#772 AC-1, AC-2)', () => {
        const
            up   = id => ({agentId: id, state: 'ok',  sources: wiredRuntime()}),
            down = id => ({agentId: id, state: 'off', sources: wiredRuntime()}),
            ten  = ['ada', 'grace', 'vega', 'sophie', 'emmy', 'euclid', 'clio', 'fable', 'maryam', 'julia'];

        // AC-1: split fleet (4 up, 4 down) shows both Stop fleet · 4 and Start fleet · 4
        expect(FleetStartPlan.describeFleetButtons([...ten.slice(0, 4).map(up), ...ten.slice(4, 8).map(down)])).toEqual({
            start: {action: 'start', count: 4, hidden: false, text: 'Start fleet · 4', title: null},
            stop : {action: 'stop',  count: 4, hidden: false, text: 'Stop fleet · 4',  title: null}
        });

        // AC-1: split fleet (1 up, 9 down) shows both Stop fleet · 1 and Start fleet · 9
        expect(FleetStartPlan.describeFleetButtons([up(ten[0]), ...ten.slice(1).map(down)])).toEqual({
            start: {action: 'start', count: 9, hidden: false, text: 'Start fleet · 9', title: null},
            stop : {action: 'stop',  count: 1, hidden: false, text: 'Stop fleet · 1',  title: null}
        });

        // AC-2: all eligible seats down (N === 0, M >= 1) -> only Start fleet · M is visible
        expect(FleetStartPlan.describeFleetButtons(ten.slice(0, 8).map(down))).toEqual({
            start: {action: 'start', count: 8, hidden: false, text: 'Start fleet · 8', title: null},
            stop : {action: null,    count: 0, hidden: true,  text: 'Stop fleet',      title: null}
        });

        // AC-2: all eligible seats up (N >= 1, M === 0) -> only Stop fleet · N is visible (including N === 1)
        expect(FleetStartPlan.describeFleetButtons([
            ...ten.slice(0, 8).map(up),
            {agentId: 'benched', state: 'off', sources: wiredRuntime(), participationStatus: 'operator_benched'}
        ])).toEqual({
            start: {action: null,   count: 0, hidden: true,  text: 'Start fleet',    title: null},
            stop : {action: 'stop', count: 8, hidden: false, text: 'Stop fleet · 8', title: null}
        });
        expect(FleetStartPlan.describeFleetButtons([up('ada')])).toEqual({
            start: {action: null,   count: 0, hidden: true,  text: 'Start fleet',    title: null},
            stop : {action: 'stop', count: 1, hidden: false, text: 'Stop fleet · 1', title: null}
        });

        // AC-2: N === 0 && M === 0 (unobserved, unwired, or all excluded) -> Stop fleet hidden, plain Start fleet with reason on title
        expect(FleetStartPlan.describeFleetButtons([])).toEqual({
            start: {action: null, count: 0, hidden: false, text: 'Start fleet', title: expect.stringContaining('roster')},
            stop : {action: null, count: 0, hidden: true,  text: 'Stop fleet',  title: null}
        });
        expect(FleetStartPlan.describeFleetButtons([{agentId: 'ada', state: 'off'}, {agentId: 'vega', state: 'ok'}])).toEqual({
            start: {action: null, count: 0, hidden: false, text: 'Start fleet', title: expect.stringContaining('wired')},
            stop : {action: null, count: 0, hidden: true,  text: 'Stop fleet',  title: null}
        });
        expect(FleetStartPlan.describeFleetButtons([{agentId: 'gemini', state: 'ok', sources: wiredRuntime(), participationStatus: 'operator_benched'}])).toEqual({
            start: {action: null, count: 0, hidden: false, text: 'Start fleet', title: expect.stringContaining('operator_benched')},
            stop : {action: null, count: 0, hidden: true,  text: 'Stop fleet',  title: null}
        })
    });

    test('the summary speaks both directions: N stopped · M excluded, every reason reachable (#618)', () => {
        const
            partition = {eligible: [{agentId: 'ada'}, {agentId: 'grace'}], excluded: [{agentId: 'vega', reason: 'already down — session state \'off\''}]},
            summary   = FleetStartPlan.summarizeFleetStart(partition, [{ok: true}, {ok: false, status: 'rejected', controlReason: {reason: 'the seat refused'}}]);

        expect(FleetStartPlan.renderFleetStartSummary(summary, 'stopped')).toEqual({text: '1\u00a0stopped · 1\u00a0rejected · 1\u00a0excluded', detail: 'grace: the seat refused\nvega: already down — session state \'off\''});
        expect(FleetStartPlan.renderFleetStartSummary(summary).text, 'the default verb is unchanged').toBe('1\u00a0started · 1\u00a0rejected · 1\u00a0excluded')
    });

    test('the armed stop renders where the summaries live: the eligible seats by name in roster order, the exclusions counted and reachable; a plan\'s key is its eligible set (#618 AC-4)', () => {
        const plan = {
            eligible: [{agentId: 'neo-opus-ada', displayName: 'Ada'}, {agentId: 'neo-gpt'}],
            excluded: [{agentId: 'neo-gemini-pro', reason: 'not active — authoritative participation status \'operator_benched\''}]
        };

        expect(FleetStartPlan.renderFleetStopPlan(plan)).toEqual({detail: 'neo-gemini-pro: not active — authoritative participation status \'operator_benched\'', text: 'Stop fleet · 2\u00a0seats: Ada, neo-gpt · 1\u00a0excluded'});
        expect(FleetStartPlan.renderFleetStopPlan({eligible: [{agentId: 'ada', displayName: 'Ada'}], excluded: []})).toEqual({detail: '', text: 'Stop fleet · 1\u00a0seat: Ada'});
        expect(FleetStartPlan.stopPlanKey({eligible: [{agentId: 'b'}, {agentId: 'a'}]})).toBe(FleetStartPlan.stopPlanKey({eligible: [{agentId: 'a'}, {agentId: 'b'}]}));
        expect(FleetStartPlan.stopPlanKey({eligible: [{agentId: 'a'}]})).not.toBe(FleetStartPlan.stopPlanKey({eligible: []}))
    });

    test('waves: consecutive groups in roster order; a size below 1 or not an integer reads as 1; no records, no wave (#654 AC-1)', () => {
        const eight = ['ada', 'grace', 'vega', 'mnemo', 'euclid', 'emmy', 'sophie', 'clio'].map(agentId => ({agentId}));

        const ids = waves => waves.map(wave => wave.map(({agentId}) => agentId));

        expect(ids(FleetStartPlan.waves(eight, 2))).toEqual([['ada', 'grace'], ['vega', 'mnemo'], ['euclid', 'emmy'], ['sophie', 'clio']]);
        expect(ids(FleetStartPlan.waves(eight, 3))).toEqual([['ada', 'grace', 'vega'], ['mnemo', 'euclid', 'emmy'], ['sophie', 'clio']]);
        expect(ids(FleetStartPlan.waves(eight, 1))).toEqual(eight.map(({agentId}) => [agentId]));
        expect(ids(FleetStartPlan.waves(eight, 8))).toEqual([eight.map(({agentId}) => agentId)]);
        expect(ids(FleetStartPlan.waves(eight))).toHaveLength(4);

        [0, -1, NaN, 1.5, null, '2'].forEach(size => {
            expect(FleetStartPlan.waves(eight.slice(0, 3), size), `size ${size} reads as one by one`).toHaveLength(3)
        });

        expect(FleetStartPlan.waves([], 2)).toEqual([]);
        expect(FleetStartPlan.waves(null, 2)).toEqual([])
    });

    test('a batch still sending reports its unsent seats as pending — never as rejected — and the running line counts them (#654 AC-2)', () => {
        const partition = FleetStartPlan.partitionFleetStart([
            {agentId: 'ada',   state: 'off', sources: wiredRuntime()},
            {agentId: 'grace', state: 'off', sources: wiredRuntime()},
            {agentId: 'vega',  state: 'off', sources: wiredRuntime()},
            {agentId: 'mnemo', state: 'off', sources: wiredRuntime()},
            {agentId: 'up',    state: 'ok',  sources: wiredRuntime()}
        ]);

        // the first wave answered, the second not sent yet
        const running = FleetStartPlan.summarizeFleetStart(partition, [{ok: true, status: 'settled'}, {ok: false, status: 'rejected', controlReason: {reason: 'the seat refused'}}]);

        expect(running.started).toBe(1);
        expect(running.rejected).toEqual([{agentId: 'grace', reason: 'the seat refused'}]);
        expect(running.pending).toEqual([{agentId: 'vega', reason: 'pending — a later wave'}, {agentId: 'mnemo', reason: 'pending — a later wave'}]);
        expect(running.unknown).toEqual([]);
        expect(running.attempted).toBe(4);

        const line = FleetStartPlan.renderFleetStartSummary(running);

        expect(line.text).toBe('1\u00a0started · 2\u00a0pending · 1\u00a0rejected · 1\u00a0excluded');
        expect(line.detail.split('\n')).toEqual(['vega: pending — a later wave', 'mnemo: pending — a later wave', 'grace: the seat refused', "up: already up — session state 'ok'"]);

        // every wave answered: no pending word anywhere
        const done = FleetStartPlan.summarizeFleetStart(partition, [{ok: true}, {ok: true}, {ok: true}, {ok: false, status: 'timeout', controlReason: {reason: 'start timed out after 30000ms'}}]);

        expect(done.pending).toEqual([]);
        expect(FleetStartPlan.renderFleetStartSummary(done).text).toBe('3\u00a0started · 1\u00a0UNKNOWN · 1\u00a0excluded')
    });

    test('partitionFleetStart includes a cleanupUnresolved seat with the "re-checks helper cleanup" reason and Start fleet · n counts it (#725 AC-2)', () => {
        const
            cleanupSeat = {
                agentId          : 'ada',
                cleanupUnresolved: true,
                controlReason    : {action: 'stop', kind: 'cleanup', reason: '1 helper(s) still alive: pid 4242'},
                sources          : wiredRuntime(),
                state            : 'off'
            },
            stoppedSeat = {
                agentId: 'vega',
                sources: wiredRuntime(),
                state  : 'off'
            },
            runningSeat = {
                agentId: 'euclid',
                sources: wiredRuntime(),
                state  : 'ok'
            },
            records   = [cleanupSeat, stoppedSeat, runningSeat],
            partition = FleetStartPlan.partitionFleetStart(records);

        expect(partition.eligible.map(r => r.agentId)).toEqual(['ada', 'vega']);
        expect(partition.plan).toEqual([
            {agentId: 'ada',  reason: 're-checks helper cleanup', record: cleanupSeat},
            {agentId: 'vega', reason: 'ready to start',           record: stoppedSeat}
        ]);

        expect(FleetStartPlan.describeFleetButtons(records)).toEqual({
            start: {
                action: 'start',
                count : 2,
                hidden: false,
                text  : 'Start fleet · 2',
                title : null
            },
            stop: {
                action: 'stop',
                count : 1,
                hidden: false,
                text  : 'Stop fleet · 1',
                title : null
            }
        });

        const stateLine = FleetStartPlan.renderFleetState(records);

        expect(stateLine.text).toBe('1\u00a0started');
        expect(stateLine.detail.split('\n')).toEqual([
            'ada: re-checks helper cleanup',
            'vega: ready to start'
        ])
    });

    test('a cleanup-free failed seat and an unavailable seat are planned with their reason and counted once in the state line; a stopping seat is up — Stop stays, Start reads already up (#749 AC-2)', () => {
        const
            failedSeat      = {agentId: 'ada',  state: 'off', sources: wiredRuntime(), controlReason: {action: 'start', kind: 'failed',      reason: 'spawn ENOENT'}},
            unavailableSeat = {agentId: 'emmy', state: 'off', sources: wiredRuntime(), controlReason: {action: 'start', kind: 'unavailable', reason: 'bundled CLI missing'}},
            stoppingSeat    = {agentId: 'vega', state: 'ok',  sources: wiredRuntime(), controlReason: {action: 'stop',  kind: 'pending',     reason: 'stopping'}},
            records         = [failedSeat, unavailableSeat, stoppingSeat],
            start           = FleetStartPlan.partitionFleetStart(records),
            stop            = FleetStartPlan.partitionFleetStop(records);

        expect(start.eligible.map(r => r.agentId)).toEqual(['ada', 'emmy']);
        expect(start.plan).toEqual([
            {agentId: 'ada',  reason: 're-checks: spawn ENOENT',        record: failedSeat},
            {agentId: 'emmy', reason: 're-checks: bundled CLI missing', record: unavailableSeat}
        ]);
        expect(start.excluded).toEqual([{agentId: 'vega', reason: "already up \u2014 session state 'ok'", record: stoppingSeat}]);

        expect(stop.eligible).toEqual([stoppingSeat]);
        expect(stop.excluded.map(entry => entry.reason)).toEqual([
            "already down \u2014 session state 'off'",
            "already down \u2014 session state 'off'"
        ]);

        const stateLine = FleetStartPlan.renderFleetState(records);

        expect(stateLine.text).toBe('1\u00a0started');
        expect(stateLine.detail.split('\n')).toEqual([
            'ada: re-checks: spawn ENOENT',
            'emmy: re-checks: bundled CLI missing',
            'vega: stopping'
        ])
    });

    test('degraded-presence split roster keeps wired running seats counted and stoppable while offline unread seats stay UNKNOWN and start-blocked', () => {
        const
            participationRead = {state: 'unread', reason: 'presence read still pending after 4000 ms'},
            runningIds        = ['ada', 'grace', 'vega', 'euclid', 'emmy', 'sophie'],
            offlineIds        = ['clio', 'mnemosyne', 'maryam', 'julia', 'codex', 'fable', 'aurora'],
            records           = [
                ...runningIds.map(agentId => ({agentId, state: 'ok',  sources: wiredRuntime(), participationStatus: null, participationRead})),
                ...offlineIds.map(agentId => ({agentId, state: 'off', sources: wiredRuntime(), participationStatus: null, participationRead}))
            ];

        const state = FleetStartPlan.renderFleetState(records);

        expect(state.text).toBe('6\u00a0started · 7\u00a0UNKNOWN');
        const detailLines = state.detail.split('\n');
        expect(detailLines).toHaveLength(7);
        expect(detailLines).toEqual(
            offlineIds.map(agentId => `${agentId}: unobserved — the participation read did not answer: presence read still pending after 4000 ms`)
        );
        runningIds.forEach(agentId => expect(state.detail).not.toContain(`${agentId}:`));

        expect(FleetStartPlan.partitionFleetStart(records).eligible).toEqual([]);
        expect(FleetStartPlan.partitionFleetStop(records).eligible.map(record => record.agentId)).toEqual(runningIds);
        expect(FleetStartPlan.describeFleetButtons(records)).toEqual({
            start: {action: null,   count: 0, hidden: true,  text: 'Start fleet',    title: null},
            stop : {action: 'stop', count: 6, hidden: false, text: 'Stop fleet · 6', title: null}
        })
    });

    test('unwired runtime with unread participation reports all seats UNKNOWN, disables Stop, and names the missing wired runtime on Start', () => {
        const
            participationRead = {state: 'unread', reason: 'presence read still pending after 4000 ms'},
            runningIds        = ['ada', 'grace', 'vega', 'euclid', 'emmy', 'sophie'],
            offlineIds        = ['clio', 'mnemosyne', 'maryam', 'julia', 'codex', 'fable', 'aurora'],
            records           = [
                ...runningIds.map(agentId => ({agentId, state: 'ok',  participationStatus: null, participationRead})),
                ...offlineIds.map(agentId => ({agentId, state: 'off', participationStatus: null, participationRead}))
            ];

        expect(FleetStartPlan.renderFleetState(records).text).toBe('0\u00a0started · 13\u00a0UNKNOWN');
        expect(FleetStartPlan.partitionFleetStop(records).eligible).toEqual([]);

        const buttons = FleetStartPlan.describeFleetButtons(records);
        expect(buttons.start).toEqual({
            action: null,
            count : 0,
            hidden: false,
            text  : 'Start fleet',
            title : expect.stringContaining('wired')
        });
        expect(buttons.stop.hidden).toBe(true)
    });

    test('known non-active participationStatus stays excluded on running seats, and stop pending/timeout keeps its stop reason when participation is unread', () => {
        const
            participationRead = {state: 'unread', reason: 'presence read still pending after 4000 ms'},
            benchedRunning    = {agentId: 'benched-up', state: 'ok', sources: wiredRuntime(), participationStatus: 'operator_benched'},
            pendingStop       = {agentId: 'pending-up', state: 'ok', sources: wiredRuntime(), participationStatus: null, participationRead, pendingAction: 'stop'},
            timeoutStop       = {agentId: 'timeout-up', state: 'ok', sources: wiredRuntime(), participationStatus: null, participationRead, controlReason: {kind: 'timeout', action: 'stop'}};

        expect(FleetStartPlan.partitionFleetStop([benchedRunning]).eligible).toEqual([]);
        const benchedState = FleetStartPlan.renderFleetState([benchedRunning]);
        expect(benchedState.text).toBe('0\u00a0started · 1\u00a0excluded');
        expect(benchedState.detail).toContain("not active — authoritative participation status 'operator_benched'");

        const pendingState = FleetStartPlan.renderFleetState([pendingStop]);
        expect(pendingState.text).toBe('0\u00a0started · 1\u00a0pending');
        expect(pendingState.detail).toContain("'stop' round-trip already in flight");

        const timeoutState = FleetStartPlan.renderFleetState([timeoutStop]);
        expect(timeoutState.text).toBe('0\u00a0started · 1\u00a0UNKNOWN');
        expect(timeoutState.detail).toContain("'stop' outcome unknown after timeout")
    });
});

