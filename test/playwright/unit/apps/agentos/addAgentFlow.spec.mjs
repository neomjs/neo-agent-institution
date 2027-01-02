import {setup} from '../../../setup.mjs';

setup({
    appConfig: {
        name: 'AgentOSAddAgentFlowTest'
    }
});

import {test, expect} from '@playwright/test';
import Neo            from '../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core      from '../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import Instance       from '../../../../../node_modules/neo.mjs/src/manager/Instance.mjs';
import AddAgentForm           from '../../../../../apps/agentos/view/fleet/instances/AddAgentForm.mjs';
import AddAgentFormController from '../../../../../apps/agentos/view/fleet/instances/AddAgentFormController.mjs';
import FleetGrid      from '../../../../../apps/agentos/view/fleet/roster/Container.mjs';
import FleetInstances from '../../../../../apps/agentos/store/FleetInstances.mjs';

import AddAgentFlow         from '../../../../../apps/agentos/util/AddAgentFlow.mjs';
import PlaneAdmission       from '../../../../../apps/agentos/util/PlaneAdmission.mjs';
import {installFleetBridge} from '../../../../../apps/agentos/fleet/installFleetBridge.mjs';
import {listHarnessProducts} from '../../../../../node_modules/neo-agent-brain/src/fleet/contract/index.mjs';

const CREDENTIAL = 'github_pat_11TESTSECRET_shouldNeverEscape';

const cleanPayload = () => ({
    credential    : CREDENTIAL,
    githubUsername: 'neo-kimi-phoebe',
    harnessType   : 'opencode'
});

const cleanReadback = () => ({
    id            : 'resident-7',
    githubUsername: 'neo-kimi-phoebe',
    harnessType   : 'opencode',
    updatedAt     : '2026-07-18T00:00:00.000Z'
});

// the existing agents' memory a host could hold, in the Fleet's `fleetMemoryCandidates` shape
const CANDIDATES = [{
    family     : 'claude',
    source     : '/home/operator/.claude/projects/-work/memory',
    name       : 'Mnemosyne',
    notes      : 12,
    lastChanged: '2026-10-03T18:00:00.000Z'
}, {
    family     : 'codex',
    source     : '/home/operator/.codex/memories',
    name       : null,
    notes      : 1,
    lastChanged: '2026-10-02T09:30:00.000Z'
}];

const memoryRead = candidates => async () => ({capability: {state: 'wired'}, candidates, count: candidates.length});

// a first-time operator's host: the Fleet checked, and no existing memory is there
const NO_MEMORY = memoryRead([]);

const wireError = (fleetWireState, message) => Object.assign(new Error(message), {fleetWireState});

test.describe('AgentOS.view.fleet.addAgentFlow — the pure flow half (#15242)', () => {
    test('payload validation names every missing ingredient and passes a complete one', () => {
        expect(AddAgentFlow.validateDefinePayload({}).valid).toBe(false);
        expect(AddAgentFlow.validateDefinePayload({credential: 'x', githubUsername: '   ', harnessType: 'codex'}).valid).toBe(false);
        expect(AddAgentFlow.validateDefinePayload({credential: '',  githubUsername: 'user', harnessType: 'codex'}).valid).toBe(false);
        expect(AddAgentFlow.validateDefinePayload({credential: 'x', githubUsername: 'user', harnessType: ''}).valid).toBe(false);
        expect(AddAgentFlow.validateDefinePayload(cleanPayload())).toEqual({valid: true, reason: ''})
    });

    test('shell credential ingress validates and projects public intent only', () => {
        const bridge = {credentialIngress: 'shell'};

        expect(AddAgentFlow.isShellCredentialIngress(bridge)).toBe(true);
        expect(AddAgentFlow.validateDefinePayload(
            {githubUsername: 'neo-kimi-phoebe', harnessType: 'opencode'},
            {credentialRequired: false}
        )).toEqual({valid: true, reason: ''});
        expect(AddAgentFlow.createDefineAgentIntent({...cleanPayload(), command: 'must-not-cross'}, bridge)).toEqual({
            githubUsername: 'neo-kimi-phoebe',
            harnessType   : 'opencode',
            launchOwner   : 'fleet'
        });
        expect(AddAgentFlow.createDefineAgentIntent(cleanPayload(), {})).toEqual({...cleanPayload(), launchOwner: 'fleet'})
    });

    test('a seat added here is fleet-launched in both modes, and a caller cannot declare it external', () => {
        const payload = {...cleanPayload(), launchOwner: 'external'};

        expect(AddAgentFlow.createDefineAgentIntent(payload, {credentialIngress: 'shell'}).launchOwner).toBe('fleet');
        expect(AddAgentFlow.createDefineAgentIntent(payload, {}).launchOwner).toBe('fleet')
    });

    test('the readback guard fails closed on every poisoned shape and passes the canonical one', () => {
        // missing public identity
        expect(AddAgentFlow.validateReadback({githubUsername: 'x', harnessType: 'y'}, CREDENTIAL).valid).toBe(false);
        // top-level secret key
        expect(AddAgentFlow.validateReadback({...cleanReadback(), token: 'leak'}, CREDENTIAL).valid).toBe(false);
        expect(AddAgentFlow.validateReadback({...cleanReadback(), credential: 'leak'}, CREDENTIAL).valid).toBe(false);
        // serialized credential echo, arbitrarily nested
        expect(AddAgentFlow.validateReadback({...cleanReadback(), meta: {note: `echo ${CREDENTIAL}`}}, CREDENTIAL).valid).toBe(false);
        // non-serializable
        const circular = cleanReadback();
        circular.self  = circular;
        expect(AddAgentFlow.validateReadback(circular, CREDENTIAL).valid).toBe(false);
        // canonical
        expect(AddAgentFlow.validateReadback(cleanReadback(), CREDENTIAL)).toEqual({valid: true, reason: ''})
    });

    test('no bridge → gated, nothing attempted; a bridge without defineAgent is equally gated', async () => {
        const gated = await AddAgentFlow.submitDefineAgent({bridgeResolver: () => null, payload: cleanPayload()});

        expect(gated).toEqual({state: 'gated', reason: AddAgentFlow.FLEET_OFFLINE_REASON});
        // the operator's words: what to do, no bridge or App Worker vocabulary
        expect(gated.reason).toBe('The fleet is not running. Start it, then add the agent.');

        const wrongShape = await AddAgentFlow.submitDefineAgent({bridgeResolver: () => ({}), payload: cleanPayload()});
        expect(wrongShape.state).toBe('gated')
    });

    test('a controlled domain rejection passes its reason through; a transport throw stays sanitized', async () => {
        const rejected = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({defineAgent: async () => ({status: 'rejected', reason: 'duplicate handle'})}),
            payload       : cleanPayload()
        });

        expect(rejected).toEqual({state: 'rejected', reason: 'duplicate handle'});

        const thrown = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({defineAgent: async () => { throw new Error(`boom ${CREDENTIAL}`) }}),
            payload       : cleanPayload()
        });

        expect(thrown.state).toBe('rejected');
        // the sanitization claim: a transport error may carry credential bytes; the outcome must not
        expect(JSON.stringify(thrown)).not.toContain(CREDENTIAL)
    });

    test('an invalid readback resolves rejected; the canonical readback is the ONLY confirmed shape', async () => {
        const echoing = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({defineAgent: async () => ({...cleanReadback(), note: CREDENTIAL})}),
            payload       : cleanPayload()
        });

        expect(echoing.state).toBe('rejected');

        const confirmed = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({defineAgent: async payload => {
                expect(payload.githubUsername).toBe('neo-kimi-phoebe');
                return cleanReadback()
            }}),
            payload: cleanPayload()
        });

        expect(confirmed.state).toBe('readback-confirmed');
        expect(confirmed.definition).toEqual(cleanReadback());
        expect(AddAgentFlow.ADD_AGENT_STATES).toContain(confirmed.state)
    });

    test('a confirmed seat gets its working repo through the wire\'s setRepo; one that cannot be set is named, a malformed one never reaches the bridge', async () => {
        // only the slug crosses: the Fleet composes the clone URL on the seat's forge
        expect(AddAgentFlow.repoOf()).toEqual({repoSlug: 'neomjs/neo'});
        expect(AddAgentFlow.repoOf('  neomjs/neo-agent-brain ')).toEqual({repoSlug: 'neomjs/neo-agent-brain'});
        // the Fleet names the checkout path in lowercase only, so a typed case never reaches its verb
        expect(AddAgentFlow.repoOf('NeoMJS/Neo').repoSlug).toBe('neomjs/neo');

        for (const malformed of ['neo', 'a/b/c', 'https://github.com/x/y.git', 'x/y z']) {
            expect(AddAgentFlow.repoOf(malformed)).toBeNull()
        }

        const
            calls    = [],
            withRepo = {...cleanReadback(), metadata: {repo: {cloneUrl: 'https://github.com/neomjs/neo-agent-brain.git', repoSlug: 'neomjs/neo-agent-brain'}}},
            set      = await AddAgentFlow.submitDefineAgent({
                bridgeResolver: () => ({
                    defineAgent: async () => cleanReadback(),
                    setRepo    : async payload => { calls.push(payload); return {status: 'accepted', agent: withRepo} }
                }),
                payload: {...cleanPayload(), repoSlug: 'neomjs/neo-agent-brain'}
            });

        expect(calls).toEqual([{id: 'resident-7', repoSlug: 'neomjs/neo-agent-brain'}]);
        expect(set).toEqual({state: 'readback-confirmed', definition: withRepo, reason: ''});

        // a repository the Fleet refuses is named with the Fleet's own reason
        const refused = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({
                defineAgent: async () => cleanReadback(),
                setRepo    : async () => ({status: 'rejected', reason: "the owner 'harness' is reserved for the seat's harness homes."})
            }),
            payload: {...cleanPayload(), repoSlug: 'harness/neo'}
        });

        expect(refused).toEqual({
            state     : 'readback-confirmed',
            definition: cleanReadback(),
            reason    : "Agent added, but its working repository is not set: the owner 'harness' is reserved for the seat's harness homes."
        });

        const failing = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({defineAgent: async () => cleanReadback(), setRepo: async () => { throw new Error('down') }}),
            payload       : cleanPayload()
        });

        expect(failing).toEqual({
            state     : 'readback-confirmed',
            definition: cleanReadback(),
            reason    : 'Agent added, but its working repository is not set: set neomjs/neo before starting it.'
        });

        let contacted = false;

        const malformed = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({defineAgent: async () => { contacted = true; return cleanReadback() }}),
            payload       : {...cleanPayload(), repoSlug: 'not a repo'}
        });

        expect(malformed.state).toBe('rejected');
        expect(contacted).toBe(false)
    });

    test('shell submit crosses the generic bridge with public intent only', async () => {
        let received;

        const confirmed = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({
                credentialIngress: 'shell',
                defineAgent      : async payload => {
                    received = payload;
                    return cleanReadback()
                }
            }),
            payload: {...cleanPayload(), command: 'must-not-cross', env: {TOKEN: CREDENTIAL}}
        });

        expect(received).toEqual({
            githubUsername: 'neo-kimi-phoebe',
            harnessType   : 'opencode',
            launchOwner   : 'fleet'
        });
        expect(JSON.stringify(received)).not.toContain(CREDENTIAL);
        expect(confirmed.state).toBe('readback-confirmed')
    });

    test('a GitLab seat names its forge and instance, and its repository crosses as a slug that may name nested groups (#448)', async () => {
        const gitlab = {...cleanPayload(), forge: 'gitlab', forgeHost: ' https://gitlab.example.com '};

        expect(AddAgentFlow.createDefineAgentIntent(gitlab, {})).toEqual({
            ...cleanPayload(), forge: 'gitlab', forgeHost: 'https://gitlab.example.com', launchOwner: 'fleet'
        });
        expect(AddAgentFlow.validateDefinePayload({...gitlab, forgeHost: ' '})).toEqual({
            valid : false,
            reason: 'Username, GitLab instance, harness and personal access token are required.'
        });

        // a GitLab seat names its own repository: the GitHub default is not one of its own
        expect(AddAgentFlow.repoOf('Group/Sub/Project', 'gitlab')).toEqual({repoSlug: 'group/sub/project'});
        expect(AddAgentFlow.repoOf('', 'gitlab')).toBeNull();
        expect(AddAgentFlow.repoOf('project', 'gitlab')).toBeNull();
        expect(AddAgentFlow.repoOf('group/sub/project')).toBeNull();

        const
            defined = [],
            set     = [],
            outcome = await AddAgentFlow.submitDefineAgent({
                bridgeResolver: () => ({
                    defineAgent: async payload => { defined.push(payload); return {...cleanReadback(), forge: 'gitlab', forgeHost: 'https://gitlab.example.com'} },
                    setRepo    : async payload => { set.push(payload); return {status: 'accepted', agent: {...cleanReadback(), forge: 'gitlab'}} }
                }),
                payload: {...gitlab, repoSlug: 'group/sub/project'}
            });

        expect(defined).toEqual([{...cleanPayload(), forge: 'gitlab', forgeHost: 'https://gitlab.example.com', launchOwner: 'fleet'}]);
        expect(set).toEqual([{id: 'resident-7', repoSlug: 'group/sub/project'}]);
        expect(outcome.state).toBe('readback-confirmed');

        let contacted = false;

        const blank = await AddAgentFlow.submitDefineAgent({
            bridgeResolver: () => ({defineAgent: async () => { contacted = true; return cleanReadback() }}),
            payload       : {...gitlab, repoSlug: ''}
        });

        expect(blank).toEqual({state: 'rejected', reason: 'The working repository reads group/project, e.g. group/sub/project.'});
        expect(contacted).toBe(false)
    });

    test('only a wired read with no candidates says no memory exists; a fleet that answers without a list is unavailable, and one that cannot be reached is offline (#521 AC-1)', async () => {
        const read = bridge => AddAgentFlow.readMemoryCandidates({bridgeResolver: () => bridge});

        expect(await read({fleetMemoryCandidates: NO_MEMORY})).toEqual({state: 'none'});
        expect(await read({fleetMemoryCandidates: memoryRead(CANDIDATES)})).toEqual({state: 'candidates', candidates: CANDIDATES});

        // an unwired source, the composed service's degraded answer and a failed read are unknown: the
        // reason in the operator's words, the producer's own words kept as detail
        expect(await read({fleetMemoryCandidates: async () => ({capability: {state: 'unavailable', reason: 'memory discovery is not wired'}, candidates: [], count: 0})}))
            .toEqual({state: 'unavailable', reason: 'this Agent OS cannot look for it yet', detail: 'memory discovery is not wired'});
        expect(await read({fleetMemoryCandidates: async () => { throw wireError('degraded', "fleet: 'fleetMemoryCandidates' awaits a later slice") }}))
            .toEqual({state: 'unavailable', reason: 'the Agent OS did not answer', detail: "fleet: 'fleetMemoryCandidates' awaits a later slice"});
        expect(await read({fleetMemoryCandidates: async () => { throw wireError('operation-failed', "fleet: 'fleetMemoryCandidates' failed") }}))
            .toEqual({state: 'unavailable', reason: 'the Agent OS did not answer', detail: "fleet: 'fleetMemoryCandidates' failed"});

        // a shapeless answer is no list
        expect(await read({fleetMemoryCandidates: memoryRead([{name: 'no source'}])})).toEqual({state: 'unavailable', reason: 'the Agent OS answered without a list', detail: null});
        expect((await read({fleetMemoryCandidates: async () => ({capability: {state: 'wired'}})})).state).toBe('unavailable');
        expect(await read({defineAgent: async () => cleanReadback()})).toEqual({state: 'unavailable', reason: 'this Fleet cannot look for it', detail: null});

        // no fleet answered at all: nothing can be added, so there is no memory question
        expect(await read({fleetMemoryCandidates: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8083') }}))
            .toEqual({state: 'offline', reason: 'Could not reach the fleet.'});
        expect(await read(null)).toEqual({state: 'offline', reason: AddAgentFlow.FLEET_OFFLINE_REASON})
    });

    test('#603: selected-seat discovery carries its id; Add Agent keeps the no-argument call', async () => {
        const calls = [], bridge = {fleetMemoryCandidates: async (...args) => {
            calls.push(args);
            return {capability: {state: 'wired'}, scope: {kind: 'seat', id: 'seat-a'}, candidates: CANDIDATES}
        }};

        expect(await AddAgentFlow.readMemoryCandidates({id: 'seat-a', bridgeResolver: () => bridge}))
            .toEqual({state: 'candidates', candidates: CANDIDATES});
        expect(calls).toEqual([[{id: 'seat-a'}]]);
        await AddAgentFlow.readMemoryCandidates({bridgeResolver: () => bridge});
        expect(calls[1]).toEqual([])
    });

    test('#603: only the selected scope can report candidates or none; legacy and mismatched answers stay unavailable', async () => {
        const read = answer => AddAgentFlow.readMemoryCandidates({id: 'seat-a', bridgeResolver: () => ({
            fleetMemoryCandidates: async () => answer
        })});

        for (const scope of [undefined, {kind: 'seat', id: 'seat-b'}, {kind: 'global', id: 'seat-a'}]) {
            for (const candidates of [[], CANDIDATES]) {
                const result = await read({capability: {state: 'wired'}, scope, candidates});

                expect(result.state).toBe('unavailable');
                expect(result.reason).toBeTruthy();
                expect(AddAgentFlow.memoryImportFor({discovery: result, choice: null}).valid).toBe(false)
            }
        }

        expect(await read({capability: {state: 'wired'}, scope: {kind: 'seat', id: 'seat-a'}, candidates: []}))
            .toEqual({state: 'none'});
        expect(await read({capability: {state: 'unavailable', reason: 'source unreadable'}, scope: {kind: 'seat', id: 'seat-a'}, candidates: []}))
            .toEqual({state: 'unavailable', reason: 'this Agent OS cannot look for it yet', detail: 'source unreadable'})
    });

    test('the memoryImport a submission sends: none only when nothing exists or the empty row is chosen, a candidate only when chosen (#521 AC-3)', () => {
        const
            none        = {state: 'none'},
            candidates  = {state: 'candidates', candidates: CANDIDATES},
            unavailable = {state: 'unavailable', reason: 'the Agent OS did not answer', detail: null};

        // the rows the choice offers: the empty row first, followed by any candidates
        expect(AddAgentFlow.memoryChoices(candidates).map(row => row.source)).toEqual(['none', ...CANDIDATES.map(candidate => candidate.source)]);
        expect(AddAgentFlow.memoryChoices(unavailable)).toEqual([{family: null, source: 'none', name: 'Start with empty memory', notes: 0, lastChanged: null}]);
        expect(AddAgentFlow.memoryChoices(none)).toEqual([]);
        expect(AddAgentFlow.memoryChoices({state: 'offline', reason: 'Could not reach the fleet.'})).toEqual([]);

        expect(AddAgentFlow.memoryImportFor({discovery: none, choice: null})).toEqual({valid: true, memoryImport: 'none'});
        expect(AddAgentFlow.memoryImportFor({discovery: candidates, choice: CANDIDATES[1].source})).toEqual({valid: true, memoryImport: CANDIDATES[1].source});
        expect(AddAgentFlow.memoryImportFor({discovery: candidates, choice: 'none'})).toEqual({valid: true, memoryImport: 'none'});
        expect(AddAgentFlow.memoryImportFor({discovery: candidates, choice: null}).valid).toBe(false);
        expect(AddAgentFlow.memoryImportFor({discovery: unavailable, choice: null}).valid).toBe(false);
        expect(AddAgentFlow.memoryImportFor({discovery: unavailable, choice: 'none'})).toEqual({valid: true, memoryImport: 'none'});
        expect(AddAgentFlow.memoryImportFor({discovery: {state: 'reading'}, choice: 'none'}).valid).toBe(false);
        expect(AddAgentFlow.memoryImportFor({discovery: {state: 'offline', reason: 'Could not reach the fleet.'}, choice: 'none'}))
            .toEqual({valid: false, reason: 'Could not reach the fleet.'});

        // one candidate (or a single declared-identity match) is preselected; a folder path never matches a username
        expect(AddAgentFlow.singleCandidate({state: 'candidates', candidates: [CANDIDATES[0]]})).toBe(CANDIDATES[0].source);
        expect(AddAgentFlow.singleCandidate(candidates)).toBeNull();
        expect(AddAgentFlow.candidateMatchesUsername({source: '/Users/operator/.claude/projects/-Users-operator-agents-neo-fable-neomjs-neo/memory', name: 'neomjs-neo'}, 'neo-fable')).toBe(false);
        expect(AddAgentFlow.candidateMatchesUsername({source: '/Users/neo-fable/.claude/projects/-work/memory', name: 'work'}, 'neo-fable')).toBe(false);
        expect(AddAgentFlow.candidateMatchesUsername({agent: '@neo-fable', source: '/work/memory', name: 'Mnemosyne'}, 'neo-fable')).toBe(true);
        expect(AddAgentFlow.preselectedMemory({state: 'candidates', candidates: [CANDIDATES[0]]})).toBe(CANDIDATES[0].source);
        expect(AddAgentFlow.preselectedMemory({state: 'candidates', candidates: [CANDIDATES[0]]}, 'neo-gemini-maryam')).toBe('none');
        expect(AddAgentFlow.preselectedMemory({state: 'candidates', candidates: [CANDIDATES[0]]}, '@Mnemosyne')).toBe(CANDIDATES[0].source);
        expect(AddAgentFlow.preselectedMemory(candidates)).toBe('none');
        expect(AddAgentFlow.preselectedMemory(candidates, 'neo-gemini-maryam')).toBe('none');
        expect(AddAgentFlow.preselectedMemory(candidates, 'Mnemosyne')).toBe(CANDIDATES[0].source);
        expect(AddAgentFlow.preselectedMemory(unavailable)).toBeNull();

        // the intent carries the choice; no choice, no field
        expect(AddAgentFlow.createDefineAgentIntent({...cleanPayload(), memoryImport: CANDIDATES[0].source}).memoryImport).toBe(CANDIDATES[0].source);
        expect(AddAgentFlow.createDefineAgentIntent({...cleanPayload(), memoryImport: undefined})).not.toHaveProperty('memoryImport')
    });
});

test.describe('AgentOS.view.fleet.instances.AddAgentForm — flow wiring + the credential-settle rule (#15242)', () => {
    test('bridge absent at construction renders gated with the submit affordance disabled-with-reason', () => {
        const form = Neo.create(AddAgentForm, {appName: 'AgentOSAddAgentFlowTest'});

        expect(form.flowStatus).toEqual({state: 'gated', reason: AddAgentFlow.FLEET_OFFLINE_REASON});
        expect(form.getReference('submit-button').disabled).toBe(true);

        const statusCls = form.getReference('flow-status').cls;
        expect(statusCls).toContain('is-gated');

        form.destroy()
    });

    test('the form names its forge once, by its chip, and its token field "Personal access token" (#245, #448)', () => {
        const
            form   = Neo.create(AddAgentForm, {appName: 'AgentOSAddAgentFlowTest'}),
            labels = form.items
                .filter(item => item.labelText || item.cls?.includes('fm-add-section'))
                .map(item => item.labelText ?? item.text),
            forges = form.getReference('forge-row').items;

        expect(labels).toEqual(['Account', 'GitLab instance', 'Username', 'Personal access token', 'Working repository', 'Harness']);
        expect(JSON.stringify(labels)).not.toMatch(/GitHub (username|PAT)/);
        expect(forges.map(item => item.text)).toEqual(['GitHub', 'GitLab']);
        expect(forges.filter(item => item.cls.includes('is-selected')).map(item => item.text)).toEqual(['GitHub']);
        expect(form.getReference('field-forge-host').hidden).toBe(true);

        form.destroy()
    });

    test('the destination line follows the injected plane facts and the PAT explains its one-token purpose (#503)', () => {
        const
            instanceStore = Neo.create(FleetInstances, {data: [{
                profileId        : 'bound-profile',
                label            : 'Shared Agent OS',
                canonicalEndpoint: 'https://shared.example.test'
            }, {
                profileId        : 'other-profile',
                label            : 'Other Agent OS',
                canonicalEndpoint: 'https://other.example.test'
            }]}),
            form = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                boundProfileId: 'bound-profile',
                instanceStore
            });

        expect(form.getReference('destination-line').text).toBe('Agent OS: Shared Agent OS');
        expect(form.items.find(item => item.cls?.includes('fm-add-credential-help')).text)
            .toBe('This token gives the agent access to its repositories and the connected Agent OS.');

        instanceStore.get('bound-profile').set({label: 'Updated Agent OS'});
        expect(form.getReference('destination-line').text).toBe('Agent OS: Updated Agent OS');

        form.boundProfileId = 'other-profile';
        expect(form.getReference('destination-line').text).toBe('Agent OS: Other Agent OS');

        instanceStore.remove('other-profile');
        expect(form.getReference('destination-line').text).toBe('Agent OS: no instance');
        form.boundProfileId = 'bound-profile';
        expect(form.getReference('destination-line').text).toBe('Agent OS: Updated Agent OS');

        form.shellCustody  = true;
        form.shellPlaneBase = 'https://agent-os.example.test';

        expect(form.getReference('destination-line').text).toBe('Agent OS: agent-os.example.test');
        form.shellCustody = false;

        const destination = form.getReference('destination-line');

        expect(destination.text).toBe('Agent OS: Updated Agent OS');

        form.destroy();
        instanceStore.get('bound-profile').set({label: 'After destroy'});

        expect(destination.text).toBe('Agent OS: Updated Agent OS');

        instanceStore.destroy()
    });

    test('the harness choice is one chip per product, with App / Command line only where a product ships both (#245)', () => {
        const
            form     = Neo.create(AddAgentForm, {appName: 'AgentOSAddAgentFlowTest'}),
            products = form.getReference('product-row').items,
            runsAs   = form.getReference('runs-as-row'),
            chip     = (row, key, value) => row.items.find(item => item[key] === value),
            selected = row => row.items.filter(item => item.cls.includes('is-selected')).map(item => item.text);

        // one chip per product in the Brain's catalog, never one per harness type
        const expectedLabels = listHarnessProducts().map(item => item.label);
        expect(products.map(item => item.text)).toEqual(expectedLabels);
        expect(expectedLabels).toEqual(expect.arrayContaining(['Codex', 'Claude', 'Antigravity', 'Native']));

        // the first product's first type is seated: Codex on the command line
        expect(form.harnessType).toBe('codex');
        expect(selected(form.getReference('product-row'))).toEqual(['Codex']);
        expect(runsAs.hidden).toBe(false);
        expect(selected(runsAs)).toEqual(['Command line']);

        form.onRunsAsChipClick({component: chip(runsAs, 'runsAs', 'app')});
        expect(form.harnessType).toBe('codex-desktop');

        // a product switch keeps the run mode where the product has it: Codex app → Claude app
        form.onProductChipClick({component: chip(form.getReference('product-row'), 'product', 'claude')});
        expect(form.harnessType).toBe('claude-desktop');
        expect(selected(runsAs)).toEqual(['App']);

        // a single-type product hides the run-mode row
        form.onProductChipClick({component: chip(form.getReference('product-row'), 'product', 'antigravity')});
        expect(form.harnessType).toBe('antigravity');
        expect(runsAs.hidden).toBe(true);

        form.destroy()
    });

    test('a confirmed round-trip fires agentDefinitionAccepted with the readback AND clears the PAT field', async () => {
        const
            fired = [],
            calls = [],
            form  = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent: async payload => {
                        calls.push(payload);
                        return cleanReadback()
                    },
                    fleetMemoryCandidates: NO_MEMORY
                })
            });

        form.on('agentDefinitionAccepted', data => fired.push(data));
        await form.readMemory();

        const credentialField = await form.getField('credential');
        const usernameField   = await form.getField('githubUsername');

        usernameField.value   = 'neo-kimi-phoebe';
        credentialField.value = CREDENTIAL;
        form.harnessType      = 'opencode';

        await form.onSubmitClick();

        expect(form.flowStatus.state).toBe('readback-confirmed');
        expect(fired).toHaveLength(1);
        expect(fired[0].agent).toEqual(cleanReadback());
        // nothing to import was found, so the seat records that it starts fresh
        expect(calls).toEqual([{...cleanPayload(), launchOwner: 'fleet', memoryImport: 'none'}]);
        expect(form.getReference('memory-frame').hidden).toBe(true);
        // the settle rule: no terminal state leaves credential bytes in the field
        expect(credentialField.value ?? '').toBe('');

        form.destroy()
    });

    test('the GitLab chip shows the instance, and the token, repository and submit follow the forge (#448)', async () => {
        const
            calls = [],
            form  = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async payload => { calls.push(payload); return cleanReadback() },
                    fleetMemoryCandidates: NO_MEMORY
                })
            }),
            chip  = forge => form.getReference('forge-row').items.find(item => item.forge === forge),
            host  = form.getReference('field-forge-host'),
            repo  = form.getReference('field-repo');

        await form.readMemory();
        form.onForgeChipClick({component: chip('gitlab')});

        expect(chip('gitlab').cls).toContain('is-selected');
        expect(host.hidden).toBe(false);
        expect(form.getReference('field-credential').placeholderText).toBe('glpat-…');
        expect(repo.placeholderText).toBe('group/project');
        // the GitHub default leaves; a GitLab seat names its own repository
        expect(repo.value ?? '').toBe('');

        (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
        (await form.getField('credential')).value     = CREDENTIAL;
        host.value                                    = 'https://gitlab.example.com';
        repo.value                                    = 'group/sub/project';
        form.harnessType                              = 'opencode';

        await form.onSubmitClick();

        expect(calls).toEqual([{...cleanPayload(), forge: 'gitlab', forgeHost: 'https://gitlab.example.com', launchOwner: 'fleet', memoryImport: 'none'}]);

        // back on GitHub, the instance hides, and an emptied repository field gets the default back
        repo.value = '';
        form.onForgeChipClick({component: chip('github')});

        expect(host.hidden).toBe(true);
        expect(repo.value).toBe(AddAgentFlow.DEFAULT_REPO_SLUG);

        form.destroy()
    });

    test('shell mode renders no PAT field and submits only public intent', async () => {
        let received;

        const form = Neo.create(AddAgentForm, {
            appName       : 'AgentOSAddAgentFlowTest',
            bridgeResolver: () => ({
                credentialIngress: 'shell',
                defineAgent      : async payload => {
                    received = payload;
                    return cleanReadback()
                },
                fleetMemoryCandidates: NO_MEMORY
            })
        });

        await form.readMemory();
        expect(form.items.some(item => item.name === 'credential')).toBe(false);
        // the help line no longer describes a field the form does not show: it names the next step
        expect(form.getReference('credential-help').text).toBe('On Add, the app asks once for this agent\'s token.');
        // shell ingress removes the inline PAT control; its submit remains an idle, valid state
        expect(form.flowStatus).toEqual({state: 'idle', reason: ''});

        const usernameField = await form.getField('githubUsername');

        usernameField.value = 'neo-kimi-phoebe';
        form.harnessType    = 'opencode';

        await form.onSubmitClick();

        expect(received).toEqual({
            githubUsername: 'neo-kimi-phoebe',
            harnessType   : 'opencode',
            launchOwner   : 'fleet',
            memoryImport  : 'none'
        });
        expect(form.flowStatus.state).toBe('readback-confirmed');

        form.destroy()
    });

    test('a rejected round-trip still clears the PAT field — the settle rule is terminal-state-independent', async () => {
        const form = Neo.create(AddAgentForm, {
            appName       : 'AgentOSAddAgentFlowTest',
            bridgeResolver: () => ({defineAgent: async () => ({status: 'rejected', reason: 'nope'}), fleetMemoryCandidates: NO_MEMORY})
        });

        await form.readMemory();

        const credentialField = await form.getField('credential');
        const usernameField   = await form.getField('githubUsername');

        usernameField.value   = 'neo-kimi-phoebe';
        credentialField.value = CREDENTIAL;

        await form.onSubmitClick();

        expect(form.flowStatus).toEqual({state: 'rejected', reason: 'nope'});
        expect(credentialField.value ?? '').toBe('');

        form.destroy()
    });

    test('an incomplete definition rejects before submitting — the flow never renders an in-flight state it is not in', async () => {
        const
            bridgeCalls = [],
            form        = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({defineAgent: async () => { bridgeCalls.push(1); return cleanReadback() }})
            });

        await form.onSubmitClick(); // nothing filled in

        expect(form.flowStatus.state).toBe('rejected');
        expect(bridgeCalls).toHaveLength(0);

        form.destroy()
    });

    test('the form asks for existing memory when it is shown, never when it is built: a shell wires its bridge after boot (#521)', async () => {
        let reads = 0;

        const form = Neo.create(AddAgentForm, {
            appName       : 'AgentOSAddAgentFlowTest',
            bridgeResolver: () => ({defineAgent: async () => cleanReadback(), fleetMemoryCandidates: async () => { reads++; return NO_MEMORY() }})
        });

        await Promise.resolve();
        expect(reads).toBe(0);
        expect(form.memoryDiscovery).toEqual({state: 'reading'});

        form.mounted = true;

        await expect.poll(() => form.memoryDiscovery).toEqual({state: 'none'});
        expect(reads).toBe(1);

        form.destroy()
    });

    test('a form with no memory to offer carries no list; the first answer with rows builds it (#521)', async () => {
        const
            answers = [NO_MEMORY, memoryRead([CANDIDATES[0]])],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({defineAgent: async () => cleanReadback(), fleetMemoryCandidates: () => answers.shift()()})
            });

        expect(form.getReference('memory-list')).toBeNull();

        await form.readMemory();

        expect(form.memoryDiscovery).toEqual({state: 'none'});
        expect(form.getReference('memory-list')).toBeNull();

        await form.readMemory();

        expect(form.getReference('memory-list').store.getRange().map(row => row.source)).toEqual(['none', CANDIDATES[0].source]);

        form.destroy()
    });

    test('a fleet that could not be reached shows no memory frame, and submit asks it again (#521)', async () => {
        const
            calls   = [],
            answers = [async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8083') }, async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8083') }, NO_MEMORY],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async payload => { calls.push(payload); return cleanReadback() },
                    fleetMemoryCandidates: () => answers.shift()()
                })
            }),
            fill    = async () => {
                (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
                (await form.getField('credential')).value     = CREDENTIAL;
                form.harnessType                              = 'opencode'
            };

        await form.readMemory();

        expect(form.memoryDiscovery).toEqual({state: 'offline', reason: 'Could not reach the fleet.'});
        expect(form.getReference('memory-frame').hidden).toBe(true);

        // still unreachable on submit: nothing is sent
        await fill();
        await form.onSubmitClick();

        expect(form.flowStatus).toEqual({state: 'rejected', reason: 'Could not reach the fleet.'});
        expect(calls).toHaveLength(0);

        // the fleet started meanwhile, and the host holds no memory: the add goes through as a fresh seat
        await fill();
        await form.onSubmitClick();

        expect(calls).toEqual([{...cleanPayload(), launchOwner: 'fleet', memoryImport: 'none'}]);
        expect(form.getReference('memory-frame').hidden).toBe(true);

        form.destroy()
    });

    test('a memory check that could not answer says why in the operator\'s words with Retry, and only the empty row, chosen, adds the seat (#521 AC-1)', async () => {
        const
            calls   = [],
            answers = [async () => { throw wireError('operation-failed', "fleet: 'fleetMemoryCandidates' failed") }, NO_MEMORY],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async payload => { calls.push(payload); return cleanReadback() },
                    fleetMemoryCandidates: () => answers.shift()()
                })
            }),
            frame   = form.getReference('memory-frame'),
            fill    = async () => {
                (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
                (await form.getField('credential')).value     = CREDENTIAL;
                form.harnessType                              = 'opencode'
            };

        await form.readMemory();

        const list = form.getReference('memory-list');

        expect(frame.hidden).toBe(false);
        expect(frame.cls).toContain('is-unavailable');
        // the operator's words in the lead; the producer's own words only under Details
        expect(form.getReference('memory-lead').text).toBe('Could not check for existing memory — the Agent OS did not answer.');
        expect(form.getReference('memory-details').hidden).toBe(false);
        expect(form.getReference('memory-details').vdom.cn[1].text).toBe("fleet: 'fleetMemoryCandidates' failed");
        expect(form.getReference('memory-actions').hidden).toBe(false);
        expect(form.getReference('memory-note').hidden).toBe(true);
        expect(list.store.getRange().map(row => row.name)).toEqual(['Start with empty memory']);

        // an unknown is never recorded as "no memory"
        await fill();
        await form.onSubmitClick();

        expect(form.flowStatus).toEqual({state: 'rejected', reason: 'Existing memory could not be checked. Retry, or choose Start with empty memory.'});
        expect(calls).toHaveLength(0);

        form.onMemoryCandidateClick({record: list.store.get('none')});
        expect(list.getVdomRoot().cn.map(item => Boolean(item['aria-selected']))).toEqual([true]);

        await fill();
        await form.onSubmitClick();

        expect(calls).toEqual([{...cleanPayload(), launchOwner: 'fleet', memoryImport: 'none'}]);

        // Retry asks again: a wired read that finds nothing hides the frame
        form.onMemoryRetryClick();

        await expect.poll(() => frame.hidden).toBe(true);
        expect(form.memoryDiscovery).toEqual({state: 'none'});

        form.destroy()
    });

    test('one candidate is preselected, name first, its folder only under Details (#521 AC-2)', async () => {
        const form = Neo.create(AddAgentForm, {
            appName       : 'AgentOSAddAgentFlowTest',
            bridgeResolver: () => ({defineAgent: async () => cleanReadback(), fleetMemoryCandidates: memoryRead([CANDIDATES[0]])})
        });

        await form.readMemory();

        const list = form.getReference('memory-list');

        expect(form.getReference('memory-frame').hidden).toBe(false);
        expect(form.getReference('memory-lead').text).toBe('Continue this agent\'s memory?');
        expect(form.getReference('memory-note').text).toBe('Its notes are copied, never moved; the original stays where it is.');
        expect(form.getReference('memory-note').hidden).toBe(false);

        // the empty row leads the group, its name alone
        expect(list.createItemContent(list.store.getAt(0))).toEqual([{cls: ['fm-memory-candidate-name', 'is-empty-memory'], text: 'Start with empty memory'}]);

        const row = list.createItemContent(list.store.getAt(1));

        expect(row[0].text).toBe('Mnemosyne');
        expect(row[1].text).toMatch(/^12 notes · last changed /);
        expect(JSON.stringify(row)).not.toContain(CANDIDATES[0].source);

        expect(form.memoryChoice).toBe(CANDIDATES[0].source);
        expect(list.getVdomRoot().cn.map(item => Boolean(item['aria-selected']))).toEqual([false, true]);
        expect(form.getReference('memory-details').hidden).toBe(false);
        expect(form.getReference('memory-details').vdom.cn[1].text).toBe(CANDIDATES[0].source);
        expect(form.getReference('memory-actions').hidden).toBe(true);

        // typing a non-matching handle falls back from the single candidate to the empty row; typing its handle restores it
        (await form.getField('githubUsername')).value = 'neo-gemini-maryam';
        expect(form.memoryChoice).toBe('none');
        expect(list.getVdomRoot().cn.map(item => Boolean(item['aria-selected']))).toEqual([true, false]);
        expect(form.getReference('memory-note').hidden).toBe(true);
        expect(form.getReference('memory-details').hidden).toBe(true);

        (await form.getField('githubUsername')).value = 'Mnemosyne';
        expect(form.memoryChoice).toBe(CANDIDATES[0].source);
        expect(list.getVdomRoot().cn.map(item => Boolean(item['aria-selected']))).toEqual([false, true]);
        expect(form.getReference('memory-note').hidden).toBe(false);
        expect(form.getReference('memory-details').hidden).toBe(false);

        form.destroy()
    });

    test('several candidates preselect the empty row first; the chosen source reaches defineAgent, and the copy note shows only for a candidate (#521 AC-2, AC-3, #724)', async () => {
        const
            calls = [],
            form  = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async payload => { calls.push(payload); return cleanReadback() },
                    fleetMemoryCandidates: memoryRead(CANDIDATES)
                })
            }),
            fill  = async () => {
                (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
                (await form.getField('credential')).value     = CREDENTIAL;
                form.harnessType                              = 'opencode'
            };

        await form.readMemory();

        const list = form.getReference('memory-list');

        // Start with empty memory is first and preselected when >= 2 candidates exist and none matches the username
        expect(form.getReference('memory-lead').text).toBe('Continue one of these agents\' memory?');
        expect(form.memoryChoice).toBe('none');
        expect(list.getVdomRoot().cn.map(item => Boolean(item['aria-selected']))).toEqual([true, false, false]);
        expect(form.getReference('memory-note').hidden).toBe(true);
        expect(form.getReference('memory-details').hidden).toBe(true);
        expect(list.createItemContent(list.store.getAt(0))[0].text).toBe('Start with empty memory');
        expect(list.createItemContent(list.store.getAt(2))[0].text).toBe('An unnamed agent');

        // choosing a candidate shows the copy note and Details
        form.onMemoryCandidateClick({record: list.store.getAt(2)});

        expect(list.getVdomRoot().cn.map(item => Boolean(item['aria-selected']))).toEqual([false, false, true]);
        expect(form.getReference('memory-note').hidden).toBe(false);
        expect(form.getReference('memory-details').vdom.cn[1].text).toBe(CANDIDATES[1].source);

        await fill();
        await form.onSubmitClick();

        expect(calls).toEqual([{...cleanPayload(), launchOwner: 'fleet', memoryImport: CANDIDATES[1].source}]);

        // the next agent starts from a fresh seat preselected on the empty row, never the previous agent's memory
        expect(form.memoryChoice).toBe('none');
        expect(list.getVdomRoot().cn.map(item => Boolean(item['aria-selected']))).toEqual([true, false, false]);
        expect(form.getReference('memory-note').hidden).toBe(true);
        expect(form.getReference('memory-details').hidden).toBe(true);

        await fill();
        await form.onSubmitClick();

        expect(calls[1].memoryImport).toBe('none');

        form.destroy()
    });

    test('the submit button carries no lock glyph, and a username matching a single candidate preselects it while a non-matching username preselects the empty row (#724 AC-1, AC-3, AC-4, AC-5)', async () => {
        const
            form   = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async () => cleanReadback(),
                    fleetMemoryCandidates: memoryRead(CANDIDATES)
                })
            }),
            submit = form.getReference('submit-button');

        expect(submit.iconCls).toBeFalsy();
        expect(JSON.stringify(submit.vdom)).not.toContain('fa-lock');

        await form.readMemory();

        expect(form.memoryChoice).toBe('none');
        expect(form.getReference('memory-note').hidden).toBe(true);

        (await form.getField('githubUsername')).value = 'Mnemosyne';
        expect(form.memoryChoice).toBe(CANDIDATES[0].source);
        expect(form.getReference('memory-note').hidden).toBe(false);

        (await form.getField('githubUsername')).value = 'neo-gemini-maryam';
        expect(form.memoryChoice).toBe('none');
        expect(form.getReference('memory-note').hidden).toBe(true);

        form.destroy()
    });

    test('only the latest memory read owns the answer: an earlier empty reply landing last neither hides newer candidates nor consents to none (#521)', async () => {
        const
            pending = [],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async () => cleanReadback(),
                    fleetMemoryCandidates: () => new Promise(resolve => pending.push(resolve))
                })
            }),
            older   = form.readMemory(),
            newer   = form.readMemory();

        // the newer read answers first with a memory, then the older one with none
        pending[1](await memoryRead(CANDIDATES)());
        await newer;
        pending[0](await NO_MEMORY());
        await older;

        expect(form.memoryDiscovery).toEqual({state: 'candidates', candidates: CANDIDATES});
        expect(form.getReference('memory-frame').hidden).toBe(false);
        expect(form.memoryChoice).toBe('none');
        expect(AddAgentFlow.memoryImportFor({discovery: form.memoryDiscovery, choice: null}).valid).toBe(false);

        // the ordered control: the latest answer lands last and is the one that stands
        const answerInOrder = form.readMemory();

        pending[2](await NO_MEMORY());
        await answerInOrder;

        expect(form.memoryDiscovery).toEqual({state: 'none'});

        form.destroy()
    });

    test('a submission waits for the read in flight: a refresh that cannot answer stops an automatic none (#521)', async () => {
        const
            calls   = [],
            pending = [],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async payload => { calls.push(payload); return cleanReadback() },
                    fleetMemoryCandidates: () => new Promise(resolve => pending.push(resolve))
                })
            }),
            fill    = async () => {
                (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
                (await form.getField('credential')).value     = CREDENTIAL;
                form.harnessType                              = 'opencode'
            };

        const first = form.readMemory();

        pending[0](await NO_MEMORY());
        await first;
        expect(form.memoryDiscovery).toEqual({state: 'none'});

        // the form is shown again, and the refresh cannot answer while the operator presses Add
        form.readMemory();
        await fill();

        const submitting = form.onSubmitClick();

        pending[1]({capability: {state: 'unavailable', reason: 'the Agent OS did not answer'}, candidates: [], count: 0});
        await submitting;

        expect(calls).toHaveLength(0);
        expect(form.flowStatus).toEqual({state: 'rejected', reason: 'Existing memory could not be checked. Retry, or choose Start with empty memory.'});

        // the control: a refresh that again finds nothing lets the automatic none through
        form.readMemory();
        await fill();

        const again = form.onSubmitClick();

        pending[2](await NO_MEMORY());
        await again;

        expect(calls).toEqual([{...cleanPayload(), launchOwner: 'fleet', memoryImport: 'none'}]);

        form.destroy()
    });

    test('a form that leaves the screen gives up its read: an answer landing while it is away paints nothing (#521)', async () => {
        const
            pending = [],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async () => cleanReadback(),
                    fleetMemoryCandidates: () => new Promise(resolve => pending.push(resolve))
                })
            });

        form.mounted = true;
        await expect.poll(() => pending.length).toBe(1);

        const read = form.memoryRead;

        form.mounted = false;
        expect(form.memoryRead).toBeNull();

        // the answer lands in full while the form is away
        pending[0](await memoryRead(CANDIDATES)());
        await read;

        expect(form.memoryDiscovery).toEqual({state: 'reading'});
        expect(form.getReference('memory-frame').hidden).toBe(true);

        form.destroy()
    });
});

test.describe('AgentOS.view.fleet.instances.AddAgentForm — the added seat\'s commit identity (#524)', () => {
    const missing = {state: 'missing', name: 'Phoebe', reason: 'its forge account offers no email this PAT can read'};

    /**
     * @summary A form over a stub bridge whose identity reads answer from `answers` in turn.
     * @param {Object[]} answers
     * @param {Object}   [extra] More bridge verbs.
     * @returns {{form: Object, accepted: Object[], reads: String[], intents: Object[]}}
     */
    const mountForm = (answers, extra={}) => {
        const
            accepted = [],
            intents  = [],
            reads    = [],
            bridge   = {
                defineAgent          : async () => cleanReadback(),
                fleetMemoryCandidates: NO_MEMORY,
                fleetSeatGitIdentity : async ({id}) => {
                    reads.push(id);
                    return answers.length > 1 ? answers.shift() : answers[0]
                },
                configureAgent       : async intent => {
                    intents.push(intent);
                    return {status: 'accepted', agent: {...cleanReadback(), gitName: intent.gitName, gitEmail: intent.gitEmail}}
                },
                ...extra
            },
            form     = Neo.create(AddAgentForm, {appName: 'AgentOSAddAgentFlowTest', bridgeResolver: () => bridge});

        form.on('agentDefinitionAccepted', data => accepted.push(data.agent));

        return {form, accepted, reads, intents}
    };

    const fill = async form => {
        // the existing-memory answer the form reads when shown: none on this host
        await form.readMemory();
        (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
        (await form.getField('credential')).value     = CREDENTIAL;
        form.harnessType = 'opencode'
    };

    test('AC-1: a derived or declared identity asks nothing new', async () => {
        for (const answer of [{state: 'derived', name: 'Phoebe', email: 'phoebe@example.com'}, {state: 'declared', name: 'Phoebe', email: 'phoebe@example.com'}]) {
            const {form, reads} = mountForm([answer]);

            await fill(form);
            await form.onSubmitClick();

            expect(form.flowStatus.state).toBe('readback-confirmed');
            expect(reads).toEqual(['resident-7']);
            expect(form.getReference('git-identity').hidden).toBe(true);

            form.destroy()
        }
    });

    test('AC-2: the define stands before the identity is read, and a failed derivation mounts the row inline', async () => {
        let release;
        const
            held                    = new Promise(resolve => {release = resolve}),
            {form, accepted, reads} = mountForm([missing], {fleetSeatGitIdentity: async ({id}) => {
                reads.push(id);
                return held
            }});

        await fill(form);
        const submitted = form.onSubmitClick();

        // the read is in flight, and the define already stands: confirmed and handed to the owner
        await expect.poll(() => reads).toEqual(['resident-7']);
        expect(form.flowStatus.state).toBe('readback-confirmed');
        expect(accepted).toHaveLength(1);
        expect(form.getReference('git-identity').hidden).toBe(true);

        release(missing);
        await submitted;

        const row = form.getReference('git-identity');

        expect(row.hidden).toBe(false);
        expect(row.getReference('identity-line').text).toBe('No commit identity: its forge account offers no email this PAT can read.');
        expect(row.getReference('identity-fields').hidden).toBe(false);

        form.destroy()
    });

    test('AC-2: the declaration goes through configureAgent, and the Fleet\'s answer closes the row', async () => {
        const {form, accepted, intents} = mountForm([missing, {state: 'declared', source: 'declaration', name: 'Phoebe', email: 'phoebe@example.com'}]);

        await fill(form);
        await form.onSubmitClick();

        const row = form.getReference('git-identity');

        row.getReference('field-git-email').value = 'phoebe@example.com';
        await form.onDeclareGitIdentity({gitName: row.getReference('field-git-name').value, gitEmail: 'phoebe@example.com'});

        expect(intents).toEqual([{id: 'resident-7', gitName: 'Phoebe', gitEmail: 'phoebe@example.com'}]);
        expect(row.hidden).toBe(true);
        expect(form.flowStatus).toEqual({state: 'readback-confirmed', reason: 'Agent added. Commits as Phoebe <phoebe@example.com> · declared.'});
        // the updated definition reaches the owner's roster, as the define did
        expect(accepted.map(agent => agent.gitEmail)).toEqual([undefined, 'phoebe@example.com']);

        form.destroy()
    });

    test('AC-2: a refused declaration keeps the row open with the Fleet\'s reason; a half pair never crosses', async () => {
        const {form, intents} = mountForm([missing], {configureAgent: async intent => {
            intents.push(intent);
            return {status: 'rejected', reason: 'gitEmail is not an email address'}
        }});

        await fill(form);
        await form.onSubmitClick();

        const row = form.getReference('git-identity');

        await form.onDeclareGitIdentity({gitName: 'Phoebe', gitEmail: ''});
        expect(intents).toEqual([]);
        expect(row.status).toEqual({state: 'rejected', reason: 'Name and email are both required.'});

        await form.onDeclareGitIdentity({gitName: 'Phoebe', gitEmail: 'phoebe'});
        expect(row.hidden).toBe(false);
        expect(row.status).toEqual({state: 'rejected', reason: 'gitEmail is not an email address'});

        form.destroy()
    });

    test('AC-2: a read that failed shows "not yet read" with its reason, and the retry reads again', async () => {
        const {form, reads} = mountForm([
            {state: 'unknown', reason: 'the fleet could not be reached'},
            {state: 'derived', name: 'Phoebe', email: 'phoebe@example.com'}
        ]);

        await fill(form);
        await form.onSubmitClick();

        const row = form.getReference('git-identity');

        expect(row.hidden).toBe(false);
        expect(row.getReference('identity-line').text).toBe('Identity not yet read: the fleet could not be reached.');
        expect(row.getReference('identity-read').hidden).toBe(false);

        await form.readGitIdentity();
        expect(reads).toEqual(['resident-7', 'resident-7']);
        expect(row.hidden).toBe(true);

        form.destroy()
    });

    test('a bridge without the identity verb reads as not yet read, never as success', async () => {
        const {form} = mountForm([missing], {fleetSeatGitIdentity: undefined});

        await fill(form);
        await form.onSubmitClick();

        const row = form.getReference('git-identity');

        expect(form.flowStatus.state).toBe('readback-confirmed');
        expect(row.hidden).toBe(false);
        expect(row.getReference('identity-line').text).toBe('Identity not yet read: this fleet does not report commit identities.');

        form.destroy()
    });

    test('AC-2: only the latest identity request paints the row: an older reply of the same seat is ignored, and Read again waits for its answer', async () => {
        const
            replies = [],
            reply   = () => {
                let resolve;
                const promise = new Promise(res => {resolve = res});
                replies.push({promise, resolve});
                return promise
            },
            {form}  = mountForm([missing], {fleetSeatGitIdentity: () => reply()});

        await fill(form);

        const submitted = form.onSubmitClick();

        await expect.poll(() => replies.length).toBe(1);
        replies[0].resolve({state: 'unknown', reason: 'the fleet could not be reached'});
        await submitted;

        const row = form.getReference('git-identity');

        expect(row.hidden).toBe(false);

        // two retries: the second is the latest request, and Read again waits while one is in flight
        const first = form.readGitIdentity();

        expect(row.getReference('identity-read').disabled).toBe(true);
        expect(row.getReference('identity-status').text).toBe('Reading…');

        const second = form.readGitIdentity();

        replies[2].resolve({state: 'derived', name: 'Phoebe', email: 'phoebe@example.com'});
        await second;
        expect(row.hidden).toBe(true);

        replies[1].resolve({state: 'unknown', reason: 'the fleet could not be reached'});
        expect(await first).toBeNull();
        expect(row.hidden).toBe(true);
        expect(row.identity.state).toBe('derived');

        form.destroy()
    });
});

test.describe('AgentOS.view.fleet.instances.AddAgentForm — plane admission read (#726)', () => {
    const
        UNINITIALIZED_REASON = 'forge connection registry is not initialized (expected at /data/fleet/forge-connections.json)',
        UNRESOLVED_PROBE     = () => ({
            identity: {
                authProvider   : 'github',
                ownerPrincipal : null,
                ownerResolution: {
                    state : 'uninitialized',
                    reason: UNINITIALIZED_REASON
                }
            },
            pid      : 4210,
            startedAt: '2026-10-17T18:00:00.000Z'
        }),
        ADMITTED_PROBE = () => ({
            identity: {
                authProvider   : 'github',
                ownerPrincipal : {id: 'github:1', login: 'tobiu', provider: 'github'},
                ownerResolution: null
            },
            pid      : 4210,
            startedAt: '2026-10-17T18:00:00.000Z'
        });

    test('AC-1: with ownerResolution uninitialized, submit opens no token sheet and the status line carries the reason and the two commands; with ownerPrincipal, today\'s flow is unchanged', async () => {
        let probeAnswer     = UNRESOLVED_PROBE(),
            tokenSheetCalls = 0;

        const
            defined = [],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    credentialIngress: 'shell',
                    defineAgent      : async payload => {
                        tokenSheetCalls++;
                        defined.push(payload);
                        return cleanReadback()
                    },
                    fleetMemoryCandidates: NO_MEMORY,
                    probePlane           : async () => probeAnswer
                })
            });

        await form.readMemory();
        (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
        form.harnessType                              = 'opencode';

        await form.onSubmitClick();

        expect(tokenSheetCalls).toBe(0);
        expect(defined).toEqual([]);
        expect(form.flowStatus.state).toBe('rejected');
        expect(form.getReference('flow-status').text).toBe(
            `This plane cannot own seats yet — ${UNINITIALIZED_REASON}. On the plane host: init, then register (the setup step 'register-forge'); then Add again.`
        );

        const
            commands = form.getReference('plane-commands'),
            line     = form.getReference('plane-admission-line');

        expect(commands.hidden).toBe(false);
        expect(commands.vdom.cn[0].text).toBe('Show the commands');
        expect(commands.vdom.cn[1].cn[0].text).toBe(
            'docker compose --env-file .env -f deploy/cloud/docker-compose.yml -f deploy/cloud/docker-compose.local-agent-os.yml --profile fleet exec fleet-server node ai/scripts/fleet/forgeConnections.mjs init --apply'
        );
        expect(commands.vdom.cn[2].cn[0].text).toBe(
            'docker compose --env-file .env -f deploy/cloud/docker-compose.yml -f deploy/cloud/docker-compose.local-agent-os.yml --profile fleet exec fleet-server node ai/scripts/fleet/forgeConnections.mjs register --provider github --endpoint https://api.github.com --apply'
        );
        expect(line.hidden).toBe(false);
        expect(line.text).toBe('cannot own seats yet · register-forge');

        // once register-forge completes on the plane host and /fleet/probe answers ownerPrincipal, today's flow proceeds unchanged
        probeAnswer = ADMITTED_PROBE();
        await form.onSubmitClick();

        expect(tokenSheetCalls).toBe(1);
        expect(defined).toHaveLength(1);
        expect(form.flowStatus.state).toBe('readback-confirmed');
        expect(commands.hidden).toBe(true);
        expect(line.hidden).toBe(true);
        expect(line.text).toBe('');

        form.destroy()
    });

    test('AC-2: the plane-state line renders cannot own seats yet · register-forge while unresolved and nothing when admitted', () => {
        const
            grid = Neo.create(FleetGrid, {
                appName       : 'AgentOSAddAgentFlowTest',
                planeAdmission: UNRESOLVED_PROBE()
            }),
            chip = grid.getReference('fleet-plane-admission');

        expect(chip.hidden).toBe(false);
        expect(chip.text).toBe('cannot own seats yet · register-forge');

        grid.planeAdmission = ADMITTED_PROBE();

        expect(chip.hidden).toBe(true);
        expect(chip.text).toBe('');

        grid.destroy()
    });

    test('AC-3: a probe that cannot be read keeps today\'s submit path and says plane admission unknown on the line', async () => {
        const
            defined = [],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    credentialIngress: 'shell',
                    defineAgent      : async payload => {
                        defined.push(payload);
                        return cleanReadback()
                    },
                    fleetMemoryCandidates: NO_MEMORY,
                    probePlane           : async () => {
                        throw new Error('connect ECONNREFUSED 127.0.0.1:3102')
                    }
                })
            }),
            grid = Neo.create(FleetGrid, {
                appName       : 'AgentOSAddAgentFlowTest',
                planeAdmission: PlaneAdmission.inspect(null)
            });

        await form.readMemory();
        (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
        form.harnessType                              = 'opencode';

        await form.onSubmitClick();

        expect(defined).toHaveLength(1);
        expect(form.flowStatus.state).toBe('readback-confirmed');
        expect(form.getReference('plane-commands').hidden).toBe(true);
        expect(form.getReference('plane-admission-line').hidden).toBe(false);
        expect(form.getReference('plane-admission-line').text).toBe('plane admission unknown');
        expect(grid.getReference('fleet-plane-admission').hidden).toBe(false);
        expect(grid.getReference('fleet-plane-admission').text).toBe('plane admission unknown');

        form.destroy();
        grid.destroy()
    });

    test('the packaged shell bridge wires the injected probePlane (bearer stays in main) and commandsFor never invents a non-GitHub endpoint', async () => {
        const
            target     = {},
            probeCalls = [],
            sendCalls  = [],
            bridge     = installFleetBridge({
                credentialIngress: 'shell',
                probePlane       : async () => {
                    probeCalls.push('probe');
                    return {ok: true, result: UNRESOLVED_PROBE()}
                },
                send: async request => {
                    sendCalls.push(request);
                    return {ok: true, result: []}
                },
                target
            });

        expect(PlaneAdmission.hasProbe(bridge)).toBe(true);
        expect(bridge).not.toHaveProperty('bearerToken');
        expect(target.AgentOS.fleet).not.toHaveProperty('bearerToken');

        const snapshot = await PlaneAdmission.read({bridge});

        expect(probeCalls).toEqual(['probe']);
        expect(sendCalls).toEqual([]);
        expect(snapshot.state).toBe('unresolved');
        expect(snapshot.line).toBe('cannot own seats yet · register-forge');

        expect(PlaneAdmission.commandsFor({
            identity: {authProvider: 'gitlab', providerBaseUrl: 'https://gitlab.example.com/api/v4'}
        })[1]).toBe(
            'docker compose --env-file .env -f deploy/cloud/docker-compose.yml -f deploy/cloud/docker-compose.local-agent-os.yml --profile fleet exec fleet-server node ai/scripts/fleet/forgeConnections.mjs register --provider gitlab --endpoint https://gitlab.example.com/api/v4 --apply'
        );

        expect(PlaneAdmission.commandsFor({
            identity: {authProvider: 'gitlab'}
        })[1]).toBe(
            "docker compose --env-file .env -f deploy/cloud/docker-compose.yml -f deploy/cloud/docker-compose.local-agent-os.yml --profile fleet exec fleet-server node ai/scripts/fleet/forgeConnections.mjs register --provider gitlab --endpoint <the forge's API base> --apply # see ai/scripts/lifecycle/local-agent-os/README.md"
        )
    });

    test('Brain canonical opaque string ownerPrincipal classifies as admitted across inspect, lineFor, and AddAgentForm submit (#1161)', async () => {
        const
            envelope = {
                ok    : true,
                result: {
                    identity: {
                        authProvider   : 'github',
                        providerBaseUrl: 'https://api.github.com',
                        ownerPrincipal : 'owner:conn-1:4242'
                    },
                    fleetDataDir: '/app/.neo-ai-data/fleet',
                    pid         : 4210,
                    startedAt   : '2026-12-06T20:00:00.000Z'
                }
            },
            inspected = PlaneAdmission.inspect(envelope);

        expect(inspected).toEqual({
            commands       : null,
            fleetDataDir   : '/app/.neo-ai-data/fleet',
            line           : '',
            pid            : 4210,
            reason         : null,
            resolutionState: null,
            startedAt      : '2026-12-06T20:00:00.000Z',
            state          : 'admitted',
            status         : null
        });
        expect(PlaneAdmission.lineFor(envelope)).toEqual({state: 'admitted', line: '', hidden: true});
        expect(PlaneAdmission.lineFor(inspected)).toEqual({state: 'admitted', line: '', hidden: true});

        const
            defined = [],
            form    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    credentialIngress    : 'shell',
                    defineAgent          : async payload => { defined.push(payload); return cleanReadback() },
                    fleetMemoryCandidates: NO_MEMORY,
                    probePlane           : async () => envelope
                })
            });

        await form.readMemory();
        (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
        form.harnessType                              = 'opencode';

        await form.onSubmitClick();

        expect(defined).toHaveLength(1);
        expect(form.flowStatus.state).toBe('readback-confirmed');
        expect(form.getReference('plane-commands').hidden).toBe(true);
        expect(form.getReference('plane-admission-line').hidden).toBe(true);
        expect(form.getReference('plane-admission-line').text).toBe('');

        form.destroy()
    });

    test('invalid or empty ownerPrincipal values never classify as admitted (#1161)', () => {
        for (const ownerPrincipal of ['', '   ', [], true, 123, null]) {
            const inspected = PlaneAdmission.inspect({
                ok    : true,
                result: {
                    identity: {
                        authProvider   : 'github',
                        providerBaseUrl: 'https://api.github.com',
                        ownerPrincipal
                    },
                    fleetDataDir: '/app/.neo-ai-data/fleet',
                    pid         : 4210,
                    startedAt   : '2026-12-06T20:00:00.000Z'
                }
            });

            expect(inspected.state).toBe('unknown');
            expect(inspected.line).toBe('plane admission unknown')
        }

        const unresolved = PlaneAdmission.inspect({
            ok    : true,
            result: {
                identity: {
                    authProvider   : 'github',
                    providerBaseUrl: 'https://api.github.com',
                    ownerPrincipal : '',
                    ownerResolution: {
                        state : 'uninitialized',
                        reason: UNINITIALIZED_REASON
                    }
                },
                fleetDataDir: '/app/.neo-ai-data/fleet',
                pid         : 4210,
                startedAt   : '2026-12-06T20:00:00.000Z'
            }
        });

        expect(unresolved.state).toBe('unresolved');
        expect(unresolved.line).toBe('cannot own seats yet · register-forge');
        expect(unresolved.resolutionState).toBe('uninitialized');
        expect(unresolved.reason).toBe(UNINITIALIZED_REASON)
    });
});

test.describe('AgentOS.view.fleet.instances.AddAgentFormController — MVC wiring & delegation (#1330)', () => {
    test('AddAgentForm attaches AddAgentFormController and resolves child button and field handlers through it', async () => {
        const
            calls = [],
            form  = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async payload => { calls.push(payload); return cleanReadback() },
                    fleetMemoryCandidates: memoryRead(CANDIDATES)
                })
            }),
            controller = form.getController();

        expect(controller).toBeInstanceOf(AddAgentFormController);
        expect(form.controller).toBe(controller);
        expect(controller.component).toBe(form);

        // Child chip handlers resolve through the component controller (no view-level `up.` hop)
        const gitlabChip = form.getReference('forge-row').items.find(item => item.forge === 'gitlab');
        expect(gitlabChip.handler).toBe('onForgeChipClick');
        gitlabChip.callHandler({component: gitlabChip});
        expect(form.forge).toBe('gitlab');
        expect(form.getReference('field-forge-host').hidden).toBe(false);

        const claudeChip = form.getReference('product-row').items.find(item => item.product === 'claude');
        expect(claudeChip.handler).toBe('onProductChipClick');
        claudeChip.callHandler({component: claudeChip});
        expect(form.harnessType).toBe('claude-code');

        const appChip = form.getReference('runs-as-row').items.find(item => item.runsAs === 'app');
        expect(appChip.handler).toBe('onRunsAsChipClick');
        appChip.callHandler({component: appChip});
        expect(form.harnessType).toBe('claude-desktop');

        // Memory list itemClick and username change route directly to the controller
        await controller.readMemory();
        const list = form.getReference('memory-list');
        list.fire('itemClick', {record: list.store.getAt(1)});
        expect(form.memoryChoice).toBe(CANDIDATES[0].source);
        expect(controller.memoryChoicePicked).toBe(true);

        // Submit button handler routes directly to the controller
        const submitButton = form.getReference('submit-button');
        expect(submitButton.handler).toBe('onSubmitClick');
        (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
        (await form.getField('credential')).value     = CREDENTIAL;
        form.getReference('field-forge-host').value   = 'https://gitlab.example.com';
        form.getReference('field-repo').value         = 'group/project';

        await submitButton.callHandler({component: submitButton});
        await expect.poll(() => form.flowStatus.state).toBe('readback-confirmed');
        expect(calls).toHaveLength(1);

        form.destroy();
        expect(controller.isDestroyed).toBe(true)
    });

    test('direct-call delegators on AddAgentForm forward cleanly to AddAgentFormController and teardown detaches listeners', async () => {
        const
            store = Neo.create(FleetInstances, {data: [{
                profileId        : 'p1',
                label            : 'Primary OS',
                canonicalEndpoint: 'https://primary.example.test'
            }]}),
            form = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                boundProfileId: 'p1',
                instanceStore : store,
                bridgeResolver: () => ({
                    defineAgent          : async () => cleanReadback(),
                    fleetMemoryCandidates: NO_MEMORY
                })
            }),
            controller = form.controller,
            invoked    = [],
            spy        = (name, returnValue) => {
                const original = controller[name].bind(controller);
                controller[name] = (...args) => {
                    invoked.push([name, args]);
                    return returnValue !== undefined ? returnValue : original(...args)
                }
            };

        spy('onForgeChipClick');
        spy('onProductChipClick');
        spy('onRunsAsChipClick');
        spy('onMemoryCandidateClick');
        spy('onMemoryRetryClick', undefined);
        spy('onUsernameChange');
        spy('readMemory', Promise.resolve('mem-sentinel'));
        spy('readPlaneAdmission', Promise.resolve('plane-sentinel'));
        spy('onSubmitClick', Promise.resolve('submit-sentinel'));
        spy('readGitIdentity', Promise.resolve('git-read-sentinel'));
        spy('onDeclareGitIdentity', Promise.resolve('git-declare-sentinel'));

        form.onForgeChipClick({component: {forge: 'gitlab'}});
        form.onProductChipClick({component: {product: 'claude'}});
        form.onRunsAsChipClick({component: {runsAs: 'app'}});
        form.onMemoryCandidateClick({record: {source: 'none'}});
        form.onMemoryRetryClick();
        form.onUsernameChange({value: 'neo-kimi-phoebe'});

        expect(await form.readMemory()).toBe('mem-sentinel');
        expect(await form.readPlaneAdmission()).toBe('plane-sentinel');
        expect(await form.onSubmitClick()).toBe('submit-sentinel');
        expect(await form.readGitIdentity()).toBe('git-read-sentinel');
        expect(await form.onDeclareGitIdentity({gitName: 'Ada', gitEmail: 'ada@example.com'})).toBe('git-declare-sentinel');

        expect(invoked.map(([name]) => name)).toEqual([
            'onForgeChipClick',
            'onProductChipClick',
            'onRunsAsChipClick',
            'onMemoryCandidateClick',
            'onMemoryRetryClick',
            'readMemory',
            'onUsernameChange',
            'readMemory',
            'readPlaneAdmission',
            'onSubmitClick',
            'readGitIdentity',
            'onDeclareGitIdentity'
        ]);

        // memoryRead getter mirrors controller.memoryRead
        const sentinelPromise = Promise.resolve();
        controller.memoryRead = sentinelPromise;
        expect(form.memoryRead).toBe(sentinelPromise);

        // destroy detaches instanceStore listeners and clears controller state
        const destination = form.getReference('destination-line');
        expect(destination.text).toBe('Agent OS: Primary OS');
        expect(controller.boundInstanceStore).toBe(store);

        form.destroy();

        expect(controller.isDestroyed).toBe(true);
        expect(form.memoryRead).toBeNull();
        store.get('p1').set({label: 'Changed After Destroy'});
        expect(destination.text).toBe('Agent OS: Primary OS');

        store.destroy()
    });

    test('a deferred rejection after form or controller destroy retires cleanly without touching cleared references (#1330)', async () => {
        const destroyForm = form => {
            if (!form.isDestroyed) {
                const cacheKey = Symbol.for('closestController');

                // component.Base caches closestController without invalidating on `form.controller = null`
                form.items?.forEach(item => { delete item[cacheKey] });
                form.destroy()
            }
        };

        for (const mode of ['inline', 'shell']) {
            for (const target of ['form', 'controller']) {
                let releaseDefine,
                    defineCalled = false;

                const
                    accepted      = [],
                    identityReads = [],
                    definePromise = new Promise(resolve => { releaseDefine = resolve }),
                    form          = Neo.create(AddAgentForm, {
                        appName       : 'AgentOSAddAgentFlowTest',
                        bridgeResolver: () => ({
                            ...(mode === 'shell' ? {credentialIngress: 'shell'} : {}),
                            defineAgent          : async () => { defineCalled = true; return definePromise },
                            fleetMemoryCandidates: NO_MEMORY,
                            fleetSeatGitIdentity : async ({id}) => { identityReads.push(id); return {state: 'derived', name: 'Phoebe', email: 'phoebe@example.com'} }
                        })
                    }),
                    controller    = form.controller;

                form.on('agentDefinitionAccepted', data => accepted.push(data.agent));
                await form.readMemory();

                (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
                if (mode === 'inline') {
                    (await form.getField('credential')).value = CREDENTIAL
                } else {
                    expect(form.items.some(item => item.name === 'credential')).toBe(false)
                }
                form.harnessType = 'opencode';

                const submitted = form.onSubmitClick();

                await expect.poll(() => defineCalled).toBe(true);
                expect(form.flowStatus.state).toBe('submitting');

                target === 'form' ? form.destroy() : (form.controller = null);
                releaseDefine({status: 'rejected', reason: 'duplicate handle'});

                await expect(submitted).resolves.toBeUndefined();
                expect(controller.isDestroyed).toBe(true);
                expect(form.flowStatus.state).toBe('submitting');
                expect(accepted).toEqual([]);
                expect(identityReads).toEqual([]);

                destroyForm(form)
            }
        }
    });

    test('a deferred confirmation after form or controller destroy retires cleanly without firing accepted or reading git identity (#1330)', async () => {
        const destroyForm = form => {
            if (!form.isDestroyed) {
                const cacheKey = Symbol.for('closestController');

                form.items?.forEach(item => { delete item[cacheKey] });
                form.destroy()
            }
        };

        for (const mode of ['inline', 'shell']) {
            for (const target of ['form', 'controller']) {
                let releaseDefine,
                    defineCalled = false;

                const
                    accepted      = [],
                    identityReads = [],
                    definePromise = new Promise(resolve => { releaseDefine = resolve }),
                    form          = Neo.create(AddAgentForm, {
                        appName       : 'AgentOSAddAgentFlowTest',
                        bridgeResolver: () => ({
                            ...(mode === 'shell' ? {credentialIngress: 'shell'} : {}),
                            defineAgent          : async () => { defineCalled = true; return definePromise },
                            fleetMemoryCandidates: NO_MEMORY,
                            fleetSeatGitIdentity : async ({id}) => { identityReads.push(id); return {state: 'derived', name: 'Phoebe', email: 'phoebe@example.com'} }
                        })
                    }),
                    controller    = form.controller;

                form.on('agentDefinitionAccepted', data => accepted.push(data.agent));
                await form.readMemory();

                (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
                if (mode === 'inline') {
                    (await form.getField('credential')).value = CREDENTIAL
                }
                form.harnessType = 'opencode';

                const submitted = form.onSubmitClick();

                await expect.poll(() => defineCalled).toBe(true);
                expect(form.flowStatus.state).toBe('submitting');

                target === 'form' ? form.destroy() : (form.controller = null);
                releaseDefine(cleanReadback());

                await expect(submitted).resolves.toBeUndefined();
                expect(controller.isDestroyed).toBe(true);
                expect(form.flowStatus.state).toBe('submitting');
                expect(form.addedAgentId).toBe(target === 'form' ? undefined : null);
                expect(accepted).toEqual([]);
                expect(identityReads).toEqual([]);

                destroyForm(form)
            }
        }
    });

    test('destroying the form or controller inside an agentDefinitionAccepted listener retires finally cleanup and follow-on identity reads (#1330)', async () => {
        const destroyForm = form => {
            if (!form.isDestroyed) {
                const cacheKey = Symbol.for('closestController');

                form.items?.forEach(item => { delete item[cacheKey] });
                form.destroy()
            }
        };

        for (const mode of ['inline', 'shell']) {
            for (const target of ['form', 'controller']) {
                const
                    accepted      = [],
                    identityReads = [],
                    form          = Neo.create(AddAgentForm, {
                        appName       : 'AgentOSAddAgentFlowTest',
                        bridgeResolver: () => ({
                            ...(mode === 'shell' ? {credentialIngress: 'shell'} : {}),
                            defineAgent          : async () => cleanReadback(),
                            fleetMemoryCandidates: NO_MEMORY,
                            fleetSeatGitIdentity : async ({id}) => { identityReads.push(id); return {state: 'derived', name: 'Phoebe', email: 'phoebe@example.com'} }
                        })
                    }),
                    controller    = form.controller;

                form.on('agentDefinitionAccepted', data => {
                    accepted.push(data.agent);
                    target === 'form' ? form.destroy() : (form.controller = null)
                });

                await form.readMemory();
                (await form.getField('githubUsername')).value = 'neo-kimi-phoebe';
                if (mode === 'inline') {
                    (await form.getField('credential')).value = CREDENTIAL
                }
                form.harnessType = 'opencode';

                await expect(form.onSubmitClick()).resolves.toBeUndefined();
                expect(accepted).toEqual([cleanReadback()]);
                expect(controller.isDestroyed).toBe(true);
                expect(form.addedAgentId).toBe(target === 'form' ? undefined : null);
                expect(identityReads).toEqual([]);

                destroyForm(form)
            }
        }
    });

    test('destroying the form while awaiting plane admission or memory discovery retires submission before bridge contact (#1330)', async () => {
        // 1. Destroy while awaiting readPlaneAdmission()
        let releaseProbe,
            probeCalled  = false,
            defineCalled = false;

        const
            probePromise = new Promise(resolve => { releaseProbe = resolve }),
            probeForm    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async () => { defineCalled = true; return cleanReadback() },
                    fleetMemoryCandidates: NO_MEMORY,
                    probePlane           : async () => { probeCalled = true; return probePromise }
                })
            });

        await probeForm.readMemory();
        (await probeForm.getField('githubUsername')).value = 'neo-kimi-phoebe';
        (await probeForm.getField('credential')).value     = CREDENTIAL;
        probeForm.harnessType                              = 'opencode';

        const probeSubmitted = probeForm.onSubmitClick();

        await expect.poll(() => probeCalled).toBe(true);
        probeForm.destroy();
        releaseProbe({identity: {authProvider: 'github', ownerPrincipal: 'owner:conn-1:4242', ownerResolution: null}});

        await expect(probeSubmitted).resolves.toBeUndefined();
        expect(defineCalled).toBe(false);

        // 2. Destroy while awaiting in-flight memoryRead inside onSubmitClick()
        let releaseMemory,
            memoryDefineCalled = false;

        const
            memoryPromise = new Promise(resolve => { releaseMemory = resolve }),
            memoryForm    = Neo.create(AddAgentForm, {
                appName       : 'AgentOSAddAgentFlowTest',
                bridgeResolver: () => ({
                    defineAgent          : async () => { memoryDefineCalled = true; return cleanReadback() },
                    fleetMemoryCandidates: () => memoryPromise
                })
            });

        memoryForm.readMemory();
        (await memoryForm.getField('githubUsername')).value = 'neo-kimi-phoebe';
        (await memoryForm.getField('credential')).value     = CREDENTIAL;
        memoryForm.harnessType                              = 'opencode';

        const memorySubmitted = memoryForm.onSubmitClick();

        memoryForm.destroy();
        releaseMemory(await NO_MEMORY());

        await expect(memorySubmitted).resolves.toBeUndefined();
        expect(memoryDefineCalled).toBe(false)
    });
});
