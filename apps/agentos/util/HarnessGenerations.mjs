import AgentFreshness from './AgentFreshness.mjs';
import Base           from '../../../node_modules/neo.mjs/src/core/Base.mjs';

const
    FAMILY_LABELS = Object.freeze({
        antigravity     : 'Antigravity',
        'claude-desktop': 'Claude Desktop',
        'codex-desktop' : 'Codex'
    }),
    FAMILY_ORDER = Object.freeze([
        'antigravity',
        'claude-desktop',
        'codex-desktop'
    ]),
    INDEPENDENT_OWNERSHIP_HINT = 'Fleet manages immutable harness generations independently of /Applications/*.app.',
    MAX_RECENT_REJECTIONS      = 5,
    UNSUPPORTED_COPY           = Object.freeze({
        label: 'unavailable on this Brain runtime',
        title: 'The connected Brain runtime does not emit harnessGenerations yet. Update the Brain runtime to see admitted builds, rejections, and seat drift.'
    }),
    nonEmptyString = value => typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * @summary Pure normalization, classification, and copy authority for Fleet harness generations
 * and per-seat harness drift.
 *
 * Consumes the additive `harnessGenerations` array and per-row `harnessGeneration` /
 * `selectedHarnessGeneration` / `harnessUpdateAvailable` wire fields without guessing when an
 * older Brain omits them. All display text is plain text for VDOM `text` sinks; styling keys off
 * closed tone tokens (`ok`, `warn`, `bad`, `quiet`).
 *
 * @class AgentOS.util.HarnessGenerations
 * @extends Neo.core.Base
 */
class HarnessGenerations extends Base {
    /**
     * Canonical labels for managed harness families.
     * @type {Readonly<Object<String, String>>}
     */
    static FAMILY_LABELS = FAMILY_LABELS

    /**
     * Canonical display order for managed harness families.
     * @type {Readonly<String[]>}
     */
    static FAMILY_ORDER = FAMILY_ORDER

    /**
     * Concise ownership hint distinguishing Fleet-managed immutable generations from `/Applications/*.app`.
     * @type {String}
     */
    static INDEPENDENT_OWNERSHIP_HINT = INDEPENDENT_OWNERSHIP_HINT

    /**
     * Fallback wording when connected to an older Brain that omits `harnessGenerations`.
     * @type {Readonly<{label: String, title: String}>}
     */
    static UNSUPPORTED_COPY = UNSUPPORTED_COPY

    static config = {
        /**
         * @member {String} className='AgentOS.util.HarnessGenerations'
         * @protected
         */
        className: 'AgentOS.util.HarnessGenerations'
    }

    /**
     * @summary Leaf-complete cold envelope for initial StateProvider data and profile retirement.
     * @returns {{entries: Object[], state: 'cold'}}
     */
    static blankEnvelope() {
        return {entries: [], state: 'cold'}
    }

    /**
     * @summary Convert a roster DTO's `harnessGenerations` value into a leaf-complete provider envelope.
     * An array yields `'live'` with normalized entries; absence or a non-array value on an admitted
     * roster yields `'unsupported'` so older Brains degrade explicitly without breaking the roster.
     * @param {Object[]|null|undefined} harnessGenerations
     * @returns {{entries: Object[], state: 'live'|'unsupported'}}
     */
    static envelopeOf(harnessGenerations) {
        if (!Array.isArray(harnessGenerations)) {
            return {entries: [], state: 'unsupported'}
        }

        return {
            entries: HarnessGenerations.normalizeEntries(harnessGenerations),
            state  : 'live'
        }
    }

    /**
     * @summary Format a generation object or version string into a concise display token.
     * Prefers `shortVersion`, falls back to `buildVersion`, then a 12-char `generationId` prefix.
     * @param {Object|String|null|undefined} value
     * @returns {String|null}
     */
    static formatVersion(value) {
        if (typeof value === 'string') {
            return nonEmptyString(value)
        }

        if (!value || typeof value !== 'object') {
            return null
        }

        const
            shortVersion = nonEmptyString(value.shortVersion),
            buildVersion = nonEmptyString(value.buildVersion),
            generationId = nonEmptyString(value.generationId) ?? nonEmptyString(value.id);

        return shortVersion ?? buildVersion ?? (generationId ? generationId.slice(0, 12) : null)
    }

    /**
     * @summary Human-readable display name for a harness family key.
     * @param {String} family
     * @returns {String}
     */
    static familyLabel(family) {
        return Object.hasOwn(FAMILY_LABELS, family) ? FAMILY_LABELS[family] : (nonEmptyString(family) ?? 'Unknown harness')
    }

    /**
     * @summary Normalize and classify one wire entry from `harnessGenerations[]`.
     * @param {Object} raw
     * @returns {Object|null}
     */
    static normalizeEntry(raw) {
        if (!raw || typeof raw !== 'object') {
            return null
        }

        const family = nonEmptyString(raw.family);

        if (!family) {
            return null
        }

        const
            optedIn          = raw.optedIn === true,
            optInReason      = nonEmptyString(raw.optInReason),
            state            = nonEmptyString(raw.state) ?? 'unknown',
            outcome          = nonEmptyString(raw.outcome),
            lastCheckAt      = nonEmptyString(raw.lastCheckAt),
            selected         = raw.selected && typeof raw.selected === 'object' ? {
                at          : nonEmptyString(raw.selected.at),
                buildVersion: nonEmptyString(raw.selected.buildVersion),
                generationId: nonEmptyString(raw.selected.generationId),
                provenAt    : nonEmptyString(raw.selected.provenAt),
                shortVersion: nonEmptyString(raw.selected.shortVersion)
            } : null,
            selectedVersion  = nonEmptyString(raw.selectedVersion) ?? HarnessGenerations.formatVersion(selected),
            candidateVersion = nonEmptyString(raw.candidateVersion),
            reason           = nonEmptyString(raw.reason),
            ledgerError      = nonEmptyString(raw.ledgerError),
            recentRejections = Array.isArray(raw.recentRejections)
                ? raw.recentRejections
                    .filter(item => item && typeof item === 'object')
                    .slice(0, MAX_RECENT_REJECTIONS)
                    .map(item => ({
                        at          : nonEmptyString(item.at),
                        buildVersion: nonEmptyString(item.buildVersion),
                        id          : nonEmptyString(item.id),
                        reason      : nonEmptyString(item.reason),
                        shortVersion: nonEmptyString(item.shortVersion),
                        version     : HarnessGenerations.formatVersion(item) ?? 'unknown build'
                    }))
                : [],
            classification   = HarnessGenerations.classifyEntry({
                candidateVersion,
                ledgerError,
                optInReason,
                optedIn,
                outcome,
                reason,
                selectedVersion,
                state
            });

        return {
            attention       : classification.attention,
            badge           : classification.badge,
            candidateVersion,
            family,
            label           : HarnessGenerations.familyLabel(family),
            lastCheckAt,
            ledgerError,
            optInReason,
            optedIn,
            outcome,
            reason,
            recentRejections,
            selected,
            selectedVersion,
            state,
            statusReason    : classification.statusReason,
            tone            : classification.tone
        }
    }

    /**
     * @summary Normalize and sort the wire `harnessGenerations[]` array in canonical family order.
     * @param {Object[]} entries
     * @returns {Object[]}
     */
    static normalizeEntries(entries) {
        if (!Array.isArray(entries)) {
            return []
        }

        const normalized = entries.map(entry => HarnessGenerations.normalizeEntry(entry)).filter(Boolean);

        return normalized.sort((a, b) => {
            const
                ai = FAMILY_ORDER.indexOf(a.family),
                bi = FAMILY_ORDER.indexOf(b.family);

            if (ai !== -1 && bi !== -1) return ai - bi;
            if (ai !== -1) return -1;
            if (bi !== -1) return 1;

            return a.family.localeCompare(b.family)
        })
    }

    /**
     * @summary Classify one normalized family record into its closed visual tone, badge, attention flag,
     * and primary named reason. Current family state (`not-opted-in`, `unavailable`/ledger error, `failed`,
     * `pending`, `no-source`) always takes precedence over any cached check `outcome`, which remains on
     * the record as history.
     * @param {Object} entry
     * @returns {{attention: Boolean, badge: String, statusReason: String|null, tone: 'ok'|'warn'|'bad'|'quiet'}}
     */
    static classifyEntry({candidateVersion, ledgerError, optInReason, optedIn, outcome, reason, selectedVersion, state}) {
        if (!optedIn || state === 'not-opted-in') {
            return {
                attention   : false,
                badge       : 'not opted in',
                statusReason: optInReason ?? reason,
                tone        : 'quiet'
            }
        }

        if (state === 'unavailable' || Boolean(ledgerError)) {
            return {
                attention   : true,
                badge       : 'unavailable',
                statusReason: ledgerError ?? reason,
                tone        : 'bad'
            }
        }

        if (state === 'failed') {
            return {
                attention   : true,
                badge       : 'failed',
                statusReason: reason ?? ledgerError,
                tone        : 'bad'
            }
        }

        if (state === 'pending') {
            return {
                attention   : false,
                badge       : 'checking',
                statusReason: reason,
                tone        : 'quiet'
            }
        }

        if (state === 'no-source') {
            return {
                attention   : false,
                badge       : 'no source',
                statusReason: reason,
                tone        : 'quiet'
            }
        }

        if (outcome === 'rejected' || outcome === 'already-rejected') {
            return {
                attention   : true,
                badge       : 'rejected',
                statusReason: reason ?? ledgerError,
                tone        : 'bad'
            }
        }

        if (outcome === 'update-available') {
            return {
                attention   : false,
                badge       : 'update available',
                statusReason: candidateVersion ? `candidate ${candidateVersion}` : reason,
                tone        : 'warn'
            }
        }

        if (outcome === 'up-to-date' || outcome === 'admitted' || (state === 'checked' && selectedVersion)) {
            return {
                attention   : false,
                badge       : outcome === 'admitted' ? 'admitted' : 'current',
                statusReason: null,
                tone        : 'ok'
            }
        }

        return {
            attention   : false,
            badge       : 'not checked',
            statusReason: reason,
            tone        : 'quiet'
        }
    }

    /**
     * @summary Whether any live family entry carries a rejection, acquisition failure, or unavailable ledger.
     * @param {Object|null|undefined} envelope
     * @returns {Boolean}
     */
    static hasAttention(envelope) {
        return envelope?.state === 'live' && Array.isArray(envelope.entries) && envelope.entries.some(entry => entry?.attention === true)
    }

    /**
     * @summary Format a family entry's `lastCheckAt` timestamp relative to `now` (with exact ISO in title).
     * @param {String|null} iso
     * @param {Number}      [now=Date.now()]
     * @returns {{text: String, title: String|null}}
     */
    static formatCheckedAt(iso, now = Date.now()) {
        const clean = nonEmptyString(iso);

        if (!clean) {
            return {text: 'not checked yet', title: null}
        }

        const stamp = Date.parse(clean);

        if (!Number.isFinite(stamp) || !Number.isFinite(now)) {
            return {text: `checked ${clean}`, title: clean}
        }

        const age = AgentFreshness.formatAge(Math.max(0, now - stamp));

        return {
            text : `checked ${age}`,
            title: `Last checked at ${clean}`
        }
    }

    /**
     * @summary Compact chip label and full accessible summary for one family in the roster summary bar.
     * @param {Object}  entry Normalized family entry.
     * @param {Number}  [now=Date.now()]
     * @param {Object}  [options={}]
     * @param {Boolean} [options.stale=false] True when the roster connection is stale and values are retained.
     * @returns {{ariaLabel: String, text: String, title: String}}
     */
    static describeChip(entry, now = Date.now(), {stale = false} = {}) {
        const
            checked   = HarnessGenerations.formatCheckedAt(entry.lastCheckAt, now),
            selected  = entry.selectedVersion ?? 'no build',
            candidate = entry.candidateVersion,
            staleNote = stale ? ' Last reported (roster stale).' : '';

        let text, detail;

        if (entry.badge === 'rejected') {
            const target = candidate ? ` ${candidate}` : '';
            text   = `${entry.label} ${selected} · ⚠ rejected${target}`;
            detail = `${entry.label}: selected ${selected}; rejected${target}${entry.statusReason ? ` (${entry.statusReason})` : ''}; ${checked.text}.`
        } else if (entry.badge === 'failed' || entry.badge === 'unavailable') {
            text   = `${entry.label} · ⚠ ${entry.badge}`;
            detail = `${entry.label}: ${entry.badge}${entry.statusReason ? ` (${entry.statusReason})` : ''}; selected ${selected}; ${checked.text}.`
        } else if (entry.badge === 'not opted in') {
            text   = `${entry.label} · not opted in`;
            detail = `${entry.label}: not opted in${entry.statusReason ? ` (${entry.statusReason})` : ''}${entry.selectedVersion ? `; selected ${entry.selectedVersion}` : ''}.`
        } else if (entry.badge === 'update available') {
            text   = `${entry.label} ${selected} · ${candidate ?? 'update'} available`;
            detail = `${entry.label}: selected ${selected}; update available${candidate ? ` (${candidate})` : ''}; ${checked.text}.`
        } else {
            text   = `${entry.label} ${selected}`;
            detail = `${entry.label}: ${entry.badge}, selected ${selected}; ${checked.text}.`
        }

        return {
            ariaLabel: `${detail}${staleNote}`,
            text,
            title    : `${detail}${staleNote} ${INDEPENDENT_OWNERSHIP_HINT}`
        }
    }

    /**
     * @summary Prominent summary callout text for all degraded/rejected families so multi-day stalls
     * cannot hide inside a collapsed drawer or log file. Qualifies retained entries when roster is stale.
     * @param {Object[]} entries Normalized family entries.
     * @param {Object}   [options={}]
     * @param {Boolean}  [options.stale=false] True when the roster connection is stale and values are retained.
     * @returns {String}
     */
    static attentionCallout(entries, {stale = false} = {}) {
        if (!Array.isArray(entries)) {
            return ''
        }

        const alerts = entries.filter(entry => entry?.attention).map(entry => {
            const
                target = entry.badge === 'rejected' && entry.candidateVersion ? ` ${entry.candidateVersion}` : '',
                reason = entry.statusReason ? ` · ${entry.statusReason}` : '';

            return `⚠ ${entry.label} ${entry.badge}${target}${reason}`
        });

        if (!alerts.length) {
            return ''
        }

        return `${stale ? 'Last reported (stale): ' : ''}${alerts.join('  |  ')}`
    }

    /**
     * @summary Card status line for a running seat whose pinned harness generation lags its family's
     * selected generation. Never fires for offline seats, never initiates an automatic restart, and
     * qualifies retained drift as last reported while withholding actionable restart readiness when
     * the roster is stale or runtime is not wired.
     * @param {Object|null} record FleetAgent record or row.
     * @param {Object}      [options={}]
     * @param {String|null} [options.rosterState='live'] Current roster freshness (`'live'|'stale'|'cold'`).
     * @param {Object|null} [options.runtime=null] Normalized runtime source descriptor, when available.
     * @returns {{restartTitle: String|null, stale: Boolean, text: String, title: String}|null}
     */
    static seatDrift(record, {rosterState = 'live', runtime = null} = {}) {
        if (!record || record.state === 'off') {
            return null
        }

        const
            running     = record.harnessGeneration ?? null,
            selected    = record.selectedHarnessGeneration ?? null,
            runningId   = nonEmptyString(running?.generationId),
            selectedId  = nonEmptyString(selected?.generationId),
            hasMismatch = Boolean(runningId && selectedId && runningId !== selectedId),
            drifted     = record.harnessUpdateAvailable === true || hasMismatch;

        if (!drifted) {
            return null
        }

        const
            runningVersion  = HarnessGenerations.formatVersion(running),
            selectedVersion = HarnessGenerations.formatVersion(selected),
            stale           = rosterState === 'stale' || (runtime != null && runtime.state !== 'wired');

        if (stale) {
            const
                text  = runningVersion && selectedVersion
                    ? `last reported ${runningVersion} · selected ${selectedVersion} (stale)`
                    : selectedVersion
                        ? `last reported selected ${selectedVersion} (stale)`
                        : 'last reported harness drift (stale)',
                title = runningVersion && selectedVersion
                    ? `Last reported harness generation (${runningVersion}; selected ${selectedVersion}). Roster is stale — wait for a fresh answer before confirming restart readiness.`
                    : 'Last reported harness drift. Roster is stale — wait for a fresh answer before confirming restart readiness.';

            return {
                restartTitle: null,
                stale       : true,
                text,
                title
            }
        }

        const
            text  = runningVersion && selectedVersion
                ? `running ${runningVersion} · ${selectedVersion} ready on restart`
                : selectedVersion
                    ? `${selectedVersion} ready on restart`
                    : 'harness update ready on restart',
            title = runningVersion && selectedVersion
                ? `Harness update ready on restart. Running ${runningVersion}; family selected ${selectedVersion}. Restart this seat when ready to adopt the new generation.`
                : 'Harness update ready on restart. Restart this seat when ready to adopt the family’s selected generation.';

        return {
            restartTitle: title,
            stale       : false,
            text,
            title
        }
    }

    /**
     * @summary Detail-pane runtime summary for a seat's harness generation (running vs. selected).
     * Qualifies retained observations as last reported and withholds unqualified restart readiness
     * while the same-profile roster is stale or runtime is not wired.
     * @param {Object|null} record FleetAgent record or row.
     * @param {Object}      [options={}]
     * @param {String|null} [options.rosterState='live'] Current roster freshness (`'live'|'stale'|'cold'`).
     * @param {Boolean}     [options.wired=true] Whether the seat's runtime source is currently wired.
     * @returns {{drifted: Boolean, hidden: Boolean, stale: Boolean, text: String}}
     */
    static seatSummary(record, {rosterState = 'live', wired = true} = {}) {
        if (!record) {
            return {drifted: false, hidden: true, stale: false, text: ''}
        }

        const
            running         = record.harnessGeneration ?? null,
            selected        = record.selectedHarnessGeneration ?? null,
            runningVersion  = HarnessGenerations.formatVersion(running),
            selectedVersion = HarnessGenerations.formatVersion(selected),
            stale           = rosterState === 'stale' || wired === false,
            drift           = HarnessGenerations.seatDrift(record, {rosterState: stale ? 'stale' : rosterState});

        if (drift) {
            if (stale) {
                const detail = runningVersion && selectedVersion
                    ? `running ${runningVersion}; selected ${selectedVersion}. `
                    : selectedVersion
                        ? `selected ${selectedVersion}. `
                        : '';

                return {
                    drifted: false,
                    hidden : false,
                    stale  : true,
                    text   : `Harness (last reported, stale): ${detail}Waiting for a fresh roster answer before confirming restart readiness.`
                }
            }

            return {
                drifted: true,
                hidden : false,
                stale  : false,
                text   : `Harness: ${drift.text}. Restart this seat to adopt the selected generation.`
            }
        }

        if (record.state !== 'off' && runningVersion) {
            return {
                drifted: false,
                hidden : false,
                stale,
                text   : stale
                    ? `Harness (last reported, stale): running ${runningVersion}.`
                    : `Harness: running ${runningVersion}${selectedVersion ? ' (current)' : ''}.`
            }
        }

        if (record.state === 'off' && selectedVersion) {
            return {
                drifted: false,
                hidden : false,
                stale,
                text   : stale
                    ? `Harness (last reported, stale): next managed Start used ${selectedVersion}.`
                    : `Harness: next managed Start uses ${selectedVersion}.`
            }
        }

        return {drifted: false, hidden: true, stale: false, text: ''}
    }
}

export default Neo.setupClass(HarnessGenerations);
