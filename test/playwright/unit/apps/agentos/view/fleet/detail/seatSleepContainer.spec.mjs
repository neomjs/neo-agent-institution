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
    })
});
