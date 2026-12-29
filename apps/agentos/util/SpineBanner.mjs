import Base         from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import PlaneVerdict from './PlaneVerdict.mjs';
import ViewerTime   from './ViewerTime.mjs';

/**
 * @module apps/agentos/util/SpineBanner
 * @summary The cockpit's per-SPINE honesty line: derives ONE shell-level status from the
 * owner-held surface truths, so the surface names WHY it shows static (derived, offline) or
 * last-known data instead of failing silent. Render-only over existing truth — this module
 * produces no probes.
 *
 * Precedence: a `cold` GRID (no source has answered the roster) beats `daemon` (a Brain
 * daemon down) beats `stale` on either surface (reachable but degraded) beats a `cold` STREAM
 * under a live roster (the feed is pending; the roster is provably live) beats `live`. A fully
 * live spine renders NOTHING — nominal earns zero pixels, the same exception-based discipline the
 * cards follow. Per-AGENT truth (wake/throttle telltales) is a different surface. The banner keeps
 * to TRANSPORT verdicts: what the roster or the feed holds is each surface's own word (the roster's
 * "not answered yet" and its empty CTA, the feed's "no activity yet").
 *
 * **A verdict may only speak for the surface that produced it.** The cold family's copy
 * makes SERVER claims ("Fleet server offline"), so only a cold GRID may enter it: with the roster
 * live on screen, a cold activity stream
 * rendering that copy was the module's own documented lie class in its third instance — observed
 * live over a wire-fed 9-agent roster with real presence bands. The stream's own verdict names
 * the stream, states the roster fact that falsifies the old copy, and ranks BELOW the daemon line
 * (a dead daemon is usually why a feed never went live — same diagnosis-over-symptom rule as
 * `stale`).
 *
 * ## Why daemon health joins a line that used to speak only for the transport
 *
 * The shell spec requires that a daemon going down surfaces as a tray-state change **plus ONE
 * cockpit banner with the diagnosis pointer — never a popup storm**. "One banner" is the whole
 * requirement, so a second banner component would violate the spec it was added to satisfy. This
 * line is the cockpit's single honesty surface, so daemon health belongs here, following the same
 * per-surface-reason discipline as the other two rather than as a special case.
 *
 * **A dead daemon outranks a stale feed because it usually CAUSES one.** Reporting "feed degraded"
 * while a daemon is down names the symptom and drops the diagnosis, which is precisely the pointer
 * the spec asks for. It sits below `cold` because an unreachable transport cannot have answered a
 * daemon-status pull in the first place — the two are near-exclusive, and when the server is silent
 * "start the server" is the actionable line.
 *
 * **Daemon silence renders nothing, and does not claim health.** An absent daemon surface is
 * unknown, not nominal — but inventing a degradation from missing information is a false alarm, and
 * the transport line already speaks when the server is silent (that is exactly the `cold` case).
 * So absence stays quiet here and the operator still gets told, by the surface that actually knows.
 *
 * **`degraded` is reused as the `kind` rather than minting a fourth.** The severity is the same and
 * the existing skin already carries it; the DIAGNOSIS travels in the text, where a screen reader
 * reaches it. Distinguishing a dead daemon from a stale feed by colour alone would be a WCAG 1.4.1
 * failure, and the tray state carries the state distinction the spec pairs this banner with.
 *
 * **A reason belongs to a SURFACE, never to the spine.** This module used to take one loose
 * `degradedReason` alongside two loose states, and that shape had a race it could not express: the
 * roster and the activity feed answer independently, so a healthy roster completing after a
 * not-wired activity would erase the activity's cause and drop the line back to "server offline" —
 * the exact lie the retained reason exists to prevent. Pairing each state with its own reason makes
 * that unrepresentable rather than merely fixed: the line reports the cause of the surface that
 * actually decided the verdict.
 */

/**
 * @summary Picks the reason of the surface that DECIDED this verdict — never a sibling's.
 *
 * The first matching surface that carries a cause wins. A sibling in a different state has nothing
 * to say about this one, and a sibling in the SAME state that learned no cause must not silence one
 * that did.
 * @param {Object[]} surfaces
 * @param {String} state
 * @returns {String|null}
 * @private
 */
function reasonFor(surfaces, state) {
    for (const surface of surfaces) {
        if (surface?.state === state) {
            const reason = typeof surface.reason === 'string' && surface.reason.trim();

            if (reason) return reason
        }
    }

    return null
}

/**
 * Brain daemon states that warrant the banner. `running` is nominal and earns zero pixels; an absent
 * or unrecognised state is UNKNOWN and also stays quiet — see the module note on daemon silence.
 * Mirrors `harness/appLifecycle.mjs`'s `BRAIN_STATES` minus the nominal one. Exported so the
 * header's aggregate attention fold reads the SAME fault set — one authority, two consumers.
 * @type {String[]}
 */
const DAEMON_FAULT_STATES = Object.freeze(['degraded', 'stopped']);

/**
 * A reason the visible line may show: plain words, such as `fleet: exit code 1`. An address, a path, a class
 * name and a setting need a dot, a slash, a colon without a space or a capital inside a word. None of those match.
 * @type {RegExp}
 */
const PLAIN_REASON = /^(?!.*[a-z][A-Z])(?:[\p{L}\d' ,()-]|: )+$/u;

/**
 * @summary Returns the reason when it reads as plain words, or `null` when it is technical.
 * @param {String|null} reason
 * @returns {String|null}
 * @private
 */
function visibleReason(reason) {
    return reason && PLAIN_REASON.test(reason) ? reason : null
}

/**
 * The refusals the shell tells apart by asking the plane — at boot (`harness/brain.mjs`
 * `typePlaneRefusal`) and, for the credential's own two, while it runs (`verifyPlane()`): each one's
 * pill word, its action, and its title's lead, which is the connect card's sentence for that answer
 * ({@link AgentOS.util.PlaneVerdict}) followed by the way back. An answer that says nothing against the
 * stored PAT offers Retry (the boot runs again with it, `retryPlane()`); the credential's own two need
 * a PAT, so they offer Connect. At boot their reason is the plane's address.
 * @type {Object}
 */
const PLANE_REFUSALS = Object.freeze({
    'plane-credential-refused': {action: 'connect-plane', lead: `${PlaneVerdict.sentences.rejected} Connect again with a current one.`, text: 'pat refused'},
    'plane-identity-changed'  : {action: 'connect-plane', lead: 'The plane now names that PAT as another account. Connect with one of yours.', text: 'account changed'},
    'plane-not-a-plane'       : {action: 'retry-plane', lead: `${PlaneVerdict.sentences['not-a-plane']} Retry, or connect to the plane's own address.`, text: 'not a plane'},
    'plane-unreachable'       : {action: 'retry-plane', lead: `${PlaneVerdict.sentences.unreachable} Bring that plane back and retry, or connect to another.`, text: 'plane unreachable'}
});

/**
 * How long a stored plane may stay silent at boot before the `plane-starting` pill names what to do.
 * The shell keeps waiting past it: a stored plane stays authority while it is silent.
 * @type {Number}
 */
const PLANE_SILENT_SECONDS = 180;

/**
 * How long a stored plane is silent at boot before the `plane-starting` pill blames a Docker that isn't running.
 * @type {Number}
 */
const DOCKER_DOWN_SECONDS = 60;

/**
 * Maximum duration (in ms) for a plane outage that opens and closes within one cockpit refresh
 * cycle (`LivenessCadence.DEFAULT_INTERVALS`, 60 s). Longer outages are already named while down.
 * @type {Number}
 */
const MAX_SHORT_OUTAGE_MS = 60000;

/**
 * How long (in ms) a recovered short-outage note stays on the spine before expiring on subsequent
 * reads or time-bounded evaluations (5 minutes = five 60 s cadence cycles), so an un-dismissed note
 * never lingers indefinitely or across days where a time-only window (`HH:MM–HH:MM`) would read ambiguously.
 * @type {Number}
 */
const OUTAGE_NOTE_TTL_MS = 300000;

/**
 * @summary Parse an outage endpoint (Date, epoch ms, or ISO-8601 string) to epoch ms.
 * @param {Date|Number|String|null|undefined} value
 * @returns {Number}
 * @private
 */
function parseOutageTime(value) {
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.trim()) return Date.parse(value);
    return NaN
}

/**
 * @summary Picks the cold-case fallback line for SILENCE, from the topology that owns the truth.
 *
 * The generic manual-start advice is only ever right in the plain-browser flow. Inside the shell
 * it is actively wrong in every branch: the shell SELF-SUPPLIES its
 * transport, so a manual start is what CAUSES the foreign-listener refusal — the fact object the
 * lifecycle owner hands over on the brain-health wire names which shell case is live instead.
 * `null` (no shell fact — plain browser, or an unreachable shell with no standing to assert one)
 * keeps the classic copy: there, silence really does imply a server the operator must start.
 * @param {Object|null} transport The shell transport-boot fact
 *     `{phase: 'starting'|'settled', mode, up, fleetPort, reason, error}`, or `null` outside the shell.
 * @returns {{text: String, lead: String, cause: String|null, title: ?String}} The pill's status word, the
 *     visible lead and what the title adds to it; `title` only where the sentence predates the lead.
 * @private
 */
function coldFallbackFor(transport) {
    if (!transport) {
        // a developer remedy, never chrome: it stays on the title, whose sentence is unchanged
        return {cause: null, lead: 'Fleet server offline', text: 'fleet offline', title: 'Fleet server offline — start it from the neo-agent-brain checkout'}
    }

    if (transport.phase === 'starting') {
        const
            elapsedMs = Number.isFinite(transport.elapsedMs)
                ? transport.elapsedMs
                : Number.isFinite(transport.since) ? Date.now() - transport.since : 0,
            seconds   = Math.max(0, Math.floor(elapsedMs / 1000)),
            longer    = seconds >= 60 ? ' Longer than usual.' : '';

        if (transport.reason === 'fleet-starting') {
            return {
                cause: null,
                lead : `The Fleet is still starting. The roster appears when it answers.${longer}`,
                text : `Fleet starting · ${seconds} s`
            }
        }

        if (transport.reason === 'plane-starting') {
            const
                silent = seconds >= PLANE_SILENT_SECONDS,
                waited = silent ? `${Math.floor(seconds / 60)} min` : `${seconds} s`;

            // at login Docker itself needs up to a minute, and until then "starting" is the true word
            if (transport.docker === false && seconds >= DOCKER_DOWN_SECONDS) {
                return {
                    cause: null,
                    lead : 'Docker is not running on this machine, and a local Agent OS needs it. Start Docker; the Fleet joins by itself.',
                    text : `Docker not running · ${waited}`
                }
            }

            if (silent) {
                return {
                    cause: null,
                    lead : `Your Agent OS has not answered for ${waited}. Start it, or connect to another; the Fleet joins by itself when it answers.`,
                    text : `Agent OS not answering · ${waited}`
                }
            }

            return {
                cause: null,
                lead : `Your Agent OS has not answered yet. The Fleet joins by itself when it does.${longer}`,
                text : `Agent OS starting · ${waited}`
            }
        }

        return {cause: null, lead: 'Fleet transport starting — the cockpit connects automatically', text: 'fleet starting'}
    }

    if (transport.mode === 'foreign-listener') {
        return {
            cause: transport.reason || 'listener did not prove canonical Fleet identity',
            lead : `another fleet server holds port ${transport.fleetPort ?? 'the fleet port'} — quit it, then Reconnect`,
            text : 'fleet blocked'
        }
    }

    if (transport.up !== true) {
        return {cause: transport.error || null, lead: 'Fleet transport failed to start', text: 'fleet failed'}
    }

    return {cause: 'use Reconnect if this persists', lead: 'Fleet transport ready — cockpit loading', text: 'fleet connecting'}
}

/**
 * Static derivation for the Fleet Cockpit spine honesty banner.
 * @class AgentOS.util.SpineBanner
 * @extends Neo.core.Base
 */
class SpineBanner extends Base {
    static DAEMON_FAULT_STATES = DAEMON_FAULT_STATES
    static MAX_SHORT_OUTAGE_MS = MAX_SHORT_OUTAGE_MS
    static OUTAGE_NOTE_TTL_MS  = OUTAGE_NOTE_TTL_MS

    static config = {
        /**
         * @member {String} className='AgentOS.util.SpineBanner'
         * @protected
         */
        className: 'AgentOS.util.SpineBanner'
    }

    /**
     * @summary Formats a recovered plane outage note into a viewer-local time window and product-word
     * lead for the spine honesty line, keeping the retained diagnostic `reason` and ISO window on
     * `title` / `ariaLabel`, or returns `null` when absent, malformed, or expired past `OUTAGE_NOTE_TTL_MS`.
     * @param {Object|null} outage `{startedAt, recoveredAt, reason, locale?, timeZone?, now?}`
     * @returns {{lead: String, reason: String, text: String, title: String, windowText: String, windowTitle: String}|null}
     */
    static formatShortOutage(outage) {
        if (!outage || typeof outage !== 'object') return null;

        const
            startedAt   = parseOutageTime(outage.startedAt),
            recoveredAt = parseOutageTime(outage.recoveredAt),
            now         = parseOutageTime(outage.now),
            durationMs  = recoveredAt - startedAt;

        if (
            !Number.isFinite(startedAt) ||
            !Number.isFinite(recoveredAt) ||
            durationMs < 0 ||
            (Number.isFinite(now) && now - recoveredAt >= OUTAGE_NOTE_TTL_MS)
        ) {
            return null
        }

        const
            timeOptions = {locale: outage.locale, now: Number.isFinite(now) ? now : recoveredAt, timeZone: outage.timeZone},
            start       = ViewerTime.formatViewerTime(startedAt, timeOptions),
            end         = ViewerTime.formatViewerTime(recoveredAt, timeOptions);

        if (!start || !end) return null;

        const
            windowText  = `${start.text}–${end.text}`,
            windowTitle = `${start.title}–${end.title}`,
            reason      = (typeof outage.reason === 'string' && outage.reason.trim()) || 'plane outage recovered',
            lead        = `Plane outage ${windowText} — recovered`,
            title       = `${lead} · ${reason} · ${windowTitle}`;

        return {lead, reason, text: 'plane recovered', title, windowText, windowTitle}
    }

    /**
     * @summary Describe the deciding read's observation without diagnosing another surface.
     * A refusal can originate at an admitted shell boundary, so copy names the request, never
     * an authentication decision or a claim that the remote server refused it. Timeout means
     * the read bound elapsed; it says nothing about progress or whether waiting is safe.
     * @param {Object} surface The read owner-held surface with an optional connection observation.
     * @param {String} kind Existing banner skin: cold or degraded.
     * @param {String} scope Fleet roster or activity feed label.
     * @param {String} detail The data state this verdict is qualified to describe.
     * @returns {Object|null} A banner verdict, or null for absent/unknown observations.
     */
    static connectionVerdict(surface, kind, scope, detail) {
        const connection = surface?.connection,
              subject = scope === 'fleet' ? 'Roster' : 'Activity',
              copy = {
                  connecting: ['connecting', `${subject} read in progress`],
                  refused: ['refused', `${subject} request refused`],
                  unreachable: ['unreachable', `${subject} connection unavailable`],
                  timeout: ['timed out', `${subject} read timed out`],
                  'failed-upstream': ['failed', `${subject} request reported an upstream failure`]
              };

        if (!connection || !Object.hasOwn(copy, connection.state)) return null;

        const [word, sentence] = copy[connection.state],
              reason = typeof connection.reason === 'string' ? connection.reason.trim() : '',
              lead   = `${sentence} — ${detail}`,
              title  = `${lead}${reason ? ` · ${reason}` : ''}`;

        return {action: null, hidden: false, kind, lead, text: `${scope} ${word}`, title, ariaLabel: title}
    }

    /**
     * @summary Derives the spine banner from the owner-held surface truths.
     * @param {Object} options
     * @param {{state: String, reason: ?String, connection: ?Object, startGate: ?Object}} options.grid The roster surface:
     *     `'cold'|'stale'|'partial'|'live'`, its retained cause, its read owner's optional connection
     *     observation `{state, reason}` and the Fleet's optional start gate `{state, reason}`, set while the
     *     Fleet refuses every Start. All three reasons are sanitized before publication.
     * @param {{state: String, reason: ?String}} options.stream The activity surface, same shape.
     * @param {{state: String, reason: ?String}} [options.daemon] Brain daemon health:
     *     `'running'|'degraded'|'stopped'`, with the diagnosis pointer as its reason. Optional — a caller
     *     that has not pulled daemon truth passes nothing rather than guessing `running`.
     * @param {{cause: ?String}} [options.plane] The shell's answer, while it runs, on the PAT it launched
     *     with (`plane-credential-refused`, `plane-identity-changed`, `plane-unreachable`); optional.
     * @param {Object|null} [options.outage] A recovered short plane outage (`<= 60 s`) between reads
     *     `{startedAt, recoveredAt, reason, locale?, timeZone?, now?}`; optional.
     * @param {Object|null} [options.transport] The shell transport-boot fact (see {@link coldFallbackFor}).
     *     Optional and `null`-safe — only the cold fallback consults it, so a retained surface reason
     *     still outranks any topology guess.
     * @returns {{hidden: Boolean, kind: String, lead: String, text: String, title: String, ariaLabel: String}}
     *     `kind` is `'live'|'cold'|'degraded'` — the class hook; `hidden` is `true` only for the
     *     fully live spine without a short-outage recovery note. `text` is the pill's STATUS WORD (axis word + state word). `lead` is the
     *     one sentence the banner SHOWS beside the pill, in product words: never a retained transport
     *     string, an endpoint or a command, and never only on hover. `title` adds the retained cause to
     *     the lead, and `ariaLabel` mirrors it for a screen reader.
     */
    static deriveSpineBanner({daemon, grid, outage = null, plane, stream, transport = null}) {
        const surfaces = [grid, stream],
              states   = surfaces.map(surface => surface?.state),
              // `lead` is the one sentence the banner shows beside the pill: product words only, never a
              // retained transport string, an endpoint or a command. `title` adds the retained cause.
              verdict  = (kind, text, lead, cause = null, action = null, title = cause ? `${lead} · ${cause}` : lead) => ({
                  action, hidden: false, kind, lead, text, title, ariaLabel: title
              });

        // A packaged shell refuses to own an organism beside a plane that already runs here. The cold
        // roster and the refused fleet are consequences of that refusal, so its cause outranks them, and
        // the one useful action is attaching this shell to that plane.
        if (daemon?.cause === 'organism-beside-plane') {
            return verdict('cold', 'plane here', 'A plane already runs on this machine — connect this shell to it', daemon.reason, 'connect-plane')
        }

        // The plane refused this shell's fleet child: the reason is the child's own last line. The plane
        // said nothing against the stored PAT, so Retry runs the boot again with it; Connect stays on the
        // card for another plane or another PAT.
        if (daemon?.cause === 'plane-refused') {
            return verdict('cold', 'plane refused', 'The plane refused this shell — retry, or connect it again', daemon.reason, 'retry-plane')
        }

        // A refusal the shell told apart by asking the plane speaks the card's words for that answer.
        if (Object.hasOwn(PLANE_REFUSALS, daemon?.cause ?? '')) {
            const {action, lead, text} = PLANE_REFUSALS[daemon.cause];

            return verdict('cold', text, lead, daemon.reason, action)
        }

        // Runtime credential refusals require operator Connect, so they wear the cold tone even over last-known rows.
        if (plane?.cause !== 'plane-unreachable' && Object.hasOwn(PLANE_REFUSALS, plane?.cause ?? '')) {
            const {action, lead, text} = PLANE_REFUSALS[plane.cause];

            return verdict('cold', text, lead, null, action)
        }

        // Only a cold GRID enters the cold family: its copy asserts server facts, and a cold sibling
        // stream has no standing to make that claim over a live roster. Both-cold keeps the exact
        // pre-partition behavior — the reason scan still covers both surfaces, so a stream-retained
        // cause surfaces when the grid learned none.
        if (grid?.state === 'cold') {
            const reason = reasonFor(surfaces, 'cold');

            // Same discipline the `stale` line follows: name the retained cause when the owner HAS
            // one, guess only when it does not. A reachable server whose source is unconfigured
            // answers `not-wired` — no data lands, but "start the server" would be advice to restart
            // a process that just replied. The fallback for SILENCE is topology-owned: the shell's
            // transport fact picks the honest word AND line, and only the plain-browser flow keeps
            // the classic "start the server" advice.
            if (reason) {
                return verdict('cold', 'fleet offline', 'Fleet data unavailable', reason)
            }

            // While the shell's transport boot is still in flight (`phase === 'starting'`), the
            // roster read is blocked on `brainBootPromise`; its 10s read timeout is a consequence of
            // the starting transport, never a separate verdict that should shadow `Fleet starting` /
            // `Agent OS starting`.
            const connection = transport?.phase === 'starting'
                ? null
                : SpineBanner.connectionVerdict(grid, 'cold', 'fleet', 'no fleet data yet');

            if (connection) return connection;

            const fallback = coldFallbackFor(transport);

            return verdict('cold', fallback.text, fallback.lead, fallback.cause, null, fallback.title)
        }

        // ABOVE `stale` deliberately: a dead daemon is usually what MADE the feed stale, so reporting the
        // feed alone would name the symptom and drop the diagnosis pointer the spec requires. Read from
        // its own surface via the same helper, so the daemon's cause can never be supplied or silenced by
        // a transport sibling.
        if (SpineBanner.DAEMON_FAULT_STATES.includes(daemon?.state)) {
            const reason = reasonFor([daemon], daemon.state),
              // The state is part of the PILL WORD, not just the class: `stopped` and `degraded` are
              // different operator situations (nothing running vs something wrong), and a pill that
              // said only "degraded" for both would make the tray the sole place that distinction
              // exists — so the word pair carries it, and the ariaLabel carries the full sentence.
              label  = daemon.state === 'stopped' ? 'stopped' : 'degraded';

            // Same reason-or-fallback discipline as the transport lines. The fallback names WHERE to
            // look rather than what to run: unlike the fleet server there is no single restart verb
            // that is right for every daemon, and printing a confident wrong command is worse than
            // pointing at the surface that knows which daemon died.
            const visible = visibleReason(reason);

            return verdict('degraded', `agent os ${label}`, `Agent OS ${label} — ${visible || 'check the tray state and the daemon log'}`, visible ? null : reason)
        }

        if (states.includes('stale')) {
            const reason = reasonFor(surfaces, 'stale'),
                  // Follow the SAME surface whose retained reason decided the verdict. A live
                  // sibling's pending read has no standing to relabel this loss.
                  deciding = surfaces.find(surface => surface?.state === 'stale' &&
                      (reason ? typeof surface.reason === 'string' && surface.reason.trim() === reason : true)),
                  connection = reason && deciding?.connection?.state === 'connecting' ? null :
                      SpineBanner.connectionVerdict(deciding, 'degraded', deciding === grid ? 'fleet' : 'feed', 'showing last-known data');

            // A plane that stops answering while the shell runs is not a credential fault: the last-known
            // data is still on screen and Neo Agent Institution reconnects by itself, so the button stays Reconnect.
            if (plane?.cause === 'plane-unreachable') {
                return verdict('degraded', 'agent os not answering', "Your Agent OS doesn't answer. You see the last known data. Neo Agent Institution reconnects by itself.", reason)
            }

            if (connection) return connection;

            return verdict('degraded', 'fleet degraded', 'Fleet feed degraded — showing last-known data', reason)
        }

        // The roster answered, but the Fleet refuses every Start: while it verifies its runtime or
        // recovers (`booting`), or after a check failed (`refused`). The gate's reason is the lifecycle's
        // own sentence, so it is the line, and a relaunch that is still booting reads as its phase.
        const gate     = grid?.startGate,
              gateWord = gate?.state === 'booting' ? 'fleet starting' : gate?.state === 'refused' ? 'start refused' : null,
              gateLead = gateWord && typeof gate.reason === 'string' ? gate.reason.trim() : '';

        if (gateLead) {
            return verdict('degraded', gateWord, gateLead.charAt(0).toUpperCase() + gateLead.slice(1))
        }

        if (stream?.state === 'partial') {
            const missing   = (typeof stream.guidance?.missing === 'string' && stream.guidance.missing.trim()) ||
                              (typeof stream.guidance?.summary === 'string' && stream.guidance.summary.trim()) ||
                              'some sources unavailable',
                  remaining = (typeof stream.guidance?.remaining === 'string' && stream.guidance.remaining.trim()) || null,
                  reason    = reasonFor([stream], 'partial') || (typeof stream.guidance?.reason === 'string' && stream.guidance.reason.trim()) || null,
                  note      = SpineBanner.formatShortOutage(outage),
                  lead      = missing,
                  cause     = [remaining, note?.lead, reason, note?.reason, note?.windowTitle].filter(Boolean).join(' · ') || null;

            return verdict('degraded', 'feed partial', lead, cause, 'recheck')
        }

        // The stream's own verdict: reachable here only with a LIVE grid (cold/stale grids returned
        // above), so "roster is live" is true by construction — the fact that falsifies the old cold
        // copy this case used to render. A pending feed is not an incident: `degraded` skin, and the
        // transport fact is deliberately not consulted (it belongs to the cold family alone).
        if (stream?.state === 'cold') {
            const reason = reasonFor([stream], 'cold');

            if (!reason) {
                const connection = SpineBanner.connectionVerdict(stream, 'degraded', 'feed', 'roster is live · no activity data yet');

                if (connection) return connection
            }

            return verdict('degraded', 'feed pending', 'Activity feed pending — roster is live', reason)
        }

        const note = SpineBanner.formatShortOutage(outage);

        if (note) {
            return {
                action   : 'dismiss-outage',
                ariaLabel: note.title,
                hidden   : false,
                kind     : 'live',
                lead     : note.lead,
                text     : note.text,
                title    : note.title
            }
        }

        return {action: null, hidden: true, kind: 'live', lead: '', text: '', title: '', ariaLabel: ''}
    }
}

export default Neo.setupClass(SpineBanner);
