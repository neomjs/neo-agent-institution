import {test, expect, landFleetActivity, landFleetSample, serveFleetMailbox} from '../../fixtures.mjs';

const
    LIST_CLASS     = 'Neo.list.Buffered',
    ROW_CLASS      = 'AgentOS.view.fleet.activity.RowContainer',
    STORE_MODEL    = 'AgentOS.model.FleetActivityEvent',
    STREAM_CLASS   = 'AgentOS.view.fleet.activity.Container',
    VIEWPORT_CLASS = 'AgentOS.view.Viewport',
    BASE_TIME      = Date.parse('2026-08-22T20:00:00.000Z');

/**
 * @summary Creates production-shaped, source-qualified activity facts with deterministic ordering.
 * @param {Number} count
 * @param {Number} [start=0]
 * @returns {Object[]}
 */
// mixed kinds on purpose: the kind-chip geometry witness needs short and long words
// (PR · A2A · ISSUE-ACTIVITY · WORK-STALL · REVIEW) riding the SAME pooled rows through recycle
const EVENT_KINDS = ['a2a-activity', 'pr', 'issue-activity', 'work-stall', 'review'];

function createEvents(count, start=0) {
    return Array.from({length: count}, (_, offset) => {
        const
            index = start + offset,
            type  = EVENT_KINDS[index % EVENT_KINDS.length],
            isA2A = type === 'a2a-activity';

        return {
            eventId   : `e2e:${index}`,
            type,
            source    : isA2A ? 'memory-core:mailbox' : 'github:pull-requests',
            agentId   : index % 2 === 0 ? '@neo-gpt-emmy' : '@neo-fable',
            confidence: 'observed',
            occurredAt: new Date(BASE_TIME + index * 1000).toISOString(),
            payload   : {
                text          : `event ${index}`,
                to            : isA2A ? 'AGENT:*' : null,
                recipientClass: isA2A ? 'broadcast' : null
            }
        }
    })
}

/**
 * @summary One mailbox message as the stream's event: `index` 0 is the newest, a larger one older.
 * @param {Number} index
 * @returns {Object}
 */
function createMessage(index) {
    return {
        eventId   : `mbx:${index}`,
        type      : 'a2a-activity',
        source    : 'memory-core:mailbox',
        agentId   : '@neo-gpt-emmy',
        confidence: 'observed',
        occurredAt: new Date(BASE_TIME - index * 1000).toISOString(),
        payload   : {text: `message ${index}`, to: 'AGENT:*', recipientClass: 'broadcast'}
    }
}

/**
 * @summary Reads every event id the store holds, newest first, a page of the Neural Link's read at a time.
 * @param {Object} app
 * @param {String} storeId
 * @returns {Promise<String[]>}
 */
async function readHeldIds(app, storeId) {
    const ids = [];

    for (;;) {
        const {count, items} = await app.inspectStore(storeId, 50, ids.length);

        ids.push(...items.map(item => item.eventId));

        if (!items.length || ids.length >= count) {
            return ids
        }
    }
}

/**
 * @summary Reads the mounted rows' cell geometry the way a reader sees it: one grid row per
 * event, every cell at its own content size around one vertical center, and every kind chip
 * exactly as wide and as tall as its own word box. The stretch family this guards: a pooled row
 * whose flexbox layout outranks the grid paints 23px chips and rows that read top-aligned and
 * centered at once, and a row that is not a grid at paint time stretches the chip to the row width.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<Object[]>} One entry per mounted row.
 */
function readRowGeometry(page) {
    return page.locator('.fm-activity-row').evaluateAll(rows => rows.map(row => {
        const
            style  = getComputedStyle(row),
            rect   = row.getBoundingClientRect(),
            center = rect.top + rect.height / 2,
            chip   = row.querySelector('.fm-event-chip'),
            box    = chip.getBoundingClientRect(),
            word   = document.createRange();

        word.selectNodeContents(chip);

        const
            chipStyle = getComputedStyle(chip),
            chrome    = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth']
                .reduce((sum, key) => sum + parseFloat(chipStyle[key]), 0);

        return {
            alignItems : style.alignItems,
            display    : style.display,
            inlineFlex : [...row.children].filter(cell => cell.style.flex).length,
            kind       : chip.textContent,
            chipHeight : Math.round(box.height),
            chipWidth  : Math.round(box.width),
            chipSlack  : Math.round(box.width - word.getBoundingClientRect().width - chrome),
            centerDrift: Math.max(...[...row.children].map(cell => {
                const cellBox = cell.getBoundingClientRect();

                return Math.abs(cellBox.top + cellBox.height / 2 - center)
            }))
        }
    }))
}

/**
 * @summary The row contract at one paint: grid rows, centered cells, no layout-written inline flex,
 * chips at their own word box (19px tall: 13px line + 2×2px padding + 2×1px border).
 * @param {Object[]} geometry `readRowGeometry` output.
 * @param {String} label The paint under test, for the failure message.
 */
function expectIntrinsicRows(geometry, label) {
    expect(geometry.length, `${label}: rows are mounted`).toBeGreaterThan(0);

    for (const row of geometry) {
        expect(row.display,     `${label}: a pooled row is the grid its CSS declares`).toBe('grid');
        expect(row.alignItems,  `${label}: the row centers its cells — no layout class outranks the grid`).toBe('center');
        expect(row.inlineFlex,  `${label}: no cell carries a layout-written inline flex`).toBe(0);
        expect(row.chipHeight,  `${label}: the ${row.kind} chip is as tall as its own word box`).toBeLessThanOrEqual(20);
        expect(Math.abs(row.chipSlack), `${label}: the ${row.kind} chip is exactly as wide as its word`).toBeLessThanOrEqual(1);
        expect(row.centerDrift, `${label}: every cell shares the row's vertical center`).toBeLessThanOrEqual(1)
    }
}

/**
 * @param {Object[]} geometry `readRowGeometry` output.
 * @returns {Object} kind word → chip width, one entry per kind present.
 */
function chipWidthsByKind(geometry) {
    return Object.fromEntries(geometry.map(row => [row.kind, row.chipWidth]))
}

/** @param {Object} result @returns {String|null} */
function componentId(result) {
    return result?.id ?? result?.properties?.id ?? null
}

/**
 * @summary Finds one exact mounted component and returns its runtime id.
 * @param {Object} app
 * @param {String} className
 * @returns {Promise<String>}
 */
async function getOnlyComponentId(app, className) {
    const matches = await app.queryComponent({className}, ['id']);

    expect(matches, `one mounted ${className} should exist`).toHaveLength(1);

    return componentId(matches[0])
}

/**
 * @summary Reads the finite mounted-row envelope from App-Worker truth.
 * @param {Object} app
 * @param {String} listId
 * @returns {Promise<Object>}
 */
async function getListState(app, listId) {
    return app.getComponent(listId, [
        'anchorOffset',
        'anchorRecordId',
        'availableRows',
        'bufferRowRange',
        'itemHeight',
        'mountedRange',
        'scrollTop',
        'viewportHeight'
    ])
}

/**
 * @summary Possesses the mounted activity surface, its exact bound Store, list and viewport.
 * @param {Object} page
 * @param {Object} neuralLink
 * @returns {Promise<Object>}
 */
async function boot(page, neuralLink) {
    await page.goto('/apps/agentos/index.html');
    await expect(page.locator('.agent-shell')).toBeVisible({timeout: 60000});
    await expect(page.locator('.fm-activity-stream')).toBeVisible({timeout: 30000});
    // the tests' sample events land as the feed's first answer — nothing is seeded any more
    await landFleetSample(page, {roster: false});

    const
        app        = await neuralLink.connectToApp('AgentOS'),
        streamId   = await getOnlyComponentId(app, STREAM_CLASS),
        listId     = await getOnlyComponentId(app, LIST_CLASS),
        viewportId = await getOnlyComponentId(app, VIEWPORT_CLASS),
        provider   = await app.callMethod(streamId, 'getStateProvider'),
        stores     = await app.listStores(),
        store      = stores.stores.find(candidate => candidate.model === STORE_MODEL);

    expect(store, 'the provider-owned FleetActivityEvents Store should be registered').toBeTruthy();
    expect(provider?.id, 'the bound activity count authority should be addressable').toBeTruthy();

    await expect.poll(async () => (await app.inspectStore(store.id, 1)).count, {
        message: 'the initial activity admission should settle before the 500-event replacement'
    }).toBeGreaterThan(0);

    return {app, listId, providerId: provider.id, storeId: store.id, streamId, viewportId}
}

/**
 * @summary The Fleet activity history's real product contract at 500-record pressure.
 *
 * The Store remains complete while the DOM is finite; the first nested pooled row joins record,
 * VDOM, VNode and painted text; history reading survives a prepend without a jump; source counts
 * never borrow local retention; stale transport never blanks the retained feed; both skins
 * render the same fixed-height row anatomy; and the row geometry — grid rows, centered
 * cells, kind chips at their own word box — is the same at first paint, deep in recycled history
 * and back at the top.
 *
 * @see apps/agentos/store/FleetActivityEvents.mjs
 * @see apps/agentos/view/fleet/activity/Container.mjs
 * @see src/list/Buffered.mjs
 */
test.describe('AgentOS Fleet activity — buffered history possession (Neural Link)', () => {
    test.setTimeout(90000);
    test.use({locale: 'en-US', timezoneId: 'America/New_York'});

    test('500 records stay scrollable and bounded; prepend preserves the reader on both themes', async ({page, neuralLink}, testInfo) => {
        const pageErrors = [];

        page.on('pageerror', error => pageErrors.push(error.message));

        const
            {app, listId, providerId, storeId, streamId, viewportId} = await boot(page, neuralLink),
            events                                                   = createEvents(500),
            admission                                                = await app.callMethod(storeId, 'ingestSnapshot', [events, {replace: true}]);

        expect(admission).toMatchObject({added: 500, dropped: 0, retained: 500});

        // the stream's `adapterState` binds from the cockpit provider's `streamAdapterState` (the
        // liveness owner's leaf) — write the leaf, never the bound config
        await app.modifyStateProvider(providerId, {streamAdapterState: 'live'});
        await app.modifyStateProvider(providerId, {
            activityCounts: [{
                source    : 'memory-core:mailbox',
                scope     : 'last24h',
                value     : 36,
                complete  : true,
                capturedAt: '2026-08-22T20:10:00.000Z'
            }, {
                source    : 'memory-core:mailbox',
                scope     : 'total',
                value     : 412,
                complete  : true,
                capturedAt: '2026-08-22T20:10:00.000Z'
            }, {
                source    : 'memory-core:mailbox',
                scope     : 'total',
                value     : 999,
                complete  : false,
                capturedAt: '2026-08-22T20:11:00.000Z'
            }]
        });

        const
            list        = page.locator('.fm-activity-list'),
            rows        = page.locator('.fm-activity-row'),
            firstObject = rows.first().locator('.fm-ev-object'),
            firstTime   = rows.first().locator('.fm-ev-time');

        await expect.poll(() => getListState(app, listId), {
            message: 'the real ResizeObserver delivery should size the bounded pool'
        }).toMatchObject({
            anchorRecordId: 'e2e:499',
            availableRows : expect.any(Number),
            scrollTop     : 0
        });

        const
            stateAtTop   = await getListState(app, listId),
            expectedPool = Math.min(500, stateAtTop.availableRows + 2 * stateAtTop.bufferRowRange);

        expect(stateAtTop.viewportHeight).toBeGreaterThan(0);
        expect(stateAtTop.availableRows).toBeGreaterThan(0);
        expect(stateAtTop.mountedRange).toEqual([0, expectedPool]);
        expect(expectedPool).toBeLessThan(500);

        const storeAtTop = await app.inspectStore(storeId, 3);

        expect(storeAtTop.count).toBe(500);
        expect(storeAtTop.items[0].eventId).toBe('e2e:499');
        await expect(rows).toHaveCount(expectedPool);
        await expect(page.locator('.fm-stream-fold')).toHaveCount(0);

        // the row-geometry witness at first paint, before any scroll: the geometry a reader sees without
        // touching the surface. Scrolling must never be a repair step.
        const geometryAtFirstPaint = await readRowGeometry(page);

        expectIntrinsicRows(geometryAtFirstPaint, 'first paint');
        expect(Object.keys(chipWidthsByKind(geometryAtFirstPaint)).length, 'the pool shows mixed kinds').toBeGreaterThan(2);

        const scrollMetrics = await list.evaluate(element => ({
            clientHeight: element.clientHeight,
            overflowY   : getComputedStyle(element).overflowY,
            scrollHeight: element.scrollHeight
        }));

        expect(scrollMetrics.overflowY).toBe('auto');
        expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);

        await expect(firstObject).toHaveText('event 499');
        // Binding-level assertion by design: the row must render THIS record's instant, but the
        // human-facing format is ViewerTime's locale/zone ladder — its exact strings are pinned in
        // ViewerTime's own unit coverage via injected options, while the Neural Link fixture owns a
        // browser context the config's locale/timezone emulation does not reach (the retired exact
        // expectation '04:08 PM' silently encoded its author's machine clock). The wire instant
        // stays exact via the title receipt.
        await expect(firstTime).toHaveText(/\d{2}:\d{2}/);
        await expect(firstTime).toHaveAttribute('title', '2026-08-22T20:08:19.000Z');

        const
            rowComponents = await app.queryComponent({className: ROW_CLASS}, ['id', 'record']),
            firstRow      = rowComponents.find(row => row.properties.record.eventId === 'e2e:499'),
            firstRowId    = componentId(firstRow),
            [objectCell]  = await app.queryComponent({parentId: firstRowId, reference: 'object'}, ['id', 'text', 'vdom', 'vnode']);

        expect(objectCell.properties.text).toBe('event 499');
        expect(objectCell.properties.vdom.text).toBe('event 499');
        expect(objectCell.properties.vnode.textContent).toBe('event 499');
        await expect(rows.first().locator(':scope > *')).toHaveCount(5);

        // the sources' populations sit under the head; the head states what the feed holds
        await expect(page.locator('.fm-stream-sources')).toHaveText('sources · mailbox · 36 / 24h · 412 total');
        await expect(page.locator('.fm-stream-head .fm-stream-sources')).toHaveCount(0);
        await expect(page.locator('.fm-stream-retention')).toHaveText('newest 500 · older on scroll');
        await expect(page.locator('.fm-stream-head.is-live')).toBeVisible();
        // the fixture's newest event is from 2026-08-22, so a live feed over it says it has been quiet since
        await expect(page.locator('.fm-stream-state')).toHaveText(/^● streaming · quiet since .+$/);
        await expect(page.locator('.fm-activity-stream')).toHaveAttribute('role', 'log');
        await expect(list).toHaveAttribute('aria-live', 'off');
        await expect(page.locator('.fm-stream-announcer')).toHaveAttribute('role', 'status');

        const listBox = await list.boundingBox();

        expect(listBox, 'the activity scroll seat should have physical geometry').toBeTruthy();
        await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
        await page.mouse.wheel(0, 620);

        await expect.poll(async () => (await getListState(app, listId)).scrollTop, {
            message: 'a user wheel should move the App-Worker list into retained history'
        }).toBeGreaterThan(0);

        const beforePrepend = await getListState(app, listId);

        expect(beforePrepend.anchorRecordId).toEqual(expect.any(String));
        expect(beforePrepend.mountedRange[0]).toBeGreaterThan(0);

        const
            poolIdsBefore = (await app.queryComponent({className: ROW_CLASS}, ['id'])).map(componentId).sort(),
            joiners       = createEvents(2, 500),
            prependResult = await app.callMethod(storeId, 'ingestSnapshot', [joiners]);

        expect(prependResult).toMatchObject({added: 2, dropped: 0, retained: 502});

        await expect(page.locator('.fm-stream-new-events')).toHaveText('2 new events ↑');
        await expect(page.locator('.fm-stream-new-events')).toBeVisible();
        await expect(page.locator('.fm-stream-announcer')).toContainText('2 new fleet activity events');

        await expect.poll(() => getListState(app, listId), {
            message: 'prepend should restore the same logical record and within-row pixel offset'
        }).toMatchObject({
            anchorOffset  : beforePrepend.anchorOffset,
            anchorRecordId: beforePrepend.anchorRecordId
        });

        const afterPrepend = await getListState(app, listId);

        expect(afterPrepend.scrollTop).toBe(beforePrepend.scrollTop + 2 * beforePrepend.itemHeight);
        expect(await list.evaluate(element => element.scrollTop)).toBe(afterPrepend.scrollTop);
        expect((await app.queryComponent({className: ROW_CLASS}, ['id'])).map(componentId).sort()).toEqual(poolIdsBefore);
        await expect(rows).toHaveCount(expectedPool);

        // the row-geometry witness deep in history after the prepend: the same physical rows carry other
        // records now; recycling changes record truth, never chip geometry
        const geometryAfterRecycle = await readRowGeometry(page);

        expectIntrinsicRows(geometryAfterRecycle, 'after recycle');

        await app.modifyStateProvider(providerId, {streamAdapterState: 'stale'});
        await expect(page.locator('.fm-stream-head.is-stale')).toBeVisible();
        await expect(page.locator('.fm-stream-state')).toHaveText('stale — reconnecting');
        await expect(rows).toHaveCount(expectedPool);

        await page.locator('.fm-stream-new-events').click();
        await expect.poll(async () => (await getListState(app, listId)).scrollTop).toBe(0);
        await expect(page.locator('.fm-stream-new-events')).toBeHidden();
        await expect(firstObject).toHaveText('event 501');

        // the row-geometry witness, back at the top after the round trip (the operator's path: scroll
        // down, then up): the geometry is the first-paint geometry, and a kind's chip is the width it was
        const geometryBackAtTop = await readRowGeometry(page),
              widthsAtFirstPaint = chipWidthsByKind(geometryAtFirstPaint),
              widthsBackAtTop    = chipWidthsByKind(geometryBackAtTop);

        expectIntrinsicRows(geometryBackAtTop, 'back at the top');

        for (const [kind, width] of Object.entries(widthsBackAtTop)) {
            if (kind in widthsAtFirstPaint) {
                expect(width, `the ${kind} chip keeps its first-paint width through the round trip`).toBe(widthsAtFirstPaint[kind])
            }
        }

        const
            viewportState = await app.getComponent(viewportId, ['controller']),
            controllerId  = viewportState.controller.id,
            viewport      = page.locator('.agent-os-viewport').first();

        for (const theme of ['neo-theme-fleet-light', 'neo-theme-fleet-dark']) {
            await app.callMethod(controllerId, 'setTheme', [theme, false]);
            await expect(viewport).toHaveClass(new RegExp(`(?:^|\\s)${theme}(?:\\s|$)`));
            await page.evaluate(() => document.fonts.ready);

            const paint = await rows.first().evaluate(element => {
                const
                    streamStyle = getComputedStyle(element.closest('.fm-activity-stream')),
                    rowStyle    = getComputedStyle(element);

                return {
                    borderColor     : rowStyle.borderBottomColor,
                    height          : element.getBoundingClientRect().height,
                    streamBackground: streamStyle.backgroundColor
                }
            });

            // 32 is the stream's density contract: ActivityStream#itemHeight — the wide one-line
            // grammar and the narrow two-line grammar both fit inside this fixed pool height.
            expect(paint.height).toBeCloseTo(32, 0);
            expect(paint.borderColor).not.toBe('rgba(0, 0, 0, 0)');
            expect(paint.streamBackground).not.toBe('rgba(0, 0, 0, 0)');
            await expect(firstObject).toHaveText('event 501');
            await page.screenshot({path: testInfo.outputPath(`activity-${theme}.png`)})
        }

        expect(pageErrors, 'no uncaught page errors during the activity-history journey').toEqual([])
    });

    test('the end of the feed reads the mailbox\'s older pages below the live window until it answers none, and the live read still reconciles (#349)', async ({page, neuralLink}) => {
        const
            pageErrors = [],
            mailbox    = Array.from({length: 120}, (_, index) => createMessage(index));

        page.on('pageerror', error => pageErrors.push(error.message));

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-activity-stream')).toBeVisible({timeout: 60000});
        await serveFleetMailbox(page, mailbox);
        await landFleetActivity(page, mailbox.slice(0, 50));

        const
            app       = await neuralLink.connectToApp('AgentOS'),
            listId    = await getOnlyComponentId(app, LIST_CLASS),
            storeId   = (await app.listStores()).stores.find(candidate => candidate.model === STORE_MODEL).id,
            list      = page.locator('.fm-activity-list'),
            mountedTo = async () => (await getListState(app, listId)).mountedRange[1],
            retention = page.locator('.fm-stream-retention'),
            pageReads = async () => (await app.callMethod('fm-fleet-landing', 'readMailboxReads')).filter(read => read?.slots),
            toTheEnd  = async () => {
                const box = await list.boundingBox();

                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                await page.mouse.wheel(0, 100000)
            };

        await expect(retention).toHaveText('newest 50 · older on scroll');
        await expect.poll(mountedTo, {message: 'the pool mounts'}).toBeGreaterThan(0);
        expect(await mountedTo(), 'the pane mounts fewer rows than it holds').toBeLessThan(50);
        expect(await pageReads(), 'rows above the end ask for nothing').toEqual([]);

        await toTheEnd();
        await expect.poll(async () => (await readHeldIds(app, storeId)).length, {
            message: 'the next page lands once the last held row is mounted'
        }).toBe(100);

        let ids = await readHeldIds(app, storeId);

        expect(new Set(ids).size, 'no message is held twice').toBe(100);
        expect([ids[0], ids[49], ids[50], ids[99]]).toEqual(['mbx:0', 'mbx:49', 'mbx:50', 'mbx:99']);
        expect(await pageReads()).toEqual([{limit: 50, offset: 50, slots: ['a2a']}]);
        await expect(retention).toHaveText('newest 100 · older on scroll');

        await toTheEnd();
        await expect.poll(async () => (await readHeldIds(app, storeId)).length).toBe(120);
        await toTheEnd();
        await expect(retention).toHaveText('all 120 shown');
        expect((await pageReads()).map(read => read.offset), 'the empty page at 120 ends the reads').toEqual([50, 100, 120]);

        // the live read keeps its merge while history is held: a newer message joins the top, and nothing below leaves
        await landFleetActivity(page, [createMessage(-1), ...mailbox.slice(0, 49)]);
        await expect.poll(async () => (await readHeldIds(app, storeId)).length).toBe(121);

        ids = await readHeldIds(app, storeId);

        expect([ids[0], ids.at(-1)]).toEqual(['mbx:-1', 'mbx:119']);
        await expect(retention).toHaveText('all 121 shown');
        await toTheEnd();
        await expect.poll(mountedTo, {message: 'the last held row is mounted again'}).toBe(121);
        expect((await pageReads()).length, 'an exhausted mailbox is not asked again').toBe(3);
        expect(pageErrors).toEqual([])
    })
});
