import {expect, test}   from '@playwright/test';
import {spawnSync}      from 'node:child_process';
import crypto           from 'node:crypto';
import fs               from 'node:fs';
import os               from 'node:os';
import path             from 'node:path';
import {fileURLToPath}  from 'node:url';
import {runBrainScript} from '../../../../harness/brain.mjs';
import {
    INSTALLED_APP,
    RECEIPT_SUFFIX,
    REHEARSAL_FAMILIES,
    REHEARSAL_SERVERS,
    REHEARSAL_VIEWER,
    awaitFirstBackupOutcome,
    callMcpHealthcheck,
    evaluateServerHealth,
    extractBackupFirstErrorLine,
    judgeRehearsal,
    probeServerHealthRows,
    readCheckoutIdentity,
    readFirstBackupOutcome,
    readOrganismIdentity,
    readStartOffers,
    rehearsalFleetEnv,
    rehearsalSeats,
    resolveReceiptPath,
    resolveRehearsal,
    resolveStandInRuntime,
    rosterMappingScript,
    runRehearsal,
    writeReceipt
} from '../../../../harness/rehearsal.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/**
 * @summary The pre-install rehearsal's Electron-free half: the arm rehearses only on its own fixture plane, the
 * stand-in runs on a Node that answers or the run refuses, the candidate's identity is its build receipt, and the
 * verdict lands beside the candidate, never inside the installed app.
 */
test.describe('harness rehearsal', () => {
    let root;

    test.beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-rehearsal-'))
    });

    test.afterEach(() => {
        fs.rmSync(root, {recursive: true, force: true})
    });

    test('the rehearsal acts only in the isolated Brain smoke, and names why it refuses anywhere else', () => {
        const env = {NEO_HARNESS_REHEARSAL: '1'};

        expect(resolveRehearsal({env: {}, smokeMode: true, brainMode: true, smokePlaneMode: false}), 'unset').toEqual({rehearsal: false, refusal: null});
        expect(resolveRehearsal({env, smokeMode: true, brainMode: true, smokePlaneMode: false})).toEqual({rehearsal: true, refusal: null});
        expect(resolveRehearsal({env, smokeMode: false, brainMode: true, smokePlaneMode: false}).refusal).toContain('organism running here');
        expect(resolveRehearsal({env, smokeMode: true, brainMode: false, smokePlaneMode: false}).refusal).toContain('organism running here');
        expect(resolveRehearsal({env, smokeMode: true, brainMode: true, smokePlaneMode: true}).refusal).toContain('registers a forge')
    });

    test('the stand-in runs on the pinned or PATH Node that answers, and refuses without one', () => {
        expect(resolveStandInRuntime({env: {NEO_HARNESS_STAND_IN_NODE: process.execPath}})).toEqual({runtime: process.execPath, refusal: null});
        expect(resolveStandInRuntime({env: {PATH: path.dirname(process.execPath)}}).runtime).toMatch(/node$/);

        const
            silent = path.join(root, 'node'),
            hung   = path.join(root, 'app');

        fs.writeFileSync(silent, '#!/bin/sh\nexit 1\n', {mode: 0o755});
        fs.writeFileSync(hung, '#!/bin/sh\nsleep 30\n', {mode: 0o755});

        expect(resolveStandInRuntime({env: {NEO_HARNESS_STAND_IN_NODE: silent}}).refusal).toContain(`'${silent}', which did not answer`);
        expect(resolveStandInRuntime({env: {PATH: root + '-absent'}}).refusal).toContain('found none');

        // A packaged shell points NEO_HARNESS_NODE_BIN at its Electron runtime, which opens as an app instead of answering
        expect(resolveStandInRuntime({env: {NEO_HARNESS_NODE_BIN: silent, PATH: path.dirname(process.execPath)}}).runtime, 'the shell\'s runtime is not the stand-in\'s')
            .toMatch(/node$/);

        const started = Date.now();

        expect(resolveStandInRuntime({env: {NEO_HARNESS_STAND_IN_NODE: hung}, timeoutMs: 300}).refusal).toContain(`'${hung}', which did not answer`);
        expect(Date.now() - started, 'a binary that never answers is cut off, not waited for').toBeLessThan(5_000)
    });

    test('the candidate is identified by its build receipt: the owners and the receipt digest', () => {
        const receipt = {electronVersion: '43.5.0', owners: {
            brain  : {name: 'neo-agent-brain', revision: 'b'.repeat(40), version: '0.0.0'},
            engine : {name: 'neo.mjs', revision: 'e'.repeat(40), pin: 'github:neomjs/neo#dev'},
            product: {name: 'neo-agent-institution', revision: 'p'.repeat(40)}
        }};

        fs.writeFileSync(path.join(root, 'organism-build-info.json'), JSON.stringify(receipt));

        expect(readOrganismIdentity(root)).toEqual({
            digest         : crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'organism-build-info.json'))).digest('hex'),
            electronVersion: '43.5.0',
            owners         : {
                brain  : {name: 'neo-agent-brain', revision: 'b'.repeat(40)},
                engine : {name: 'neo.mjs', revision: 'e'.repeat(40)},
                product: {name: 'neo-agent-institution', revision: 'p'.repeat(40)}
            }
        })
    });

    test('the receipt lands beside a candidate or under the checkout, never inside the installed app', () => {
        const artifact = path.join(root, 'dist-artifacts', 'mac-arm64', 'Neo Harness.app');

        expect(resolveReceiptPath({artifactPath: artifact, harnessDir: root})).toEqual({receiptPath: artifact + RECEIPT_SUFFIX, refusal: null});
        expect(resolveReceiptPath({artifactPath: null, harnessDir: root})).toEqual({receiptPath: path.join(root, '.brain', 'rehearsal.json'), refusal: null});
        expect(resolveReceiptPath({artifactPath: INSTALLED_APP, harnessDir: root}).refusal).toContain('does not run against the installed app');

        const written = writeReceipt(artifact + RECEIPT_SUFFIX, {verdict: 'pass'});

        expect(JSON.parse(fs.readFileSync(written, 'utf8'))).toEqual({verdict: 'pass'});
        expect(fs.readdirSync(path.dirname(written)), 'no scratch file is left beside it').toEqual(['Neo Harness.app.rehearsal.json'])
    });

    test('a checkout candidate is identified by the commit its runtime root has checked out', () => {
        spawnSync('git', ['init', '-q', root]);
        spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'seed']);

        const head = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).stdout.trim();

        expect(readCheckoutIdentity(root)).toEqual({revision: head, runtimeRoot: root, source: 'checkout'});
        expect(readCheckoutIdentity(path.join(root, 'absent')).revision, 'no repository, no revision').toBeNull()
    });

    test('each covered family gets one seat that reads no forge and keeps only Neural Link, and the Fleet runs as the rehearsal viewer', () => {
        const seats = rehearsalSeats();

        expect(seats.map(seat => seat.definition.harnessType)).toEqual(REHEARSAL_FAMILIES);

        seats.forEach(({definition, repo}) => {
            expect(definition.mcpServers).toEqual({'github-workflow': false, 'knowledge-base': false, 'memory-core': false});
            expect(definition.gitEmail).toMatch(/@example\.invalid$/);
            expect(new URL(repo.cloneUrl).hostname).toBe('example.invalid')
        });

        const env = rehearsalFleetEnv({codex: {binary: '/c/Codex', cli: '/c/codex'}, graphPath: '/r/graph.sqlite', nlPort: 4321, signingKey: 'PEM', standIn: '/r/stand-in.mjs', storeRoot: '/r/harnesses'});

        expect(env).toEqual({
            NEO_AGENT_IDENTITY                          : REHEARSAL_VIEWER,
            NEO_FLEET_CLAUDE_DESKTOP_BIN                : '/r/stand-in.mjs',
            NEO_FLEET_CODEX_BIN                         : '/c/codex',
            NEO_FLEET_CODEX_DESKTOP_BIN                 : '/c/Codex',
            NEO_FLEET_HARNESS_GENERATIONS_CLAUDE_DESKTOP: 'false',
            NEO_FLEET_HARNESS_GENERATIONS_CODEX_DESKTOP : 'false',
            NEO_FLEET_HARNESS_GENERATIONS_ROOT          : '/r/harnesses',
            NEO_FLEET_SIGNING_KEY                       : 'PEM',
            NEO_MEMORY_DB_PATH_TEST                     : '/r/graph.sqlite',
            NEO_NL_PORT                                 : '4321'
        })
    });

    test("the Start offer is the cockpit's own mapping: a stopped seat is offered Start, a seat still running is not", async () => {
        const
            runtime = {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'wired'},
            row     = (id, state) => ({id, lifecycle: {confidence: 'observed', source: 'fleet:runtimeStatus', state}, sources: {runtime}}),
            mapRows = async rows => (await runBrainScript({env: {NEO_REHEARSAL_ROWS: JSON.stringify(rows)}, label: 'the roster mapping', repoRoot: REPO_ROOT, script: rosterMappingScript()})).states,
            client  = {fleetRoster: async () => ({rows: [row('a', 'stopped'), row('b', 'running'), row('other', 'running')]})};

        expect(await readStartOffers({client, mapRows, seatIds: ['a', 'b', 'gone']})).toEqual({
            a   : {offered: true, state: 'off'},
            b   : {offered: false, state: 'ok'},
            gone: {offered: false, state: null}
        })
    });

    test('the verdict names each failed step, and each recovered seat the roster offers no Start', () => {
        const
            row    = (step, ok = true, reason = null) => ({family: 'claude-desktop', ok, reason, seat: 'a', step}),
            passed = [row('start'), row('recover'), row('start-after-recovery')];

        expect(judgeRehearsal({journey: {ok: true, rows: passed}, offers: {a: {offered: true, state: 'off'}}})).toEqual({failures: [], ok: true});
        expect(judgeRehearsal({journey: {ok: true, rows: passed}, offers: {a: {offered: false, state: 'ok'}}}).failures)
            .toEqual(["a (claude-desktop) start-offer: the roster reads 'ok' and offers no Start"]);
        expect(judgeRehearsal({journey: {ok: true, rows: passed}, offers: null}).failures)
            .toEqual(['a (claude-desktop) start-offer: the roster was not read after the restart']);
        expect(judgeRehearsal({journey: {ok: false, rows: [row('start', false, "seat reached 'failed'")]}, offers: null}).failures, 'a seat that never recovered owes no offer')
            .toEqual(["a (claude-desktop) start: seat reached 'failed'"])
    });

    test("the Start offer is read from the rebooted Fleet, between the restart and the journey's next Start", async () => {
        const
            calls    = [],
            first    = {fleetRoster: async () => {throw new Error('the first Fleet is dead by now')}},
            rebooted = {fleetRoster: async () => ({rows: [{id: 'a'}]})},
            organism = {runSeatJourney: async ({fleet, restartFleet, seats}) => {
                calls.push(['journey', fleet === first, seats.length]);
                calls.push(['restarted', await restartFleet({beforeBoot: async () => calls.push(['beforeBoot'])}) === rebooted]);
                return {ok: true, rows: [{family: 'claude-desktop', ok: true, reason: null, seat: 'a', step: 'recover'}]}
            }},
            result   = await runRehearsal({
                bridgePort: 4321,
                client    : first,
                mapRows   : async rows => Object.fromEntries(rows.map(({id}) => [id, 'off'])),
                organism,
                reboot    : async ({beforeBoot}) => {
                    await beforeBoot();
                    calls.push(['reboot']);
                    return rebooted
                },
                seats: [{definition: {id: 'a'}}]
            });

        expect(calls).toEqual([['journey', true, 1], ['beforeBoot'], ['reboot'], ['restarted', true]]);
        expect(result.offers).toEqual({a: {offered: true, state: 'off'}});
        expect(result.verdict).toEqual({failures: [], ok: true})
    });

    test('server health fails when Knowledge Base or Memory Core cannot open collections and passes without an embedding provider', async () => {
        const
            kbBroken = evaluateServerHealth({
                payload: {
                    database: {connection: {
                        collections: {knowledgeBase: {count: 0, error: "Cannot read properties of undefined (reading 'buildFromConfig')", exists: false, name: 'neo-knowledge-base'}},
                        connected  : true
                    }},
                    details : [
                        "Failed to access collections: Cannot read properties of undefined (reading 'buildFromConfig')",
                        'Knowledge Base embedding probe failed: GEMINI_API_KEY not set'
                    ],
                    features: {embedding: false},
                    status  : 'degraded'
                },
                requiredCollections: ['knowledgeBase'],
                server             : 'knowledge-base'
            }),
            kbNoEmbed = evaluateServerHealth({
                payload: {
                    database: {connection: {
                        collections: {knowledgeBase: {count: 0, exists: true, name: 'neo-knowledge-base'}},
                        connected  : true
                    }},
                    details : ['Knowledge Base embedding probe failed: GEMINI_API_KEY not set'],
                    features: {embedding: false},
                    status  : 'degraded'
                },
                requiredCollections: ['knowledgeBase'],
                server             : 'knowledge-base'
            }),
            mcNoEmbed = evaluateServerHealth({
                payload: {
                    database: {connection: {
                        collections: {
                            memories : {count: 0, exists: true, name: 'neo-agent-memory'},
                            summaries: {count: 0, exists: true, name: 'neo-agent-sessions'}
                        },
                        connected  : true
                    }},
                    details : ['Summary provider not configured', 'Memory Core embedding write canary failed: no provider'],
                    features: {summarization: false},
                    status  : 'degraded'
                },
                requiredCollections: ['memories', 'summaries'],
                server             : 'memory-core'
            }),
            mcBroken = evaluateServerHealth({
                payload: {
                    database: {connection: {
                        collections: {
                            memories : {count: 0, error: 'Chroma read refused', exists: false, name: 'neo-agent-memory'},
                            summaries: {count: 0, exists: true, name: 'neo-agent-sessions'}
                        },
                        connected  : true
                    }},
                    details: ['Failed to access collections: Chroma read refused'],
                    status : 'unhealthy'
                },
                requiredCollections: ['memories', 'summaries'],
                server             : 'memory-core'
            });

        expect(kbBroken.ok).toBe(false);
        expect(kbBroken.error).toContain("Cannot read properties of undefined (reading 'buildFromConfig')");
        expect(mcBroken.ok).toBe(false);
        expect(mcBroken.error).toContain('Chroma read refused');
        expect(kbNoEmbed).toMatchObject({connected: true, error: null, ok: true, server: 'knowledge-base', status: 'degraded'});
        expect(mcNoEmbed).toMatchObject({connected: true, error: null, ok: true, server: 'memory-core', status: 'degraded'});

        const
            passedJourney = {ok: true, rows: [{family: 'claude-desktop', ok: true, reason: null, seat: 'a', step: 'recover'}]},
            validOffers   = {a: {offered: true, state: 'off'}};

        expect(judgeRehearsal({
            backup : {completed: true, error: null, exitCode: 0, ok: true, status: 'ok'},
            journey: passedJourney,
            offers : validOffers,
            servers: [mcNoEmbed, kbNoEmbed]
        })).toEqual({failures: [], ok: true});

        const redKb = judgeRehearsal({
            backup : {completed: true, error: null, exitCode: 0, ok: true, status: 'ok'},
            journey: passedJourney,
            offers : validOffers,
            servers: [mcNoEmbed, kbBroken]
        });

        expect(redKb.ok).toBe(false);
        expect(redKb.failures).toEqual([
            "server (knowledge-base) health: Failed to access collections: Cannot read properties of undefined (reading 'buildFromConfig')"
        ])
    });

    test('probeServerHealthRows speaks Streamable HTTP MCP healthcheck and fails closed on unresponsive servers', async () => {
        const
            seen    = [],
            fetchFn = async (url, init = {}) => {
                const method = init.method || 'GET';

                seen.push({auth: init.headers?.Authorization ?? null, method, session: init.headers?.['mcp-session-id'] ?? null, url});

                if (url.endsWith('/kb/mcp')) {
                    if (method === 'DELETE') {
                        return {headers: new Headers(), ok: true, status: 204, text: async () => ''}
                    }

                    const body = JSON.parse(init.body);

                    if (body.method === 'initialize') {
                        return {
                            headers: new Headers({'mcp-session-id': 'kb-sess-1'}),
                            ok     : true,
                            status : 200,
                            text   : async () => `event: message\ndata: ${JSON.stringify({id: 1, jsonrpc: '2.0', result: {serverInfo: {name: 'neo-knowledge-base'}}})}\n\n`
                        }
                    }

                    if (body.method === 'notifications/initialized') {
                        return {headers: new Headers(), ok: true, status: 202, text: async () => ''}
                    }

                    return {
                        headers: new Headers(),
                        ok     : true,
                        status : 200,
                        text   : async () => JSON.stringify({
                            id     : 2,
                            jsonrpc: '2.0',
                            result : {
                                content: [{
                                    text: JSON.stringify({
                                        database: {connection: {collections: {knowledgeBase: {count: 0, exists: true, name: 'neo-knowledge-base'}}, connected: true}},
                                        details : ['Knowledge Base embedding probe failed: no key'],
                                        status  : 'degraded'
                                    }),
                                    type: 'text'
                                }]
                            }
                        })
                    }
                }

                // Memory Core hangs past the timeout budget to prove the fallback failed row.
                return new Promise((_, reject) => {
                    init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), {once: true})
                })
            };

        const rows = await probeServerHealthRows({
            bearerToken   : 'tok-123',
            fetchFn,
            localPlaneBase: 'http://127.0.0.1:41234',
            timeoutMs     : 120
        });

        expect(rows.map(r => r.server)).toEqual(REHEARSAL_SERVERS.map(s => s.id));
        expect(rows[0]).toMatchObject({ok: false, server: 'memory-core', status: 'unreachable'});
        expect(rows[0].error).toContain('timed out after 120ms');
        expect(rows[1]).toMatchObject({connected: true, error: null, ok: true, server: 'knowledge-base', status: 'degraded'});
        expect(seen.some(entry => entry.url.endsWith('/kb/mcp') && entry.method === 'DELETE' && entry.session === 'kb-sess-1')).toBe(true);
        expect(seen.every(entry => entry.auth === 'Bearer tok-123')).toBe(true);

        const absent = await probeServerHealthRows({localPlaneBase: null});

        expect(absent.every(row => !row.ok && row.error.includes('local plane base is absent'))).toBe(true);

        await expect(callMcpHealthcheck({
            fetchFn: async () => ({headers: new Headers(), ok: false, status: 401, text: async () => 'Unauthorized'}),
            url    : 'http://127.0.0.1:41234/kb/mcp'
        })).rejects.toThrow('HTTP 401');

        // A server that answers initialize and then hangs (including on the closing DELETE) returns within the bounded close timeout.
        const
            deleteSignals = [],
            hungFetch     = async (_url, init = {}) => {
                if (init.method === 'DELETE') {
                    deleteSignals.push(init.signal ?? null);

                    return new Promise((_, reject) => {
                        init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), {once: true})
                    })
                }

                const body = JSON.parse(init.body);

                if (body.method === 'initialize') {
                    return {
                        headers: new Headers({'mcp-session-id': 'stuck-sess-1'}),
                        ok     : true,
                        status : 200,
                        text   : async () => JSON.stringify({id: 1, jsonrpc: '2.0', result: {serverInfo: {name: 'neo-memory-core'}}})
                    }
                }

                return new Promise((_, reject) => {
                    if (init.signal?.aborted) {
                        reject(init.signal.reason || new Error('aborted'));
                        return
                    }

                    init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), {once: true})
                })
            },
            hungStarted   = Date.now();

        await expect(callMcpHealthcheck({
            fetchFn  : hungFetch,
            timeoutMs: 100,
            url      : 'http://127.0.0.1:41234/mc/mcp'
        })).rejects.toThrow('timed out after 100ms');

        expect(Date.now() - hungStarted, 'unanswered DELETE aborts under its bounded timeout instead of waiting on the default HTTP timeout').toBeLessThan(2_000);
        expect(deleteSignals).toHaveLength(1);
        expect(deleteSignals[0]).toBeInstanceOf(AbortSignal);
        expect(deleteSignals[0].aborted).toBe(true);

        // An unanswered closing DELETE after a healthy tool call still resolves the payload within the close timeout.
        const
            healthyDeleteSignals = [],
            healthyDeleteHang    = async (_url, init = {}) => {
                if (init.method === 'DELETE') {
                    healthyDeleteSignals.push(init.signal ?? null);

                    return new Promise((_, reject) => {
                        init.signal?.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), {once: true})
                    })
                }

                const body = JSON.parse(init.body);

                if (body.method === 'initialize') {
                    return {
                        headers: new Headers({'mcp-session-id': 'ok-sess-1'}),
                        ok     : true,
                        status : 200,
                        text   : async () => JSON.stringify({id: 1, jsonrpc: '2.0', result: {serverInfo: {name: 'neo-knowledge-base'}}})
                    }
                }

                if (body.method === 'notifications/initialized') {
                    return {headers: new Headers(), ok: true, status: 202, text: async () => ''}
                }

                return {
                    headers: new Headers(),
                    ok     : true,
                    status : 200,
                    text   : async () => JSON.stringify({
                        id     : 2,
                        jsonrpc: '2.0',
                        result : {
                            structuredContent: {
                                database: {connection: {collections: {knowledgeBase: {count: 0, exists: true, name: 'neo-knowledge-base'}}, connected: true}},
                                status  : 'healthy'
                            }
                        }
                    })
                }
            },
            healthyStarted       = Date.now(),
            healthyPayload       = await callMcpHealthcheck({
                fetchFn  : healthyDeleteHang,
                timeoutMs: 100,
                url      : 'http://127.0.0.1:41234/kb/mcp'
            });

        expect(healthyPayload.status).toBe('healthy');
        expect(Date.now() - healthyStarted).toBeLessThan(2_000);
        expect(healthyDeleteSignals).toHaveLength(1);
        expect(healthyDeleteSignals[0].aborted).toBe(true)
    });

    test('first own-mode backup row reports exit code and first error line on failure, and passes on exit 0', async () => {
        const
            statePath = path.join(root, 'orchestrator-state.json'),
            logPath   = path.join(root, 'orchestrator.log');

        fs.writeFileSync(logPath, [
            '[2026-12-12T10:00:00.000Z] [PID:10] [INFO] [ProcessSupervisor] Starting ChromaDB.',
            '[2026-12-12T10:00:01.000Z] [PID:10] [INFO] [ProcessSupervisor] Starting agent OS backup (periodic-sweep:86400000).',
            '[2026-12-12T10:00:01.500Z] [PID:10] [ERROR] [ProcessSupervisor] [Neo.ai.ConfigProvider] Loaded overlay configuration from /tmp/ai/config.mjs',
            "[2026-12-12T10:00:02.050Z] [PID:10] [ERROR] [ProcessSupervisor] Failed to access collections: Cannot read properties of undefined (reading 'buildFromConfig')",
            '[2026-12-12T10:00:02.060Z] [PID:10] [ERROR] [ProcessSupervisor] ❌ Backup failed: TypeError: ...',
            '[2026-12-12T10:00:02.100Z] [PID:10] [ERROR] [ProcessSupervisor] agent OS backup exited with code 1.'
        ].join('\n'));

        expect(extractBackupFirstErrorLine(fs.readFileSync(logPath, 'utf8')))
            .toBe("Failed to access collections: Cannot read properties of undefined (reading 'buildFromConfig')");

        fs.writeFileSync(statePath, JSON.stringify({
            backup: {
                failureStreakStartedAt: '2026-12-12T10:00:02.100Z',
                lastCompletionAt      : '2026-12-12T10:00:02.100Z',
                lastErrorAt           : '2026-12-12T10:00:02.100Z',
                lastExitCode          : 1,
                lastRunAt             : 1797069601000,
                lastSuccessAt         : null,
                running               : true
            }
        }));

        const failed = readFirstBackupOutcome({logPath, statePath});

        expect(failed).toEqual({
            completed: true,
            error    : "Failed to access collections: Cannot read properties of undefined (reading 'buildFromConfig')",
            exitCode : 1,
            ok       : false,
            status   : 'failed'
        });

        const verdict = judgeRehearsal({
            backup : failed,
            journey: {ok: true, rows: [{family: 'claude-desktop', ok: true, reason: null, seat: 'a', step: 'recover'}]},
            offers : {a: {offered: true, state: 'off'}},
            servers: []
        });

        expect(verdict).toEqual({
            failures: ["backup (exit 1): Failed to access collections: Cannot read properties of undefined (reading 'buildFromConfig')"],
            ok      : false
        });

        // Clean exit 0 settles as a passing backup row.
        fs.writeFileSync(statePath, JSON.stringify({
            backup: {
                failureStreakStartedAt: null,
                lastCompletionAt      : '2026-12-12T10:00:03.000Z',
                lastErrorAt           : null,
                lastExitCode          : 0,
                lastRunAt             : 1797069601000,
                lastSuccessAt         : '2026-12-12T10:00:03.000Z',
                running               : false
            }
        }));

        expect(await awaitFirstBackupOutcome({logPath, pollMs: 10, statePath, timeoutMs: 200})).toEqual({
            completed: true,
            error    : null,
            exitCode : 0,
            ok       : true,
            status   : 'ok'
        });

        // Unfinished backup within the budget ends red.
        fs.writeFileSync(statePath, JSON.stringify({
            backup: {
                failureStreakStartedAt: null,
                lastCompletionAt      : null,
                lastErrorAt           : null,
                lastExitCode          : null,
                lastRunAt             : 1797069601000,
                lastSuccessAt         : null,
                running               : true
            }
        }));

        const timedOut = await awaitFirstBackupOutcome({logPath, pollMs: 15, statePath, timeoutMs: 60});

        expect(timedOut).toMatchObject({completed: false, exitCode: null, ok: false, status: 'running'});
        expect(timedOut.error).toContain('did not finish within 60ms')
    });

    test('runRehearsal includes server health and first-backup rows in its return value and verdict', async () => {
        const
            order  = [],
            client = {fleetRoster: async () => ({rows: [{id: 'a'}]})},
            result = await runRehearsal({
                backup      : async () => {
                    order.push('backup');
                    return {completed: true, error: 'disk full', exitCode: 1, ok: false, status: 'failed'}
                },
                bridgePort  : 4321,
                client,
                mapRows     : async () => ({a: 'off'}),
                organism    : {runSeatJourney: async ({restartFleet}) => {
                    order.push('journey');
                    await restartFleet({beforeBoot: async () => {}});
                    return {ok: true, rows: [{family: 'claude-desktop', ok: true, reason: null, seat: 'a', step: 'recover'}]}
                }},
                probeServers: async () => {
                    order.push('servers');
                    return [
                        {collections: {}, connected: true, error: null, ok: true, server: 'memory-core', status: 'degraded'},
                        {collections: {}, connected: true, error: 'Failed to access collections: boom', ok: false, server: 'knowledge-base', status: 'degraded'}
                    ]
                },
                reboot      : async ({beforeBoot}) => {
                    await beforeBoot();
                    return client
                },
                seats       : [{definition: {id: 'a'}}]
            });

        expect(order).toEqual(['servers', 'journey', 'backup']);
        expect(result.servers).toHaveLength(2);
        expect(result.backup).toEqual({completed: true, error: 'disk full', exitCode: 1, ok: false, status: 'failed'});
        expect(result.verdict).toEqual({
            failures: [
                'server (knowledge-base) health: Failed to access collections: boom',
                'backup (exit 1): disk full'
            ],
            ok: false
        })
    })
});
