import {expect, test} from '@playwright/test';
import http             from 'node:http';
import {
    GEMINI_MODELS_URL,
    GITHUB_USER_URL,
    VERIFY_MESSAGES,
    isForgeToken,
    isGitLabToken,
    verifyGeminiKey,
    verifyGitHubToken,
    verifySetupCredential
} from '../../../../harness/credentialVerify.mjs';

/**
 * @summary Starts a real loopback HTTP server on an ephemeral port and records every request's
 * method, raw URL, and headers so specs can assert wire-level header/query behavior.
 * @param {Function} handler `(req, res) => void`
 * @returns {Promise<{baseUrl: String, close: Function, requests: Object[]}>}
 */
async function startLoopbackServer(handler) {
    const
        requests = [],
        server   = http.createServer((req, res) => {
            requests.push({
                headers: {...req.headers},
                method : req.method,
                url    : req.url
            });
            handler(req, res)
        });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    const {port} = server.address();

    return {
        baseUrl : `http://127.0.0.1:${port}`,
        close   : () => new Promise(resolve => server.close(resolve)),
        requests
    }
}

/**
 * @summary Allocates a loopback port and immediately closes it so requests hit `ECONNREFUSED`
 * deterministically without touching the network.
 * @returns {Promise<String>}
 */
async function closedLoopbackBaseUrl() {
    const server = http.createServer();

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    const {port} = server.address();

    await new Promise(resolve => server.close(resolve));

    return `http://127.0.0.1:${port}`
}

test.describe('harness/credentialVerify — GitHub and Gemini credential verification against real loopback servers', () => {
    test('GitHub: valid token sends Bearer header (never query string) and resolves login; invalid 401/403 is rejected with one static sentence; rate-limit 403 and 5xx stay unverified', async () => {
        const
            validToken   = 'ghp_validLoopbackTokenSecret0123456789',
            badToken     = 'ghp_madeUpLoopbackTokenSecret987654321',
            rateLimited  = 'ghp_rateLimitedTokenSecret0000000000',
            serverError  = 'ghp_serverErrorTokenSecret0000000000',
            echoedToken  = 'ghp_echoedAsLoginSecret0000000000000',
            server       = await startLoopbackServer((req, res) => {
                const auth = req.headers.authorization;

                if (auth === `Bearer ${validToken}`) {
                    res.writeHead(200, {'content-type': 'application/json'});
                    res.end(JSON.stringify({login: 'octocat'}));
                    return
                }

                if (auth === `Bearer ${echoedToken}`) {
                    res.writeHead(200, {'content-type': 'application/json'});
                    res.end(JSON.stringify({login: echoedToken}));
                    return
                }

                if (auth === `Bearer ${rateLimited}`) {
                    res.writeHead(403, {'content-type': 'application/json', 'x-ratelimit-remaining': '0'});
                    res.end(JSON.stringify({message: 'API rate limit exceeded'}));
                    return
                }

                if (auth === `Bearer ${serverError}`) {
                    res.writeHead(503, {'content-type': 'application/json'});
                    res.end(JSON.stringify({message: 'Service Unavailable'}));
                    return
                }

                res.writeHead(401, {'content-type': 'application/json'});
                res.end(JSON.stringify({message: 'Bad credentials'}))
            });

        try {
            const url = `${server.baseUrl}/user`;

            const ok = await verifyGitHubToken({token: `  ${validToken}\n`, url});

            expect(ok).toEqual({login: 'octocat', message: null, status: 'verified'});
            expect(server.requests[0]).toMatchObject({
                method : 'GET',
                url    : '/user',
                headers: {
                    accept       : 'application/vnd.github+json',
                    authorization: `Bearer ${validToken}`,
                    'user-agent' : 'Neo-Fleet-Manager'
                }
            });

            const rejected = await verifyGitHubToken({token: badToken, url});

            expect(rejected).toEqual({login: null, message: VERIFY_MESSAGES.githubInvalid, status: 'invalid'});
            expect(JSON.stringify(rejected)).not.toContain(badToken);

            const limited = await verifyGitHubToken({token: rateLimited, url});

            expect(limited).toEqual({login: null, message: null, status: 'unverified'});

            const transient = await verifyGitHubToken({token: serverError, url});

            expect(transient).toEqual({login: null, message: null, status: 'unverified'});

            const reflected = await verifyGitHubToken({token: echoedToken, url});

            expect(reflected, 'a server echoing the submitted token as login is never accepted').toEqual({login: null, message: null, status: 'unverified'});

            // AC-5: no token value ever appears in any request URL/query string
            for (const request of server.requests) {
                expect(request.url).toBe('/user');
                expect(request.url).not.toContain('ghp_')
            }
        } finally {
            await server.close()
        }
    });

    test('GitHub: GitLab tokens (glpat-… / gldt-…) and Gemini API keys (AIza…) reject locally with zero network requests and never echo the value', async () => {
        const
            gitlabPat     = 'glpat-loopbackGitLabTokenNeverSent000',
            gitlabDeploy  = 'gldt-loopbackGitLabDeployNeverSent000',
            geminiKey     = 'AIzaLoopbackGeminiKeyNeverSent000',
            server        = await startLoopbackServer((req, res) => {
                res.writeHead(200, {'content-type': 'application/json'});
                res.end(JSON.stringify({login: 'should-never-be-called'}))
            });

        try {
            const url = `${server.baseUrl}/user`;

            expect(isGitLabToken(gitlabPat)).toBe(true);
            expect(isGitLabToken(gitlabDeploy)).toBe(true);
            expect(isGitLabToken('ghp_notGitLab')).toBe(false);
            expect(isGitLabToken(geminiKey)).toBe(false);

            for (const candidate of [gitlabPat, `  ${gitlabDeploy}\n`]) {
                const verdict = await verifyGitHubToken({token: candidate, url});

                expect(verdict).toEqual({login: null, message: VERIFY_MESSAGES.gitlabTokenAsGitHub, status: 'invalid'});
                expect(JSON.stringify(verdict)).not.toContain(candidate.trim())
            }

            const viaSetup = await verifySetupCredential({
                endpoints: {github: url},
                stepId   : 'plane-credential',
                value    : gitlabPat
            });

            expect(viaSetup).toEqual({login: null, message: VERIFY_MESSAGES.gitlabTokenAsGitHub, status: 'invalid'});

            const apiKeyVerdict = await verifyGitHubToken({token: geminiKey, url});

            expect(apiKeyVerdict).toEqual({login: null, message: VERIFY_MESSAGES.apiKeyAsGitHubToken, status: 'invalid'});
            expect(JSON.stringify(apiKeyVerdict)).not.toContain(geminiKey);

            expect(server.requests, 'wrong-provider tokens are rejected locally without contacting api.github.com').toHaveLength(0)
        } finally {
            await server.close()
        }
    });

    test('Gemini: valid key sends x-goog-api-key header (NEVER ?key= query param); 400/401/403 is rejected; 429/5xx stays unverified; forge tokens reject locally with zero network requests', async () => {
        const
            validKey   = 'gemini-loopback-valid-key-fixture',
            badKey     = 'gemini-loopback-bad-key-fixture',
            quotaKey   = 'gemini-loopback-quota-key-fixture',
            forgeToken = 'ghp_clipboardForgeTokenNeverSentToGemini', // secret-scan-ok: synthetic forge-token fixture for local-rejection test
            server     = await startLoopbackServer((req, res) => {
                const key = req.headers['x-goog-api-key'];

                if (key === validKey) {
                    res.writeHead(200, {'content-type': 'application/json'});
                    res.end(JSON.stringify({models: [{name: 'models/gemini-2.5-pro'}]}));
                    return
                }

                if (key === quotaKey) {
                    res.writeHead(429, {'content-type': 'application/json'});
                    res.end(JSON.stringify({error: {code: 429, message: 'Resource exhausted'}}));
                    return
                }

                res.writeHead(400, {'content-type': 'application/json'});
                res.end(JSON.stringify({error: {code: 400, message: 'API key not valid'}}))
            });

        try {
            const url = `${server.baseUrl}/v1beta/models?pageSize=1`;

            expect(await verifyGeminiKey({key: forgeToken, url})).toEqual({
                login  : null,
                message: VERIFY_MESSAGES.forgeTokenAsKey,
                status : 'invalid'
            });
            expect(server.requests, 'forge tokens are rejected locally without contacting Gemini').toHaveLength(0);

            const ok = await verifyGeminiKey({key: validKey, url});

            expect(ok).toEqual({login: null, message: null, status: 'verified'});
            expect(server.requests[0]).toMatchObject({
                method : 'GET',
                url    : '/v1beta/models?pageSize=1',
                headers: {
                    accept          : 'application/json',
                    'x-goog-api-key': validKey
                }
            });

            const rejected = await verifyGeminiKey({key: badKey, url});

            expect(rejected).toEqual({login: null, message: VERIFY_MESSAGES.geminiInvalid, status: 'invalid'});
            expect(JSON.stringify(rejected)).not.toContain(badKey);

            const rateLimited = await verifyGeminiKey({key: quotaKey, url});

            expect(rateLimited).toEqual({login: null, message: null, status: 'unverified'});

            // AC-5: key NEVER appears in URL query parameters
            expect(GEMINI_MODELS_URL).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1');
            expect(GITHUB_USER_URL).toBe('https://api.github.com/user');
            for (const request of server.requests) {
                expect(request.url).toBe('/v1beta/models?pageSize=1');
                expect(request.url).not.toContain('key=');
                expect(request.url).not.toContain(validKey);
                expect(request.url).not.toContain(badKey)
            }
        } finally {
            await server.close()
        }
    });

    test('offline (connection refused) and slow-server timeout both settle as unverified without rejecting either service', async () => {
        const
            closedBase = await closedLoopbackBaseUrl(),
            slowServer = await startLoopbackServer((req, res) => {
                // Intentionally hold open past the short timeout
                req.on('close', () => { !res.writableEnded && res.end() })
            });

        try {
            expect(await verifyGitHubToken({token: 'ghp_offlineToken000', url: `${closedBase}/user`}))
                .toEqual({login: null, message: null, status: 'unverified'});
            expect(await verifyGeminiKey({key: 'AIzaOfflineKey000', url: `${closedBase}/v1beta/models?pageSize=1`}))
                .toEqual({login: null, message: null, status: 'unverified'});

            expect(await verifyGitHubToken({timeoutMs: 60, token: 'ghp_timeoutToken000', url: `${slowServer.baseUrl}/user`}))
                .toEqual({login: null, message: null, status: 'unverified'});
            expect(await verifyGeminiKey({key: 'AIzaTimeoutKey000', timeoutMs: 60, url: `${slowServer.baseUrl}/v1beta/models?pageSize=1`}))
                .toEqual({login: null, message: null, status: 'unverified'})
        } finally {
            await slowServer.close()
        }
    });

    test('verifySetupCredential dispatches by stepId, respects unknown providers without leaking keys, and handles non-rate-limit 403 as invalid', async () => {
        const seen = [];
        const fetchImpl = async (url, init) => {
            seen.push({headers: init.headers, url});

            if (url.includes('/user')) {
                return {headers: new Headers(), status: 403}
            }

            return {headers: new Headers(), status: 200}
        };

        expect(isForgeToken('ghp_123')).toBe(true);
        expect(isForgeToken('github_pat_123')).toBe(true);
        expect(isForgeToken('glpat-123')).toBe(true);
        expect(isForgeToken('AIza123')).toBe(false);

        expect(await verifySetupCredential({fetchImpl, stepId: 'plane-credential', value: 'ghp_forbidden'})).toEqual({
            login  : null,
            message: VERIFY_MESSAGES.githubInvalid,
            status : 'invalid'
        });

        expect(await verifySetupCredential({fetchImpl, provider: 'anthropic', stepId: 'provider-key', value: 'sk-ant-never-sent-to-gemini'})).toEqual({
            login  : null,
            message: null,
            status : 'unverified'
        });
        expect(seen, 'unknown provider key never hits Gemini').toHaveLength(1);

        expect(await verifySetupCredential({fetchImpl, provider: 'gemini', stepId: 'provider-key', value: 'AIzaValidKey'})).toEqual({
            login  : null,
            message: null,
            status : 'verified'
        });
        expect(seen[1].url).toBe(GEMINI_MODELS_URL);
        expect(seen[1].headers['x-goog-api-key']).toBe('AIzaValidKey')
    })
});
