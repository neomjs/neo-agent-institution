import {setup}        from '../../../../setup.mjs';

const appName = 'SeatCodexHooksTest';
setup({neoConfig: {unitTestMode: true}, appConfig: {name: appName, isMounted: () => true, vnodeInitialising: false}});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

let Store, FleetAgent, SeatCodexHooks, FleetLifecycleIntentAdapter, SeatRuntimeContainer, Detail, Cockpit, AgentCard;

test.beforeAll(async () => {
    ({default: Store}                       = await import('../../../../../../node_modules/neo.mjs/src/data/Store.mjs'));
    ({default: FleetAgent}                  = await import('../../../../../../apps/agentos/model/FleetAgent.mjs'));
    ({default: SeatCodexHooks}              = await import('../../../../../../apps/agentos/util/SeatCodexHooks.mjs'));
    ({default: FleetLifecycleIntentAdapter} = await import('../../../../../../apps/agentos/util/FleetLifecycleIntentAdapter.mjs'));
    ({default: SeatRuntimeContainer}        = await import('../../../../../../apps/agentos/view/fleet/detail/SeatRuntimeContainer.mjs'));
    ({default: Detail}                      = await import('../../../../../../apps/agentos/view/fleet/detail/Container.mjs'));
    ({default: Cockpit}                     = await import('../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs'));
    ({default: AgentCard}                   = await import('../../../../../../apps/agentos/view/fleet/roster/card/Container.mjs'))
});

const
    HASH_HELPER = 'sha256:' + 'a'.repeat(64),
    HASH_WAKE   = 'sha256:' + 'b'.repeat(64),
    SOURCES     = {runtime: {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}};

const dualApprovalRefusal = {
    status           : 'rejected',
    code             : 'FLEET_CODEX_HOOK_APPROVAL_REQUIRED',
    reason           : '2 Fleet Codex hooks need approval before Start.',
    codexHookApproval: {
        canApproveInApp: true,
        hooks          : [
            {slot: 'helper-guard',   eventName: 'preToolUse',       label: 'Require fresh Terra or Luna helpers', trustStatus: 'modified',  enabled: true, currentHash: HASH_HELPER},
            {slot: 'wake-admission', eventName: 'userPromptSubmit', label: 'Neo Codex wake admission',            trustStatus: 'untrusted', enabled: true, currentHash: HASH_WAKE}
        ]
    }
};

let store, card, runtime, detail, origBridge;

test.beforeEach(() => {
    origBridge = globalThis.AgentOS?.fleet?.registryBridge
});

test.afterEach(() => {
    detail?.destroy();
    runtime?.destroy();
    card?.destroy();
    store?.destroy();
    detail = runtime = card = store = null;
    if (globalThis.AgentOS?.fleet) {
        if (origBridge === undefined) delete globalThis.AgentOS.fleet.registryBridge;
        else globalThis.AgentOS.fleet.registryBridge = origBridge
    }
});

function createRecord(values = {}) {
    store = Neo.create(Store, {
        keyProperty: 'agentId',
        model      : FleetAgent,
        data       : [{
            agentId    : 'neo-gpt-euclid',
            displayName: 'Euclid',
            harnessType: 'codex-desktop',
            state      : 'off',
            sources    : SOURCES,
            ...values
        }]
    });
    return store.get('neo-gpt-euclid')
}

test('SeatCodexHooks consumes Brain hook descriptors directly with path-free guards and formats card/detail copy', () => {
    const sanitized = SeatCodexHooks.sanitizeApproval({
        canApproveInApp: true,
        hooks          : [
            {slot: 'helper-guard', label: 'Require fresh Terra or Luna helpers', trustStatus: 'modified', enabled: true, currentHash: HASH_HELPER, sourcePath: '/secret/path'},
            {slot: '/etc/passwd',  label: 'Invalid path slot', trustStatus: 'untrusted', enabled: true, currentHash: HASH_WAKE},
            {slot: 'future-slot',  label: '/Users/alice/leak.sh', trustStatus: 'untrusted', enabled: false, currentHash: HASH_WAKE},
            {slot: 'helper-guard', label: 'Duplicate slot ignored', trustStatus: 'untrusted', enabled: true, currentHash: HASH_WAKE}
        ]
    });

    expect(sanitized).toEqual({
        canApproveInApp: true,
        hooks          : [
            {slot: 'helper-guard', label: 'Require fresh Terra or Luna helpers', trustStatus: 'modified', enabled: true, currentHash: HASH_HELPER},
            {slot: 'future-slot',  label: 'future-slot',                         trustStatus: 'untrusted', enabled: false, currentHash: HASH_WAKE}
        ]
    });
    expect(JSON.stringify(sanitized)).not.toContain('/secret/path');
    expect(JSON.stringify(sanitized)).not.toContain('/Users/alice/leak.sh');

    const reason = FleetLifecycleIntentAdapter.createControlReason('start', 'rejected', dualApprovalRefusal.reason, dualApprovalRefusal);
    expect(SeatCodexHooks.isApprovalRefusal(reason)).toBe(true);
    expect(SeatCodexHooks.approvalsPayload(reason)).toEqual([
        {slot: 'helper-guard',   currentHash: HASH_HELPER},
        {slot: 'wake-admission', currentHash: HASH_WAKE}
    ]);
    expect(SeatCodexHooks.cardLine(reason).text).toBe('2 Fleet Codex hooks need approval · Approve in Detail › Runtime');
    expect(SeatCodexHooks.cardLine(reason).text).not.toContain('⚠');
    expect(SeatCodexHooks.cardLine(reason).title).toContain('sha256:aaaaaaaa');
    expect(SeatCodexHooks.detailSummary(reason).summaryText).toContain(HASH_HELPER);
    expect(SeatCodexHooks.detailSummary(reason).summaryText).toContain(HASH_WAKE);

    const nonApprovable = FleetLifecycleIntentAdapter.createControlReason('start', 'rejected', 'legacy', {
        code             : SeatCodexHooks.APPROVAL_REQUIRED_CODE,
        codexHookApproval: {canApproveInApp: false, hooks: [{slot: 'helper-guard', label: 'Helper guard', trustStatus: 'untrusted', enabled: false, currentHash: 'legacy-hash'}]}
    });
    expect(SeatCodexHooks.isApprovalRefusal(nonApprovable)).toBe(true);
    expect(SeatCodexHooks.approvalsPayload(nonApprovable)).toBeNull();
    expect(SeatCodexHooks.cardLine(nonApprovable).text).toContain('Review in Detail › Runtime');
});

test('FleetLifecycleIntentAdapter preserves codexHookApproval on Start refusal and chains approveCodexFleetHooks into startAgent', async () => {
    const record = createRecord();
    const calls  = [];
    const bridge = {
        startAgent            : async id => {
            calls.push(['startAgent', id]);
            return calls.filter(([m]) => m === 'approveCodexFleetHooks').length === 0
                ? dualApprovalRefusal
                : {id, state: 'running', running: true}
        },
        approveCodexFleetHooks: async params => {
            calls.push(['approveCodexFleetHooks', params]);
            return {status: 'approved', agentId: params.agentId, hooks: []}
        }
    };

    expect(FleetLifecycleIntentAdapter.canApproveCodexHooks(bridge)).toBe(true);
    expect(FleetLifecycleIntentAdapter.canApproveCodexHooks({startAgent: async () => ({})})).toBe(false);

    const refused = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent({action: 'start', agentId: 'neo-gpt-euclid'}, record, {bridge});
    expect(refused.ok).toBe(false);
    expect(refused.status).toBe('rejected');
    expect(SeatCodexHooks.isApprovalRefusal(record.controlReason)).toBe(true);

    const approvals = SeatCodexHooks.approvalsPayload(record.controlReason);
    const approved  = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent(
        {action: 'approveCodexHooks', agentId: 'neo-gpt-euclid', approvals},
        record,
        {bridge}
    );
    expect(approved.ok).toBe(true);
    expect(approved.status).toBe('settled');
    expect(record.controlReason).toBeNull();
    expect(calls).toEqual([
        ['startAgent', 'neo-gpt-euclid'],
        ['approveCodexFleetHooks', {agentId: 'neo-gpt-euclid', approvals}],
        ['startAgent', 'neo-gpt-euclid']
    ]);
});

test('FleetLifecycleIntentAdapter never chains startAgent when approveCodexFleetHooks refuses, and degrades on older bridges', async () => {
    const record = createRecord();
    const calls  = [];
    const refusingBridge = {
        approveCodexFleetHooks: async params => {
            calls.push(['approveCodexFleetHooks', params]);
            return {status: 'rejected', code: 'codex-hook-hash-mismatch', reason: 'Hook changed before approval.'}
        },
        startAgent            : async id => { calls.push(['startAgent', id]); return {state: 'running'} }
    };

    const res = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent({
        action   : 'approveCodexHooks',
        agentId  : 'neo-gpt-euclid',
        approvals: [{slot: 'helper-guard', currentHash: HASH_HELPER}]
    }, record, {bridge: refusingBridge});
    expect(res.ok).toBe(false);
    expect(record.controlReason.reason).toContain('Hook changed before approval');
    expect(calls.map(([m]) => m)).toEqual(['approveCodexFleetHooks']);

    const legacyBridge = {startAgent: async () => ({state: 'running'})};
    const unavail      = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent({
        action   : 'approveCodexHooks',
        agentId  : 'neo-gpt-euclid',
        approvals: [{slot: 'helper-guard', currentHash: HASH_HELPER}]
    }, record, {bridge: legacyBridge});
    expect(unavail.accepted).toBe(false);
    expect(unavail.status).toBe('unauthorized');
});

test('FleetLifecycleIntentAdapter keeps Approve hooks & Start pending across timeout until late approval settles or is superseded', async () => {
    const record = createRecord();
    let   resolveApproval, startCalls = 0;
    const bridge = {
        approveCodexFleetHooks: () => new Promise(resolve => { resolveApproval = resolve }),
        startAgent            : async id => { startCalls += 1; return {id, state: 'running', running: true} },
        stopAgent             : async id => ({id, state: 'stopped', running: false})
    };

    const timedOut = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent({
        action   : 'approveCodexHooks',
        agentId  : 'neo-gpt-euclid',
        approvals: [{slot: 'helper-guard', currentHash: HASH_HELPER}]
    }, record, {bridge, timeoutMs: 15});

    expect(timedOut.status).toBe('timeout');
    expect(record.pendingAction).toBe('approveCodexHooks');
    expect(record.controlReason).toBeNull();
    expect(startCalls).toBe(0);

    // A duplicate approveCodexHooks intent is refused while the delayed approval is still in flight.
    const duplicate = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent({
        action   : 'approveCodexHooks',
        agentId  : 'neo-gpt-euclid',
        approvals: [{slot: 'helper-guard', currentHash: HASH_HELPER}]
    }, record, {bridge, timeoutMs: 15});
    expect(duplicate.accepted).toBe(false);
    expect(duplicate.status).toBe('rejected');
    expect(record.pendingAction).toBe('approveCodexHooks');
    expect(startCalls).toBe(0);

    resolveApproval({status: 'approved', agentId: 'neo-gpt-euclid', hooks: [{slot: 'helper-guard', enabled: true, trustStatus: 'trusted'}]});
    const settled = await timedOut.settlement;
    expect(settled.ok).toBe(true);
    expect(settled.status).toBe('settled');
    expect(startCalls).toBe(1);
    expect(record.pendingAction).toBeNull();
    expect(record.controlReason).toBeNull();

    // A newer intent supersedes an in-flight delayed approval and fences the late Start.
    startCalls = 0;
    const secondTimedOut = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent({
        action   : 'approveCodexHooks',
        agentId  : 'neo-gpt-euclid',
        approvals: [{slot: 'helper-guard', currentHash: HASH_HELPER}]
    }, record, {bridge, timeoutMs: 15});

    expect(secondTimedOut.status).toBe('timeout');
    expect(record.pendingAction).toBe('approveCodexHooks');
    expect(startCalls).toBe(0);

    const stopResult = await FleetLifecycleIntentAdapter.handleFleetLifecycleIntent({
        action : 'stop',
        agentId: 'neo-gpt-euclid'
    }, record, {bridge, timeoutMs: -1});
    expect(stopResult.ok).toBe(true);

    resolveApproval({status: 'approved', agentId: 'neo-gpt-euclid', hooks: [{slot: 'helper-guard', enabled: true, trustStatus: 'trusted'}]});
    const superseded = await secondTimedOut.settlement;
    expect(superseded.status).toBe('superseded');
    expect(startCalls).toBe(0);
    expect(record.pendingAction).toBeNull();
});

test('AgentCard directs to Detail › Runtime without a duplicate card button, while SeatRuntimeContainer drives Approve hooks & Start', async () => {
    const controlReason = FleetLifecycleIntentAdapter.createControlReason('start', 'rejected', dualApprovalRefusal.reason, dualApprovalRefusal);
    const record        = createRecord({controlReason});
    const calls         = [];
    const bridge        = {
        approveCodexFleetHooks: async params => { calls.push(['approve', params]); return {status: 'approved', agentId: params.agentId, hooks: []} },
        startAgent            : async id => { calls.push(['start', id]); return {id, state: 'running', running: true} }
    };
    Neo.ns('AgentOS.fleet', true).registryBridge = bridge;

    card = Neo.create(AgentCard, {appName, record});
    expect(card.getReference('card-approve-codex-hooks')).toBeFalsy();
    expect(card.getReference('control-status').text).toBe('2 Fleet Codex hooks need approval · Approve in Detail › Runtime');
    expect(card.getReference('control-status').cls).toContain('is-codex-hook-refused');
    expect(card.getReference('control-verbs').items.map(i => i.vdom.tag)).toEqual(['button', 'button']);

    // Detail › Runtime renders full sha256 fingerprints and drives the end-to-end approve -> start chain.
    let request;
    const controller = {
        id              : 'codex-hooks-owner',
        rosterObservedAt: null,
        onAgentLifecycleIntent(data) { request = FleetLifecycleIntentAdapter.handleFleetLifecycleIntent(data, record, {bridge, timeoutMs: -1}) }
    };
    const host   = {getController: () => controller, resolveProviderStore: () => null, detailRecord: record, buildDetailWindowToggle: () => ({})};
    const config = Cockpit.prototype.seedPane.call(host, 'detail', {...Cockpit.prototype.panes.detail, appName});
    delete config.reference;
    detail  = Neo.create(Detail, config);
    detail.parentId = null;
    runtime = detail.getReference('seat-runtime');

    // Older bridge lacking approveCodexFleetHooks hides the Detail button while keeping honest fingerprint review copy.
    Neo.ns('AgentOS.fleet', true).registryBridge = {startAgent: bridge.startAgent};
    runtime.applyRecord();
    expect(runtime.getReference('runtime-codex-hooks-summary').hidden).toBe(false);
    expect(runtime.getReference('runtime-approve-codex-hooks').hidden).toBe(true);

    Neo.ns('AgentOS.fleet', true).registryBridge = bridge;
    runtime.applyRecord();
    expect(runtime.getReference('runtime-codex-hooks-summary').hidden).toBe(false);
    expect(runtime.getReference('runtime-codex-hooks-summary').text).toContain(HASH_HELPER);
    expect(runtime.getReference('runtime-codex-hooks-summary').text).toContain(HASH_WAKE);
    expect(runtime.getReference('runtime-approve-codex-hooks').hidden).toBe(false);

    runtime.onApproveCodexHooksClick();
    await request;
    expect(calls).toEqual([
        ['approve', {agentId: 'neo-gpt-euclid', approvals: [{slot: 'helper-guard', currentHash: HASH_HELPER}, {slot: 'wake-admission', currentHash: HASH_WAKE}]}],
        ['start', 'neo-gpt-euclid']
    ]);
    expect(record.controlReason).toBeNull();
    runtime.updateRecord(record);
    expect(runtime.getReference('runtime-codex-hooks-summary').hidden).toBe(true);
    expect(runtime.getReference('runtime-approve-codex-hooks').hidden).toBe(true);
});
