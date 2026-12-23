import {setup} from '../../../../../../setup.mjs';

const appName = 'FleetSeatSleepContainerTest';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: appName
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';

test.describe('AgentOS.view.fleet.detail.SeatSleepContainer & Card/Detail sleep surfaces (#1239)', () => {
    let AgentCard, AgentDetail, FleetAgent, SeatSleepContainer, Store;

    const
        NOW             = Date.parse('2026-12-14T02:00:00.000Z'),
        observedSources = {
            roster    : {source: 'fleet:listAgents',    state: 'wired', confidence: 'observed'},
            repoStatus: {source: 'fleet:fleetStatus',   state: 'wired', confidence: 'observed'},
            runtime   : {source: 'fleet:runtimeStatus', state: 'wired', confidence: 'observed'}
        },
        stores          = [];

    const makeRecord = data => {
        const
            row   = {
                githubUsername: data.githubUsername === undefined ? `neo-${data.agentId}` : data.githubUsername,
                sources       : data.sources === undefined ? observedSources : data.sources,
                ...data
            },
            store = Neo.create(Store, {keyProperty: 'agentId', model: FleetAgent, data: [row]});

        stores.push(store);

        return store.get(data.agentId)
    };

    test.beforeAll(async () => {
        AgentCard          = (await import('../../../../../../../../apps/agentos/view/fleet/roster/card/Container.mjs')).default;
        AgentDetail        = (await import('../../../../../../../../apps/agentos/view/fleet/detail/Container.mjs')).default;
        FleetAgent         = (await import('../../../../../../../../apps/agentos/model/FleetAgent.mjs')).default;
        SeatSleepContainer = (await import('../../../../../../../../apps/agentos/view/fleet/detail/SeatSleepContainer.mjs')).default;
        Store              = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    test.afterEach(() => {
        while (stores.length) stores.pop().destroy()
    });

    test('roster card renders a calm sleeping badge for structured and legacy sleep payloads and hides it when awake', () => {
        const
            record = makeRecord({
                agentId: 'ada',
                state  : 'off',
                sleep  : {
                    wakeAt   : '2026-12-14T08:00:00.000Z',
                    wakeEarly: false,
                    reason   : 'budget',
                    source   : 'seat_sleep'
                }
            }),
            card   = Neo.create(AgentCard, {appName, now: NOW, record}),
            badge  = card.getReference('card-sleep');

        expect(badge.hidden).toBe(false);
        expect(badge.text).toContain('Sleeping until');
        expect(badge.text).toContain('budget');
        expect(badge.text).toContain('early wakes muted');
        expect(badge.cls).toEqual(['fm-card-sleep']);

        record.set({sleep: 'operator'});
        card.applyRecord();
        expect(badge.hidden).toBe(false);
        expect(badge.text).toBe('☾ Sleeping until operator');

        record.set({sleep: null});
        card.applyRecord();
        expect(badge.hidden).toBe(true);
        expect(badge.text).toBe('');

        card.destroy()
    });

    test('Agent Detail ledger renders a calm is-sleeping pill when asleep and omits it when awake', () => {
        const
            record = makeRecord({
                agentId: 'ada',
                state  : 'off',
                sleep  : {wakeAt: 'operator', wakeEarly: false, reason: 'budget', source: 'seat_sleep'}
            }),
            detail = Neo.create(AgentDetail, {appName, now: NOW, record}),
            ledger = () => detail.getReference('detail-ledger').vdom.cn;

        const sleepIndex = ledger().findIndex(node => node.cls?.includes('fm-ledger-axis') && node.text === 'sleep');

        expect(sleepIndex).toBeGreaterThan(-1);
        expect(ledger()[sleepIndex + 1]).toMatchObject({
            cls : ['fm-freshness', 'is-sleeping'],
            text: 'until operator'
        });

        record.set({sleep: null});
        detail.applyRecord();
        expect(ledger().findIndex(node => node.cls?.includes('fm-ledger-axis') && node.text === 'sleep')).toBe(-1);

        detail.destroy()
    });

    test('a running sleeping seat renders a steady sleeping dot and label instead of pulsing green working on card and Detail (#1292)', () => {
        const
            record = makeRecord({
                agentId: 'clio',
                state  : 'ok',
                sleep  : {wakeAt: '2026-12-14T18:00:00.000Z', wakeEarly: true, source: 'seat_sleep'}
            }),
            card      = Neo.create(AgentCard, {appName, now: NOW, record}),
            detail    = Neo.create(AgentDetail, {appName, now: NOW, record}),
            cardDot   = card.getReference('state-dot'),
            cardWord  = card.getReference('card-state'),
            detailDot = detail.getReference('state-dot'),
            ledger    = () => detail.getReference('detail-ledger').vdom.cn;

        // Card: steady sleeping dot (no green pulse), sleeping label, Stop & Restart still active
        expect(cardDot.state).toBe('sleeping');
        expect(cardDot.live).toBe(false);
        expect(cardDot.cls).toContain('fm-state-sleeping');
        expect(cardDot.cls).not.toContain('fm-state-ok');
        expect(cardDot.cls).not.toContain('fm-live');
        expect(cardWord.text).toBe('sleeping');
        expect(cardWord.vdom.title).toBe('resting on a sleep window');
        expect(card.getReference('control-toggle').iconCls).toBe('fa-solid fa-stop');
        expect(card.getReference('control-restart').hidden).toBe(false);

        // Detail: steady sleeping dot and session ledger pill carrying calm is-sleeping tone
        expect(detailDot.state).toBe('sleeping');
        expect(detailDot.live).toBe(false);
        const sessionIdx = ledger().findIndex(node => node.cls?.includes('fm-ledger-axis') && node.text === 'session');
        expect(ledger()[sessionIdx + 1]).toMatchObject({
            cls : ['fm-freshness', 'is-sleeping'],
            text: 'sleeping'
        });

        // In-flight stop intent still overrides sleeping on the card
        record.set({pendingAction: 'stop'});
        card.applyRecord();
        expect(cardDot.state).toBe('stopping');
        expect(cardWord.text).toBe('stopping');

        // Clearing sleep immediately returns both card and Detail to pulsing green working
        record.set({pendingAction: null, sleep: null});
        card.applyRecord();
        detail.applyRecord();
        expect(cardDot.state).toBe('ok');
        expect(cardDot.live).toBe(true);
        expect(cardWord.text).toBe('working');
        expect(detailDot.state).toBe('ok');
        expect(detailDot.live).toBe(true);
        const awakeIdx = ledger().findIndex(node => node.cls?.includes('fm-ledger-axis') && node.text === 'session');
        expect(ledger()[awakeIdx + 1]).toMatchObject({
            cls : ['fm-freshness', 'is-fresh'],
            text: 'working'
        });

        card.destroy();
        detail.destroy()
    });

    test('SeatSleepContainer puts an awake seat to sleep via preset, wakes it early, and degrades cleanly on older planes', async () => {
        const
            calls     = [],
            events    = [],
            record    = makeRecord({agentId: 'ada', githubUsername: 'neo-opus-ada', state: 'ok', sleep: null}),
            bridge    = {
                setSeatSleep: async params => {
                    calls.push(params);

                    if (params.action === 'sleep') {
                        return {
                            changed  : true,
                            seatSleep: {
                                identity : params.targetIdentity,
                                state    : 'asleep',
                                wakeAt   : params.wakeAt,
                                wakeEarly: params.wakeAt === 'operator' ? false : (params.wakeEarly !== false),
                                reason   : params.reason ?? null,
                                source   : 'seat_sleep'
                            }
                        }
                    }

                    return {
                        changed  : true,
                        seatSleep: {identity: params.targetIdentity, state: 'awake', wakeAt: null, wakeEarly: null, reason: null}
                    }
                }
            },
            panel     = Neo.create(SeatSleepContainer, {
                appName,
                bridgeResolver: () => bridge,
                now           : NOW,
                record
            });

        panel.on('sleepChanged', data => events.push(data));

        expect(panel.getReference('sleep-until-button').hidden).toBe(false);
        expect(panel.getReference('wake-now-button').hidden).toBe(true);
        expect(panel.getReference('sleep-picker').hidden).toBe(true);

        panel.onTogglePickerClick();
        expect(panel.getReference('sleep-picker').hidden).toBe(false);

        panel.onToggleWakeEarlyClick();
        panel.getReference('sleep-reason-input').value = 'budget';

        const slept = await panel.onPresetClick({component: {presetId: '4h'}});

        expect(slept).toBe(true);
        expect(calls).toEqual([{
            action        : 'sleep',
            targetIdentity: '@neo-opus-ada',
            wakeAt        : '2026-12-14T06:00:00.000Z',
            wakeEarly     : false,
            reason        : 'budget'
        }]);
        expect(record.sleep).toMatchObject({wakeAt: '2026-12-14T06:00:00.000Z', wakeEarly: false, reason: 'budget'});
        expect(panel.getReference('sleep-until-button').hidden).toBe(true);
        expect(panel.getReference('wake-now-button').hidden).toBe(false);
        expect(events).toHaveLength(1);

        const woken = await panel.onWakeNowClick();

        expect(woken).toBe(true);
        expect(calls[1]).toEqual({action: 'wake', targetIdentity: '@neo-opus-ada'});
        expect(record.sleep).toBeNull();
        expect(panel.getReference('sleep-until-button').hidden).toBe(false);
        expect(panel.getReference('wake-now-button').hidden).toBe(true);
        expect(events).toHaveLength(2);

        // Older plane answering unsupported-method degrades write controls cleanly while preserving read-only sleep display
        const oldBridge = {
            setSeatSleep: async () => {
                throw Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'})
            }
        };

        panel.bridgeResolver = () => oldBridge;
        record.set({sleep: {wakeAt: 'operator', wakeEarly: false, reason: 'nightshift'}});
        panel.applyRecord();

        expect(panel.getReference('wake-now-button').hidden).toBe(false);
        const failed = await panel.onWakeNowClick();

        expect(failed).toBe(false);
        expect(panel.getReference('wake-now-button').hidden).toBe(true);
        expect(panel.getReference('sleep-until-button').hidden).toBe(true);
        expect(panel.getReference('sleep-status').text).toContain('Sleeping until operator');
        expect(panel.getReference('sleep-feedback').text).toContain('does not offer sleep controls yet');

        // Unwired bridge: hidden while awake with no feedback, visible read-only while sleeping
        panel.bridgeResolver = () => null;
        panel.feedback       = null;
        record.set({sleep: null});
        panel.applyRecord();
        expect(panel.hidden).toBe(true);

        record.set({sleep: {wakeAt: 'operator', wakeEarly: false, reason: 'budget'}});
        panel.applyRecord();
        expect(panel.hidden).toBe(false);
        expect(panel.getReference('wake-now-button').hidden).toBe(true);
        expect(panel.getReference('sleep-until-button').hidden).toBe(true);
        expect(panel.getReference('sleep-status').text).toContain('Sleeping until operator');

        panel.destroy()
    });

    test('rejects zone-free custom timestamps locally and normalizes zoned offsets to UTC before dispatch', async () => {
        const
            calls  = [],
            record = makeRecord({agentId: 'ada', githubUsername: 'neo-opus-ada', state: 'ok', sleep: null}),
            bridge = {
                setSeatSleep: async params => {
                    calls.push(params);
                    return {
                        changed  : true,
                        seatSleep: {identity: params.targetIdentity, state: 'asleep', wakeAt: params.wakeAt, wakeEarly: true, source: 'seat_sleep'}
                    }
                }
            },
            panel  = Neo.create(SeatSleepContainer, {
                appName,
                bridgeResolver: () => bridge,
                now           : NOW,
                record
            });

        panel.onTogglePickerClick();
        panel.getReference('sleep-custom-input').value = '2026-12-15T08:00:00';

        expect(await panel.onApplyCustomClick()).toBe(false);
        expect(calls).toEqual([]);
        expect(panel.getReference('sleep-feedback').text).toContain('timezone');

        panel.getReference('sleep-custom-input').value = '2026-12-15T09:00:00+01:00';

        expect(await panel.onApplyCustomClick()).toBe(true);
        expect(calls).toEqual([{
            action        : 'sleep',
            targetIdentity: '@neo-opus-ada',
            wakeAt        : '2026-12-15T08:00:00.000Z',
            wakeEarly     : true
        }]);

        panel.destroy()
    });

    test('scopes complete draft to selected seat while preserving edits across same-seat refreshes', async () => {
        const
            calls     = [],
            recordA   = makeRecord({agentId: 'ada',   githubUsername: 'neo-opus-ada',   state: 'ok', sleep: null}),
            recordA2  = makeRecord({agentId: 'ada',   githubUsername: 'neo-opus-ada',   state: 'ok', sleep: null}),
            recordB   = makeRecord({agentId: 'grace', githubUsername: 'neo-opus-grace', state: 'ok', sleep: null}),
            bridge    = {
                setSeatSleep: async params => {
                    calls.push(params);
                    return {
                        changed  : true,
                        seatSleep: {
                            identity : params.targetIdentity,
                            state    : 'asleep',
                            wakeAt   : params.wakeAt,
                            wakeEarly: params.wakeEarly !== false,
                            reason   : params.reason ?? null,
                            source   : 'seat_sleep'
                        }
                    }
                }
            },
            panel     = Neo.create(SeatSleepContainer, {
                appName,
                bridgeResolver: () => bridge,
                now           : NOW,
                record        : recordA
            });

        panel.onTogglePickerClick();
        panel.onToggleWakeEarlyClick();
        panel.getReference('sleep-reason-input').value = 'ada-budget';
        panel.getReference('sleep-custom-input').value = '2026-12-15T08:00:00Z';

        // Same-seat refreshes (in-place and fresh record instance) must keep in-progress edits intact
        panel.updateRecord(recordA, NOW, 'live');
        panel.updateRecord(recordA2, NOW, 'live');
        expect(panel.pickerOpen).toBe(true);
        expect(panel.wakeEarly).toBe(false);
        expect(panel.getReference('sleep-reason-input').value).toBe('ada-budget');
        expect(panel.getReference('sleep-custom-input').value).toBe('2026-12-15T08:00:00Z');

        // Switching to seat B resets pickerOpen, wakeEarly, and both text fields
        panel.record = recordB;
        expect(panel.pickerOpen).toBe(false);
        expect(panel.wakeEarly).toBe(true);
        expect(panel.getReference('sleep-reason-input').value).toBeNull();
        expect(panel.getReference('sleep-custom-input').value).toBeNull();

        panel.onTogglePickerClick();
        expect(await panel.onPresetClick({component: {presetId: '4h'}})).toBe(true);
        expect(calls).toEqual([{
            action        : 'sleep',
            targetIdentity: '@neo-opus-grace',
            wakeAt        : '2026-12-14T06:00:00.000Z',
            wakeEarly     : true
        }]);

        panel.destroy()
    });

    test('relays roster freshness from AgentDetail, refuses pending/stale/unsupported writes, and retires pending writes on bridge swap', async () => {
        const deferred = () => {
            let resolve;
            const promise = new Promise(r => { resolve = r });
            return {promise, resolve}
        };

        const
            bridge1Calls = [],
            bridge2Calls = [],
            firstGate    = deferred(),
            bridge1      = {
                setSeatSleep: params => {
                    bridge1Calls.push(params);
                    return firstGate.promise
                }
            },
            bridge2      = {
                setSeatSleep: async params => {
                    bridge2Calls.push(params);
                    return {
                        changed  : true,
                        seatSleep: {
                            identity : params.targetIdentity,
                            state    : 'asleep',
                            wakeAt   : params.wakeAt,
                            wakeEarly: params.wakeEarly !== false,
                            source   : 'seat_sleep'
                        }
                    }
                }
            };

        let activeBridge = bridge1;

        const
            record = makeRecord({agentId: 'ada', githubUsername: 'neo-opus-ada', state: 'ok', sleep: null}),
            detail = Neo.create(AgentDetail, {appName, now: NOW, record, rosterState: 'stale'}),
            panel  = detail.getReference('seat-sleep'),
            events = [];

        panel.bridgeResolver = () => activeBridge;
        panel.on('sleepChanged', data => events.push(data));

        // AgentDetail relays stale rosterState: controls disabled and dispatch refused
        expect(panel.rosterState).toBe('stale');
        expect(panel.canWriteSleep()).toBe(false);
        expect(panel.getReference('sleep-until-button').disabled).toBe(true);
        expect(await panel.onPresetClick({component: {presetId: '4h'}})).toBe(false);
        expect(bridge1Calls).toEqual([]);

        // Live roster re-enables dispatch
        detail.rosterState = 'live';
        expect(panel.rosterState).toBe('live');
        expect(panel.canWriteSleep()).toBe(true);
        expect(panel.getReference('sleep-until-button').disabled).toBe(false);

        // Start a write on bridge1; while pending, a concurrent write is refused
        const inflight = panel.onPresetClick({component: {presetId: '4h'}});

        expect(panel.pending).toBe(true);
        expect(await panel.onPresetClick({component: {presetId: '8h'}})).toBe(false);
        expect(bridge1Calls).toHaveLength(1);

        // Swap bridges while bridge1's promise is still outstanding, then resolve the stale promise
        activeBridge = bridge2;
        firstGate.resolve({
            changed  : true,
            seatSleep: {identity: '@neo-opus-ada', state: 'asleep', wakeAt: '2026-12-14T06:00:00.000Z', wakeEarly: true, source: 'seat_sleep'}
        });

        expect(await inflight).toBe(false);
        expect(record.sleep).toBeNull();
        expect(events).toEqual([]);
        expect(panel.pending).toBe(false);
        expect(panel.getReference('sleep-until-button').disabled).toBe(false);

        // New live panel on bridge2 remains immediately operable
        expect(await panel.onPresetClick({component: {presetId: '8h'}})).toBe(true);
        expect(bridge2Calls).toEqual([{
            action        : 'sleep',
            targetIdentity: '@neo-opus-ada',
            wakeAt        : '2026-12-14T10:00:00.000Z',
            wakeEarly     : true
        }]);
        expect(record.sleep).toMatchObject({wakeAt: '2026-12-14T10:00:00.000Z'});
        expect(events).toHaveLength(1);

        // Swapping bridgeResolver while a write is still unsettled retires pending immediately without letting the old promise clobber the new write
        const
            gateA   = deferred(),
            gateB   = deferred(),
            bridgeA = {setSeatSleep: () => gateA.promise},
            bridgeB = {setSeatSleep: () => gateB.promise};

        record.set({sleep: null});
        panel.bridgeResolver = () => bridgeA;

        const writeA = panel.onPresetClick({component: {presetId: '4h'}});

        expect(panel.pending).toBe(true);
        panel.bridgeResolver = () => bridgeB;
        expect(panel.pending).toBe(false);

        const writeB = panel.onPresetClick({component: {presetId: '8h'}});

        expect(panel.pending).toBe(true);
        gateA.resolve({changed: true, seatSleep: {identity: '@neo-opus-ada', state: 'asleep', wakeAt: '2026-12-14T06:00:00.000Z', wakeEarly: true}});
        expect(await writeA).toBe(false);
        expect(panel.pending).toBe(true);
        expect(record.sleep).toBeNull();

        gateB.resolve({changed: true, seatSleep: {identity: '@neo-opus-ada', state: 'asleep', wakeAt: '2026-12-14T10:00:00.000Z', wakeEarly: true}});
        expect(await writeB).toBe(true);
        expect(panel.pending).toBe(false);
        expect(record.sleep).toMatchObject({wakeAt: '2026-12-14T10:00:00.000Z'});

        // Unsupported bridge and unwired roster refuse dispatch without calling setSeatSleep
        const unsupportedCalls = [];
        const unsupportedBridge = {
            setSeatSleep: async () => {
                unsupportedCalls.push(1);
                throw Object.assign(new Error('unsupported'), {fleetWireState: 'unsupported-method'})
            }
        };

        panel.bridgeResolver = () => unsupportedBridge;
        expect(await panel.onWakeNowClick()).toBe(false);
        expect(unsupportedCalls).toHaveLength(1);
        expect(await panel.onWakeNowClick()).toBe(false);
        expect(unsupportedCalls).toHaveLength(1);

        const unwiredRecord = makeRecord({
            agentId: 'clio',
            state  : 'ok',
            sleep  : {wakeAt: 'operator', wakeEarly: false},
            sources: {roster: {source: 'snapshot', state: 'unwired', confidence: 'unobserved'}}
        });

        detail.record        = unwiredRecord;
        panel.bridgeResolver = () => bridge2;
        expect(await panel.onWakeNowClick()).toBe(false);
        expect(bridge2Calls).toHaveLength(1);

        detail.destroy()
    })
});
