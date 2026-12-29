import AddAgentFlow from './AddAgentFlow.mjs';
import Base         from '../../../node_modules/neo.mjs/src/core/Base.mjs';

const
    DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
        day     : 'numeric',
        month   : 'short',
        timeZone: 'UTC',
        year    : 'numeric'
    }),
    /**
     * External hosts the packaged Electron shell hands off to the system browser
     * (mirrors `harness/contentPolicy.mjs#EXTERNAL_LINK_HOSTS`). Only links on these
     * hosts render as clickable anchors; all other URLs render as copyable plain text.
     * @type {ReadonlyArray<String>}
     */
    EXTERNAL_LINK_HOSTS = Object.freeze(['github.com']),
    SVG_BASE64_URI_RE   = /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/,
    SVG_UTF8_URI_RE     = /^data:image\/svg\+xml;charset=utf-8,[^\s"'\\<>()]+$/i;

/**
 * @summary Pure bridge, normalization, formatting, and icon-URI boundary utilities for the ACP
 * coding-agent gallery.
 *
 * Keeps network/bridge interaction, offline notice presentation, accessible card naming,
 * packaged-shell link allowlisting, and `data:image/svg+xml` prefix validation mount-independent
 * and directly unit-testable. SVG sanitization itself is owned by the Fleet
 * (`neo-agent-brain/ai/services/fleet/acp/svgSanitizer.mjs`) on the single ingest path; the client
 * never fetches foreign icon URLs and admits only Fleet-cleaned `data:image/svg+xml` URIs safe for
 * CSS `mask-image`.
 *
 * @class AgentOS.util.AcpGalleryFlow
 * @extends Neo.core.Base
 */
class AcpGalleryFlow extends Base {
    static EXTERNAL_LINK_HOSTS = EXTERNAL_LINK_HOSTS

    static config = {
        /**
         * @member {String} className='AgentOS.util.AcpGalleryFlow'
         * @protected
         */
        className: 'AgentOS.util.AcpGalleryFlow'
    }

    /**
     * @summary Builds the accessible name for a gallery card combining agent name and state
     * (e.g. `"Goose, not available for Windows"`).
     * @param {Object} record Gallery agent record
     * @returns {String} Accessible label including name and availability state
     */
    static accessibleNameFor(record) {
        let name = String(record?.name || record?.id || 'Agent').trim();

        if (record?.runnable === false) {
            let reason = String(record?.reason || 'not available on this machine').trim();

            return `${name}, ${reason}`
        }

        if (record?.alreadyInstalled) {
            return `${name}, already installed`
        }

        if (record?.group === 'free' || record?.freeToStart) {
            return `${name}, free to start`
        }

        return `${name}, available`
    }

    /**
     * @summary Returns a leaf-complete blank `selectedAgent` state object for `Neo.state.Provider`.
     * @returns {Object} Blank selected-agent provider state
     */
    static blankSelectedAgent() {
        return {
            alreadyInstalled : false,
            description      : '',
            group            : 'other',
            iconDataUri      : null,
            id               : null,
            letter           : '',
            license          : 'Not specified',
            licenseOpens     : false,
            licenseUrl       : null,
            maker            : '',
            method           : null,
            name             : '',
            reason           : '',
            repository       : null,
            runnable         : true,
            sizeLabel        : '',
            sourceArchiveHost: null,
            sourceLabel      : '',
            sourceOpens      : false,
            sourceUrl        : null,
            version          : '',
            website          : null,
            websiteLabel     : 'Not listed',
            websiteOpens     : false
        }
    }

    /**
     * @summary Formats an ISO timestamp into a deterministic UTC calendar date for offline notices.
     * @param {String|null} fetchedAt ISO-8601 timestamp
     * @returns {String|null} Formatted date (e.g. `"27 Dec 2026"`), or null when unparseable
     */
    static formatCachedDate(fetchedAt) {
        let parsed = typeof fetchedAt === 'string' && fetchedAt.trim() ? Date.parse(fetchedAt) : NaN;

        if (!Number.isFinite(parsed)) {
            return null
        }

        return DATE_FORMATTER.format(new Date(parsed))
    }

    /**
     * @summary Formats download size metadata into operator-readable text.
     * @param {Object} [record={}] Gallery or inspected agent record
     * @returns {String} Human-readable download size label
     */
    static formatSize(record={}) {
        let bytes = record?.sizeBytes;

        if (record?.sizeKnown && Number.isFinite(bytes) && bytes > 0) {
            if (bytes >= 1024 * 1024) {
                return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
            }

            if (bytes >= 1024) {
                return `${Math.round(bytes / 1024)} KB`
            }

            return `${bytes} B`
        }

        if (record?.alreadyInstalled) {
            return 'Already installed'
        }

        if (record?.method === 'npx' || record?.method === 'uvx') {
            return `Fetched via ${record.method} on first run`
        }

        return 'Size not reported'
    }

    /**
     * @summary Formats provenance/source metadata for the detail panel. Links ONLY the repository
     * URL when its host is opened by the packaged shell (`github.com`); renders binary archive
     * hosts strictly as plain copyable text and never links a raw archive download URL.
     * @param {Object} [record={}] Gallery or inspected agent record
     * @returns {{archiveHost: String|null, label: String, opens: Boolean, url: String|null}}
     */
    static formatSource(record={}) {
        let repoUrl    = AcpGalleryFlow.isSafeExternalUrl(record?.repository) ? record.repository.trim() : null,
            archiveUrl = AcpGalleryFlow.isSafeExternalUrl(record?.sourceUrl) ? record.sourceUrl.trim() : null,
            sourceKind = record?.source === 'private' ? 'Private registry' : 'ACP Registry',
            archiveHost = null;

        if (archiveUrl && archiveUrl !== repoUrl) {
            try {
                archiveHost = new URL(archiveUrl).hostname
            } catch {
                archiveHost = null
            }
        }

        if (repoUrl) {
            try {
                let parsed = new URL(repoUrl),
                    opens  = AcpGalleryFlow.isOpenableExternalUrl(repoUrl);

                return {
                    archiveHost,
                    label: `${parsed.hostname}${parsed.pathname.replace(/\/$/, '')}`,
                    opens,
                    url  : repoUrl
                }
            } catch {
                // Fall through to archive host / package / label-only display
            }
        }

        if (archiveHost) {
            return {
                archiveHost: null,
                label      : archiveHost,
                opens      : false,
                url        : null
            }
        }

        if (record?.packageName) {
            return {
                archiveHost: null,
                label      : `${record.method ? `${record.method}: ` : ''}${record.packageName}`,
                opens      : false,
                url        : null
            }
        }

        return {archiveHost: null, label: sourceKind, opens: false, url: null}
    }

    /**
     * @summary Inspects one ACP agent through the Fleet bridge (`probeSize: true`) to enrich
     * detail-panel facts including binary download size and archive provenance.
     * @param {Object}        [options={}]
     * @param {String}        options.agentId         ACP registry agent id
     * @param {Function|null} [options.bridgeResolver] Optional DI bridge resolver
     * @returns {Promise<Object|null>} Normalized inspection fields, or null when unavailable
     */
    static async inspectAgent({agentId, bridgeResolver=null}={}) {
        let bridge = AddAgentFlow.resolveRegistryBridge(bridgeResolver),
            detail;

        if (!agentId || typeof bridge?.inspectAcpRegistryAgent !== 'function') {
            return null
        }

        try {
            detail = await bridge.inspectAcpRegistryAgent({agentId, probeSize: true})
        } catch {
            return null
        }

        if (!detail || detail.found === false) {
            return null
        }

        return {
            alreadyInstalled: Boolean(detail.alreadyInstalled),
            authors         : Array.isArray(detail.authors) ? detail.authors : undefined,
            description     : typeof detail.description === 'string' ? detail.description : undefined,
            freeToStart     : Boolean(detail.freeToStart),
            group           : detail.group || undefined,
            license         : detail.license ?? null,
            licenseUrl      : AcpGalleryFlow.isSafeExternalUrl(detail.licenseUrl) ? detail.licenseUrl.trim() : null,
            method          : detail.method ?? null,
            packageName     : detail.packageName ?? null,
            reason          : detail.reason ?? null,
            repository      : AcpGalleryFlow.isSafeExternalUrl(detail.repository) ? detail.repository.trim() : null,
            runnable        : typeof detail.runnable === 'boolean' ? detail.runnable : undefined,
            sizeBytes       : Number.isFinite(detail.sizeBytes) ? detail.sizeBytes : null,
            sizeKnown       : Boolean(detail.sizeKnown),
            sourceUrl       : AcpGalleryFlow.isSafeExternalUrl(detail.sourceUrl) ? detail.sourceUrl.trim() : null,
            version         : typeof detail.version === 'string' && detail.version ? detail.version : undefined,
            website         : AcpGalleryFlow.isSafeExternalUrl(detail.website) ? detail.website.trim() : null
        }
    }

    /**
     * @summary Returns whether a URL is opened in the system browser by the packaged shell
     * (`https:`, no credentials, hostname in {@link EXTERNAL_LINK_HOSTS}).
     * @param {*} value Candidate URL string
     * @returns {Boolean} True when clickable as an anchor in the packaged app
     */
    static isOpenableExternalUrl(value) {
        if (!AcpGalleryFlow.isSafeExternalUrl(value)) {
            return false
        }

        try {
            return EXTERNAL_LINK_HOSTS.includes(new URL(value.trim()).hostname)
        } catch {
            return false
        }
    }

    /**
     * @summary Validates that an external URL uses public `https:` without embedded credentials.
     * @param {*} value Candidate URL string
     * @returns {Boolean} True when safe to inspect or display
     */
    static isSafeExternalUrl(value) {
        if (typeof value !== 'string' || !value.trim()) {
            return false
        }

        try {
            let parsed = new URL(value.trim());

            return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === ''
        } catch {
            return false
        }
    }

    /**
     * @summary Single uppercase fallback letter rendered when an agent has no clean SVG icon.
     * @param {Object} record Gallery agent record
     * @returns {String} Single uppercase letter or `'?'`
     */
    static letterFor(record) {
        let source = String(record?.name || record?.id || '').trim(),
            match  = source.match(/[a-z0-9]/i);

        return match ? match[0].toUpperCase() : '?'
    }

    /**
     * @summary Reads the ACP registry catalog from the Fleet bridge, handling offline/cached
     * fallbacks and older bridges without throwing.
     * @param {Object}        [options={}]
     * @param {Function|null} [options.bridgeResolver] Optional DI bridge resolver
     * @param {Boolean}       [options.refresh=false]  Request a registry refresh on the Fleet
     * @returns {Promise<Object>} Typed catalog outcome (`state`, `agents`, `fetchedAt`, `isOffline`, `offlineLine`, `source`, `stale`, `lastError`)
     */
    static async loadCatalog({bridgeResolver=null, refresh=false}={}) {
        let bridge = AddAgentFlow.resolveRegistryBridge(bridgeResolver),
            answer;

        if (!bridge || typeof bridge.listAcpRegistryAgents !== 'function') {
            return {
                agents     : [],
                fetchedAt  : null,
                isOffline  : false,
                lastError  : null,
                offlineLine: '',
                source     : null,
                stale      : false,
                state      : 'unavailable'
            }
        }

        try {
            answer = await bridge.listAcpRegistryAgents(refresh ? {refresh: true} : {})
        } catch (error) {
            return {
                agents     : [],
                fetchedAt  : null,
                isOffline  : false,
                lastError  : error?.message || 'Could not reach the fleet.',
                offlineLine: '',
                source     : null,
                stale      : false,
                state      : error?.fleetWireState === 'unsupported-method' ? 'unavailable' : 'offline'
            }
        }

        if (!Array.isArray(answer?.agents)) {
            return {
                agents     : [],
                fetchedAt  : null,
                isOffline  : false,
                lastError  : null,
                offlineLine: '',
                source     : null,
                stale      : false,
                state      : 'unavailable'
            }
        }

        return AcpGalleryFlow.normalizeCatalog(answer)
    }

    /**
     * @summary Fetches one agent's Fleet-sanitized SVG icon data URI through the Fleet bridge and
     * enforces the `data:image/svg+xml` prefix boundary.
     * @param {Object}        [options={}]
     * @param {String}        options.agentId         ACP registry agent id
     * @param {Function|null} [options.bridgeResolver] Optional DI bridge resolver
     * @returns {Promise<String|null>} Validated `data:image/svg+xml` URI, or null for letter fallback
     */
    static async loadIcon({agentId, bridgeResolver=null}={}) {
        let bridge = AddAgentFlow.resolveRegistryBridge(bridgeResolver),
            reply;

        if (!agentId || typeof bridge?.getAcpRegistryIcon !== 'function') {
            return null
        }

        try {
            reply = await bridge.getAcpRegistryIcon({agentId})
        } catch {
            return null
        }

        if (!reply || reply.available === false) {
            return null
        }

        return AcpGalleryFlow.normalizeIconDataUri(reply.dataUri || null)
    }

    /**
     * @summary Normalizes one raw registry agent entry into the `AcpRegistryAgent` model shape,
     * stripping any raw foreign `icon` URL so only Fleet-cleaned `data:image/svg+xml` URIs render.
     * @param {Object} raw Raw entry from `listAcpRegistryAgents`
     * @returns {Object} Normalized record payload
     */
    static normalizeAgent(raw={}) {
        let authors          = Array.isArray(raw.authors) ? raw.authors.filter(Boolean).map(String) : [],
            alreadyInstalled = Boolean(raw.alreadyInstalled),
            runnable         = raw.runnable !== false,
            freeToStart      = Boolean(raw.freeToStart),
            group            = raw.group || (alreadyInstalled ? 'installed' : (runnable && freeToStart ? 'free' : 'other')),
            maker            = typeof raw.maker === 'string' && raw.maker.trim()
                ? raw.maker.trim()
                : authors.join(', '),
            iconDataUri      = AcpGalleryFlow.normalizeIconDataUri(raw.iconDataUri || null);

        return {
            alreadyInstalled,
            authors,
            description: typeof raw.description === 'string' ? raw.description.trim() : '',
            freeToStart,
            group,
            hasIcon    : Boolean(raw.hasIcon || iconDataUri),
            iconDataUri,
            id         : String(raw.id || ''),
            license    : typeof raw.license === 'string' && raw.license.trim() ? raw.license.trim() : null,
            licenseUrl : AcpGalleryFlow.isSafeExternalUrl(raw.licenseUrl || raw.license_url)
                ? String(raw.licenseUrl || raw.license_url).trim()
                : null,
            maker,
            method     : typeof raw.method === 'string' ? raw.method : null,
            name       : String(raw.name || raw.id || ''),
            packageName: typeof raw.packageName === 'string' ? raw.packageName : null,
            reason     : typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
            repository : AcpGalleryFlow.isSafeExternalUrl(raw.repository) ? raw.repository.trim() : null,
            runnable,
            sizeBytes  : Number.isFinite(raw.sizeBytes) ? raw.sizeBytes : null,
            sizeKnown  : Boolean(raw.sizeKnown),
            source     : typeof raw.source === 'string' ? raw.source : 'public',
            sourceUrl  : AcpGalleryFlow.isSafeExternalUrl(raw.sourceUrl) ? raw.sourceUrl.trim() : null,
            version    : typeof raw.version === 'string' ? raw.version : '',
            website    : AcpGalleryFlow.isSafeExternalUrl(raw.website) ? raw.website.trim() : null
        }
    }

    /**
     * @summary Normalizes a full catalog envelope (from `listAcpRegistryAgents` or test fixtures).
     * Surfaces the offline notice ONLY when `lastError` is non-empty — fresh cached or bundled
     * snapshots with `lastError: null` are not offline.
     * @param {Object} answer Raw catalog envelope
     * @returns {Object} Normalized catalog object
     */
    static normalizeCatalog(answer={}) {
        let agents      = Array.isArray(answer.agents)
                ? answer.agents.filter(item => item?.id).map(item => AcpGalleryFlow.normalizeAgent(item))
                : [],
            fetchedAt   = typeof answer.fetchedAt === 'string' ? answer.fetchedAt : null,
            source      = typeof answer.source === 'string' ? answer.source : 'live',
            stale       = Boolean(answer.stale),
            lastError   = typeof answer.lastError === 'string' && answer.lastError.trim() ? answer.lastError.trim() : null,
            isOffline   = Boolean(lastError),
            dateLabel   = AcpGalleryFlow.formatCachedDate(fetchedAt),
            offlineLine = '';

        if (isOffline) {
            offlineLine = dateLabel
                ? `Offline · showing last known list from ${dateLabel}`
                : 'Offline · showing last known list'
        }

        return {
            agents,
            fetchedAt,
            isOffline,
            lastError,
            offlineLine,
            source,
            stale,
            state: 'loaded'
        }
    }

    /**
     * @summary Enforces the `data:image/svg+xml` prefix boundary for Fleet-cleaned icons so foreign
     * URLs and CSS-breaking tokens never reach the DOM. SVG sanitization itself runs in the Fleet.
     * @param {String|null} input Candidate `data:image/svg+xml` URI from Fleet
     * @returns {String|null} Validated `data:image/svg+xml` URI, or null for letter fallback
     */
    static normalizeIconDataUri(input) {
        if (typeof input !== 'string') {
            return null
        }

        let trimmed = input.trim();

        if (!trimmed) {
            return null
        }

        return SVG_BASE64_URI_RE.test(trimmed) || SVG_UTF8_URI_RE.test(trimmed) ? trimmed : null
    }

    /**
     * @summary Projects one gallery record (or null) onto the leaf-complete `selectedAgent` shape
     * stored in the gallery's `Neo.state.Provider`.
     * @param {Object|null} record Selected `AcpRegistryAgent` record or plain object
     * @returns {Object} Provider-ready `selectedAgent` state
     */
    static projectSelectedAgent(record) {
        if (!record?.id) {
            return AcpGalleryFlow.blankSelectedAgent()
        }

        let source     = AcpGalleryFlow.formatSource(record),
            licenseUrl = AcpGalleryFlow.isSafeExternalUrl(record.licenseUrl) ? record.licenseUrl.trim() : null,
            website    = AcpGalleryFlow.isSafeExternalUrl(record.website) ? record.website.trim() : null,
            websiteLabel;

        if (website) {
            websiteLabel = website.replace(/^https:\/\//, '').replace(/\/$/, '')
        } else {
            websiteLabel = 'Not listed'
        }

        return {
            alreadyInstalled : Boolean(record.alreadyInstalled),
            description      : record.description || '',
            group            : record.group || 'other',
            iconDataUri      : AcpGalleryFlow.normalizeIconDataUri(record.iconDataUri),
            id               : record.id,
            letter           : AcpGalleryFlow.letterFor(record),
            license          : record.license || 'Not specified',
            licenseOpens     : AcpGalleryFlow.isOpenableExternalUrl(licenseUrl),
            licenseUrl,
            maker            : record.maker || 'Community',
            method           : record.method || null,
            name             : record.name || record.id,
            reason           : record.runnable === false ? (record.reason || 'Not available on this machine') : '',
            repository       : AcpGalleryFlow.isSafeExternalUrl(record.repository) ? record.repository.trim() : null,
            runnable         : record.runnable !== false,
            sizeLabel        : AcpGalleryFlow.formatSize(record),
            sourceArchiveHost: source.archiveHost,
            sourceLabel      : source.label,
            sourceOpens      : source.opens,
            sourceUrl        : source.url,
            version          : record.version || '',
            website,
            websiteLabel,
            websiteOpens     : AcpGalleryFlow.isOpenableExternalUrl(website)
        }
    }
}

export default Neo.setupClass(AcpGalleryFlow);
