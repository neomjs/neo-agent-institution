import {setup}          from '../../../../../../setup.mjs';
import {test, expect}   from '@playwright/test';
import Neo              from '../../../../../../../../node_modules/neo.mjs/src/Neo.mjs';
import * as core        from '../../../../../../../../node_modules/neo.mjs/src/core/_export.mjs';
import HarnessGenerations          from '../../../../../../../../apps/agentos/util/HarnessGenerations.mjs';
import CardControlStatus           from '../../../../../../../../apps/agentos/util/CardControlStatus.mjs';
import HarnessGenerationsContainer from '../../../../../../../../apps/agentos/view/fleet/roster/HarnessGenerationsContainer.mjs';
import FleetGrid                   from '../../../../../../../../apps/agentos/view/fleet/roster/Container.mjs';
import FleetRoster                 from '../../../../../../../../apps/agentos/store/FleetRoster.mjs';
import FleetAdmission              from '../../../../../../../../apps/agentos/util/FleetAdmission.mjs';
import TargetBinding               from '../../../../../../../../apps/agentos/util/TargetBinding.mjs';

const appName = 'FleetHarnessGenerationsTest';

setup({
    neoConfig: {
        allowVdomUpdatesInTests: true,
        unitTestMode           : true,
        useDomApiRenderer      : true
    },
    appConfig: {
        isMounted        : () => true,
        name             : appName,
        vnodeInitialising: false
    }
});

const FIXED_NOW = Date.parse('2026-12-05T16:30:00.000Z');

const sampleHealthy = [
    {
        family          : 'antigravity',
        optedIn         : true,
        optInReason     : null,
        state           : 'checked',
        outcome         : 'up-to-date',
        lastCheckAt     : '2026-12-05T16:15:00.000Z',
        candidateVersion: '2.38.0',
        selectedVersion : '2.38.0',
        selected        : {generationId: 'ag-238', shortVersion: '2.38.0', buildVersion: '23800', at: '2026-12-05T12:00:00.000Z', provenAt: '2026-12-05T12:01:00.000Z'},
        reason          : null,
        ledgerError     : null,
        recentRejections: []
    },
    {
        family          : 'claude-desktop',
        optedIn         : true,
        optInReason     : null,
        state           : 'checked',
        outcome         : 'admitted',
        lastCheckAt     : '2026-12-05T16:20:00.000Z',
        candidateVersion: '18.35363.2',
        selectedVersion : '18.35363.2',
        selected        : {generationId: 'cd-18', shortVersion: '18.35363.2', buildVersion: '35363', at: '2026-12-05T16:20:00.000Z', provenAt: '2026-12-05T16:20:30.000Z'},
        reason          : null,
        ledgerError     : null,
        recentRejections: []
    },
    {
        family          : 'codex-desktop',
        optedIn         : true,
        optInReason     : null,
        state           : 'checked',
        outcome         : 'up-to-date',
        lastCheckAt     : '2026-12-05T16:25:00.000Z',
        candidateVersion: '26.1201.41126',
        selectedVersion : '26.1201.41126',
        selected        : {generationId: 'cx-26', shortVersion: '26.1201.41126', buildVersion: '41126', at: '2026-12-04T09:00:00.000Z', provenAt: '2026-12-04T09:01:00.000Z'},
        reason          : null,
        ledgerError     : null,
        recentRejections: []
    }
];

const sampleRejectedAndNotOptedIn = [
    sampleHealthy[0],
    {
        family          : 'claude-desktop',
        optedIn         : true,
        optInReason     : null,
        state           : 'checked',
        outcome         : 'rejected',
        lastCheckAt     : '2026-12-05T16:10:00.000Z',
        candidateVersion: '18.35363.2',
        selectedVersion : '6.6395.1',
        selected        : {generationId: 'cd-6', shortVersion: '6.6395.1', buildVersion: '6395', at: '2026-11-18T10:00:00.000Z', provenAt: '2026-11-18T10:01:00.000Z'},
        reason          : 'probe-refused:app-contract-marker-missing:/Library/Managed Preferences/com.anthropic.claudefordesktop.plist',
        ledgerError     : null,
        recentRejections: [
            {
                id          : 'rej-2',
                shortVersion: '18.35363.2',
                buildVersion: '35363',
                at          : '2026-12-05T16:10:00.000Z',
                reason      : 'probe-refused:app-contract-marker-missing:/Library/Managed Preferences/com.anthropic.claudefordesktop.plist'
            },
            {
                id          : 'rej-1',
                shortVersion: '6.28899.2',
                buildVersion: '28899',
                at          : '2026-11-20T08:00:00.000Z',
                reason      : 'probe-refused:app-contract-marker-missing:/Library/Managed Preferences/com.anthropic.claudefordesktop.plist'
            }
        ]
    },
    {
        family          : 'codex-desktop',
        optedIn         : false,
        optInReason     : 'host-policy-missing:disable-auto-updates',
        state           : 'not-opted-in',
        outcome         : null,
        lastCheckAt     : null,
        candidateVersion: null,
        selectedVersion : '26.1201.41126',
        selected        : {generationId: 'cx-26', shortVersion: '26.1201.41126', buildVersion: '41126', at: '2026-12-01T10:00:00.000Z', provenAt: null},
        reason          : 'host-policy-missing:disable-auto-updates',
        ledgerError     : null,
        recentRejections: []
    }
];

test.describe('AgentOS.view.fleet.roster.HarnessGenerationsContainer', () => {
    let panel, grid, store;

    test.afterEach(() => {
        panel?.destroy();
        grid?.destroy();
        store?.destroy();
        panel = grid = store = null
    });

    test('stays hidden while cold and renders explicit unsupported fallback on older Brains', () => {
        panel = Neo.create(HarnessGenerationsContainer, {
            appName,
            harnessGenerations: HarnessGenerations.blankEnvelope(),
            now               : FIXED_NOW
        });

        expect(panel.hidden).toBe(true);

        panel.harnessGenerations = HarnessGenerations.envelopeOf(null);

        expect(panel.hidden).toBe(false);
        expect(panel.cls).toContain('is-unsupported');
        expect(JSON.stringify(panel.getReference('harness-chips').vdom)).toContain('unavailable on this Brain runtime');
        expect(panel.getReference('harness-toggle').hidden).toBe(true);
        expect(panel.getReference('harness-callout').hidden).toBe(true);
        expect(panel.getReference('harness-details').hidden).toBe(true)
    });

    test('renders healthy families as a compact summary bar with expandable details and ownership hint', () => {
        panel = Neo.create(HarnessGenerationsContainer, {
            appName,
            harnessGenerations: HarnessGenerations.envelopeOf(sampleHealthy),
            now               : FIXED_NOW
        });

        expect(panel.hidden).toBe(false);
        expect(panel.cls).not.toContain('is-degraded');
        expect(panel.getReference('harness-callout').hidden).toBe(true);
        expect(panel.getReference('harness-details').hidden).toBe(true);

        const chipsText = JSON.stringify(panel.getReference('harness-chips').vdom);

        expect(chipsText).toContain('Antigravity 2.38.0');
        expect(chipsText).toContain('Claude Desktop 18.35363.2');
        expect(chipsText).toContain('Codex 26.1201.41126');

        const toggle = panel.getReference('harness-toggle');

        expect(toggle.hidden).toBe(false);
        expect(toggle.text).toBe('Details');

        panel.onToggleDetailsClick();

        expect(panel.getReference('harness-details').hidden).toBe(false);
        expect(toggle.text).toBe('Hide details');
        expect(panel.getReference('ownership-hint').text).toContain('/Applications/*.app');

        const listVdom = JSON.stringify(panel.getReference('generation-list').vdom);

        expect(listVdom).toContain('Antigravity');
        expect(listVdom).toContain('2.38.0');
        expect(listVdom).toContain('15m ago');
        expect(listVdom).toContain('2026-12-05T16:15:00.000Z')
    });

    test('surfaces rejected candidates prominently with named refusal code, recent rejections, and not-opted-in gate', () => {
        panel = Neo.create(HarnessGenerationsContainer, {
            appName,
            harnessGenerations: HarnessGenerations.envelopeOf(sampleRejectedAndNotOptedIn),
            now               : FIXED_NOW
        });

        expect(panel.hidden).toBe(false);
        expect(panel.cls).toContain('is-degraded');

        const callout = panel.getReference('harness-callout');

        expect(callout.hidden).toBe(false);
        expect(callout.text).toContain('⚠ Claude Desktop rejected 18.35363.2');
        expect(callout.text).toContain('probe-refused:app-contract-marker-missing:/Library/Managed Preferences/com.anthropic.claudefordesktop.plist');

        // Callout stays immediately visible while details stay collapsed by default so roster cards keep room
        expect(panel.getReference('harness-details').hidden).toBe(true);
        expect(panel.getReference('harness-toggle').text).toBe('Details');

        // Expanding details reveals full family cards, recent rejections, and not-opted-in gate
        panel.onToggleDetailsClick();

        expect(panel.getReference('harness-details').hidden).toBe(false);
        expect(panel.getReference('harness-toggle').text).toBe('Hide details');

        const listVdom = JSON.stringify(panel.getReference('generation-list').vdom);

        expect(listVdom).toContain('6.6395.1');
        expect(listVdom).toContain('18.35363.2');
        expect(listVdom).toContain('6.28899.2');
        expect(listVdom).toContain('Recent rejections');
        expect(listVdom).toContain('not opted in');
        expect(listVdom).toContain('host-policy-missing:disable-auto-updates');

        // Explicit operator collapse hides the details drawer while keeping the top warning callout visible
        panel.onToggleDetailsClick();

        expect(panel.getReference('harness-details').hidden).toBe(true);
        expect(panel.getReference('harness-callout').hidden).toBe(false)
    });

    test('handles failed and unavailable ledgers plus literal text safety without HTML injection', () => {
        const hostileReason = 'ledger-invalid:<img src=x onerror=alert(1)>';

        panel = Neo.create(HarnessGenerationsContainer, {
            appName,
            harnessGenerations: HarnessGenerations.envelopeOf([{
                family          : 'claude-desktop',
                optedIn         : true,
                optInReason     : null,
                state           : 'unavailable',
                outcome         : null,
                lastCheckAt     : null,
                candidateVersion: null,
                selectedVersion : null,
                selected        : null,
                reason          : null,
                ledgerError     : hostileReason,
                recentRejections: []
            }]),
            now               : FIXED_NOW
        });

        expect(panel.cls).toContain('is-degraded');
        expect(panel.getReference('harness-callout').text).toContain(hostileReason);

        const listVdom = panel.getReference('generation-list').vdom;

        expect(JSON.stringify(listVdom)).not.toContain('"html":');
        expect(JSON.stringify(listVdom)).toContain(hostileReason)
    });

    test('FleetGrid forwards harnessGenerations and FleetAdmission / TargetBinding preserve profile isolation', () => {
        store = Neo.create(FleetRoster, {data: []});
        grid  = Neo.create(FleetGrid, {
            appName,
            harnessGenerations: HarnessGenerations.envelopeOf(sampleHealthy),
            store
        });

        const child = grid.getReference('harness-generations');

        expect(child.hidden).toBe(false);
        expect(child.generationStore.count).toBe(3);

        const published = [];
        const fakeOwner = {
            component                 : {
                getAgentDetailPane    : () => null,
                getCatchUpPane        : () => null,
                getOperatorMailboxPane: () => null,
                getStateProvider      : () => null
            },
            getReference              : () => null,
            publishConnection         : (_surface, payload) => published.push(payload.data),
            reconcileRoster           : () => {},
            reconcileSelection        : () => {},
            resolveFleetRosterStore   : () => store,
            rosterProfileId           : null,
            rosterWired               : false
        };

        FleetAdmission.admitRoster(fakeOwner, {
            harnessGenerations: sampleRejectedAndNotOptedIn,
            profileId         : 'profile-a',
            rows              : []
        });

        expect(published.at(-1).harnessGenerations.state).toBe('live');
        expect(HarnessGenerations.hasAttention(published.at(-1).harnessGenerations)).toBe(true);

        // Retiring for another profile resets harnessGenerations back to cold
        TargetBinding.retireRoster(fakeOwner, {grid: null, profileId: 'profile-b', store});

        expect(published.at(-1).harnessGenerations).toEqual({entries: [], state: 'cold'});

        // Older Brain omitting harnessGenerations lands explicit unsupported state
        FleetAdmission.admitRoster(fakeOwner, {
            profileId: 'profile-b',
            rows     : []
        });

        expect(published.at(-1).harnessGenerations).toEqual({entries: [], state: 'unsupported'})
    });

    test('HarnessGenerations.seatDrift and seatSummary report drift only for running seats behind selected', () => {
        const driftedRunning = {
            state                    : 'ok',
            harnessGeneration        : {generationId: 'gen-1', shortVersion: '6.6395.1', buildVersion: '6395'},
            selectedHarnessGeneration: {generationId: 'gen-2', shortVersion: '18.35363.2', buildVersion: '35363'},
            harnessUpdateAvailable   : true
        };

        expect(HarnessGenerations.seatDrift(driftedRunning)).toMatchObject({
            text: 'running 6.6395.1 · 18.35363.2 ready on restart'
        });
        expect(HarnessGenerations.seatSummary(driftedRunning)).toMatchObject({
            drifted: true,
            hidden : false,
            text   : 'Harness: running 6.6395.1 · 18.35363.2 ready on restart. Restart this seat to adopt the selected generation.'
        });

        // Stopped seat never reports false running drift
        const stopped = {...driftedRunning, state: 'off', harnessGeneration: null, harnessUpdateAvailable: false};

        expect(HarnessGenerations.seatDrift(stopped)).toBeNull();
        expect(HarnessGenerations.seatSummary(stopped)).toEqual({
            drifted: false,
            hidden : false,
            stale  : false,
            text   : 'Harness: next managed Start uses 18.35363.2.'
        });

        // Current running seat shows current without drift
        const current = {
            state                    : 'ok',
            harnessGeneration        : {generationId: 'gen-2', shortVersion: '18.35363.2'},
            selectedHarnessGeneration: {generationId: 'gen-2', shortVersion: '18.35363.2'},
            harnessUpdateAvailable   : false
        };

        expect(HarnessGenerations.seatDrift(current)).toBeNull();
        expect(HarnessGenerations.seatSummary(current)).toEqual({
            drifted: false,
            hidden : false,
            stale  : false,
            text   : 'Harness: running 18.35363.2 (current).'
        })
    });

    test('gives current family state (not-opted-in, ledger unavailable, failed) precedence over cached rejected outcome while preserving history', () => {
        const
            priorRejection = {
                id          : 'rej-old',
                shortVersion: '18.35363.2',
                buildVersion: '35363',
                at          : '2026-12-05T15:00:00.000Z',
                reason      : 'probe-refused:app-contract-marker-missing'
            },
            entries = [
                // Opted-out after a prior rejected check: Brain preserves outcome:'rejected' + candidateVersion + recentRejections,
                // while state becomes 'not-opted-in' and reason becomes optInReason.
                {
                    family          : 'codex-desktop',
                    optedIn         : false,
                    optInReason     : 'host-policy-missing:disable-auto-updates',
                    state           : 'not-opted-in',
                    outcome         : 'rejected',
                    lastCheckAt     : '2026-12-05T15:00:00.000Z',
                    candidateVersion: '18.35363.2',
                    selectedVersion : '26.1201.41126',
                    selected        : {generationId: 'cx-26', shortVersion: '26.1201.41126'},
                    reason          : 'host-policy-missing:disable-auto-updates',
                    ledgerError     : null,
                    recentRejections: [priorRejection]
                },
                // Ledger failure after a prior rejected check: state becomes 'unavailable' with ledgerError.
                {
                    family          : 'antigravity',
                    optedIn         : true,
                    optInReason     : null,
                    state           : 'unavailable',
                    outcome         : 'rejected',
                    lastCheckAt     : '2026-12-05T15:00:00.000Z',
                    candidateVersion: '2.39.0',
                    selectedVersion : null,
                    selected        : null,
                    reason          : 'ledger-corrupt',
                    ledgerError     : 'ledger-corrupt',
                    recentRejections: [priorRejection]
                },
                // Active checked rejection positive control remains prominently rejected
                {
                    family          : 'claude-desktop',
                    optedIn         : true,
                    optInReason     : null,
                    state           : 'checked',
                    outcome         : 'rejected',
                    lastCheckAt     : '2026-12-05T16:10:00.000Z',
                    candidateVersion: '18.35363.2',
                    selectedVersion : '6.6395.1',
                    selected        : {generationId: 'cd-6', shortVersion: '6.6395.1'},
                    reason          : 'probe-refused:app-contract-marker-missing',
                    ledgerError     : null,
                    recentRejections: [priorRejection]
                }
            ],
            normalized = HarnessGenerations.normalizeEntries(entries),
            byFamily   = Object.fromEntries(normalized.map(item => [item.family, item]));

        // Opt-out overrides cached rejection and never attaches host-policy reason to a rejection badge
        expect(byFamily['codex-desktop']).toMatchObject({
            attention       : false,
            badge           : 'not opted in',
            candidateVersion: '18.35363.2',
            outcome         : 'rejected',
            statusReason    : 'host-policy-missing:disable-auto-updates',
            tone            : 'quiet'
        });
        expect(byFamily['codex-desktop'].recentRejections).toHaveLength(1);

        // Ledger failure overrides cached rejection and names unavailable + ledgerError
        expect(byFamily['antigravity']).toMatchObject({
            attention       : true,
            badge           : 'unavailable',
            candidateVersion: '2.39.0',
            outcome         : 'rejected',
            statusReason    : 'ledger-corrupt',
            tone            : 'bad'
        });
        expect(byFamily['antigravity'].recentRejections).toHaveLength(1);

        // Active checked rejection positive control stays rejected
        expect(byFamily['claude-desktop']).toMatchObject({
            attention   : true,
            badge       : 'rejected',
            statusReason: 'probe-refused:app-contract-marker-missing',
            tone        : 'bad'
        });

        panel = Neo.create(HarnessGenerationsContainer, {
            appName,
            harnessGenerations: HarnessGenerations.envelopeOf(entries),
            now               : FIXED_NOW
        });

        const calloutText = panel.getReference('harness-callout').text;

        expect(calloutText).toContain('⚠ Antigravity unavailable · ledger-corrupt');
        expect(calloutText).toContain('⚠ Claude Desktop rejected 18.35363.2 · probe-refused:app-contract-marker-missing');
        expect(calloutText).not.toContain('Codex rejected');

        // Expanding details shows preserved prior candidate and rejection history beside the current state
        panel.onToggleDetailsClick();
        const listVdom = JSON.stringify(panel.getReference('generation-list').vdom);

        expect(listVdom).toContain('Prior candidate');
        expect(listVdom).toContain('18.35363.2 (rejected)');
        expect(listVdom).toContain('2.39.0 (rejected)');
        expect(listVdom).toContain('Host gate: host-policy-missing:disable-auto-updates');
        expect(listVdom).toContain('Recent rejections')
    });

    test('qualifies retained harness generations and seat drift as last reported when the same-profile roster turns stale and clears on recovery', () => {
        store = Neo.create(FleetRoster, {data: []});
        grid  = Neo.create(FleetGrid, {
            appName,
            adapterState      : 'live',
            harnessGenerations: HarnessGenerations.envelopeOf(sampleRejectedAndNotOptedIn),
            store
        });

        const
            child   = grid.getReference('harness-generations'),
            stale   = () => child.getReference('harness-stale'),
            callout = () => child.getReference('harness-callout');

        expect(child.cls).not.toContain('is-stale');
        expect(stale().hidden).toBe(true);
        expect(callout().text).not.toContain('Last reported (stale):');

        // Same-profile roster refresh failure turns adapterState stale while retaining last-known entries
        grid.adapterState = 'stale';

        expect(child.adapterState).toBe('stale');
        expect(child.cls).toContain('is-stale');
        expect(stale().hidden).toBe(false);
        expect(stale().text).toBe('last reported · stale');
        expect(callout().text).toContain('Last reported (stale): ⚠ Claude Desktop rejected 18.35363.2');
        expect(JSON.stringify(child.getReference('harness-chips').vdom)).toContain('Last reported (roster stale).');

        // Recovery clears stale qualification immediately
        grid.adapterState = 'live';

        expect(child.cls).not.toContain('is-stale');
        expect(stale().hidden).toBe(true);
        expect(callout().text).not.toContain('Last reported (stale):');

        // Seat card and detail summary qualify drift and clear actionable restart readiness while stale
        const driftedRunning = {
            state                    : 'ok',
            harnessGeneration        : {generationId: 'gen-1', shortVersion: '6.6395.1', buildVersion: '6395'},
            selectedHarnessGeneration: {generationId: 'gen-2', shortVersion: '18.35363.2', buildVersion: '35363'},
            harnessUpdateAvailable   : true
        };

        const staleCard = CardControlStatus.resolve({
            record       : driftedRunning,
            recordState  : 'ok',
            resolved     : {state: 'ok'},
            sources      : {runtime: {state: 'wired', confidence: 'observed'}},
            rosterState  : 'stale',
            disabled     : false,
            pendingAction: null,
            controlReason: null,
            preparation  : null,
            cancel       : null,
            exitLine     : null,
            now          : FIXED_NOW
        });

        expect(staleCard.text).toBe('last reported 6.6395.1 · selected 18.35363.2 (stale)');
        expect(staleCard.restartTitle).toBeNull();
        expect(staleCard.cls).toContain('is-harness-drift');
        expect(staleCard.cls).toContain('is-stale');

        const staleSummary = HarnessGenerations.seatSummary(driftedRunning, {rosterState: 'stale', wired: true});

        expect(staleSummary).toEqual({
            drifted: false,
            hidden : false,
            stale  : true,
            text   : 'Harness (last reported, stale): running 6.6395.1; selected 18.35363.2. Waiting for a fresh roster answer before confirming restart readiness.'
        });

        const recoveredSummary = HarnessGenerations.seatSummary(driftedRunning, {rosterState: 'live', wired: true});

        expect(recoveredSummary.drifted).toBe(true);
        expect(recoveredSummary.stale).toBe(false);
        expect(recoveredSummary.text).toContain('ready on restart')
    })
});
