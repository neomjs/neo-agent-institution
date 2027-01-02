/**
 * @module harness/credentialVerify
 * @summary Main-process verification for the first-run setup card's two secrets: the GitHub token
 * (`plane-credential`) and the Gemini API key (`provider-key`). Every check rejects obvious
 * wrong-provider prefixes locally before any network traffic, sends credentials in HTTP headers
 * only (never URL query strings), bounds network wait with a short abort timeout, and returns a
 * sanitized status object with fixed human-readable error sentences — never logging or echoing any
 * secret value.
 */

/**
 * Valid verification statuses cached in main process and surfaced to the setup card.
 * @type {Readonly<Set<String>>}
 */
export const VALID_VERIFICATION_STATUSES = Object.freeze(new Set(['verified', 'invalid', 'unverified']));

/**
 * Default timeout in milliseconds for a single credential verification request.
 * @type {Number}
 */
export const DEFAULT_VERIFY_TIMEOUT_MS = 8_000;

/**
 * Canonical GitHub user identity endpoint used to verify a GitHub token and resolve its login.
 * @type {String}
 */
export const GITHUB_USER_URL = 'https://api.github.com/user';

/**
 * Canonical Gemini models list endpoint (minimal payload) used to verify a Gemini API key via
 * the `x-goog-api-key` header — never a `?key=` query parameter.
 * @type {String}
 */
export const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1';

/**
 * How a GitHub or GitLab token begins: rejected before any provider-key network request so a
 * clipboard-carried forge token is never sent to a model provider.
 * @type {RegExp}
 */
export const FORGE_TOKEN = /^(gh[pousr]_|github_pat_|glpat-)/;

/**
 * How a GitLab token begins: rejected locally before any GitHub `/user` network request so a
 * GitLab personal, project, group, deploy, runner, or agent token is never sent to `api.github.com`.
 * @type {RegExp}
 */
export const GITLAB_TOKEN = /^gl(?:pat|dt|rt|oas|agent|cbt)-/;

/**
 * How a Google / Gemini API key begins: rejected locally before any GitHub `/user` network request
 * so a model-provider API key is never sent to `api.github.com`.
 * @type {RegExp}
 */
export const GEMINI_KEY_PREFIX = /^AIza/;

/**
 * Fixed one-sentence rejection copy shown inside the credential window. Never interpolated with
 * credential values or raw upstream error bodies.
 * @type {Readonly<{apiKeyAsGitHubToken: String, forgeTokenAsKey: String, geminiInvalid: String, githubInvalid: String, gitlabTokenAsGitHub: String}>}
 */
export const VERIFY_MESSAGES = Object.freeze({
    apiKeyAsGitHubToken: 'That is a Gemini API key, not a GitHub token.',
    forgeTokenAsKey    : 'That is a GitHub or GitLab token, not the API key.',
    geminiInvalid      : 'Gemini didn\'t accept that API key. Check it and try again.',
    githubInvalid      : 'GitHub didn\'t accept that token. Check it and try again.',
    gitlabTokenAsGitHub: 'That is a GitLab token, not a GitHub token.'
});

const GITHUB_LOGIN_PATTERN = /^[a-zA-Z0-9._-]+(?:\[bot\])?$/;

/**
 * @summary Tests whether a candidate string begins with a known GitHub or GitLab token prefix.
 * @param {*} value Candidate credential value.
 * @returns {Boolean}
 */
export function isForgeToken(value) {
    return typeof value === 'string' && FORGE_TOKEN.test(value.trim())
}

/**
 * @summary Tests whether a candidate string begins with a known GitLab token prefix.
 * @param {*} value Candidate credential value.
 * @returns {Boolean}
 */
export function isGitLabToken(value) {
    return typeof value === 'string' && GITLAB_TOKEN.test(value.trim())
}

/**
 * @summary Sanitizes a GitHub login returned by `/user`, rejecting control characters, whitespace,
 * excessive length, or any value that echoes the submitted token.
 * @param {*}      raw   Raw `login` property from JSON response.
 * @param {String} token Trimmed submitted token (never reflected as a login).
 * @returns {String|null}
 */
function sanitizeGitHubLogin(raw, token) {
    if (typeof raw !== 'string') return null;

    const login = raw.trim().replace(/^@+/, '');

    if (!login || login.length > 100 || login === token || !GITHUB_LOGIN_PATTERN.test(login)) {
        return null
    }

    return login
}

/**
 * @summary Performs one bounded GET request with an `AbortController` timeout and `redirect: 'manual'`
 * so authorization headers never follow unexpected redirects.
 * @param {Object}   options
 * @param {Function} options.fetchImpl Fetch implementation.
 * @param {Object}   options.headers   Request headers.
 * @param {Number}   options.timeoutMs Timeout in milliseconds.
 * @param {String}   options.url       Target URL (must never contain credentials).
 * @returns {Promise<Response|null>} Response, or `null` on network failure / timeout / abort.
 */
async function boundedGet({fetchImpl, headers, timeoutMs, url}) {
    if (typeof fetchImpl !== 'function') return null;

    const
        controller = new AbortController(),
        delay      = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_VERIFY_TIMEOUT_MS,
        timer      = setTimeout(() => controller.abort(), delay);

    timer.unref?.();

    try {
        return await fetchImpl(url, {
            headers,
            method  : 'GET',
            redirect: 'manual',
            signal  : controller.signal
        })
    } catch {
        return null
    } finally {
        clearTimeout(timer)
    }
}

/**
 * @summary Verifies a GitHub token against `GET /user` using `Authorization: Bearer`.
 * GitLab tokens (`glpat-…`) and Gemini API keys (`AIza…`) are rejected locally with zero network
 * requests. HTTP 200 with a valid login → `verified`; HTTP 401 or non-rate-limited HTTP 403 →
 * `invalid`; rate-limited 403, 429, 5xx, network failures, and timeouts → `unverified`.
 * @param {Object}   options
 * @param {String}   options.token                          Candidate GitHub token.
 * @param {Function} [options.fetchImpl=globalThis.fetch]   Injectable fetch implementation.
 * @param {String}   [options.url=GITHUB_USER_URL]          Endpoint URL override for tests.
 * @param {Number}   [options.timeoutMs=DEFAULT_VERIFY_TIMEOUT_MS] Request timeout in ms.
 * @returns {Promise<{login: String|null, message: String|null, status: 'invalid'|'unverified'|'verified'}>}
 */
export async function verifyGitHubToken({token, fetchImpl = globalThis.fetch, url = GITHUB_USER_URL, timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS}) {
    const trimmed = typeof token === 'string' ? token.trim() : '';

    if (!trimmed) {
        return {login: null, message: VERIFY_MESSAGES.githubInvalid, status: 'invalid'}
    }

    if (isGitLabToken(trimmed)) {
        return {login: null, message: VERIFY_MESSAGES.gitlabTokenAsGitHub, status: 'invalid'}
    }

    if (GEMINI_KEY_PREFIX.test(trimmed)) {
        return {login: null, message: VERIFY_MESSAGES.apiKeyAsGitHubToken, status: 'invalid'}
    }

    const response = await boundedGet({
        fetchImpl,
        headers  : {
            Accept      : 'application/vnd.github+json',
            Authorization: `Bearer ${trimmed}`,
            'User-Agent': 'Neo-Fleet-Manager'
        },
        timeoutMs,
        url
    });

    if (!response) {
        return {login: null, message: null, status: 'unverified'}
    }

    if (response.status === 200) {
        try {
            const
                data  = await response.json(),
                login = sanitizeGitHubLogin(data?.login, trimmed);

            return login
                ? {login, message: null, status: 'verified'}
                : {login: null, message: null, status: 'unverified'}
        } catch {
            return {login: null, message: null, status: 'unverified'}
        }
    }

    if (response.status === 401) {
        return {login: null, message: VERIFY_MESSAGES.githubInvalid, status: 'invalid'}
    }

    if (response.status === 403) {
        const
            remaining  = response.headers?.get?.('x-ratelimit-remaining'),
            retryAfter = response.headers?.get?.('retry-after');

        if (remaining === '0' || Boolean(retryAfter)) {
            return {login: null, message: null, status: 'unverified'}
        }

        return {login: null, message: VERIFY_MESSAGES.githubInvalid, status: 'invalid'}
    }

    return {login: null, message: null, status: 'unverified'}
}

/**
 * @summary Verifies a Gemini API key against `GET /v1beta/models?pageSize=1` using the
 * `x-goog-api-key` header (never `?key=`). Forge tokens are rejected locally before any network
 * request. HTTP 200 → `verified`; HTTP 400/401/403 → `invalid`; 429/5xx/network/timeout → `unverified`.
 * @param {Object}   options
 * @param {String}   options.key                            Candidate Gemini API key.
 * @param {Function} [options.fetchImpl=globalThis.fetch]   Injectable fetch implementation.
 * @param {String}   [options.url=GEMINI_MODELS_URL]        Endpoint URL override for tests.
 * @param {Number}   [options.timeoutMs=DEFAULT_VERIFY_TIMEOUT_MS] Request timeout in ms.
 * @returns {Promise<{login: null, message: String|null, status: 'invalid'|'unverified'|'verified'}>}
 */
export async function verifyGeminiKey({key, fetchImpl = globalThis.fetch, url = GEMINI_MODELS_URL, timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS}) {
    const trimmed = typeof key === 'string' ? key.trim() : '';

    if (!trimmed) {
        return {login: null, message: VERIFY_MESSAGES.geminiInvalid, status: 'invalid'}
    }

    if (isForgeToken(trimmed)) {
        return {login: null, message: VERIFY_MESSAGES.forgeTokenAsKey, status: 'invalid'}
    }

    const response = await boundedGet({
        fetchImpl,
        headers  : {
            Accept          : 'application/json',
            'x-goog-api-key': trimmed
        },
        timeoutMs,
        url
    });

    if (!response) {
        return {login: null, message: null, status: 'unverified'}
    }

    if (response.status === 200) {
        return {login: null, message: null, status: 'verified'}
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
        return {login: null, message: VERIFY_MESSAGES.geminiInvalid, status: 'invalid'}
    }

    return {login: null, message: null, status: 'unverified'}
}

/**
 * @summary Dispatches verification for one first-run setup credential step (`plane-credential` or
 * `provider-key`). Unknown providers stay `unverified` so keys are never sent to the wrong host.
 * @param {Object}      options
 * @param {String}      options.stepId                          `plane-credential` | `provider-key`.
 * @param {String}      options.value                           Submitted or stored credential value.
 * @param {String|null} [options.provider=null]                 Preset model provider (`gemini`, etc.).
 * @param {Function}    [options.fetchImpl=globalThis.fetch]    Injectable fetch implementation.
 * @param {Object|null} [options.endpoints=null]                Optional `{github, gemini}` URL overrides.
 * @param {Number}      [options.timeoutMs=DEFAULT_VERIFY_TIMEOUT_MS] Request timeout in ms.
 * @returns {Promise<{login: String|null, message: String|null, status: 'invalid'|'unverified'|'verified'}>}
 */
export async function verifySetupCredential({stepId, value, provider = null, fetchImpl = globalThis.fetch, endpoints = null, timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS}) {
    if (stepId === 'plane-credential') {
        return verifyGitHubToken({
            fetchImpl,
            timeoutMs,
            token: value,
            url  : endpoints?.github ?? GITHUB_USER_URL
        })
    }

    if (stepId === 'provider-key') {
        if (isForgeToken(value)) {
            return {login: null, message: VERIFY_MESSAGES.forgeTokenAsKey, status: 'invalid'}
        }

        if (provider && provider !== 'gemini') {
            return {login: null, message: null, status: 'unverified'}
        }

        return verifyGeminiKey({
            fetchImpl,
            key      : value,
            timeoutMs,
            url      : endpoints?.gemini ?? GEMINI_MODELS_URL
        })
    }

    return {login: null, message: null, status: 'unverified'}
}

/**
 * @summary Projects verification state to the safe, non-secret renderer payload (`{status, login}`).
 * @param {Object} verification
 * @returns {{login: String|null, status: String}}
 */
export function publicVerification(verification) {
    return {
        login : verification.status === 'verified' && typeof verification.login === 'string' && verification.login ? verification.login : null,
        status: verification.status
    }
}
