import AddAgentFlow from './AddAgentFlow.mjs';
import Base         from '../../../node_modules/neo.mjs/src/core/Base.mjs';

const
    DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
        day     : 'numeric',
        month   : 'short',
        timeZone: 'UTC',
        year    : 'numeric'
    }),
    DRAWABLE_SVG_TAG_RE  = /<(?:path|circle|ellipse|rect|polygon|polyline|line|g|text|use)\b/i,
    EVENT_ATTR_RE        = /\s+on[a-z][a-z0-9_-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    EXTERNAL_REF_ATTR_RE = /\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:https?:|\/\/|javascript:|vbscript:|data:)[^"]*"|'\s*(?:https?:|\/\/|javascript:|vbscript:|data:)[^']*'|(?:https?:|\/\/|javascript:|vbscript:|data:)[^\s>]+)/gi,
    EXTERNAL_STYLE_RE    = /url\(\s*['"]?\s*(?:https?:|\/\/|javascript:|data:)[^)]*\)/gi,
    FORBIDDEN_BLOCK_RE    = /<(?:script|foreignobject|iframe|object|embed|style|link|meta|base|audio|video|animate|set|handler|listener|image|feimage)\b[^>]*>[\s\S]*?<\/(?:script|foreignobject|iframe|object|embed|style|link|meta|base|audio|video|animate|set|handler|listener|image|feimage)\s*>/gi,
    FORBIDDEN_SELF_RE     = /<(?:script|foreignobject|iframe|object|embed|style|link|meta|base|audio|video|animate|set|handler|listener|image|feimage)\b[^>]*\/?>/gi,
    FORBIDDEN_RESIDUAL_RE = /<(?:script|foreignobject|iframe|object|embed|style|link|meta|base|audio|video|animate|set|handler|listener|image|feimage)\b|javascript:|vbscript:|\son[a-z]+\s*=/i,
    MAX_SVG_CHARS        = 131072,
    PROCESSING_DECL_RE   = /<\?xml-stylesheet[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!ENTITY[\s\S]*?>/gi,
    SVG_DATA_URI_PREFIX  = /^data:image\/svg\+xml(?:\s*;\s*charset=utf-?8)?(\s*;\s*base64)?,(.*)$/i,
    SVG_ROOT_RE          = /^<svg\b[^>]*>[\s\S]*<\/svg>$/i;

/**
 * @summary Pure bridge, normalization, formatting, and defense-in-depth SVG sanitization utilities
 * for the ACP agent gallery.
 *
 * Keeps network/bridge interaction, offline cache-date presentation, accessible card naming, and
 * strict SVG icon sanitization mount-independent and directly unit-testable. Foreign icon URLs are
 * never emitted to the DOM; only Fleet-delivered SVG payloads validated as clean `data:image/svg+xml`
 * URIs survive, and anything unsafe or absent resolves cleanly to `null` (the letter fallback).
 *
 * @class AgentOS.util.AcpGalleryFlow
 * @extends Neo.core.Base
 */
class AcpGalleryFlow extends Base {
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
            alreadyInstalled: false,
            description     : '',
            group           : 'other',
            iconDataUri     : null,
            id              : null,
            letter          : '',
            license         : 'Not specified',
            licenseUrl      : null,
            maker           : '',
            method          : null,
            name            : '',
            reason          : '',
            repository      : null,
            runnable        : true,
            sizeLabel       : '',
            sourceLabel     : '',
            sourceUrl       : null,
            version         : '',
            website         : null,
            websiteLabel    : 'Not listed'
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
     * @summary Formats provenance/source metadata for the detail panel.
     * @param {Object} [record={}] Gallery or inspected agent record
     * @returns {{label: String, url: String|null}} Source label and optional safe external URL
     */
    static formatSource(record={}) {
        let candidateUrl = AcpGalleryFlow.isSafeExternalUrl(record?.sourceUrl)
                ? record.sourceUrl.trim()
                : (AcpGalleryFlow.isSafeExternalUrl(record?.repository) ? record.repository.trim() : null),
            sourceKind   = record?.source === 'private' ? 'Private registry' : 'ACP Registry';

        if (candidateUrl) {
            try {
                let parsed = new URL(candidateUrl);

                return {
                    label: `${parsed.hostname}${parsed.pathname.replace(/\/$/, '')}`,
                    url  : candidateUrl
                }
            } catch {
                // Fall through to label-only display
            }
        }

        if (record?.packageName) {
            return {label: `${record.method ? `${record.method}: ` : ''}${record.packageName}`, url: null}
        }

        return {label: sourceKind, url: null}
    }

    /**
     * @summary Inspects one ACP agent through the Fleet bridge to enrich detail-panel facts.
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
            detail = await bridge.inspectAcpRegistryAgent({agentId})
        } catch {
            return null
        }

        if (!detail || detail.found === false) {
            return null
        }

        return {
            alreadyInstalled       : Boolean(detail.alreadyInstalled),
            authors                : Array.isArray(detail.authors) ? detail.authors : undefined,
            currentVersionInstalled: Boolean(detail.currentVersionInstalled),
            description            : typeof detail.description === 'string' ? detail.description : undefined,
            freeToStart            : Boolean(detail.freeToStart),
            group                  : detail.group || undefined,
            hasChecksum            : Boolean(detail.hasChecksum),
            installedVersions      : Array.isArray(detail.installedVersions) ? detail.installedVersions : undefined,
            license                : detail.license ?? null,
            licenseUrl             : AcpGalleryFlow.isSafeExternalUrl(detail.licenseUrl) ? detail.licenseUrl.trim() : null,
            method                 : detail.method ?? null,
            packageName            : detail.packageName ?? null,
            reason                 : detail.reason ?? null,
            repository             : AcpGalleryFlow.isSafeExternalUrl(detail.repository) ? detail.repository.trim() : null,
            runnable               : typeof detail.runnable === 'boolean' ? detail.runnable : undefined,
            sha256                 : detail.sha256 ?? null,
            sizeBytes              : Number.isFinite(detail.sizeBytes) ? detail.sizeBytes : null,
            sizeKnown              : Boolean(detail.sizeKnown),
            sourceUrl              : AcpGalleryFlow.isSafeExternalUrl(detail.sourceUrl) ? detail.sourceUrl.trim() : null,
            target                 : detail.target ?? null,
            version                : typeof detail.version === 'string' && detail.version ? detail.version : undefined,
            website                : AcpGalleryFlow.isSafeExternalUrl(detail.website) ? detail.website.trim() : null
        }
    }

    /**
     * @summary Validates that an external link uses public `https:` without embedded credentials.
     * @param {*} value Candidate URL string
     * @returns {Boolean} True when safe to display as an external link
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
     * @summary Fetches one agent's sanitized SVG icon through the Fleet bridge and enforces
     * client-side SVG sanitization before returning a `data:image/svg+xml` URI.
     * @param {Object}        [options={}]
     * @param {String}        options.agentId         ACP registry agent id
     * @param {Function|null} [options.bridgeResolver] Optional DI bridge resolver
     * @returns {Promise<String|null>} Sanitized SVG `data:` URI, or null for letter fallback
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

        return AcpGalleryFlow.sanitizeSvgDataUri(reply.svg || reply.dataUri || null)
    }

    /**
     * @summary Normalizes one raw registry agent entry into the `AcpRegistryAgent` model shape,
     * stripping any raw foreign `icon` URL so only Fleet-cleaned `data:` URIs can ever render.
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
            iconDataUri      = AcpGalleryFlow.sanitizeSvgDataUri(raw.iconSvg || raw.iconDataUri || null);

        return {
            alreadyInstalled,
            authors,
            currentVersionInstalled: Boolean(raw.currentVersionInstalled),
            description            : typeof raw.description === 'string' ? raw.description.trim() : '',
            freeToStart,
            group,
            hasChecksum            : Boolean(raw.hasChecksum),
            hasIcon                : Boolean(raw.hasIcon || iconDataUri || raw.iconPath),
            iconDataUri,
            iconPath               : typeof raw.iconPath === 'string' && raw.iconPath.startsWith('/fleet/') ? raw.iconPath : null,
            id                     : String(raw.id || ''),
            installedVersions      : Array.isArray(raw.installedVersions) ? raw.installedVersions.map(String) : [],
            license                : typeof raw.license === 'string' && raw.license.trim() ? raw.license.trim() : null,
            licenseUrl             : AcpGalleryFlow.isSafeExternalUrl(raw.licenseUrl || raw.license_url)
                ? String(raw.licenseUrl || raw.license_url).trim()
                : null,
            maker,
            method                 : typeof raw.method === 'string' ? raw.method : null,
            name                   : String(raw.name || raw.id || ''),
            packageName            : typeof raw.packageName === 'string' ? raw.packageName : null,
            reason                 : typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
            repository             : AcpGalleryFlow.isSafeExternalUrl(raw.repository) ? raw.repository.trim() : null,
            runnable,
            sha256                 : typeof raw.sha256 === 'string' ? raw.sha256 : null,
            sizeBytes              : Number.isFinite(raw.sizeBytes) ? raw.sizeBytes : null,
            sizeKnown              : Boolean(raw.sizeKnown),
            source                 : typeof raw.source === 'string' ? raw.source : 'public',
            sourceUrl              : AcpGalleryFlow.isSafeExternalUrl(raw.sourceUrl) ? raw.sourceUrl.trim() : null,
            target                 : typeof raw.target === 'string' ? raw.target : null,
            version                : typeof raw.version === 'string' ? raw.version : '',
            website                : AcpGalleryFlow.isSafeExternalUrl(raw.website) ? raw.website.trim() : null
        }
    }

    /**
     * @summary Normalizes a full catalog envelope (from `listAcpRegistryAgents` or test fixtures)
     * and computes offline/cached banner text when serving a stale or cached snapshot.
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
            isOffline   = Boolean(stale || lastError || source === 'cache' || source === 'bundled'),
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
     * @summary Projects one gallery record (or null) onto the leaf-complete `selectedAgent` shape
     * stored in the gallery's `Neo.state.Provider`.
     * @param {Object|null} record Selected `AcpRegistryAgent` record or plain object
     * @returns {Object} Provider-ready `selectedAgent` state
     */
    static projectSelectedAgent(record) {
        if (!record?.id) {
            return AcpGalleryFlow.blankSelectedAgent()
        }

        let source  = AcpGalleryFlow.formatSource(record),
            website = AcpGalleryFlow.isSafeExternalUrl(record.website) ? record.website.trim() : null,
            websiteLabel;

        if (website) {
            try {
                websiteLabel = new URL(website).hostname.replace(/^www\./, '')
            } catch {
                websiteLabel = website
            }
        } else {
            websiteLabel = 'Not listed'
        }

        return {
            alreadyInstalled: Boolean(record.alreadyInstalled),
            description     : record.description || '',
            group           : record.group || 'other',
            iconDataUri     : AcpGalleryFlow.sanitizeSvgDataUri(record.iconDataUri),
            id              : record.id,
            letter          : AcpGalleryFlow.letterFor(record),
            license         : record.license || 'Not specified',
            licenseUrl      : AcpGalleryFlow.isSafeExternalUrl(record.licenseUrl) ? record.licenseUrl.trim() : null,
            maker           : record.maker || 'Community',
            method          : record.method || null,
            name            : record.name || record.id,
            reason          : record.runnable === false ? (record.reason || 'Not available on this machine') : '',
            repository      : AcpGalleryFlow.isSafeExternalUrl(record.repository) ? record.repository.trim() : null,
            runnable        : record.runnable !== false,
            sizeLabel       : AcpGalleryFlow.formatSize(record),
            sourceLabel     : source.label,
            sourceUrl       : source.url,
            version         : record.version || '',
            website,
            websiteLabel
        }
    }

    /**
     * @summary Defense-in-depth SVG sanitizer converting raw SVG or a `data:image/svg+xml` URI
     * into a strictly cleaned UTF-8 `data:image/svg+xml;charset=utf-8,...` URI.
     *
     * Rejects foreign URLs outright, strips `<script>`, `<foreignObject>`, embedded frames/objects,
     * `<style>`, `on*` event handler attributes, `javascript:` URLs, and external `http(s):`
     * references inside SVG. Returns `null` (triggering letter fallback) if nothing drawable remains
     * or any forbidden pattern survives.
     * @param {String|null} input Raw SVG markup or `data:image/svg+xml` URI
     * @returns {String|null} Clean `data:image/svg+xml;charset=utf-8,...` URI, or null
     */
    static sanitizeSvgDataUri(input) {
        if (typeof input !== 'string' || !input.trim() || input.length > MAX_SVG_CHARS * 2) {
            return null
        }

        let trimmed = input.trim(),
            rawSvg  = null,
            match   = trimmed.match(SVG_DATA_URI_PREFIX);

        if (match) {
            let isBase64 = Boolean(match[1]),
                payload  = match[2] || '';

            try {
                rawSvg = isBase64 ? globalThis.atob(payload) : decodeURIComponent(payload)
            } catch {
                return null
            }
        } else if (trimmed.startsWith('<')) {
            rawSvg = trimmed
        } else {
            // Foreign http(s) URLs or unknown schemes are refused outright
            return null
        }

        let cleaned = AcpGalleryFlow.sanitizeSvgMarkup(rawSvg);

        return cleaned ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleaned)}` : null
    }

    /**
     * @summary Strips active content, event handlers, and external references from raw SVG markup.
     * @param {String} rawSvg Candidate SVG XML string
     * @returns {String|null} Cleaned `<svg>...</svg>` string, or null when unsafe or empty
     */
    static sanitizeSvgMarkup(rawSvg) {
        if (typeof rawSvg !== 'string' || rawSvg.length === 0 || rawSvg.length > MAX_SVG_CHARS) {
            return null
        }

        let cleaned = rawSvg
            .replace(/^\uFEFF/, '')
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(PROCESSING_DECL_RE, '')
            .replace(FORBIDDEN_BLOCK_RE, '')
            .replace(FORBIDDEN_SELF_RE, '')
            .replace(EVENT_ATTR_RE, '')
            .replace(EXTERNAL_REF_ATTR_RE, '')
            .replace(EXTERNAL_STYLE_RE, 'none')
            .trim();

        if (!SVG_ROOT_RE.test(cleaned)) {
            return null
        }

        if (FORBIDDEN_RESIDUAL_RE.test(cleaned)) {
            return null
        }

        if (!DRAWABLE_SVG_TAG_RE.test(cleaned)) {
            return null
        }

        return cleaned
    }
}

export default Neo.setupClass(AcpGalleryFlow);
