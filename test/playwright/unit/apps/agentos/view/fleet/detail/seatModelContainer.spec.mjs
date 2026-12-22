import {setup} from '../../../../../../setup.mjs';

const appName = 'FleetSeatModelGroupTest';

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
import Instance       from '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';

/**
 * @summary Configuration's Seat group: each row says what is declared beside what the harness's config is set to,
 * and offers only what the harness names. The group changes nothing itself; it fires a catalog read or a declaration
 * and shows what its owner sets back.
 */
test.describe('AgentOS.view.fleet.detail.SeatModelContainer (#559)', () => {
    let SeatModelContainer;

    const
        codex   = {id: 'euclid', harnessType: 'codex-desktop', model: null, reasoningEffort: null},
        catalog = {state: 'complete', reason: null, models: [
            {id: 'gpt-6-luna', efforts: ['low', 'high']},
            {id: 'gpt-6-astra', hidden: true, efforts: ['low']},
            {id: 'gpt-6-sol', isDefault: true, efforts: ['low', 'max']}
        ]},
        line    = (group, field) => group.getReference(`${field}-line`).text,
        shown   = (group, field) => ['change', 'adopt'].filter(action => !group.getReference(`${field}-${action}`).hidden),
        offered = group => group.getReference('offer').items.map(chip => [chip.text, chip.cls.includes('is-selected'), chip.vdom['aria-pressed']]),
        status  = group => {
            const component = group.getReference('status-line');

            return [component.text, component.cls.find(cls => cls.startsWith('is-'))]
        },
        fired   = group => {
            const events = [];

            group.on({
                declareSeatModel: data => events.push(['declare', data.field, data.value]),
                readSeatCatalog : ()   => events.push(['read'])
            });

            return events
        };

    test.beforeAll(async () => {
        SeatModelContainer = (await import('../../../../../../../../apps/agentos/view/fleet/detail/SeatModelContainer.mjs')).default
    });

    test('AC-1: nothing declared reads as derived, with what the config is set to where it was read', () => {
        const group = Neo.create(SeatModelContainer, {appName, seat: codex});

        expect(line(group, 'model')).toBe('derived from the harness default');
        expect(shown(group, 'model')).toEqual(['change']);

        group.configured = {model: 'gpt-6-luna', reasoningEffort: 'high'};
        expect(line(group, 'model')).toBe('derived · reads gpt-6-luna (configured on disk)');
        expect(line(group, 'reasoningEffort')).toBe('derived · reads high (configured on disk)');
        // nothing to say: the status line holds its space hidden
        expect(status(group)).toEqual(['', 'is-idle']);

        group.destroy()
    });

    test('AC-1: Change asks for the catalog once, says so while it reads, then offers only what the harness lists', () => {
        const
            group  = Neo.create(SeatModelContainer, {appName, seat: codex}),
            events = fired(group);

        group.onActionClick({component: group.getReference('model-change')});
        expect(events).toEqual([['read']]);
        expect(group.getReference('model-change').text).toBe('Close');
        expect(status(group)).toEqual(['Reading what the harness offers…', 'is-pending']);

        // a hidden model is offered only when it is the declared one; nothing declared presses the harness default
        group.catalog = catalog;
        expect(offered(group)).toEqual([['gpt-6-luna', false, 'false'], ['gpt-6-sol', false, 'false'], ['Use the harness default', true, 'true']]);
        expect(status(group)).toEqual(['', 'is-idle']);

        group.getReference('offer').items[1].handler();
        expect(events.at(-1)).toEqual(['declare', 'model', 'gpt-6-sol']);

        // the effort offer belongs to the declared model, else the configured one, else the catalog's default
        group.onActionClick({component: group.getReference('model-change')});
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        expect(events.filter(([kind]) => kind === 'read'), 'the catalog is read once').toHaveLength(1);
        expect(offered(group).map(([text]) => text)).toEqual(['low', 'max', 'Use the harness default']);

        group.seat = {...codex, model: 'gpt-6-astra', reasoningEffort: 'low'};
        group.onActionClick({component: group.getReference('model-change')});
        expect(offered(group)).toEqual([['gpt-6-luna', false, 'false'], ['gpt-6-astra', true, 'true'], ['gpt-6-sol', false, 'false'], ['Use the harness default', false, 'false']]);

        group.getReference('offer').items[3].handler();
        expect(events.at(-1), 'the default hands the field back').toEqual(['declare', 'model', null]);

        group.destroy()
    });

    test('a declaration in flight keeps the chips it was clicked on, disabled, and its answer closes them', () => {
        const group = Neo.create(SeatModelContainer, {appName, seat: codex, catalog});

        group.onActionClick({component: group.getReference('model-change')});

        const chips = [...group.getReference('offer').items];

        // the owner's pending answer arrives while the clicked chip's handler may still be running
        group.status = {state: 'pending', reason: ''};
        expect(group.getReference('offer').items.every((chip, index) => chip === chips[index]), 'not rebuilt').toBe(true);
        expect(chips.every(chip => chip.disabled)).toBe(true);

        // the accepted readback re-seats the definition
        group.seat = {...codex, model: 'gpt-6-sol'};
        expect([group.editing, group.getReference('offer').hidden]).toEqual([null, true]);

        group.destroy()
    });

    test('a model declared by its slug offers that model\'s efforts and keeps it on offer though hidden', () => {
        const
            bySlug = {state: 'complete', reason: null, models: [
                {id: 'gpt-6-luna-2026-09', slug: 'gpt-6-luna', hidden: true, efforts: ['high']},
                {id: 'gpt-6-sol', isDefault: true, efforts: ['low']}
            ]},
            group  = Neo.create(SeatModelContainer, {appName, seat: {...codex, model: 'gpt-6-luna'}, catalog: bySlug});

        group.onActionClick({component: group.getReference('model-change')});
        expect(offered(group)).toEqual([['gpt-6-luna-2026-09', true, 'true'], ['gpt-6-sol', false, 'false'], ['Use the harness default', false, 'false']]);

        group.onActionClick({component: group.getReference('model-change')});
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        expect(offered(group).map(([text]) => text), 'never the default model\'s').toEqual(['high', 'Use the harness default']);

        group.destroy()
    });

    test('another harness on the same seat drops the catalog read for the last one', () => {
        const group = Neo.create(SeatModelContainer, {appName, seat: codex, catalog});

        group.seat = {...codex, model: 'gpt-6-sol'};
        expect(group.catalog, 'the same seat and harness keep it').toEqual(catalog);

        group.seat = {...codex, harnessType: 'claude-code'};
        expect(group.catalog).toBeNull();

        group.destroy()
    });

    test('a catalog the Fleet could not read says why where the values would be, never an empty offer posing as complete', () => {
        const group = Neo.create(SeatModelContainer, {appName, seat: codex});

        group.catalog = {state: 'unavailable', models: [], reason: 'this Fleet cannot list what the harness offers yet'};
        group.onActionClick({component: group.getReference('model-change')});

        expect(status(group)).toEqual(['this Fleet cannot list what the harness offers yet', 'is-unavailable']);
        expect(offered(group).map(([text]) => text)).toEqual(['Use the harness default']);

        // a partial catalog offers the entries it did read
        group.onActionClick({component: group.getReference('model-change')});
        group.catalog = {state: 'partial', models: [{id: 'gpt-6-luna', efforts: ['high']}], reason: 'the second page failed'};
        group.onActionClick({component: group.getReference('model-change')});
        expect(offered(group).map(([text]) => text)).toEqual(['gpt-6-luna', 'Use the harness default']);

        group.destroy()
    });

    test('AC-5: a declaration that differs from the config shows both values and when it applies, running or not', () => {
        const
            group  = Neo.create(SeatModelContainer, {appName, seat: {...codex, reasoningEffort: 'max'}, configured: {model: null, reasoningEffort: 'ultra'}}),
            events = fired(group);

        expect(line(group, 'reasoningEffort')).toBe('declared max · reads ultra (configured on disk) · applies at next start');
        expect(shown(group, 'reasoningEffort')).toEqual(['change', 'adopt']);
        expect(group.getReference('reasoningEffort-adopt').text, 'named by the value it declares').toBe('Adopt ultra');

        // Adopt declares what the config is set to
        group.onActionClick({component: group.getReference('reasoningEffort-adopt')});
        expect(events).toEqual([['declare', 'reasoningEffort', 'ultra']]);

        // the same declaration read back from the config is one value
        group.configured = {model: null, reasoningEffort: 'max'};
        expect(line(group, 'reasoningEffort')).toBe('declared max');
        expect(shown(group, 'reasoningEffort')).toEqual(['change']);

        group.destroy()
    });

    test('the row the card sends the operator to says why the Fleet refused the start, once, on the declared model', () => {
        const group = Neo.create(SeatModelContainer, {appName, seat: {...codex, model: 'gpt-6-astra', reasoningEffort: 'low'}, configured: {model: 'gpt-6-luna', reasoningEffort: 'low'}});

        group.refusal = 'model gpt-6-astra is not available';
        expect([line(group, 'model'), line(group, 'reasoningEffort')]).toEqual(['declared gpt-6-astra · start refused: model gpt-6-astra is not available', 'declared low']);
        expect(shown(group, 'model')).toEqual(['change']);

        // an effort declared alone carries the refusal on its own row
        group.seat = {...codex, reasoningEffort: 'ultra'};
        group.refusal = 'reasoning effort ultra is not available';
        expect(line(group, 'reasoningEffort')).toBe('declared ultra · start refused: reasoning effort ultra is not available');

        group.destroy()
    });

    test('AC-1: a never-started Desktop seat can declare effort without a catalog, while model stays app-owned', () => {
        for (const catalog of [null, {state: 'unsupported', models: []}, {state: 'unavailable', models: [], reason: 'catalog offline'}]) {
            const
                group  = Neo.create(SeatModelContainer, {appName, seat: {id: 'ada', harnessType: 'claude-desktop', model: null, reasoningEffort: null}, catalog}),
                events = fired(group);

            expect(line(group, 'reasoningEffort')).toBe('app default');
            expect(line(group, 'model')).toBe('set per session in the app · not read back yet');
            expect(shown(group, 'model')).toEqual([]);
            expect(shown(group, 'reasoningEffort')).toEqual(['change']);

            group.onActionClick({component: group.getReference('reasoningEffort-change')});

            expect(events, 'Desktop effort choices do not depend on catalog enumeration').toEqual([]);
            expect(group.getReference('offer').hidden).toBe(false);
            expect(offered(group)).toEqual([
                ['Low', false, 'false'],
                ['Medium', false, 'false'],
                ['High', false, 'false'],
                ['Extra', false, 'false'],
                ['Max', false, 'false'],
                ['Use app default', true, 'true']
            ]);

            for (const [label, value] of [['Low', 'low'], ['Medium', 'medium'], ['High', 'high'], ['Extra', 'xhigh'], ['Max', 'max']]) {
                group.getReference('offer').items.find(chip => chip.text === label).handler();
                expect(events.at(-1), label).toEqual(['declare', 'reasoningEffort', value])
            }

            group.getReference('offer').items.find(chip => chip.text === 'Use app default').handler();
            expect(events.at(-1)).toEqual(['declare', 'reasoningEffort', null]);

            group.destroy()
        }
    });

    test('Desktop medium and xhigh select their matching choices; an unknown existing value stays exact and unselected', () => {
        const group = Neo.create(SeatModelContainer, {
            appName,
            catalog: {state: 'unsupported', models: [], reason: 'Desktop does not enumerate models'},
            seat   : {id: 'ada', harnessType: 'claude-desktop', model: null, reasoningEffort: 'medium'}
        });

        expect(line(group, 'reasoningEffort')).toBe('declared Medium');
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        expect(offered(group)).toEqual([
            ['Low', false, 'false'],
            ['Medium', true, 'true'],
            ['High', false, 'false'],
            ['Extra', false, 'false'],
            ['Max', false, 'false'],
            ['Use app default', false, 'false']
        ]);

        group.seat = {...group.seat, reasoningEffort: 'xhigh'};
        expect(line(group, 'reasoningEffort')).toBe('declared Extra');
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        expect(offered(group)).toEqual([
            ['Low', false, 'false'],
            ['Medium', false, 'false'],
            ['High', false, 'false'],
            ['Extra', true, 'true'],
            ['Max', false, 'false'],
            ['Use app default', false, 'false']
        ]);

        group.seat = {...group.seat, reasoningEffort: 'ultra'};
        expect(line(group, 'reasoningEffort')).toBe('declared ultra');
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        expect(offered(group).map(([, selected]) => selected)).toEqual([false, false, false, false, false, false]);

        group.destroy()
    });

    test('Codex preserves Ultra on open and allows the operator to choose another catalog effort', () => {
        const
            group  = Neo.create(SeatModelContainer, {
                appName,
                catalog: {state: 'complete', reason: null, models: [{id: 'gpt-6-astra', isDefault: true, efforts: ['low', 'ultra']}]},
                seat   : {...codex, model: 'gpt-6-astra', reasoningEffort: 'ultra'}
            }),
            events = fired(group);

        group.onActionClick({component: group.getReference('reasoningEffort-change')});

        expect(events).toEqual([]);
        expect(offered(group)).toEqual([
            ['low', false, 'false'],
            ['ultra', true, 'true'],
            ['Use the harness default', false, 'false']
        ]);

        expect(line(group, 'reasoningEffort')).toBe('declared ultra');
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        expect(events, 'reopening never rewrites the existing Ultra declaration').toEqual([]);
        expect(offered(group)).toEqual([
            ['low', false, 'false'],
            ['ultra', true, 'true'],
            ['Use the harness default', false, 'false']
        ]);

        group.getReference('offer').items.find(chip => chip.text === 'low').handler();
        expect(events).toEqual([['declare', 'reasoningEffort', 'low']]);

        group.seat = {...group.seat, reasoningEffort: 'low'};
        expect(line(group, 'reasoningEffort')).toBe('declared low');
        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        group.getReference('offer').items.find(chip => chip.text === 'ultra').handler();
        expect(events.at(-1)).toEqual(['declare', 'reasoningEffort', 'ultra']);

        group.destroy()
    });

    test('Desktop pending keeps chip identity and accepted readback closes the offer', () => {
        const group = Neo.create(SeatModelContainer, {
            appName,
            seat: {id: 'ada', harnessType: 'claude-desktop', model: null, reasoningEffort: null}
        });

        group.onActionClick({component: group.getReference('reasoningEffort-change')});

        const chips = [...group.getReference('offer').items];

        group.status = {state: 'pending', reason: ''};
        expect(group.getReference('offer').items.every((chip, index) => chip === chips[index])).toBe(true);
        expect(chips.every(chip => chip.disabled)).toBe(true);

        group.seat = {...group.seat, reasoningEffort: 'max'};
        expect([group.editing, group.getReference('offer').hidden, line(group, 'reasoningEffort')]).toEqual([null, true, 'declared Max']);

        group.destroy()
    });

    test('claude-code takes any model id it accepts, typed, and its efforts from its own list', () => {
        const
            group  = Neo.create(SeatModelContainer, {appName, seat: {id: 'vega', harnessType: 'claude-code', model: null, reasoningEffort: null}}),
            events = fired(group);

        group.catalog = {state: 'complete', models: [], efforts: ['low', 'medium', 'high', 'max'], reason: null};

        group.onActionClick({component: group.getReference('model-change')});
        expect([group.getReference('free').hidden, group.getReference('offer').hidden]).toEqual([false, true]);

        group.getReference('free-model').value = '  ';
        group.onFreeSave();
        expect(events, 'a blank id declares nothing').toEqual([]);

        group.getReference('free-model').value = ' claude-opus-5-5 ';
        group.onFreeSave();
        expect(events).toEqual([['declare', 'model', 'claude-opus-5-5']]);

        group.onActionClick({component: group.getReference('reasoningEffort-change')});
        expect(group.getReference('free').hidden).toBe(true);
        expect(offered(group).map(([text]) => text)).toEqual(['low', 'medium', 'high', 'max', 'Use the harness default']);

        group.destroy()
    });

    test('a Claude seat\'s context window offers its sizes and names what handing it back leaves; a Codex seat has no such row (#1279)', () => {
        const
            seat     = {id: 'ada', harnessType: 'claude-desktop', model: null, reasoningEffort: null, compactWindow: null},
            onDisk   = {model: null, reasoningEffort: null, compactWindow: 850000, compactWindowDefault: 850000},
            group    = Neo.create(SeatModelContainer, {appName, seat, configured: onDisk}),
            events   = fired(group),
            clickRow = action => group.onActionClick({component: group.getReference(`compactWindow-${action}`)});

        expect([group.getReference('compactWindow-row').hidden, line(group, 'compactWindow')]).toEqual([false, 'derived · reads 850k (configured on disk)']);

        clickRow('change');
        expect(events, 'the sizes need no catalog').toEqual([]);
        expect(offered(group)).toEqual([['850k', false, 'false'], ['1M', false, 'false'], ['Use the value on disk (850k)', true, 'true']]);

        group.getReference('offer').items[1].handler();
        expect(events).toEqual([['declare', 'compactWindow', 1000000]]);

        group.set({configured: {...onDisk, compactWindow: 1000000}, seat: {...seat, compactWindow: 1000000}});
        expect([line(group, 'compactWindow'), group.editing]).toEqual(['declared 1M', null]);

        clickRow('change');
        expect(offered(group)).toEqual([['850k', false, 'false'], ['1M', true, 'true'], ['Use the repository default (850k)', false, 'false']]);
        group.getReference('offer').items.at(-1).handler();
        expect(events.at(-1)).toEqual(['declare', 'compactWindow', null]);

        // the file was changed by hand since: both values, and the one on disk can be taken over
        group.configured = onDisk;
        expect(line(group, 'compactWindow')).toBe('declared 1M · reads 850k (configured on disk) · applies at next start');
        expect([shown(group, 'compactWindow'), group.getReference('compactWindow-adopt').text]).toEqual([['change', 'adopt'], 'Adopt 850k']);
        clickRow('adopt');
        expect(events.at(-1)).toEqual(['declare', 'compactWindow', 850000]);

        group.seat = codex;
        expect(group.getReference('compactWindow-row').hidden).toBe(true);

        group.destroy()
    });

    test('the values on offer open right beneath their own row, whichever row was open before (#1279)', () => {
        const
            group  = Neo.create(SeatModelContainer, {appName, seat: {id: 'vega', harnessType: 'claude-code', model: null, reasoningEffort: null, compactWindow: null}}),
            follow = field => group.items[group.indexOf(group.getReference(`${field}-row`)) + 1].reference;

        group.catalog = {state: 'complete', models: [], efforts: ['low', 'high'], reason: null};

        for (const [field, open] of [['compactWindow', 'offer'], ['reasoningEffort', 'offer'], ['model', 'free'], ['compactWindow', 'offer'], ['model', 'free'], ['reasoningEffort', 'offer']]) {
            group.onActionClick({component: group.getReference(`${field}-change`)});
            expect([group.editing, follow(field)], field).toEqual([field, open]);
            expect(group.vdom.cn.map(node => node.componentId ?? node.id), 'the DOM keeps the items\' order').toEqual(group.items.map(item => item.id))
        }

        group.destroy()
    });

    test('the round-trip\'s answer shows on the status line, and another seat starts clean', () => {
        const group = Neo.create(SeatModelContainer, {appName, seat: codex, catalog});

        group.status = {state: 'pending', reason: ''};
        expect(status(group)).toEqual(['Saving…', 'is-pending']);
        expect(group.getReference('model-change').disabled).toBe(true);

        group.status = {state: 'saved', reason: 'Saved. The next session uses it.'};
        expect(status(group)).toEqual(['Saved. The next session uses it.', 'is-saved']);
        expect(group.getReference('model-change').disabled).toBe(false);

        group.status = {state: 'rejected', reason: "model 'gpt-x' is not a model id"};
        expect(status(group)).toEqual(["model 'gpt-x' is not a model id", 'is-rejected']);

        group.onActionClick({component: group.getReference('model-change')});
        group.seat = {...codex, id: 'emmy'};

        expect([group.catalog, group.editing, group.status.state]).toEqual([null, null, 'idle']);
        expect(group.getReference('offer').hidden).toBe(true);

        group.destroy()
    });
});
