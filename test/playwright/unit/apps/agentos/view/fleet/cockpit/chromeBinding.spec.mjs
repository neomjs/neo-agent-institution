import {setup} from '../../../../../../setup.mjs';

setup({
    neoConfig: {allowVdomUpdatesInTests: true, useDomApiRenderer: true, unitTestMode: true},
    appConfig: {name: 'BannerProbeTest', isMounted: () => true, vnodeInitialising: false}
});

import {test, expect}       from '@playwright/test';
import Neo                  from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core            from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import                           '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import CockpitStateProvider      from '../../../../../../../../apps/agentos/view/fleet/cockpit/StateProvider.mjs';
import DeploymentStateRead       from '../../../../../../../../apps/agentos/util/DeploymentStateRead.mjs';
import FleetActivityEvents       from '../../../../../../../../apps/agentos/store/FleetActivityEvents.mjs';
import FleetCockpit              from '../../../../../../../../apps/agentos/view/fleet/cockpit/Container.mjs';
import ViewerWakeFeed            from '../../../../../../../../apps/agentos/store/ViewerWakeFeed.mjs';
import {createShellProvider}     from './shellProvider.mjs';
import {installFleetBridge}      from '../../../../../../../../apps/agentos/fleet/installFleetBridge.mjs';
import {createFleetWireResponse} from 'neo-agent-brain/fleet-contract';

/**
 * The chrome-binding REVEAL witness over a real constructed cockpit: the declared chrome slots
 * bind the provider's formula-owned leaves. The formula model, source-exact: the provider's
 * onConstructed performs the initial run, each formula PULLS its dependencies through the
 * hierarchical data proxy while its Effect subscribes those Configs, and later dependency
 * changes schedule re-runs automatically. Object-valued setData drills into leaf paths, so the
 * derived truths are declared leaf-complete and consumers bind leaves. The banner must arrive
 * REVEALED with the cold verdict on a cold boot, and the reconnect affordance must share it.
 */
test('the declared chrome binds the derived truths — banner revealed with the cold verdict', async () => {
    const shell   = createShellProvider(),
          cockpit = Neo.create(FleetCockpit, {
              stateProvider: {
                  module: CockpitStateProvider,
                  parent: shell,
                  stores: {
                      fleetActivityEvents: {module: FleetActivityEvents},
                      viewerWakeFeed     : {module: ViewerWakeFeed}
                  }
              }
          });

    await cockpit.refreshPromise;

    const
        banner    = cockpit.getReference('fleet-spine-banner'),
        lead      = cockpit.getReference('fleet-spine-banner-lead'),
        reconnect = cockpit.getReference('fleet-reconnect-button'),
        telltale  = cockpit.getReference('viewer-wake-telltale');

    expect(banner).toBeTruthy();
    expect(banner.hidden, 'the cold verdict reveals the banner').toBe(false);
    // The pill is the status word; the lead shows the reason beside it; title + aria add the cause.
    expect(banner.text).toBe('fleet offline');
    expect(lead.hidden, 'the reason is visible, never hover-only').toBe(false);
    expect(lead.text).toBe('Fleet server offline');
    expect(banner.cls).toContain('fm-spine-banner-cold');
    // the title keeps row 2's sentence word for word (CockpitStateWalkthrough reads it)
    expect(banner.vdom.title).toBe('Fleet server offline — start it from the neo-agent-brain checkout');
    expect(banner.vdom['aria-label']).toBe(banner.vdom.title);

    // the reconnect affordance binds the SAME derived leaf — visible on any spoken verdict
    expect(reconnect.hidden).toBe(false);

    // no wake chip renders in cockpit chrome; the viewer's push state lives in Wake routes
    expect(telltale).toBeNull();

    cockpit.destroy();
    shell.destroy()
});

test('typed wire refusal and recovery drive the real read owner, reactive banner and parent dot', async () => {
    const previousFleet = globalThis.AgentOS?.fleet,
          parent = createShellProvider(),
          cockpit = Neo.create(FleetCockpit, {
              stateProvider: {
                  module: CockpitStateProvider,
                  parent,
                  stores: {
                      fleetActivityEvents: {module: FleetActivityEvents},
                      viewerWakeFeed: {module: ViewerWakeFeed}
                  }
              }
          });

    try {
        await cockpit.refreshPromise;
        const provider = cockpit.getStateProvider(),
              banner = cockpit.getReference('fleet-spine-banner');
        provider.setData({gridAdapterState: 'live', streamAdapterState: 'cold'});

        let answer;
        installFleetBridge({send: () => new Promise(resolve => { answer = resolve })});
        const pending = cockpit.getController().loadActivity();
        await expect.poll(() => banner.text).toBe('feed connecting');
        answer(createFleetWireResponse('refused', {error: 'request denied; token=private-token'}));
        await pending;

        expect(banner.text).toBe('feed refused');
        expect(banner.vdom.title).toContain('request denied');
        expect(banner.vdom.title).not.toContain('private-token');
        expect(banner.vdom['aria-label']).toBe(banner.vdom.title);
        // the visible lead names the state in product words; the retained cause stays on the title
        expect(cockpit.getReference('fleet-spine-banner-lead').text).toBe('Activity request refused — roster is live · no activity data yet');
        expect(parent.getData('instanceState')).toBe('limited');

        installFleetBridge({send: async () => createFleetWireResponse('ok', {
            result: {capability: {state: 'wired'}, events: []}
        })});
        await cockpit.getController().loadActivity();
        expect(provider.getData('streamConnection.state')).toBeNull();
        expect(banner.hidden).toBe(true);
        expect(cockpit.getReference('fleet-spine-banner-lead').hidden, 'a live spine shows no lead').toBe(true);
        expect(parent.getData('instanceState')).toBe('ok')
    } finally {
        cockpit.destroy();
        parent.destroy();
        previousFleet === undefined ? delete globalThis.AgentOS.fleet : globalThis.AgentOS.fleet = previousFleet
    }
});

test('RA-1 witness: the cockpit derivation writes the PARENT-owned instanceState — live→ok, degraded→limited, never a child shadow', async () => {
    // the review falsifier inverted: with the child shadow removed, the derived dot verdict must
    // land on the Viewport-owned key (the instance switcher binds THERE), through setData's
    // closest-owner walk
    const parentProvider = createShellProvider();

    const cockpit = Neo.create(FleetCockpit, {
        stateProvider: {
            module: CockpitStateProvider,
            parent: parentProvider,
            stores: {
                fleetActivityEvents: {module: FleetActivityEvents},
                viewerWakeFeed     : {module: ViewerWakeFeed}
            }
        }
    });

    await cockpit.refreshPromise;

    const child = cockpit.getStateProvider();

    // the child must NOT own a twin — ownership stays with the parent
    // the CLASS declares no local twin (a child redeclaration would shadow the parent owner)
    expect(Object.hasOwn(CockpitStateProvider.config.data, 'instanceState')).toBe(false);

    // cold boot derives 'off' onto the PARENT
    expect(parentProvider.getData('instanceState')).toBe('off');

    // a live spine flips the PARENT to ok
    child.setData({gridAdapterState: 'live', streamAdapterState: 'live'});
    expect(parentProvider.getData('instanceState')).toBe('ok');

    // a degrade flips the PARENT to limited — the switcher one level up sees every transition
    child.setData({streamAdapterState: 'stale', streamDegradedReason: 'transport lost'});
    expect(parentProvider.getData('instanceState')).toBe('limited');

    cockpit.destroy();
    parentProvider.destroy()
});

// The leaf-complete witness the fakes cannot give: `setData` drills object values into leaf paths
// and bubbles a new leaf up ONLY through object-valued parents — a parent declared `null` stops the
// bubble, so a block that arrives as an object where the default was `null` would read `null`
// forever. The picture is declared on the VIEWPORT provider (the System keeper-view is the cockpit's
// sibling) and written by the cockpit's read owner through setData's closest-owner walk, so the
// witness composes the real parent/child pair: the landing must read back on the PARENT, nested
// blocks included, and a later absent block clears back to the declared blank instead of vanishing.
test('the deployment-state picture lands leaf-complete on the REAL parent provider — nested maintenance blocks read back, and an absent block clears', async () => {
    const
        parent  = createShellProvider(),
        cockpit = Neo.create(FleetCockpit, {
            stateProvider: {
                module: CockpitStateProvider,
                parent,
                stores: {
                    fleetActivityEvents: {module: FleetActivityEvents},
                    viewerWakeFeed     : {module: ViewerWakeFeed}
                }
            }
        });

    try {
        await cockpit.refreshPromise;

        const
            controller = cockpit.getController(),
            projection = {
                state      : 'ok',
                reason     : null,
                generatedAt: 1_700_000_000_000,
                ageMs      : 12_000,
                services   : [{serviceKey: 'mc-server', status: 'available'}],
                maintenance: {
                    backup    : {phase: 'exhausted', lastSuccessAt: null, lastSuccessAgeMs: null, health: {status: 'degraded', reasonCodes: ['backup-never-succeeded']}, lastBackup: {finishedAt: '2026-09-04T16:41:27.657Z', status: 'success', offHostSync: 'disabled'}},
                    starvation: {posture: 'degraded', breachCount: 5}
                }
            };

        DeploymentStateRead.apply(controller, projection);

        const landed = parent.data.deploymentState;

        expect(landed.state).toBe('ok');
        expect(landed.services, 'rows stay one atomic array').toEqual(projection.services);
        expect(landed.maintenance.backup.phase, 'the nested block reads back through the proxy').toBe('exhausted');
        expect(landed.maintenance.backup.lastBackup.status, 'two levels down as well').toBe('success');
        expect(landed.maintenance.backup.health.reasonCodes, 'the codes stay one atomic array').toEqual(['backup-never-succeeded']);
        expect(landed.maintenance.starvation.breachCount).toBe(5);
        expect(parent.getData('deploymentState.maintenance.starvation.posture'), 'and by leaf path').toBe('degraded');
        expect(parent.data.systemConnection, 'the answered surface carries no observation').toEqual({state: null, reason: null});
        expect(cockpit.getStateProvider().getDataConfig?.('deploymentState.state') ?? null, 'the child declares no shadow of the parent truth').toBeNull();

        // the plane stops reporting its lanes: the blocks clear to the declared blank, never to `null`
        DeploymentStateRead.apply(controller, {...projection, maintenance: {backup: null, starvation: null}});

        expect(parent.data.deploymentState.maintenance.backup.phase).toBeNull();
        expect(parent.data.deploymentState.maintenance.backup.health.reasonCodes).toEqual([]);
        expect(parent.data.deploymentState.maintenance.backup.lastBackup.status).toBeNull();
        expect(parent.data.deploymentState.maintenance.starvation.breachCount).toBeNull()
    } finally {
        cockpit.destroy();
        parent.destroy()
    }
});

test('a switch retires recovery even when the previous roster never answered', async () => {
    const
        previousFleet = globalThis.AgentOS?.fleet,
        parent        = createShellProvider(),
        cockpit       = Neo.create(FleetCockpit, {stateProvider: {module: CockpitStateProvider, parent}});

    try {
        await cockpit.refreshPromise;

        const
            a          = 'fleet-profile:v1:a',
            b          = 'fleet-profile:v1:b',
            controller = cockpit.getController(),
            provider   = cockpit.getStateProvider(),
            banner     = cockpit.getReference('fleet-spine-banner'),
            button     = cockpit.getReference('fleet-reconnect-button'),
            serve      = (profileId, send) => installFleetBridge({profileId, send}),
            ok         = result => createFleetWireResponse('ok', {result}),
            failure    = createFleetWireResponse('operation-failed', {error: 'read failed'}),
            fail       = () => failure,
            at         = Date.now(),
            picture    = (serviceKey, offset) => ok({
                state   : 'ok',
                services: [{serviceKey, startedAt: new Date(at + offset).toISOString()}]
            }),
            read       = async (profileId, send) => {
                serve(profileId, send);
                await controller.loadDeploymentState()
            };

        serve(a, fail);
        await controller.loadRoster();
        expect(controller.rosterWired).toBe(false);
        expect(banner.vdom.title).toContain('read failed');
        await read(a, () => picture('mc-server', -120000));
        await read(a, () => picture('mc-server', -30000));
        serve(a, fail);
        await controller.loadRoster();
        expect(provider.getData('planeOutageNote.reason')).toBe('mc-server restarted');

        delete globalThis.AgentOS.fleet;
        await controller.loadRoster();
        await read(a, fail);
        expect(provider.getData('planeOutageNote.reason'), 'a missing bridge is not a switch').toBe('mc-server restarted');
        expect(controller.planeOutageEpisodes.system.profileId).toBe(a);

        const late = Promise.withResolvers();
        serve(a, () => late.promise);
        const pending = controller.loadDeploymentState();

        serve(b, () => ok({capability: {state: 'wired'}, events: []}));
        const first = controller.loadActivity();
        expect(provider.getData('planeOutageNote.reason'), 'the first new read retires A').toBeNull();
        expect(controller.planeOutageEpisodes?.system).toBeUndefined();
        await first;

        serve(b, () => ok({rows: []}));
        await controller.loadRoster();
        late.resolve(picture('mc-server', -10000));
        await pending;

        expect(controller.rosterProfileId).toBe(b);
        expect(parent.getData('instanceState')).toBe('ok');
        expect(banner.hidden).toBe(true);
        expect(button.hidden).toBe(true);
        expect(banner.vdom.title).toBeNull();
        expect(banner.vdom['aria-label']).toBeNull();
        expect(provider.getData('planeOutageNote')).toEqual({reason: null, recoveredAt: null, startedAt: null});
        expect(controller.deploymentStateReadInFlight).toBe(0);

        await read(b, () => picture('kb-server', -120000));
        expect(banner.hidden).toBe(true);
        await read(b, () => picture('kb-server', -5000));
        expect(banner.text).toBe('plane recovered');
        expect(banner.vdom.title).toContain('kb-server restarted');
        expect(banner.vdom['aria-label']).toBe(banner.vdom.title);
        expect(button.text).toBe('Dismiss');
        await controller.onSpineAction();
        expect(banner.hidden).toBe(true)
    } finally {
        cockpit.destroy();
        parent.destroy();
        previousFleet === undefined ? delete globalThis.AgentOS.fleet : globalThis.AgentOS.fleet = previousFleet
    }
});

test('partial Activity guidance derives once from capability.slots onto banner, Recheck button, stream head, and parent provider, and clears on recovery or instance switch (#706)', async () => {
    const
        previousFleet = globalThis.AgentOS?.fleet,
        // the wire events' instants, minutes before this run: the pane names a newest event older than a day
        // as "quiet since", so a fixed date would turn the recovery step's "● streaming" red one day later
        at            = minutes => new Date(Date.now() - (30 - minutes) * 60_000).toISOString(),
        parent        = createShellProvider(),
        cockpit       = Neo.create(FleetCockpit, {
            stateProvider: {
                module: CockpitStateProvider,
                parent,
                stores: {
                    fleetActivityEvents: {module: FleetActivityEvents},
                    viewerWakeFeed     : {module: ViewerWakeFeed}
                }
            }
        });

    try {
        await cockpit.refreshPromise;

        const
            provider  = cockpit.getStateProvider(),
            banner    = cockpit.getReference('fleet-spine-banner'),
            lead      = cockpit.getReference('fleet-spine-banner-lead'),
            button    = cockpit.getReference('fleet-reconnect-button'),
            stream    = cockpit.getReference('activity-stream'),
            stateCell = stream.getReference('state');

        provider.setData({gridAdapterState: 'live'});

        // 1. PR lanes unavailable while mailbox is wired
        installFleetBridge({
            profileId: 'fleet-profile:v1:a',
            send     : async () => createFleetWireResponse('ok', {
                result: {
                    capability: {
                        state : 'degraded',
                        reason: 'pr-lane: neo: ENOENT',
                        slots : {
                            a2a      : {source: 'memory-core:mailbox', state: 'wired', confidence: 'observed'},
                            'pr-lane': {source: 'github-workflow:pull-requests', state: 'degraded', confidence: 'unverified', reason: 'neo: ENOENT'}
                        }
                    },
                    events: [{
                        eventId   : 'a2a:MESSAGE:1',
                        type      : 'a2a-activity',
                        source    : 'memory-core:mailbox',
                        confidence: 'observed',
                        occurredAt: at(0),
                        payload   : {subject: 'live mailbox row'}
                    }]
                }
            })
        });
        await cockpit.getController().loadActivity();

        expect(parent.data.activityGuidance).toEqual({
            head     : 'partial — PR lanes unavailable',
            headTitle: 'rechecks every 60 s · Recheck now is in the banner · no direct producer repair here',
            missing  : 'PR lanes unavailable',
            reason   : 'pr-lane: neo: ENOENT',
            recheck  : 'rechecks every 60 s',
            remaining: 'mailbox available',
            repair   : 'none',
            summary  : 'PR lanes unavailable · mailbox available'
        });
        expect(parent.getData('instanceState')).toBe('limited');
        expect(banner.text).toBe('feed partial');
        expect(lead.text).toBe('PR lanes unavailable');
        expect(banner.vdom.title).toBe('PR lanes unavailable · mailbox available · pr-lane: neo: ENOENT');
        expect(button.hidden).toBe(false);
        expect(button.text).toBe('Recheck');
        expect(stateCell.text).toBe('partial — PR lanes unavailable');
        expect(stateCell.vdom.title).toBe('rechecks every 60 s · Recheck now is in the banner · no direct producer repair here');

        // 2. PR lanes partial (supplied some PR events while one repo failed)
        installFleetBridge({
            profileId: 'fleet-profile:v1:a',
            send     : async () => createFleetWireResponse('ok', {
                result: {
                    capability: {
                        state : 'degraded',
                        reason: 'pr-lane: devindex: ENOENT',
                        slots : {
                            a2a      : {source: 'memory-core:mailbox', state: 'wired', confidence: 'observed'},
                            'pr-lane': {source: 'github-workflow:pull-requests', state: 'degraded', confidence: 'unverified', reason: 'devindex: ENOENT'}
                        }
                    },
                    events: [{
                        eventId   : 'github-workflow:pull-requests:706',
                        type      : 'pr-activity',
                        source    : 'github-workflow:pull-requests',
                        confidence: 'observed',
                        occurredAt: at(5),
                        payload   : {number: 706, title: 'partial activity guidance'}
                    }]
                }
            })
        });
        await cockpit.getController().loadActivity();

        expect(parent.data.activityGuidance.summary).toBe('PR lanes partial · mailbox available');
        expect(lead.text).toBe('PR lanes partial');
        expect(stateCell.text).toBe('partial — PR lanes partial');

        // 3. Recovery to wired clears partial guidance and hides the banner/button
        installFleetBridge({
            profileId: 'fleet-profile:v1:a',
            send     : async () => createFleetWireResponse('ok', {
                result: {capability: {state: 'wired'}, events: []}
            })
        });
        await cockpit.getController().loadActivity();

        expect(parent.data.activityGuidance.summary).toBeNull();
        expect(parent.data.activityGuidance.head).toBeNull();
        expect(parent.getData('instanceState')).toBe('ok');
        expect(banner.hidden).toBe(true);
        expect(button.hidden).toBe(true);
        expect(stateCell.text).toBe('● streaming');
        expect(stateCell.vdom.title).toBeNull();

        // 4. Instance switch to an offline target clears partial guidance before the new read settles
        installFleetBridge({
            profileId: 'fleet-profile:v1:a',
            send     : async () => createFleetWireResponse('ok', {
                result: {
                    capability: {
                        state : 'degraded',
                        reason: 'a2a: unavailable',
                        slots : {
                            a2a      : {source: 'memory-core:mailbox', state: 'degraded', confidence: 'unverified', reason: 'unavailable'},
                            'pr-lane': {source: 'github-workflow:pull-requests', state: 'wired', confidence: 'observed'}
                        }
                    },
                    events: [{
                        eventId   : 'github-workflow:pull-requests:707',
                        type      : 'pr-activity',
                        source    : 'github-workflow:pull-requests',
                        confidence: 'observed',
                        occurredAt: at(10),
                        payload   : {number: 707, title: 'surviving pr row'}
                    }]
                }
            })
        });
        await cockpit.getController().loadActivity();
        expect(parent.data.activityGuidance.summary).toBe('mailbox unavailable · PR lanes available');
        expect(stateCell.text).toBe('partial — mailbox unavailable');

        const offline = createFleetWireResponse('operation-failed', {error: 'connection refused'});
        installFleetBridge({
            profileId: 'fleet-profile:v1:b',
            send     : async () => offline
        });
        await cockpit.getController().loadActivity();
        expect(parent.data.activityGuidance.summary, 'no partial guidance leaks to the switched instance').toBeNull();
        expect(stateCell.text).toBe('not answered yet')
    } finally {
        cockpit.destroy();
        parent.destroy();
        previousFleet === undefined ? delete globalThis.AgentOS.fleet : globalThis.AgentOS.fleet = previousFleet
    }
});

test('a boot refusal binds the banner button to its way back: Retry, then Connect for a credential (#849)', async () => {
    const
        parent  = createShellProvider(),
        cockpit = Neo.create(FleetCockpit, {
            stateProvider: {
                module: CockpitStateProvider,
                parent,
                stores: {
                    fleetActivityEvents: {module: FleetActivityEvents},
                    viewerWakeFeed     : {module: ViewerWakeFeed}
                }
            }
        });

    try {
        await cockpit.refreshPromise;

        const
            provider = cockpit.getStateProvider(),
            button   = cockpit.getReference('fleet-reconnect-button');

        provider.setData({daemonCause: 'plane-refused', daemonDegradedReason: '[fleet] plane mode refused', daemonState: 'degraded', gridAdapterState: 'cold'});

        expect(provider.getData('spineBanner').action).toBe('retry-plane');
        expect(button.text).toBe('Retry');
        expect(button.iconCls).toContain('fa-rotate-right');

        provider.setData({daemonCause: 'plane-credential-refused'});

        expect(button.text).toBe('Connect');
        expect(button.iconCls).toContain('fa-plug')
    } finally {
        cockpit.destroy();
        parent.destroy()
    }
});

test('runtime credential refusals render cold over stale or live last-known rosters while transport degradations stay degraded', async () => {
    const
        parent  = createShellProvider(),
        cockpit = Neo.create(FleetCockpit, {
            stateProvider: {
                module: CockpitStateProvider,
                parent,
                stores: {
                    fleetActivityEvents: {module: FleetActivityEvents},
                    viewerWakeFeed     : {module: ViewerWakeFeed}
                }
            }
        });

    try {
        await cockpit.refreshPromise;

        const
            provider = cockpit.getStateProvider(),
            banner   = cockpit.getReference('fleet-spine-banner'),
            button   = cockpit.getReference('fleet-reconnect-button');

        provider.setData({daemonState: 'running', gridAdapterState: 'stale', gridDegradedReason: 'read timed out', streamAdapterState: 'live'});
        expect(banner.cls).toContain('fm-spine-banner-degraded');
        expect(parent.getData('instanceState')).toBe('limited');

        provider.setData({planeCause: 'plane-credential-refused'});
        expect(banner.text).toBe('pat refused');
        expect(banner.cls).toContain('fm-spine-banner-cold');
        expect(banner.cls).not.toContain('fm-spine-banner-degraded');
        expect(provider.getData('spineBanner').kind).toBe('cold');
        expect(parent.getData('instanceState')).toBe('off');
        expect(button.text).toBe('Connect');

        provider.setData({gridAdapterState: 'live', gridDegradedReason: null, planeCause: 'plane-identity-changed'});
        expect(banner.text).toBe('account changed');
        expect(banner.cls).toContain('fm-spine-banner-cold');
        expect(parent.getData('instanceState')).toBe('off');

        provider.setData({gridAdapterState: 'stale', gridDegradedReason: 'read timed out', planeCause: null});
        expect(banner.cls).toContain('fm-spine-banner-degraded');
        expect(parent.getData('instanceState')).toBe('limited')
    } finally {
        cockpit.destroy();
        parent.destroy()
    }
});

