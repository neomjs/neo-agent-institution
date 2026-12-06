import {setup} from '../../../setup.mjs';

const appName = 'AgentOSSharedWorkerRetentionTest';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        useDomApiRenderer      : true
    },
    appConfig: {
        name: appName
    }
});

import {execFile}            from 'node:child_process';
import {readFileSync}        from 'node:fs';
import path                  from 'node:path';
import {fileURLToPath}       from 'node:url';
import {promisify}           from 'node:util';
import {test, expect}        from '@playwright/test';
import Neo                   from '../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core             from '../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import DockWorkspace         from '../../../../../node_modules/neo.mjs/src/dashboard/dock/Workspace.mjs';
import GridContainer         from '../../../../../node_modules/neo.mjs/src/grid/Container.mjs';
import InstanceManager       from '../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import VDomUpdate            from '../../../../../node_modules/neo.mjs/src/manager/VDomUpdate.mjs';
import Store                 from '../../../../../node_modules/neo.mjs/src/data/Store.mjs';
import AgentMailbox          from '../../../../../apps/agentos/store/AgentMailbox.mjs';
import FleetAwaitingMerge    from '../../../../../apps/agentos/store/FleetAwaitingMerge.mjs';
import MailboxGrid           from '../../../../../apps/agentos/view/fleet/mailbox/Grid.mjs';
import AwaitingMergeMenuList from '../../../../../apps/agentos/view/fleet/roster/AwaitingMergeMenuList.mjs';

const
    repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..'),
    execute  = promisify(execFile);

/**
 * @summary Builds a minimal dockZone.v1 document for repeated projection-cycle replacement tests.
 * @param {String} activeItemId
 * @returns {Object}
 */
function createDockDocument(activeItemId='preview') {
    return {
        schema: 'neo.dock.zone.v1',
        root  : 'main-tabs',
        items : {
            preview: {reference: 'Preview', title: 'Preview'},
            detail : {reference: 'Detail',  title: 'Detail'}
        },
        nodes : {
            'main-tabs': {
                activeItemId,
                items: ['preview', 'detail'],
                type : 'tabs'
            }
        }
    }
}

/**
 * @summary Counts live `Neo.dashboard.dock.projection.Cycle` instances registered in `InstanceManager`.
 * @returns {Number}
 */
function countLiveProjectionCycles() {
    let count = 0;

    for (const instance of InstanceManager.map.values()) {
        if (instance.className === 'Neo.dashboard.dock.projection.Cycle') {
            count++
        }
    }

    return count
}

test.describe('AgentOS SharedWorker retention regression guards (neomjs/neo-agent-institution#1108)', () => {
    const cleanups = [];

    test.afterEach(async () => {
        while (cleanups.length > 0) {
            await cleanups.pop()()
        }
    });

    test('unmounted AwaitingMergeMenuList coalesces 60 store mutations into O(1) VDomUpdate callbacks and renders cleanly on mount', async () => {
        const
            store = Neo.create(FleetAwaitingMerge, {data: []}),
            list  = Neo.create(AwaitingMergeMenuList, {appName, store});

        cleanups.push(async () => {
            list.isDestroyed || list.destroy();
            store.isDestroyed || store.destroy();
            await Promise.resolve();
            await Promise.resolve()
        });

        // Drain Store#onConstructed deferred load-check microtasks before mutating store.data
        await Promise.resolve();
        await Promise.resolve();

        let createItemsEvents = 0;

        list.on('createItems', () => {
            createItemsEvents++
        });

        list.vnodeInitialized    = false;
        list.isVnodeInitializing = false;

        let maxCallbacksSeen = 0;

        for (let i = 1; i <= 60; i++) {
            store.data = [{
                id    : `neomjs/neo#${1000 + i}`,
                repo  : 'neomjs/neo',
                number: 1000 + i,
                title : `Fix retention retainer ${i}`,
                stale : i % 2 === 0
            }];

            const count = (VDomUpdate.promiseCallbackMap.get(list.id) ?? []).length;

            if (count > maxCallbacksSeen) {
                maxCallbacksSeen = count
            }
        }

        expect(maxCallbacksSeen).toBe(1);
        expect((VDomUpdate.promiseCallbackMap.get(list.id) ?? []).length).toBe(1);
        expect(list.vdom.cn).toHaveLength(1);
        expect(list.vdom.cn[0].cn[0].text).toBe('#1060 · Fix retention retainer 60');

        await list.initVnode();
        list.mounted = true;
        await list.promiseUpdate();

        expect(createItemsEvents).toBe(1);
        expect(list.createItemsUpdateEntry).toBeNull();
        expect(VDomUpdate.promiseCallbackMap.has(list.id)).toBe(false)
    });

    test('hidden MailboxGrid & dynamic-width Grid header.Toolbar#passSizeToBody bails on 0x0 and supersedes 40 concurrent loops', async () => {
        const
            mailboxStore = Neo.create(AgentMailbox, {
                data: [{
                    messageId     : 'msg-1',
                    subject       : 'Retention probe',
                    from          : '@neo-gemini-julia',
                    recipientClass: 'agent',
                    status        : 'unread',
                    sentAt        : '2026-12-06T20:00:00Z'
                }]
            }),
            mailboxGrid    = Neo.create(MailboxGrid, {appName}),
            mailboxToolbar = mailboxGrid.headerToolbar;

        mailboxGrid.store = mailboxStore;

        cleanups.push(async () => {
            mailboxGrid.isDestroyed || mailboxGrid.destroy();
            mailboxStore.isDestroyed || mailboxStore.destroy()
        });

        let hiddenRectCalls    = 0,
            hiddenTimeoutCalls = 0;

        mailboxToolbar.getLayoutRect = async ids => {
            hiddenRectCalls++;
            return ids.map(() => ({height: 0, width: 0, x: 0, y: 0}))
        };
        mailboxToolbar.timeout = async () => {
            hiddenTimeoutCalls++
        };

        const baselineGen = mailboxToolbar.passSizeToBodyGeneration;

        for (let i = 0; i < 40; i++) {
            await mailboxToolbar.passSizeToBody()
        }

        expect(mailboxToolbar.passSizeToBodyGeneration).toBe(baselineGen + 40);
        expect(hiddenRectCalls).toBe(40);
        expect(hiddenTimeoutCalls).toBe(0);

        // Concurrent 40-cycle supersession on a 2-flex-column GridContainer whose widths/positions never settle
        const
            flexStore = Neo.create(Store, {
                keyProperty: 'id',
                model      : {fields: [{name: 'id', type: 'Integer'}, {name: 'title', type: 'String'}]},
                data       : [{id: 1, title: 'Row 1'}]
            }),
            flexGrid = Neo.create(GridContainer, {
                appName,
                store  : flexStore,
                columns: [
                    {dataField: 'id',    text: 'ID',    flex: 1},
                    {dataField: 'title', text: 'Title', flex: 2}
                ]
            }),
            flexToolbar = flexGrid.headerToolbar;

        cleanups.push(async () => {
            flexGrid.isDestroyed || flexGrid.destroy();
            flexStore.isDestroyed || flexStore.destroy()
        });

        let flexRectCalls    = 0,
            flexTimeoutCalls = 0;

        flexToolbar.getLayoutRect = async () => {
            flexRectCalls++;
            // Non-zero height with width: 0 and x: 0 keeps layoutFinished=false without hitting 0x0 early exit
            return [
                {height: 32, width: 0, x: 0, y: 0},
                {height: 32, width: 0, x: 0, y: 32}
            ]
        };
        flexToolbar.timeout = async () => {
            flexTimeoutCalls++
        };

        const
            flexBaselineGen = flexToolbar.passSizeToBodyGeneration,
            pendingPasses   = [];

        for (let i = 0; i < 40; i++) {
            pendingPasses.push(flexToolbar.passSizeToBody(true))
        }

        await Promise.all(pendingPasses);

        expect(flexToolbar.passSizeToBodyGeneration).toBe(flexBaselineGen + 40);
        // 39 superseded calls exit after their first getLayoutRect; the winning 40th call caps strictly at 20 attempts (19 waits)
        expect(flexRectCalls).toBe(39 + 20);
        expect(flexTimeoutCalls).toBe(19)
    });

    test('DockWorkspace 40 consecutive projection replacements destroy superseded ProjectionCycles and plateau InstanceManager.map.size', async () => {
        const
            baselineCycles = countLiveProjectionCycles(),
            workspace      = Neo.create(DockWorkspace, {appName, dockModel: createDockDocument('preview')});

        cleanups.push(async () => {
            workspace.isDestroyed || workspace.destroy();
            await Promise.resolve();
            await Promise.resolve()
        });

        let sizeAtCycle10 = 0,
            sizeAtCycle40 = 0;

        for (let i = 1; i <= 30; i++) {
            const doc = createDockDocument(i % 2 === 0 ? 'preview' : 'detail');

            workspace.setSilent({dockModel: doc});
            await workspace.projectDockZoneDocument(doc);
            // Flush retirement microtasks attached to settled predecessor promises
            await Promise.resolve();
            await Promise.resolve();

            expect(countLiveProjectionCycles() - baselineCycles).toBeLessThanOrEqual(1);

            if (i === 10) {
                sizeAtCycle10 = InstanceManager.map.size
            }
        }

        // Cycles 31..40: fire overlapping concurrent replacements so superseded in-flight Cycles retire cleanly
        const burst = [];

        for (let i = 31; i <= 40; i++) {
            const doc = createDockDocument(i % 2 === 0 ? 'preview' : 'detail');

            workspace.setSilent({dockModel: doc});
            burst.push(workspace.projectDockZoneDocument(doc))
        }

        await Promise.all(burst);
        await Promise.resolve();
        await Promise.resolve();

        sizeAtCycle40 = InstanceManager.map.size;

        expect(sizeAtCycle40 - sizeAtCycle10).toBe(0);
        expect(countLiveProjectionCycles() - baselineCycles).toBe(1);
        expect(workspace.projectionCycle.isDestroyed).toBeFalsy();

        const lastCycle = workspace.projectionCycle;

        workspace.destroy();
        await Promise.resolve();
        await Promise.resolve();

        expect(lastCycle.isDestroyed).toBe(true);
        expect(countLiveProjectionCycles()).toBe(baselineCycles)
    });

    test('apps/agentos/neo-config.json declares useAiClient: true and disconnected Neo.ai.Client caps buffered logs', async () => {
        const neoConfig = JSON.parse(
            readFileSync(path.join(repoRoot, 'apps/agentos/neo-config.json'), 'utf8')
        );

        expect(neoConfig.useAiClient).toBe(true);

        const script = `
            import Neo        from './node_modules/neo.mjs/src/Neo.mjs';
            import * as core  from './node_modules/neo.mjs/src/core/_export.mjs';
            import WorkerBase from './node_modules/neo.mjs/src/worker/Base.mjs';
            import {setup}    from './test/playwright/setup.mjs';

            setup({neoConfig: {unitTestMode: true}, appConfig: {name: 'AgentOSAiClientRetentionProbe'}});

            let wsInstances = 0;

            globalThis.WebSocket = class {
                static CLOSED = 3; static CLOSING = 2; static CONNECTING = 0; static OPEN = 1;
                readyState = 0;
                constructor() {wsInstances++}
                close() {this.readyState = 3}
                send() {}
            };

            Neo.worker.App = {id: 'agentos-probe-worker', isSharedWorker: true};

            const {default: client} = await import('./node_modules/neo.mjs/src/ai/Client.mjs');

            client.connect();

            const isConnected = client.isConnected;

            for (let i = 1; i <= 1600; i++) {
                client.bufferLog({type: 'log', message: 'offline-entry-' + i})
            }

            const
                afterBufferLen   = client.logs.length,
                afterBufferFirst = client.logs[0]?.message,
                afterBufferLast  = client.logs[client.logs.length - 1]?.message;

            class ProbeWorker extends WorkerBase {
                static config = {className: 'Test.Unit.AgentOS.SharedWorkerRetention.ProbeWorker'}
                forwardErrorToMainThread() {}
                onConstructed() {}
            }
            ProbeWorker = Neo.setupClass(ProbeWorker);

            const origLog = console.log;

            console.log = () => {};
            Neo.create(ProbeWorker);

            for (let i = 1; i <= 1600; i++) {
                console.log('console-entry-' + i)
            }

            const
                afterConsoleLen   = client.logs.length,
                afterConsoleFirst = client.logs[0]?.message,
                afterConsoleLast  = client.logs[client.logs.length - 1]?.message,
                maxCap            = client.maxLogBufferSize;

            client.destroy();

            const afterDestroyLen = client.logs.length;

            console.log = origLog;
            console.log(JSON.stringify({
                afterBufferFirst,
                afterBufferLast,
                afterBufferLen,
                afterConsoleFirst,
                afterConsoleLast,
                afterConsoleLen,
                afterDestroyLen,
                isConnected,
                maxCap,
                wsInstances
            }))
        `;

        const {stdout} = await execute(process.execPath, ['--input-type=module', '-e', script], {
            cwd     : repoRoot,
            encoding: 'utf8',
            timeout : 15000
        });

        const report = JSON.parse(stdout.trim().split('\n').at(-1));

        expect(report.wsInstances).toBe(1);
        expect(report.isConnected).toBe(false);
        expect(report.maxCap).toBe(500);
        expect(report.afterBufferLen).toBe(report.maxCap);
        expect(report.afterBufferLen).toBeLessThanOrEqual(1000);
        expect(report.afterBufferFirst).toBe('offline-entry-1101');
        expect(report.afterBufferLast).toBe('offline-entry-1600');
        expect(report.afterConsoleLen).toBe(report.maxCap);
        expect(report.afterConsoleFirst).toBe('console-entry-1101');
        expect(report.afterConsoleLast).toBe('console-entry-1600');
        expect(report.afterDestroyLen).toBe(0)
    })
});
