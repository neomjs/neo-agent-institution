import Model from '../../../node_modules/neo.mjs/src/data/Model.mjs';

/**
 * @class AgentOS.model.FleetAgent
 * @extends Neo.data.Model
 *
 * @summary The cockpit fleet-roster record contract: one row per resident, keyed by the durable
 * `agentId`. The `fields` array IS the card's data contract — display state (`displayName`,
 * `avatarUrl`, `engineTag`, `family`, `laneLine`, `laneClaimedAt`), the roster-DTO tri-state truths (`launchable`,
 * `openLaneCount`, `participationStatus` with its reason, date and read, `launchRefusal` — stamped Brain-side,
 * null = not stamped, never guessed),
 * session `state` (what the resident is doing now, never identity), per-source `sources`
 * provenance, and the B4/C2 lifecycle-control seam (`pendingAction`, `controlReason`) all live on
 * the record, so one Store of these records is the per-row reactive layer for the whole fleet
 * view. Sibling of {@link AgentOS.model.AgentDefinition}
 * (the credential-side definition shape); this model carries no credential field by design.
 */
class FleetAgent extends Model {
    static config = {
        /**
         * @member {String} className='AgentOS.model.FleetAgent'
         * @protected
         */
        className: 'AgentOS.model.FleetAgent',
        /**
         * The durable identity — the one field that is never presentation and never re-keys.
         * @member {String} keyProperty='agentId'
         * @reactive
         */
        keyProperty: 'agentId',
        /**
         * @member {Object[]} fields
         */
        fields: [{
            name: 'agentId',
            type: 'String'
        }, {
            name: 'avatarUrl',
            type: 'String'
        }, {
            // The resident's mailbox identity authority (the GitHub username the AgentIdentity node
            // id derives from). Distinct from `agentId`, which is the Fleet registry key: a mailbox
            // subject is `@neo-opus-vega` while the registry key may be `vega`, and for custom /
            // multi-instance residents they need not correspond. Typeless so `null` survives — a
            // resident with no identity authority is honestly unverifiable, never implicitly matched.
            name: 'githubUsername'
        }, {
            // {action, kind, reason} of the last reject / unauthorized / timeout, written by the
            // C2 adapter, or {action: 'stop', kind: 'cleanup', reason} mapped from an unresolved
            // helper cleanup; null when no terminal reason is showing
            name        : 'controlReason',
            type        : 'Object',
            defaultValue: null
        }, {
            // true when stop() cleared the supervised process and lease, ran helper cleanup, and
            // one or more seat-owned helpers did not exit or the helper proof could not be made
            // (an ambiguous identity, an unreadable process table); Start re-checks helper cleanup
            name        : 'cleanupUnresolved',
            type        : 'Boolean',
            defaultValue: false
        }, {
            // the launch seam's per-family auth mode ('marker' | 'in-app'), stamped Brain-side on
            // the roster row; null = not read back / unlaunchable — tri-state, never guessed
            name        : 'authMode',
            defaultValue: null
        }, {
            // true when a running ACP seat is currently waiting for login/authentication; null = unknown
            name        : 'authRequired',
            defaultValue: null
        }, {
            // count of open ACP permission questions waiting for a person's decision; null/0 hides the card chip
            name        : 'pendingPermissionCount',
            type        : 'Integer',
            defaultValue: null
        }, {
            name: 'displayName',
            type: 'String'
        }, {
            name: 'engineTag',
            type: 'String'
        }, {
            name: 'family',
            type: 'String'
        }, {
            name: 'laneLine',
            type: 'String'
        }, {
            // The lane claim's roster-source instant; null means the row has no claim timestamp.
            name        : 'laneClaimedAt',
            type        : 'String',
            defaultValue: null
        }, {
            // The S2 wake telltale axis: the roster row's `{source, state, confidence, reason?}`
            // observation, where `state` is `on | off | suppressed | unknown`. Typeless so the
            // assembler's own shape survives untouched — the view must never re-derive this axis,
            // because `unknown` is a fact the PRODUCER emits (null resolver, unreadable source, or
            // an unwired producer) and a view that computed its own `unknown` could not tell "we
            // looked and cannot see" from "we never asked". null = the row carried no wake object.
            name        : 'wake',
            defaultValue: null
        }, {
            // The S2 throttle telltale axis, same contract as `wake`: `none | overage |
            // rate-limited | unknown`. Orthogonal to wake and never collapsed into one enum — the
            // incident this answers had both at once (wake hand-disabled AND a session rate limit),
            // and a single enum can only report one of them.
            name        : 'throttle',
            defaultValue: null
        }, {
            // The presence axis, same passthrough contract as `wake`/`throttle`: the
            // roster row's `{source, state, confidence, lastSeenAt, reason?, validationState?,
            // since?, beacon?}` observation, where `state` is the plane's who_is_online band embryo
            // (`online | idle | dark | benched | neverConnected | unknown`). The THIRD independent
            // signal — presence-fresh ≠ wake-route-healthy ≠ identity-bound — and the view never
            // re-derives or fuses it. `validationState`/`since` are the provider's validation
            // provenance (`stale-validated` + its onset): passed through verbatim for the card to
            // PROJECT — never inferred, latched, or mutated downstream (the validation-provenance contract). `beacon` is the
            // producer's turn-presence facet (`fresh | stale | absent | unobserved`) — the fact the
            // band folds in; the card words `absent` / `stale` beside an active band, and a row
            // without the field is an older Brain: no word, never a guess.
            name        : 'presence',
            defaultValue: null
        }, {
            // Intentional seat sleep projection (`{wakeAt, wakeEarly, since, reason, source}`),
            // normalized from `row.sleep` or legacy `who_is_online.asleep` maps (`AgentOS.util.SeatSleep`).
            // Orthogonal to presence/session state: null = awake or unobserved.
            name        : 'sleep',
            defaultValue: null
        }, {
            // The seat's session rotation, as the producer answered it: `fleetWakeRoutes` `seats[].rotation`,
            // the decision on its newest sunset receipt ({@link AgentOS.util.SessionRotation}). The roster read
            // does not carry it; the cockpit writes it from the wake-routes read. null = no answer yet.
            name        : 'rotation',
            defaultValue: null
        }, {
            // the launch seam's derived launchability truth (a launch template exists for the
            // family), stamped Brain-side on the roster row; tri-state — true / false / null
            // (not read back yet) — so the field carries no type coercion
            name        : 'launchable',
            defaultValue: null
        }, {
            // the seat's harness family key as the registry holds it (`claude-desktop`,
            // `codex-desktop`, `claude-code`, …), passed through from the roster DTO; tri-state —
            // null = the row carried none — so a card never infers a harness from a display fact
            name        : 'harnessType',
            defaultValue: null
        }, {
            // the seat's working repository as the Fleet derived it before any launch
            // (`repoStatus.repoSlug` / `repoStatus.repoPath` on the roster DTO). The path is what a
            // Claude Desktop seat's operator must open in the Code tab, since that Desktop cannot be
            // launched into a folder. Tri-state: null = no repository configured or no repo status
            // on the row — the card renders no line then, never a placeholder
            name        : 'repoSlug',
            defaultValue: null
        }, {
            name        : 'repoPath',
            defaultValue: null
        }, {
            // The working checkout's filesystem observation; additional repositories use repoOutcomes.
            name        : 'repoStatus',
            defaultValue: null
        }, {
            // the last start's outcome for each of the seat's other repositories,
            // `[{repoSlug, state: 'prepared' | 'failed', reason?}]`, kept on the Fleet's launch record
            // (the roster DTO's `repoOutcomes`), so it outlives a roster read and an app reload. A new
            // start replaces it. Null = no start yet, or a Brain that does not report it
            name        : 'repoOutcomes',
            defaultValue: null
        }, {
            // each checkout's dependency row, `[{repoSlug, state, reason?}]`, from the latest start that reached its
            // install (the roster DTO's `dependencyOutcomes`; see AgentOS.util.SeatDependencies): live while that
            // start is pending, final after it. Null = no start has reported one, or a Brain that does not report
            // it: unknown, never ready
            name        : 'dependencyOutcomes',
            defaultValue: null
        }, {
            // the commit identity the last start resolved, a refused start's included
            // (`{state, name?, email?, reason?}`, the roster DTO's `gitIdentity`), so the card can say a
            // refused start was about the identity. Null = no start yet, or a Brain that does not report it
            name        : 'gitIdentity',
            defaultValue: null
        }, {
            // what the last start found of the seat's declared model in its harness's catalog
            // (`{state, model, reasoningEffort, reason}`, the roster DTO's `seatModel`), so the card can say a
            // refused start was about the model. Null = no start read a catalog, or a Brain that does not report it
            name        : 'seatModel',
            defaultValue: null
        }, {
            // what a seat's config files are set to now, the roster DTO's `harnessSettings`: a Codex seat's
            // `{model, reasoningEffort}`, a Claude seat's `{compactWindow, compactWindowDefault}`. Configured state,
            // never what a chat runs on. Null for every other family, and from a Brain that does not report it
            name        : 'harnessSettings',
            defaultValue: null
        }, {
            // where a running Claude Desktop seat's current session opened and where its next session will open,
            // against its checkout (`{state, expected, observed?, reason?, next?: {state, observed?, reason?}}`,
            // the roster DTO's `sessionFolder`; see AgentOS.util.SeatSessionFolder). Null for every other row,
            // and from a Brain that does not report it; older Brains omit `next`
            name        : 'sessionFolder',
            defaultValue: null
        }, {
            // why a supervised seat exited without a Stop from Fleet Manager
            // (`{state: 'harness-update'|'unknown', exitedAt, logPath?, matchedLine?, reason?}`, see
            // AgentOS.util.SeatExitReason). Null for intentional Stops, running seats, and older Brains
            name        : 'exitReason',
            defaultValue: null
        }, {
            // Issuer-owned native MCP generation and bounded audit; null before a producer answers.
            // Admission describes new children, never tool connectivity.
            name        : 'launchAdmission',
            defaultValue: null
        }, {
            // Positive setup capability from the connected Fleet; null on older or unavailable backends.
            name        : 'nativeWakeSetup',
            defaultValue: null
        }, {
            // Typed local outcome for the last explicit setup attempt; the view owns its wording.
            name        : 'nativeWakeOutcome',
            defaultValue: null
        }, {
            // Launch the local outcome describes; a later process must not inherit its feedback.
            name        : 'nativeWakeOutcomeStartedAt',
            defaultValue: null
        }, {
            // The original Start's generation and held/released/unknown pin, never inferred from installed state.
            name        : 'runtimeGeneration',
            defaultValue: null
        }, {
            // The connected Fleet's observation of the installer-owned package slot, separate from its boot selection.
            name        : 'installedGeneration',
            defaultValue: null
        }, {
            // The connected Fleet's verified boot runtime selected for the next provisioned Start.
            name        : 'nextRuntimeGeneration',
            defaultValue: null
        }, {
            // The running seat's pinned harness generation ({generationId, shortVersion, buildVersion}); null when stopped or omitted by an older Brain.
            name        : 'harnessGeneration',
            defaultValue: null
        }, {
            // The family's admitted harness generation selected for the next managed Start; null when not using admitted generations or omitted.
            name        : 'selectedHarnessGeneration',
            defaultValue: null
        }, {
            // True when the running seat's pinned harness generation lags its family's selected generation.
            name        : 'harnessUpdateAvailable',
            type        : 'Boolean',
            defaultValue: false
        }, {
            // Monitor-anchored explicit window place (`{displayUuid, rect, setAt}`), projected by the
            // Fleet roster for managed desktop-harness seats; null when unset or omitted by older Brains.
            name        : 'windowTarget',
            defaultValue: null
        }, {
            // Latest observed native window placement outcome (`{state, reason, source, rect, at, displayUuid}`),
            // projected by the Fleet roster; null when none has settled or omitted by older Brains.
            name        : 'windowPlacement',
            defaultValue: null
        }, {
            // Current public MCP intent from the same roster DTO; null means not read, while
            // mcpServers:null inside a present snapshot follows the canonical catalog defaults.
            name        : 'mcpSettings',
            defaultValue: null
        }, {
            // open assigned lanes for the resident (measured density evidence: 7–17 per active
            // agent — one lane line cannot carry that truth, the count badge can). Owned by the
            // roster DTO end-to-end (assembler stamp → mapRosterRow → this record → the badge);
            // tri-state like `launchable`: null = no enricher has stamped a count, and the card
            // renders NO badge then, never a fake 0
            name        : 'openLaneCount',
            type        : 'Integer',
            defaultValue: null
        }, {
            // the pull requests whose next action this seat holds, from the cockpit's open-work read
            // (`AgentOS.util.OpenWorkSeat.summarize`: `{count, worst, stale, observedAt}`), stamped at
            // roster admission and re-stamped on every open-work answer; typeless so `null` survives —
            // null = nothing held or the read cannot say, and the card renders NO chip then
            name        : 'openWork',
            defaultValue: null
        }, {
            // the same answer's rows for the Agent Detail's Pull requests pane
            // (`AgentOS.util.OpenWorkSeat.held`: `{rows, stale, observedAt}`), written beside `openWork`;
            // typeless so `null` survives — null = the read has not answered, an empty `rows` = it
            // answered and the seat holds nothing
            name        : 'openWorkHeld',
            defaultValue: null
        }, {
            // ISO-8601 observation instant of the open-work answer that produced `openWorkCredentialRefusal`
            // and `tokenExpiresAt`; compared against `credentialReplacedAt` so pre-replacement answers retire
            name        : 'openWorkCredentialObservedAt',
            defaultValue: null
        }, {
            // per-seat forge credential refusal from `fleetOpenWork.seats[id].credentialRefusal`
            // (`{surface: 'forge', verdict: 'refused', cause, status, reason}`), read regardless of envelope state
            name        : 'openWorkCredentialRefusal',
            defaultValue: null
        }, {
            // ISO-8601 GitHub PAT expiration timestamp from `fleetOpenWork.seats[id].tokenExpiresAt`,
            // read regardless of envelope state; `null` when the token has no expiry or is unread
            name        : 'tokenExpiresAt',
            defaultValue: null
        }, {
            // producer-foreign ISO-8601 instant of the latest in-cockpit `replaceSeatCredential` success;
            // retires earlier open-work credential observations even if the held snapshot is re-projected
            name        : 'credentialReplacedAt',
            defaultValue: null
        }, {
            // the newest attributable per-agent activity instant (ISO string), stamped Brain-side
            // by the cockpit DTO assembler (activity-event fold merged with the presence
            // producer's lastSeenAt) and passed through whole — the roster's recency sort axis.
            // Tri-state like `openLaneCount`: null = no attributable instant, and the sorter's
            // native null handling places such rows LAST — never a fabricated age, never
            // view-derived (a client-side fold would be a second truth the producer cannot correct)
            name        : 'lastActivityAt',
            defaultValue: null
        }, {
            // the AUTHORITATIVE swarm-participation fact from the seat's identity node ('active' |
            // 'operator_benched' | 'temporarily_unreachable'), read Brain-side from the presence report;
            // typeless so null (no node, a read that did not answer, not stamped) survives — fleet-level
            // eligibility excludes any KNOWN non-active status before a lifecycle write, and
            // `participationRead` tells an unanswered read from no node
            name        : 'participationStatus',
            defaultValue: null
        }, {
            // the operator's reason and date (ISO) for that status, as the identity node records them;
            // null = none recorded, or a Brain that does not report them
            name        : 'participationReason',
            defaultValue: null
        }, {
            name        : 'participationSince',
            defaultValue: null
        }, {
            // whether the node's read answered: `{state: 'read'}`, or `{state: 'unread', reason}`, which leaves
            // the status null without meaning "no node". Null from a Brain that does not report it
            name        : 'participationRead',
            defaultValue: null
        }, {
            // why the Fleet's Start refuses the seat, in its own words; null = it may start
            name        : 'launchRefusal',
            defaultValue: null
        }, {
            // the verb whose lifecycle round-trip is in flight, written by the C2 adapter;
            // null when settled
            name        : 'pendingAction',
            type        : 'String',
            defaultValue: null
        }, {
            // session state — what the resident is doing NOW (`ok` · `idle` · `wedged` ·
            // `limited` · `off`), never identity
            name        : 'state',
            type        : 'String',
            defaultValue: 'off'
        }, {
            // The roster's rank tier DERIVED from `state` — the default sort's leading axis,
            // expressed as a calculated field so "online first" is a plain store sorter instead of
            // a render-time partition. The derivation itself lives in {@link #tierRankFor}: a
            // calculated field exists on RECORDS only, and the engine's unfiltered projection
            // (`allItems`) carries a batch as raw rows until something hydrates them — a raw row
            // has no calculated field to sort on — so the fold predicate derives the tier from
            // `state` itself, the one field every row shape carries.
            name     : 'tierRank',
            calculate: data => FleetAgent.tierRankFor(data.state)
        }, {
            // normalized `fleetCockpitStatus.rows[*].sources`: roster / repoStatus / runtime
            // provenance. Replaced as one Object on each snapshot so Store recordChange remains
            // the single reactive path; no nested per-card state layer.
            name        : 'sources',
            type        : 'Object',
            defaultValue: null
        }]
    }

    /**
     * @summary The one derivation of a resident's rank tier from its session `state`: 0 = online
     * (present and engaged: working, wedged or rate-limited — a wedged agent is a thing the operator
     * must SEE, never calm background), 1 = idle (the calm middle, the collapsible tier), 2 = the
     * tail (benched / offline / unknown-guest). The `tierRank` field calculates through it, and the
     * roster's fold predicate reads it directly, so a raw row and its record answer the same tier.
     * @param {String} state The session state (`ok` · `wedged` · `limited` · `idle` · `off` · other).
     * @returns {Number} 0, 1 or 2
     */
    static tierRankFor(state) {
        return (state === 'ok' || state === 'wedged' || state === 'limited') ? 0 : state === 'idle' ? 1 : 2
    }
}

export default Neo.setupClass(FleetAgent);
