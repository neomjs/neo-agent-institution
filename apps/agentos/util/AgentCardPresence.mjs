import Base from '../../../node_modules/neo.mjs/src/core/Base.mjs';

/**
 * @summary Pure presence-band, turn-presence beacon, and avatar-monogram formatting for
 * `AgentOS.view.fleet.roster.card.Container`.
 *
 * Projects the plane's `who_is_online` presence observation onto the roster card's presence band
 * and beacon-word surfaces under the closed-set honesty contract: only observed bands in the
 * closed vocabulary render (never a fabricated offline), beacon facets (`absent` / `stale`) only
 * mark observed active bands, and provider validation staleness rides verbatim beside them without
 * inferring or latching state. Also derives two-letter monogram initials for faceless cards.
 *
 * @class AgentOS.util.AgentCardPresence
 * @extends Neo.core.Base
 */
class AgentCardPresence extends Base {
    /**
     * The bands under which a seat is ALIVE — the only ones where a silent beacon means something: a
     * dark, benched or never-connected seat has no hook to be silent. Graded and raw vocabularies
     * both, for the same deployment-skew reason as {@link PRESENCE_BAND_LABEL}.
     * @member {Set<String>} ACTIVE_PRESENCE_BANDS
     * @static
     */
    static ACTIVE_PRESENCE_BANDS = new Set(['active-turn', 'fresh', 'recent', 'online', 'idle'])
    /**
     * The beacon facets that earn a mark, and what each carries: the band's GLYPH (the carrier present
     * at every card width — a filled ring is a band with its beacon, a dotted ring one with no beacon
     * behind it, a bullseye one whose beacon went past its horizon), the clause the band speaks to
     * assistive tech, and the diagnostic sentence on the title. `fresh` and `unobserved` earn nothing —
     * a fresh beacon is the band itself, an unobserved one is absence of signal, never a verdict.
     * @member {Object} BEACON_FACETS
     * @static
     */
    static BEACON_FACETS = Object.freeze({
        absent: Object.freeze({
            aria : 'No turn-presence beacon.',
            glyph: '◌',
            title: 'Active with no turn-presence beacon: the seat writes durable activity, but no beacon from its hooks reached the plane — the hooks are not projected or fail open.'
        }),
        stale: Object.freeze({
            aria : 'Turn-presence beacon stale.',
            glyph: '◎',
            title: 'The seat\'s last turn-presence beacon is past its horizon: its hooks beaconed once and went quiet while the seat stayed active.'
        })
    })
    /**
     * The band glyph of a beacon that is present — or of a band whose facet is not read at all.
     * @member {String} BEACON_PRESENT_GLYPH='◉'
     * @static
     */
    static BEACON_PRESENT_GLYPH = '◉'
    /**
     * The closed presence-band → label map (the plane's `who_is_online` embryo). Only these render; an
     * out-of-set or `unknown` state keeps the presence element hidden — the closed-set discipline the
     * session-state label already follows.
     * @member {Object} PRESENCE_BAND_LABEL
     * @static
     */
    static PRESENCE_BAND_LABEL = Object.freeze({
        // the graded recency vocabulary (the banded-presence contract: derived from the plane's
        // verdicts + the vouched beacon horizons, never boolean online/offline)
        'active-turn' : 'active turn',
        fresh         : 'fresh',
        recent        : 'recent',
        dark          : 'dark',
        benched       : 'benched',
        neverConnected: 'never connected',
        // the plane's raw verdicts stay ACCEPTED for deployment skew (an older adapter emitting the
        // ungraded vocabulary must not blank the band) — retire once every deployment grades
        online: 'online',
        idle  : 'idle'
    })
    /**
     * The word boundaries a monogram reads initials across: whitespace, hyphens, underscores, dots.
     * @member {RegExp} nameSeparators
     * @static
     */
    static nameSeparators = /[\s\-_.]+/

    static config = {
        /**
         * @member {String} className='AgentOS.util.AgentCardPresence'
         * @protected
         */
        className: 'AgentOS.util.AgentCardPresence'
    }

    /**
     * @summary Projects one record's `presence` observation onto the roster card's presence band and
     * beacon-word chip surfaces, clearing every residue (class, text, aria-label, title) when hidden
     * or nominal.
     * @param {Object|null} presence The record's `presence` observation (`{confidence, state, beacon?, validationState?, since?}`).
     * @returns {{band: {ariaLabel: String|null, cls: String[], hidden: Boolean, text: String, title: String|null}, beacon: {cls: String[], hidden: Boolean, text: String, title: String|null}}}
     */
    static describe(presence) {
        let observed        = AgentCardPresence.isObserved(presence),
            staleValidation = observed && presence.validationState === 'stale-validated',
            bandLabel       = observed ? AgentCardPresence.PRESENCE_BAND_LABEL[presence.state] : '',
            beacon          = AgentCardPresence.describeBeacon(presence),
            ariaClauses     = [staleValidation && 'Provider validation stale.', beacon.aria].filter(Boolean),
            titleClauses    = [
                staleValidation && presence.since != null && `Provider validation stale since ${new Date(presence.since).toISOString()}`,
                beacon.title
            ].filter(Boolean);

        return {
            band: {
                ariaLabel: ariaClauses.length ? `Presence: ${bandLabel}. ${ariaClauses.join(' ')}` : null,
                cls      : [
                    'fm-card-presence',
                    ...(staleValidation ? ['fm-card-presence-stale'] : []),
                    ...(beacon.word ? [`fm-card-presence-beacon-${beacon.word}`] : [])
                ],
                hidden   : !observed,
                text     : observed ? `${beacon.glyph} ${bandLabel}${staleValidation ? ' · validation stale' : ''}` : '',
                title    : titleClauses.length ? titleClauses.join(' ') : null
            },
            beacon: {
                cls   : beacon.cls,
                hidden: beacon.hidden,
                text  : beacon.text,
                title : beacon.title
            }
        }
    }

    /**
     * @summary Resolves the turn-presence beacon facet for an observed, active seat. Only `absent`
     * and `stale` earn a hollow/bullseye glyph and companion chip; inactive bands, degraded producers,
     * `fresh`, `unobserved`, and absent/unknown facets yield the filled glyph and a hidden chip.
     * @param {Object|null} presence The record's `presence` observation.
     * @returns {{aria: String|null, cls: String[], glyph: String, hidden: Boolean, text: String, title: String|null, word: String|null}}
     */
    static describeBeacon(presence) {
        let observed  = AgentCardPresence.isObserved(presence),
            rawBeacon = observed && AgentCardPresence.ACTIVE_PRESENCE_BANDS.has(presence.state) ? presence.beacon : null,
            word      = Object.hasOwn(AgentCardPresence.BEACON_FACETS, rawBeacon) ? rawBeacon : null,
            facet     = word ? AgentCardPresence.BEACON_FACETS[word] : null;

        return {
            aria  : facet?.aria ?? null,
            cls   : word ? ['fm-card-beacon', `fm-card-beacon-${word}`] : ['fm-card-beacon'],
            glyph : facet?.glyph ?? AgentCardPresence.BEACON_PRESENT_GLYPH,
            hidden: !word,
            text  : word ? `beacon ${word}` : '',
            title : facet?.title ?? null,
            word
        }
    }

    /**
     * @summary Checks whether a presence observation carries an `'observed'` confidence and a state
     * inside the closed {@link PRESENCE_BAND_LABEL} vocabulary.
     * @param {Object|null} presence The record's `presence` observation.
     * @returns {Boolean}
     */
    static isObserved(presence) {
        return presence?.confidence === 'observed' && Object.hasOwn(AgentCardPresence.PRESENCE_BAND_LABEL, presence?.state)
    }

    /**
     * @summary Computes the monogram a faceless record shows in its avatar slot: the initials of the
     * name's first two words, else its first two characters, upper-cased. An empty name yields an
     * empty monogram — the family-inked circle alone.
     * @param {String|null} name The resolved name-slot text.
     * @returns {String}
     */
    static monogramFor(name) {
        let words = (name ?? '').trim().split(AgentCardPresence.nameSeparators).filter(Boolean);

        return (words.length > 1 ? words[0][0] + words[1][0] : (words[0]?.slice(0, 2) ?? '')).toUpperCase()
    }
}

export default Neo.setupClass(AgentCardPresence);
