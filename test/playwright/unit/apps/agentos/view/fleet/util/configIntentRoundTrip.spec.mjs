import {setup} from '../../../../../../setup.mjs';

setup({
    appConfig: {
        name: 'ConfigIntentRoundTripTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import '../../../../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import ConfigIntentRoundTrip from '../../../../../../../../apps/agentos/util/ConfigIntentRoundTrip.mjs';

/**
 * @summary The shared configure round-trip's CROSS-OWNER contracts: both the Accounts keeper-view
 * and the AgentDetail configuration tab resolve the SAME provider-hosted store, so the runner owns
 * the shared-state authorities — per-record intent ordering, losing-surface supersede honesty, and
 * the per-store accepted-write generation. These witnesses drive two independent owners (own
 * identity tokens, own sinks) against one real store and prove: a newer intent from either surface
 * wins; an older response from the other owner can neither regress the record nor claim a terminal
 * state; the losing surface is TOLD (non-latching `superseded`) and can correct; and every
 * accepted write advances the store's write generation for boot-list recency checks.
 */
test.describe('configIntentRoundTrip — cross-owner supersession authority (#15242)', () => {
    let AgentDefinition, Store;

    test.beforeAll(async () => {
        AgentDefinition = (await import('../../../../../../../../apps/agentos/model/AgentDefinition.mjs')).default;
        Store           = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    const makeStore = data => Neo.create(Store, {keyProperty: 'id', model: AgentDefinition, data});

    test('two-owner overlap: a newer Detail intent resolved FIRST cannot be regressed by the older Accounts response — and the losing surface recovers', async () => {
        const store = makeStore([
            {id: 'ada', githubUsername: 'ada', harnessType: 'codex'}
        ]);

        const
            accountsOwner    = {},
            detailOwner      = {},
            deferred         = [],
            bridgeResolver   = () => ({configureAgent: intent => new Promise(resolve => deferred.push({intent, resolve}))}),
            accountsStatuses = [],
            detailStatuses   = [];

        // two OWNERS — separate identity tokens, separate sinks, the same shared record. Under
        // per-owner generation maps each response believed itself latest; the shared authority must not.
        const older = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'claude-code'},
            owner        : accountsOwner,
            setSaveStatus: (...args) => accountsStatuses.push(args),
            store
        });

        const newer = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'native-neo'},
            owner        : detailOwner,
            setSaveStatus: (...args) => detailStatuses.push(args),
            store
        });

        // out-of-order transport: the NEWER intent's response arrives first…
        deferred[1].resolve({status: 'accepted', agent: {id: 'ada', harnessType: 'native-neo', mcpServers: null}});
        await newer;

        expect(store.get('ada').harnessType).toBe('native-neo');

        // …then the OLDER response answers 'accepted' — and must change nothing durable
        deferred[0].resolve({status: 'accepted', agent: {id: 'ada', harnessType: 'claude-code', mcpServers: null}});
        await older;

        expect(store.get('ada').harnessType).toBe('native-neo');

        // the winner reported its truth; the superseded owner's sink got the HONEST non-terminal
        // 'superseded' — told what happened, never latched, never a fake 'saved'
        expect(detailStatuses.map(entry => entry[1])).toEqual(['pending', 'accepted']);
        expect(accountsStatuses.map(entry => entry[1])).toEqual(['pending', 'superseded']);

        // RE-ENTRY: the losing surface is not dead — its next intent runs a full round-trip
        const retry = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'antigravity'},
            owner        : accountsOwner,
            setSaveStatus: (...args) => accountsStatuses.push(args),
            store
        });

        deferred[2].resolve({status: 'accepted', agent: {id: 'ada', harnessType: 'antigravity', mcpServers: null}});
        await retry;

        expect(store.get('ada').harnessType).toBe('antigravity');
        expect(accountsStatuses.map(entry => entry[1])).toEqual(['pending', 'superseded', 'pending', 'accepted']);

        store.destroy()
    });

    test('same-owner supersession stays SILENT: the newer request owns that sink\'s next paint', async () => {
        const store = makeStore([
            {id: 'ada', githubUsername: 'ada', harnessType: 'codex'}
        ]);

        const
            owner          = {},
            deferred       = [],
            bridgeResolver = () => ({configureAgent: intent => new Promise(resolve => deferred.push({intent, resolve}))}),
            statuses       = [];

        const older = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'claude-code'},
            owner,
            setSaveStatus: (...args) => statuses.push(args),
            store
        });

        const newer = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'native-neo'},
            owner,
            setSaveStatus: (...args) => statuses.push(args),
            store
        });

        deferred[1].resolve({status: 'accepted', agent: {id: 'ada', harnessType: 'native-neo', mcpServers: null}});
        await newer;

        // the older response resolving now belongs to the SAME sink the newer request just
        // painted 'accepted' — a 'superseded' stamp here would mislabel a save that succeeded
        deferred[0].resolve({status: 'accepted', agent: {id: 'ada', harnessType: 'claude-code', mcpServers: null}});
        await older;

        expect(store.get('ada').harnessType).toBe('native-neo');
        expect(statuses.map(entry => entry[1])).toEqual(['pending', 'pending', 'accepted']);

        store.destroy()
    });

    test('identity-move: a stale REJECTION cannot claim terminal status over the newer owner (@neo-gpt\'s cycle-2 falsifier)', async () => {
        const store = makeStore([
            {id: 'ada', githubUsername: 'ada', harnessType: 'codex'}
        ]);

        const
            deferred       = [],
            bridgeResolver = () => ({configureAgent: intent => new Promise((resolve, reject) => deferred.push({intent, resolve, reject}))}),
            olderStatuses  = [],
            newerStatuses  = [];

        const older = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'claude-code'},
            owner        : {},
            setSaveStatus: (...args) => olderStatuses.push(args),
            store
        });

        // the reload replaces instance A with instance B while the older response is in flight —
        // A's generation counter cannot see anything that happens to B
        store.clear();
        store.add({id: 'ada', githubUsername: 'ada', harnessType: 'antigravity'});

        const newer = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'native-neo'},
            owner        : {},
            setSaveStatus: (...args) => newerStatuses.push(args),
            store
        });

        deferred[1].resolve({status: 'accepted', agent: {id: 'ada', harnessType: 'native-neo', mcpServers: null}});
        await newer;

        // the older response answers REJECTED — stale on every axis, it may claim NO terminal
        // state: the record stays, and its sink gets the honest non-latching 'superseded'
        deferred[0].resolve({status: 'rejected', reason: 'stale rejection must not win'});
        await older;

        expect(store.get('ada').harnessType).toBe('native-neo');
        expect(newerStatuses.map(entry => entry[1])).toEqual(['pending', 'accepted']);
        expect(olderStatuses.map(entry => entry[1])).toEqual(['pending', 'superseded']);

        store.destroy()
    });

    test('identity-move: a stale transport THROW cannot claim terminal status over the newer owner', async () => {
        const store = makeStore([
            {id: 'ada', githubUsername: 'ada', harnessType: 'codex'}
        ]);

        const
            deferred       = [],
            bridgeResolver = () => ({configureAgent: intent => new Promise((resolve, reject) => deferred.push({intent, resolve, reject}))}),
            olderStatuses  = [],
            newerStatuses  = [];

        const older = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'claude-code'},
            owner        : {},
            setSaveStatus: (...args) => olderStatuses.push(args),
            store
        });

        store.clear();
        store.add({id: 'ada', githubUsername: 'ada', harnessType: 'antigravity'});

        const newer = ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver,
            intent       : {id: 'ada', harnessType: 'native-neo'},
            owner        : {},
            setSaveStatus: (...args) => newerStatuses.push(args),
            store
        });

        deferred[1].resolve({status: 'accepted', agent: {id: 'ada', harnessType: 'native-neo', mcpServers: null}});
        await newer;

        // the older request DIES on the wire — the sanitized catch path must consult the same
        // staleness authority: no 'rejected' repaint over the newer 'accepted', an honest
        // 'superseded' on its own sink instead
        deferred[0].reject(new Error('transport died'));
        await older;

        expect(store.get('ada').harnessType).toBe('native-neo');
        expect(newerStatuses.map(entry => entry[1])).toEqual(['pending', 'accepted']);
        expect(olderStatuses.map(entry => entry[1])).toEqual(['pending', 'superseded']);

        store.destroy()
    });

    test('every accepted write advances the store\'s shared write generation; nothing else does', async () => {
        const store = makeStore([
            {id: 'ada', githubUsername: 'ada', harnessType: 'codex'}
        ]);

        const before = ConfigIntentRoundTrip.getDefinitionsWriteGeneration(store);

        // a rejected outcome writes nothing — the generation must not move
        await ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => ({configureAgent: async () => ({status: 'rejected', reason: 'no'})}),
            intent        : {id: 'ada', harnessType: 'claude-code'},
            owner         : {},
            setSaveStatus : () => {},
            store
        });

        expect(ConfigIntentRoundTrip.getDefinitionsWriteGeneration(store)).toBe(before);

        // an accepted readback is newer canonical truth — any in-flight boot list is now stale
        await ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => ({configureAgent: async () => ({status: 'accepted', agent: {id: 'ada', harnessType: 'native-neo', mcpServers: null}})}),
            intent        : {id: 'ada', harnessType: 'native-neo'},
            owner         : {},
            setSaveStatus : () => {},
            store
        });

        expect(ConfigIntentRoundTrip.getDefinitionsWriteGeneration(store)).toBe(before + 1);

        store.destroy()
    })

    test('remote target intent crosses the wire exactly while event envelopes and credential-shaped noise are stripped', async () => {
        const store = makeStore([
            {id: 'ada', githubUsername: 'ada', harnessType: 'codex', mcpTarget: null}
        ]);
        let received;

        await ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => ({configureAgent: async intent => {
                received = intent;

                return {
                    status: 'accepted',
                    agent : {
                        id         : 'ada',
                        harnessType: 'codex',
                        mcpServers : null,
                        mcpTarget  : {kind: 'tenant', tenantId: 'tenant-a'}
                    }
                }
            }}),
            intent: {
                id        : 'ada',
                mcpTarget : {kind: 'tenant', tenantId: 'tenant-a'},
                source    : 'component-event-envelope',
                credential: 'must-not-cross',
                headers   : {Authorization: 'Bearer secret'}
            },
            owner        : {},
            setSaveStatus: () => {},
            store
        });

        expect(received).toEqual({
            id       : 'ada',
            mcpTarget: {kind: 'tenant', tenantId: 'tenant-a'}
        });
        expect(JSON.stringify(received)).not.toMatch(/must-not-cross|Authorization|Bearer secret/);
        expect(store.get('ada').mcpTarget).toEqual({kind: 'tenant', tenantId: 'tenant-a'});

        store.destroy()
    })

    test('a memory consent crosses alone, lands from the readback, and a readback without one clears it (#572)', async () => {
        const
            store    = makeStore([{id: 'ada', githubUsername: 'ada', harnessType: 'claude-desktop'}]),
            received = [];

        let answer = {status: 'accepted', agent: {id: 'ada', harnessType: 'claude-desktop', memoryImport: '/Users/ada/.claude/projects/ada/memory'}};

        const run = intent => ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => ({configureAgent: async wire => {
                received.push(wire);
                return answer
            }}),
            intent,
            owner        : {},
            setSaveStatus: () => {},
            store
        });

        await run({id: 'ada', memoryImport: '/Users/ada/.claude/projects/ada/memory', source: 'event-envelope'});

        expect(received[0]).toEqual({id: 'ada', memoryImport: '/Users/ada/.claude/projects/ada/memory'});
        expect(store.get('ada').memoryImport).toBe('/Users/ada/.claude/projects/ada/memory');

        // a withdrawn consent is absent from the canonical readback, so the record drops it too
        answer = {status: 'accepted', agent: {id: 'ada', harnessType: 'claude-desktop'}};
        await run({id: 'ada', memoryImport: null});

        expect(received[1]).toEqual({id: 'ada', memoryImport: null});
        expect(store.get('ada').memoryImport).toBeNull();

        store.destroy()
    })

    test('a rejection the Fleet answered hands the sink its code, or none, apart from an unreachable or invalid answer (#572)', async () => {
        const
            store  = makeStore([{id: 'ada', githubUsername: 'ada', harnessType: 'claude-desktop'}]),
            sinks  = [],
            answer = {current: null};

        const run = () => ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => ({configureAgent: async () => {
                if (answer.current instanceof Error) throw answer.current;
                return answer.current
            }}),
            intent       : {id: 'ada', memoryImport: 'none'},
            owner        : {},
            setSaveStatus: (id, state, reason, detail) => state !== 'pending' && sinks.push([state, reason, detail ?? null]),
            store
        });

        answer.current = {status: 'rejected', code: 'FLEET_SEAT_MEMORY_IMPORT_CLOSED', reason: 'the Fleet\'s own words'};
        await run();
        answer.current = {status: 'rejected', reason: 'a correctable value'};
        await run();
        answer.current = new Error('transport closed');
        await run();
        answer.current = {status: 'mystery'};
        await run();

        expect(sinks).toEqual([
            ['rejected', 'the Fleet\'s own words',                                    {code: 'FLEET_SEAT_MEMORY_IMPORT_CLOSED'}],
            ['rejected', 'a correctable value',                                       {code: null}],
            ['rejected', 'Could not save the configuration. Nothing was changed.',    null],
            ['rejected', 'Configuration response was invalid. Nothing was changed.',  null]
        ]);

        store.destroy()
    })

    test('an adoption takes its own facet verb by id alone, never configureAgent, and its readback is the only write', async () => {
        const
            store    = makeStore([{id: 'ada', githubUsername: 'ada', harnessType: 'codex', launchOwner: 'external'}]),
            calls    = [],
            statuses = [],
            bridge   = {
                adoptAgent    : async intent => (calls.push(['adoptAgent', intent]),   {id: 'ada', githubUsername: 'ada', harnessType: 'codex', launchOwner: 'fleet'}),
                configureAgent: async intent => (calls.push(['configureAgent', intent]), {status: 'accepted', agent: {id: 'ada'}})
            };

        await ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => bridge,
            intent        : {id: 'ada', launchOwner: 'fleet', source: 'component-event-envelope'},
            owner         : {},
            setSaveStatus : (agentId, state) => statuses.push(state),
            store
        });

        expect(calls).toEqual([['adoptAgent', {id: 'ada'}]]);
        expect(store.get('ada').launchOwner).toBe('fleet');
        expect(statuses).toEqual(['pending', 'accepted']);

        store.destroy()
    })

    test('an owner the cockpit may not set sends nothing, a release included, and a facet verb that answers no definition changes nothing', async () => {
        const
            store    = makeStore([{id: 'ada', githubUsername: 'ada', harnessType: 'codex', launchOwner: 'external'}]),
            calls    = [],
            statuses = [],
            bridge   = {
                adoptAgent    : async intent => (calls.push(intent), null),
                configureAgent: async intent => (calls.push(intent), {status: 'accepted', agent: {id: 'ada'}}),
                releaseAgent  : async intent => (calls.push(intent), {id: 'ada', launchOwner: 'external'})
            },
            run      = launchOwner => ConfigIntentRoundTrip.runConfigIntentRoundTrip({
                bridgeResolver: () => bridge,
                intent        : {id: 'ada', launchOwner},
                owner         : {},
                setSaveStatus : (agentId, state) => statuses.push(state),
                store
            });

        await run('toString');
        await run('external');
        expect(calls).toEqual([]);
        expect(statuses).toEqual([]);

        await run('fleet');
        expect(calls).toEqual([{id: 'ada'}]);
        expect(statuses).toEqual(['pending', 'rejected']);
        expect(store.get('ada').launchOwner).toBe('external');

        store.destroy()
    })
});

/**
 * @summary A repository-set intent rides the same runner on its own verb: only `{id, repos}` reaches
 * `setRepos`, an accepted readback lands the declared repositories on the record through the model's
 * nested `metadata` fields, and a refusal shows the Brain's reason while the record keeps what the
 * registry holds.
 */
test.describe('configIntentRoundTrip — the repository set takes setRepos', () => {
    let AgentDefinition, Store;

    test.beforeAll(async () => {
        AgentDefinition = (await import('../../../../../../../../apps/agentos/model/AgentDefinition.mjs')).default;
        Store           = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    const
        working = {repoSlug: 'neomjs/neo', cloneUrl: 'https://github.com/neomjs/neo.git'},
        brain   = {repoSlug: 'neomjs/neo-agent-brain', cloneUrl: 'https://github.com/neomjs/neo-agent-brain.git'},
        seat    = {id: 'ada', githubUsername: 'ada', harnessType: 'codex', metadata: {repo: working, avatarUrl: 'https://cdn/a.png'}};

    test('only {id, repos} reaches setRepos, and the accepted readback refreshes the nested metadata fields', async () => {
        const
            store    = Neo.create(Store, {keyProperty: 'id', model: AgentDefinition, data: [seat]}),
            calls    = [],
            statuses = [],
            bridge   = {
                configureAgent: intent => { calls.push(['configureAgent', intent]) },
                setRepos      : intent => {
                    calls.push(['setRepos', intent]);
                    return {status: 'accepted', agent: {...seat, metadata: {...seat.metadata, repos: [brain]}}}
                }
            };

        expect(store.get('ada')['metadata.repo']).toEqual(working);
        expect(store.get('ada')['metadata.repos']).toBeNull();

        await ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => bridge,
            intent        : {id: 'ada', repos: [{repoSlug: brain.repoSlug}], harnessType: 'noise', source: 'card-1'},
            setSaveStatus : (...args) => statuses.push(args),
            store
        });

        expect(calls).toEqual([['setRepos', {id: 'ada', repos: [{repoSlug: brain.repoSlug}]}]]);
        expect(store.get('ada')['metadata.repos']).toEqual([brain]);
        expect(store.get('ada')['metadata.repo']).toEqual(working);
        expect(statuses.map(entry => entry[1])).toEqual(['pending', 'accepted']);

        store.destroy()
    });

    test('a refused list shows the Brain\'s reason and leaves the record as the registry holds it', async () => {
        const
            store    = Neo.create(Store, {keyProperty: 'id', model: AgentDefinition, data: [{...seat, metadata: {repo: working, repos: [brain]}}]}),
            statuses = [];

        await ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => ({setRepos: () => ({status: 'rejected', reason: 'a repository is listed twice.'})}),
            intent        : {id: 'ada', repos: [brain, brain]},
            setSaveStatus : (...args) => statuses.push(args),
            store
        });

        expect(statuses.at(-1)).toEqual(['ada', 'rejected', 'a repository is listed twice.', {code: null}]);
        expect(store.get('ada')['metadata.repos']).toEqual([brain]);

        store.destroy()
    })
});

/**
 * @summary The card's plane-credential intent: the shell prompts for the credential, the request names
 * only the seat, and the outcome is the Brain's own. No definition changes, so no record is written.
 */
test.describe('configIntentRoundTrip — a seat\'s plane credential', () => {
    let AgentDefinition, Store;

    test.beforeAll(async () => {
        AgentDefinition = (await import('../../../../../../../../apps/agentos/model/AgentDefinition.mjs')).default;
        Store           = (await import('../../../../../../../../node_modules/neo.mjs/src/data/Store.mjs')).default
    });

    /** Runs one plane-credential intent against a shell-ingress bridge whose verb answers `answer`. */
    async function run({answer, bridge} = {}) {
        const
            store    = Neo.create(Store, {keyProperty: 'id', model: AgentDefinition, data: [{id: 'ada', githubUsername: 'ada', harnessType: 'codex'}]}),
            before   = JSON.stringify(store.get('ada').toJSON()),
            calls    = [],
            statuses = [],
            shell    = {credentialIngress: 'shell', setPlaneCredential: async params => { calls.push(params); return answer() }};

        await ConfigIntentRoundTrip.runConfigIntentRoundTrip({
            bridgeResolver: () => bridge === undefined ? shell : bridge,
            intent        : {id: 'ada', planeCredential: true, source: 'card-envelope-noise'},
            owner         : {},
            setSaveStatus : (agentId, state, reason) => statuses.push([agentId, state, reason]),
            store
        });

        const unchanged = JSON.stringify(store.get('ada').toJSON()) === before;

        store.destroy();

        return {calls, statuses, unchanged}
    }

    test('the request names only the seat, and a stored credential says so without touching the record', async () => {
        const {calls, statuses, unchanged} = await run({answer: () => ({status: 'stored', endpoint: 'http://127.0.0.1:3102', agentId: 'ada'})});

        expect(calls).toEqual([{id: 'ada'}]);
        expect(statuses).toEqual([
            ['ada', 'pending', 'Waiting for the plane credential…'],
            ['ada', 'accepted', 'Plane credential stored.']
        ]);
        expect(unchanged).toBe(true)
    });

    test('the Brain\'s refusal is shown with its own reason, and a failed request with a generic one', async () => {
        const
            refused = await run({answer: () => ({status: 'rejected', reason: 'the credential resolves to another identity'})}),
            thrown  = await run({answer: () => { throw new Error('fleet: shell credential ingress canceled for \'setPlaneCredential\'') }});

        expect(refused.statuses.at(-1)).toEqual(['ada', 'rejected', 'the credential resolves to another identity']);
        expect(thrown.statuses.at(-1)).toEqual(['ada', 'rejected', 'The plane credential was not stored.']);
        expect(refused.unchanged && thrown.unchanged).toBe(true)
    });

    test('a bridge without the verb, and credentials that are not the shell\'s to take, send nothing and say why', async () => {
        const
            absent = await run({bridge: {credentialIngress: 'shell', configureAgent: async () => ({})}}),
            worker = await run({bridge: {credentialIngress: 'worker', setPlaneCredential: async () => { throw new Error('must stay dark') }}});

        expect(absent.statuses).toEqual([['ada', 'rejected', 'This Fleet does not take plane credentials yet. Nothing was changed.']]);
        expect(worker.statuses).toEqual([['ada', 'rejected', 'Set the plane credential from the installed Neo Agent Institution app. Nothing was changed.']])
    });
});
