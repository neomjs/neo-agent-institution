import crypto      from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs          from 'node:fs';
import path        from 'node:path';

/**
 * @module harness/rehearsal
 * @summary The pre-install rehearsal (`NEO_HARNESS_REHEARSAL=1`): a windowless arm of the isolated Brain smoke. A
 * candidate's own host boots its organism exactly as `smoke:brain` does, a packaged run in its runtime generation
 * with the host lanes gated off, probes both own-mode MCP servers (`memory-core`, `knowledge-base`) once via their
 * `healthcheck` tool, runs the organism's seat journey (`ai/services/fleet/seatJourney.mjs`) against that fleet,
 * and records the first own-mode backup's outcome (`exitCode` and first error line on failure). Start, Stop, Start
 * again, an unclean Fleet restart and recovery run where the 10-18 install failed only after the swap: launch
 * admission, the Bridge-token owner and custody recovery exist only on the generation path.
 *
 * This module holds what needs no Electron: the arm's gate, the stand-in's runtime, the candidate's identity, the
 * MCP server health and first-backup row checks, and the receipt. The verdict lands beside a packaged artifact as
 * `<artifact>.rehearsal.json` with one row per server (`servers`), one row for the first backup (`backup`), the seat
 * journey rows, and the post-restart Start offers, so an installer can ask whether this exact candidate was rehearsed.
 * @see harness/walkControl.mjs
 */

/**
 * The suffix a packaged artifact's receipt carries beside it.
 * @type {String}
 */
export const RECEIPT_SUFFIX = '.rehearsal.json';

/**
 * The installed app. A rehearsal proves a candidate before it replaces this one, so it never targets it.
 * @type {String}
 */
export const INSTALLED_APP = '/Applications/Neo Harness.app';

/**
 * The desktop families a rehearsal starts, one seat each: the families the organism's seat journey covers.
 * @type {String[]}
 */
export const REHEARSAL_FAMILIES = Object.freeze(['claude-desktop', 'codex-desktop']);

/**
 * The viewer the rehearsal's Fleet runs as, seeded into the run's own graph before the first boot, so the identity of
 * the shell that launched the rehearsal never becomes the candidate's viewer.
 * @type {String}
 */
export const REHEARSAL_VIEWER = '@neo-rehearsal';

/**
 * The own-mode MCP servers a rehearsal asks for health once after boot, with the Chroma collections each server must
 * open to pass. Missing embedding or summary providers degrade health honestly in an isolated rehearsal and must not
 * fail a healthy build.
 * @type {ReadonlyArray<{id: String, path: String, requiredCollections: String[]}>}
 */
export const REHEARSAL_SERVERS = Object.freeze([
    Object.freeze({id: 'memory-core',    path: '/mc/mcp', requiredCollections: Object.freeze(['memories', 'summaries'])}),
    Object.freeze({id: 'knowledge-base', path: '/kb/mcp', requiredCollections: Object.freeze(['knowledgeBase'])})
]);

const
    BACKUP_START_MARKER = '[ProcessSupervisor] Starting agent OS backup',
    BACKUP_END_PATTERN  = /\[ProcessSupervisor\] agent OS backup (?:exited with code|failed during|completed successfully)/,
    BACKUP_ERROR_PREFIX = /^\[[^\]]+\]\s+\[PID:\d+\]\s+\[ERROR\]\s+\[ProcessSupervisor\]\s+/,
    OTHER_TASK_LINE     = /^(?:Starting |.* (?:exited with code \d+|completed successfully|failed during |exceeded max runtime))/,
    BENIGN_STDERR_LINE  = /^\[Neo\.ai\.ConfigProvider\]\s+Loaded\b/,
    ERROR_SIGNAL_LINE   = /(?:❌|\bError\b|Failed\b|Exception\b|TypeError\b|ReferenceError\b|RangeError\b|SyntaxError\b|ECONN|ENOENT|EACCES|EPERM)/i,
    MCP_ACCEPT          = 'application/json, text/event-stream';

/**
 * @summary Whether this boot rehearses. The rehearsal acts only in the isolated Brain smoke, whose organism owns its
 * paths, ports and registry; set anywhere else it is a refusal with its reason, because its seats would start against
 * the organism already running on this machine. The fixture-plane arm is refused too, for now: a plane-mode Fleet
 * defines seats only after its plane registers a forge, and that is a later row.
 * @param {Object}  options
 * @param {Object}  options.env
 * @param {Boolean} options.smokeMode      `NEO_HARNESS_SMOKE=1`.
 * @param {Boolean} options.brainMode      The Brain leg is on.
 * @param {Boolean} options.smokePlaneMode The fixture-plane arm.
 * @returns {{rehearsal: Boolean, refusal: String|null}}
 */
export function resolveRehearsal({env, smokeMode, brainMode, smokePlaneMode}) {
    if (env.NEO_HARNESS_REHEARSAL !== '1') {
        return {rehearsal: false, refusal: null}
    }

    if (!smokeMode || !brainMode) {
        return {rehearsal: false, refusal: 'NEO_HARNESS_REHEARSAL=1 rehearses only the isolated Brain smoke (NEO_HARNESS_SMOKE=1 with the Brain leg on); any other boot would start seats against the organism running here, so it does not start'}
    }

    return smokePlaneMode
        ? {rehearsal: false, refusal: 'NEO_HARNESS_REHEARSAL=1 does not run on the fixture plane yet: a plane-mode Fleet defines seats only after its plane registers a forge; drop NEO_HARNESS_SMOKE_PLANE=1'}
        : {rehearsal: true, refusal: null}
}

/**
 * @summary The Node the stand-in harness runs on: `NEO_HARNESS_STAND_IN_NODE`, else the `node` on `PATH`.
 *
 * The Fleet proves a seat's process by its command line: the launch binary, or a script behind exactly its shebang
 * interpreter. Electron runs as Node only under `ELECTRON_RUN_AS_NODE=1`, which a seat's ambient environment drops
 * and a shebang cannot set without changing the interpreter the proof compares. So the stand-in, a test double,
 * runs on the host's Node, and the product's runtime stays the product's. That is also why it never reads
 * `NEO_HARNESS_NODE_BIN`: a packaged shell points that at its own Electron runtime for the Brain's children. Each
 * probe is bounded, because a binary that opens as an app instead of answering would otherwise hold the shell's main
 * process. Without a Node that answers, the rehearsal refuses; it never falls back to another runtime.
 * @param {Object}   options
 * @param {Object}   options.env
 * @param {Function} [options.run=spawnSync]
 * @param {Number}   [options.timeoutMs=10000] Budget for each probe.
 * @returns {{runtime: String|null, refusal: String|null}}
 */
export function resolveStandInRuntime({env, run = spawnSync, timeoutMs = 10_000}) {
    const
        probe   = {encoding: 'utf8', killSignal: 'SIGKILL', timeout: timeoutMs},
        located = env.NEO_HARNESS_STAND_IN_NODE || run('/bin/sh', ['-c', 'command -v node'], {...probe, env: {PATH: env.PATH ?? ''}}).stdout?.trim(),
        answer  = located && path.isAbsolute(located) && run(located, ['-p', 'process.version'], probe);

    return answer?.status === 0 && /^v\d+\./.test(answer.stdout?.trim() ?? '')
        ? {runtime: located, refusal: null}
        : {runtime: null, refusal: `the stand-in harness needs a Node runtime: set NEO_HARNESS_STAND_IN_NODE or put node on PATH (found ${located ? `'${located}', which did not answer` : 'none'})`}
}

/**
 * @summary The candidate's identity, read from the organism's build receipt: its three owners' revisions and the
 * receipt's own digest, so a later reader can tell this exact build from another with the same version label.
 * @param {String} organismRoot
 * @returns {{digest: String, electronVersion: String|null, owners: Object}}
 */
export function readOrganismIdentity(organismRoot) {
    const
        bytes   = fs.readFileSync(path.join(organismRoot, 'organism-build-info.json')),
        receipt = JSON.parse(bytes.toString('utf8'));

    return {
        digest         : crypto.createHash('sha256').update(bytes).digest('hex'),
        electronVersion: receipt.electronVersion ?? null,
        owners         : Object.fromEntries(Object.entries(receipt.owners ?? {}).map(([owner, {name, revision}]) => [owner, {name, revision}]))
    }
}

/**
 * @summary Where a rehearsal's receipt goes: beside a packaged artifact, or under the checkout's `.brain/`, outside the
 * smoke root its teardown removes. The installed app is refused: its directory is the operator's, and a rehearsal
 * targets the candidate that would replace it.
 * @param {Object}      options
 * @param {String|null} options.artifactPath The packaged `.app`, or `null` for a checkout run.
 * @param {String}      options.harnessDir
 * @returns {{receiptPath: String|null, refusal: String|null}}
 */
export function resolveReceiptPath({artifactPath, harnessDir}) {
    if (!artifactPath) {
        return {receiptPath: path.join(harnessDir, '.brain', 'rehearsal.json'), refusal: null}
    }

    return path.resolve(artifactPath) === INSTALLED_APP
        ? {receiptPath: null, refusal: `a rehearsal proves a candidate before it replaces ${INSTALLED_APP}, so it does not run against the installed app itself`}
        : {receiptPath: path.resolve(artifactPath) + RECEIPT_SUFFIX, refusal: null}
}

/**
 * @summary Writes the receipt whole, then renames it into place, so a reader never sees half a verdict.
 * @param {String} receiptPath
 * @param {Object} receipt
 * @returns {String} The receipt path.
 */
export function writeReceipt(receiptPath, receipt) {
    const scratch = `${receiptPath}.tmp-${process.pid}`;

    fs.mkdirSync(path.dirname(receiptPath), {recursive: true});
    fs.writeFileSync(scratch, JSON.stringify(receipt, null, 2) + '\n');
    fs.renameSync(scratch, receiptPath);
    return receiptPath
}

/**
 * @summary A checkout candidate's identity: its runtime root and the commit checked out there. A checkout carries no
 * build receipt, so the commit is what tells one rehearsed tree from another.
 * @param {String}   runtimeRoot
 * @param {Function} [run=spawnSync]
 * @returns {{revision: String|null, runtimeRoot: String, source: String}}
 */
export function readCheckoutIdentity(runtimeRoot, run = spawnSync) {
    const head = run('git', ['-C', runtimeRoot, 'rev-parse', 'HEAD'], {encoding: 'utf8'});

    return {revision: head.status === 0 ? head.stdout.trim() : null, runtimeRoot, source: 'checkout'}
}

/**
 * @summary The seats a rehearsal defines, one per covered family. Each declares its git identity, so no forge is
 * read, and keeps only Neural Link: Memory Core and the Knowledge Base need a plane, and github-workflow needs a PAT
 * the forge can prove. The clone URL is `.invalid`, because the checkout is seeded and never fetched.
 * @returns {Object[]} `{definition, repo}` per seat, the journey's input.
 */
export function rehearsalSeats() {
    return REHEARSAL_FAMILIES.map(harnessType => {
        const id = `rehearsal-${harnessType}`;

        return {
            definition: {
                credential    : 'ghp_fixture_only',
                gitEmail      : `${id}@example.invalid`,
                gitName       : `Rehearsal ${harnessType}`,
                githubUsername: `neo-${id}`,
                harnessType,
                id,
                mcpServers    : {'github-workflow': false, 'knowledge-base': false, 'memory-core': false}
            },
            repo: {cloneUrl: 'https://example.invalid/rehearsal/seat.git', repoSlug: 'rehearsal/seat'}
        }
    })
}

/**
 * @summary What the rehearsal adds to the smoke's Fleet profile: the stand-in as each desktop family's harness
 * binary, the Bridge port and signing key the run owns, and the rehearsal's viewer. Under `UNIT_TEST_MODE` a
 * checkout's graph lives in memory per process, so `NEO_MEMORY_DB_PATH_TEST` names the file the viewer is seeded
 * into; a packaged profile's graph is that file already. A stand-in never passes vendor admission, so every
 * rehearsed family is opted out of harness generations, and the store an admission would write lies inside the
 * run: the Fleet child inherits the host's `HOME`, whose store is the operator's.
 * @param {Object} options
 * @param {Object} options.codex      `{binary, cli}` from the journey's `writeCodexStandInBundle`.
 * @param {String} options.graphPath  The run's graph file.
 * @param {Number} options.nlPort     The run's Bridge port.
 * @param {String} options.signingKey The run's Ed25519 signing key, PKCS8 PEM.
 * @param {String} options.standIn    The launcher from the journey's `writeStandInLauncher`.
 * @param {String} options.storeRoot  The run's harness-generation store.
 * @returns {Object} env fragment
 */
export function rehearsalFleetEnv({codex, graphPath, nlPort, signingKey, standIn, storeRoot}) {
    return {
        NEO_AGENT_IDENTITY                : REHEARSAL_VIEWER,
        NEO_FLEET_CLAUDE_DESKTOP_BIN      : standIn,
        NEO_FLEET_CODEX_BIN               : codex.cli,
        NEO_FLEET_CODEX_DESKTOP_BIN       : codex.binary,
        ...Object.fromEntries(REHEARSAL_FAMILIES.map(family => [`NEO_FLEET_HARNESS_GENERATIONS_${family.replaceAll('-', '_').toUpperCase()}`, 'false'])),
        NEO_FLEET_HARNESS_GENERATIONS_ROOT: storeRoot,
        NEO_FLEET_SIGNING_KEY             : signingKey,
        NEO_MEMORY_DB_PATH_TEST           : graphPath,
        NEO_NL_PORT                       : String(nlPort)
    }
}

/**
 * @summary The script that seeds the rehearsal's viewer into the run's graph, run in the organism's root through
 * `runBrainScript`, which parses the `{seeded}` it prints.
 * @returns {String}
 */
export function viewerSeedScript() {
    const identity = {
        description: "The pre-install rehearsal's viewer",
        id         : REHEARSAL_VIEWER,
        name       : 'Rehearsal',
        properties : {accountType: 'agent', displayName: 'Rehearsal', githubLogin: REHEARSAL_VIEWER},
        type       : 'AgentIdentity'
    };

    return [
        "import Neo from 'neo.mjs/src/Neo.mjs';",
        "import * as core from 'neo.mjs/src/core/_export.mjs';",
        "import InstanceManager from 'neo.mjs/src/manager/Instance.mjs';",
        "import {seedAgentIdentities} from './ai/scripts/setup/seedAgentIdentities.mjs';",
        `const seeded = await seedAgentIdentities({identities: [${JSON.stringify(identity)}], log: () => {}});`,
        'process.stdout.write(JSON.stringify({seeded}), () => process.exit(0));'
    ].join('\n')
}

/**
 * @summary The script that maps roster rows the way the cockpit does (`RosterRow.mapRosterRow`), run in the product
 * root through `runBrainScript` so Neo never loads into the shell's main process. It reads the rows from
 * `NEO_REHEARSAL_ROWS` and prints `{states: {[id]: state}}`.
 * @returns {String}
 */
export function rosterMappingScript() {
    return [
        "import Neo from './node_modules/neo.mjs/src/Neo.mjs';",
        "import * as core from './node_modules/neo.mjs/src/core/_export.mjs';",
        "import './node_modules/neo.mjs/src/manager/Instance.mjs';",
        "const {default: RosterRow} = await import('./apps/agentos/util/RosterRow.mjs');",
        'const states = Object.fromEntries(JSON.parse(process.env.NEO_REHEARSAL_ROWS).map(row => [row.id, RosterRow.mapRosterRow(row).state]));',
        'process.stdout.write(JSON.stringify({states}), () => process.exit(0));'
    ].join('\n')
}

/**
 * @summary Whether the roster offers Start for each seat, read as the cockpit reads it: the `fleetRoster` rows mapped
 * by `RosterRow.mapRosterRow`, with Start offered only for state `off`, the card's own rule
 * (`apps/agentos/view/fleet/roster/card/Controller.mjs`). A seat the roster does not list is not offered. This
 * catches a recovered seat the roster still shows running. The mapping downgrades an `exited` lifecycle to `off`, so
 * that symptom is the journey's `recover` row to name, not this read's.
 * @param {Object}   options
 * @param {Object}   options.client  A Fleet wire client.
 * @param {Function} options.mapRows `async rows => ({[id]: state})`.
 * @param {String[]} options.seatIds
 * @returns {Promise<Object>} `{[seatId]: {offered, state}}`
 */
export async function readStartOffers({client, mapRows, seatIds}) {
    const
        rows   = (await client.fleetRoster())?.rows ?? [],
        states = await mapRows(rows.filter(row => seatIds.includes(row.id)));

    return Object.fromEntries(seatIds.map(id => [id, {offered: states[id] === 'off', state: states[id] ?? null}]))
}

/**
 * @summary Parses a JSON or Streamable-HTTP SSE `data:` envelope without throwing on non-JSON text.
 * @param {String} text
 * @returns {Object|null}
 * @private
 */
function parseMcpEnvelope(text) {
    if (typeof text !== 'string' || !text.trim()) {
        return null
    }

    try {
        return JSON.parse(text)
    } catch {}

    for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;

        try {
            return JSON.parse(line.slice(5).trim())
        } catch {}
    }

    return null
}

/**
 * @summary Calls an own-mode MCP server's `healthcheck` tool once over Streamable HTTP JSON-RPC 2.0 within a single
 * total deadline, closing the opened MCP session under a bounded close timeout (`min(timeoutMs, 2000ms)`) before returning.
 * @param {Object}      options
 * @param {String|null} [options.bearerToken=null] Seat-token bearer credential for own-mode auth.
 * @param {Function}    [options.fetchFn=fetch] HTTP client seam.
 * @param {Number}      [options.timeoutMs=15000] Total budget for initialize + healthcheck call.
 * @param {String}      options.url Full Streamable HTTP endpoint (e.g. `http://127.0.0.1:<port>/kb/mcp`).
 * @returns {Promise<Object>} Parsed healthcheck payload.
 */
export async function callMcpHealthcheck({bearerToken = null, fetchFn = fetch, timeoutMs = 15_000, url}) {
    const
        controller = new AbortController(),
        timer      = setTimeout(() => controller.abort(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs),
        headers    = sessionId => ({
            Accept        : MCP_ACCEPT,
            'Content-Type': 'application/json',
            ...(bearerToken ? {Authorization: `Bearer ${bearerToken}`} : {}),
            ...(sessionId ? {'mcp-session-id': sessionId} : {})
        }),
        postJson   = async (body, sessionId = null) => {
            const response = await fetchFn(url, {
                body   : JSON.stringify(body),
                headers: headers(sessionId),
                method : 'POST',
                signal : controller.signal
            });

            const text = await response.text();

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}${text ? `: ${text.trim().slice(0, 200)}` : ''}`)
            }

            return {envelope: parseMcpEnvelope(text), response, text}
        };

    let sessionId = null;

    try {
        const init = await postJson({
            id     : 1,
            jsonrpc: '2.0',
            method : 'initialize',
            params : {
                capabilities   : {},
                clientInfo     : {name: 'neo-harness-rehearsal', version: '1.0.0'},
                protocolVersion: '2025-03-26'
            }
        });

        if (init.envelope?.error) {
            throw new Error(init.envelope.error.message || 'MCP initialize failed')
        }

        sessionId = init.response.headers?.get?.('mcp-session-id') ?? null;

        await fetchFn(url, {
            body   : JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}),
            headers: headers(sessionId),
            method : 'POST',
            signal : controller.signal
        }).catch(() => {});

        if (controller.signal.aborted) {
            throw controller.signal.reason || new Error(`timed out after ${timeoutMs}ms`)
        }

        const call = await postJson({
            id     : 2,
            jsonrpc: '2.0',
            method : 'tools/call',
            params : {arguments: {}, name: 'healthcheck'}
        }, sessionId);

        if (!call.envelope) {
            throw new Error('healthcheck returned a non-JSON MCP response')
        }

        if (call.envelope.error) {
            throw new Error(call.envelope.error.message || 'MCP healthcheck call failed')
        }

        const
            result     = call.envelope.result,
            structured = result?.structuredContent,
            textBlock  = Array.isArray(result?.content)
                ? result.content.find(item => item?.type === 'text' && typeof item.text === 'string')?.text ?? ''
                : '';

        if (structured && typeof structured === 'object' && ('status' in structured || 'database' in structured)) {
            return structured
        }

        const parsedText = parseMcpEnvelope(textBlock);

        if (parsedText && typeof parsedText === 'object' && ('status' in parsedText || 'database' in parsedText)) {
            return parsedText
        }

        if (result?.isError) {
            throw new Error(textBlock.trim() || 'healthcheck tool returned an error')
        }

        throw new Error('healthcheck returned no structured health payload')
    } catch (error) {
        if (controller.signal.aborted) {
            throw new Error(controller.signal.reason?.message || `timed out after ${timeoutMs}ms`)
        }

        throw error
    } finally {
        clearTimeout(timer);

        if (sessionId) {
            await fetchFn(url, {
                headers: headers(sessionId),
                method : 'DELETE',
                signal : AbortSignal.timeout(Math.min(timeoutMs, 2_000))
            }).catch(() => {})
        }
    }
}

/**
 * @summary Evaluates one own-mode MCP server's healthcheck payload into a rehearsal receipt row. A missing embedding
 * or summary provider legitimately leaves `status: 'degraded'` in an isolated rehearsal and passes as long as the
 * server connects to its database and opens every required collection cleanly.
 * @param {Object}      options
 * @param {String|null} [options.error=null] Transport, timeout, or protocol error when no payload arrived.
 * @param {Object|null} [options.payload=null] Parsed `healthcheck` tool payload.
 * @param {String[]}    options.requiredCollections Collection keys required under `database.connection.collections`.
 * @param {String}      options.server Server identifier (`memory-core` or `knowledge-base`).
 * @returns {{collections: Object|null, connected: Boolean, error: String|null, ok: Boolean, server: String, status: String}}
 */
export function evaluateServerHealth({error = null, payload = null, requiredCollections, server}) {
    if (error) {
        return {collections: null, connected: false, error: String(error), ok: false, server, status: 'unreachable'}
    }

    if (!payload || typeof payload !== 'object') {
        return {collections: null, connected: false, error: 'healthcheck returned no payload', ok: false, server, status: 'invalid'}
    }

    const
        connection  = payload.database?.connection ?? null,
        connected   = connection?.connected === true,
        collections = connection?.collections ?? null,
        details     = Array.isArray(payload.details) ? payload.details.filter(line => typeof line === 'string') : [],
        status      = typeof payload.status === 'string' ? payload.status : 'unknown';

    if (!connected) {
        const reason = details.find(line => /database|chroma|connect|access/i.test(line))
            || connection?.error
            || 'database connection is not connected';

        return {collections, connected: false, error: reason, ok: false, server, status}
    }

    const collectionDetailError = details.find(line => /^Failed to access collections:/i.test(line)) ?? null;

    if (!collections || typeof collections !== 'object') {
        const reason = collectionDetailError || 'healthcheck reported no collections';

        return {collections: null, connected: true, error: reason, ok: false, server, status}
    }

    const collectionErrors = [];

    for (const key of requiredCollections) {
        const entry = collections[key];

        if (entry?.error) {
            collectionErrors.push(entry.error)
        } else if (entry?.exists !== true) {
            collectionErrors.push(`required collection '${entry?.name || key}' is missing`)
        }
    }

    if (collectionDetailError || collectionErrors.length > 0) {
        const reason = collectionDetailError || `Failed to access collections: ${collectionErrors.join('; ')}`;

        return {collections, connected: true, error: reason, ok: false, server, status}
    }

    if (status === 'unhealthy') {
        const reason = details.find(line => !/embedding|summarization|summary provider/i.test(line))
            || details[0]
            || 'server reported unhealthy';

        return {collections, connected: true, error: reason, ok: false, server, status}
    }

    return {collections, connected: true, error: null, ok: true, server, status}
}

/**
 * @summary Probes every declared own-mode MCP server once via `healthcheck` and returns one receipt row per server.
 * A server that fails to answer within `timeoutMs` becomes a failed row naming that server and its error.
 * @param {Object}        options
 * @param {String|null}   [options.bearerToken=null] Seat-token bearer credential for own-mode auth.
 * @param {Function}      [options.fetchFn=fetch] HTTP client seam.
 * @param {String|null}   options.localPlaneBase Own-mode loopback plane base URL (`http://127.0.0.1:<port>`).
 * @param {ReadonlyArray} [options.servers=REHEARSAL_SERVERS] Server definitions to probe.
 * @param {Number}        [options.timeoutMs=15000] Per-server probe budget.
 * @returns {Promise<Object[]>}
 */
export async function probeServerHealthRows({
    bearerToken = null,
    fetchFn     = fetch,
    localPlaneBase,
    servers     = REHEARSAL_SERVERS,
    timeoutMs   = 15_000
}) {
    if (!localPlaneBase) {
        return servers.map(({id, requiredCollections}) => evaluateServerHealth({
            error : 'the own-mode local plane base is absent',
            requiredCollections,
            server: id
        }))
    }

    const base = localPlaneBase.replace(/\/+$/, '');

    return Promise.all(servers.map(async ({id, path: endpointPath, requiredCollections}) => {
        try {
            const payload = await callMcpHealthcheck({
                bearerToken,
                fetchFn,
                timeoutMs,
                url: `${base}${endpointPath}`
            });

            return evaluateServerHealth({payload, requiredCollections, server: id})
        } catch (error) {
            return evaluateServerHealth({error: error.message, requiredCollections, server: id})
        }
    }))
}

/**
 * @summary Extracts the first error line emitted by the first own-mode backup run from the orchestrator log.
 * @param {String} logText Contents of `orchestrator.log`.
 * @returns {String|null}
 */
export function extractBackupFirstErrorLine(logText) {
    if (typeof logText !== 'string' || !logText) {
        return null
    }

    const
        lines    = logText.split(/\r?\n/),
        startIdx = lines.findIndex(line => line.includes(BACKUP_START_MARKER));

    if (startIdx === -1) {
        return null
    }

    let endIdx = lines.length;

    for (let i = startIdx + 1; i < lines.length; i++) {
        if (BACKUP_END_PATTERN.test(lines[i])) {
            endIdx = i;
            break
        }
    }

    const candidates = [];

    for (let i = startIdx + 1; i < endIdx; i++) {
        const line = lines[i];

        if (!BACKUP_ERROR_PREFIX.test(line)) continue;

        const message = line.replace(BACKUP_ERROR_PREFIX, '').trim();

        if (message && !OTHER_TASK_LINE.test(message) && !BENIGN_STDERR_LINE.test(message)) {
            candidates.push(message)
        }
    }

    if (candidates.length > 0) {
        return candidates.find(line => ERROR_SIGNAL_LINE.test(line)) ?? candidates[0]
    }

    if (endIdx < lines.length && lines[endIdx].includes('failed during')) {
        return lines[endIdx].replace(BACKUP_ERROR_PREFIX, '').trim() || null
    }

    return null
}

/**
 * @summary Reads the first own-mode backup's durable task state from `orchestrator-state.json` and, on failure, its
 * first error line from `orchestrator.log`. Returns `null` while the first backup has not yet settled.
 * @param {Object}      options
 * @param {String|null} [options.logPath=null] Path to `orchestrator.log`.
 * @param {String}      options.statePath Path to `orchestrator-state.json`.
 * @returns {{completed: Boolean, error: String|null, exitCode: Number|null, ok: Boolean, status: String}|null}
 */
export function readFirstBackupOutcome({logPath = null, statePath}) {
    let parsed = null;

    try {
        if (statePath && fs.existsSync(statePath)) {
            parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'))
        }
    } catch {
        return null
    }

    const backup = parsed?.backup;

    if (!backup || typeof backup !== 'object') {
        return null
    }

    if (backup.lastSuccessAt && !backup.lastErrorAt && !backup.failureStreakStartedAt && backup.lastExitCode === 0) {
        return {completed: true, error: null, exitCode: 0, ok: true, status: 'ok'}
    }

    if (backup.lastErrorAt || backup.failureStreakStartedAt || (typeof backup.lastExitCode === 'number' && backup.lastExitCode !== 0)) {
        let firstErrorLine = null;

        try {
            if (logPath && fs.existsSync(logPath)) {
                firstErrorLine = extractBackupFirstErrorLine(fs.readFileSync(logPath, 'utf8'))
            }
        } catch {}

        return {
            completed: true,
            error    : firstErrorLine || 'backup failed without an error line',
            exitCode : typeof backup.lastExitCode === 'number' ? backup.lastExitCode : null,
            ok       : false,
            status   : 'failed'
        }
    }

    if (backup.running === true) {
        return null
    }

    if (backup.lastCompletionAt) {
        return {
            completed: true,
            error    : 'the first backup completed without succeeding',
            exitCode : typeof backup.lastExitCode === 'number' ? backup.lastExitCode : null,
            ok       : false,
            status   : 'skipped'
        }
    }

    return null
}

/**
 * @summary Waits within the rehearsal budget for the first own-mode backup to settle and returns its receipt row.
 * @param {Object}      options
 * @param {String|null} [options.logPath=null] Path to `orchestrator.log`.
 * @param {Number}      [options.pollMs=200] Poll interval while the first backup is still running.
 * @param {String}      options.statePath Path to `orchestrator-state.json`.
 * @param {Number}      [options.timeoutMs=30000] Wait budget before reporting a timeout failure row.
 * @returns {Promise<{completed: Boolean, error: String|null, exitCode: Number|null, ok: Boolean, status: String}>}
 */
export async function awaitFirstBackupOutcome({logPath = null, pollMs = 200, statePath, timeoutMs = 30_000}) {
    const deadline = Date.now() + timeoutMs;

    while (true) {
        const outcome = readFirstBackupOutcome({logPath, statePath});

        if (outcome) {
            return outcome
        }

        if (Date.now() >= deadline) {
            let running = false;

            try {
                if (statePath && fs.existsSync(statePath)) {
                    running = JSON.parse(fs.readFileSync(statePath, 'utf8'))?.backup?.running === true
                }
            } catch {}

            return {
                completed: false,
                error    : running
                    ? `the first backup did not finish within ${timeoutMs}ms`
                    : `the first backup did not run within ${timeoutMs}ms`,
                exitCode: null,
                ok      : false,
                status  : running ? 'running' : 'pending'
            }
        }

        await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(10, deadline - Date.now()))))
    }
}

/**
 * @summary The rehearsal's verdict. Every server health row, first-backup row, and journey row must pass, and after
 * the unclean restart the roster must offer Start for every seat that was recovered. Each failure names its surface
 * and error so a red candidate reads as the defect it carries.
 * @param {Object}        options
 * @param {Object|null}   [options.backup=null] First own-mode backup outcome row from {@link awaitFirstBackupOutcome}.
 * @param {Object}        options.journey `{ok, rows}` from the seat journey.
 * @param {Object|null}   options.offers  From {@link readStartOffers} after the restart; `null` when it never ran.
 * @param {Object[]}      [options.servers=[]] Own-mode server health rows from {@link probeServerHealthRows}.
 * @returns {{failures: String[], ok: Boolean}}
 */
export function judgeRehearsal({backup = null, journey, offers, servers = []}) {
    const failures = [];

    servers.filter(row => !row.ok).forEach(row => {
        failures.push(`server (${row.server}) health: ${row.error}`)
    });

    if (backup && !backup.ok) {
        failures.push(`backup (exit ${backup.exitCode ?? 'unknown'}): ${backup.error}`)
    }

    journey.rows.filter(row => !row.ok).forEach(row => {
        failures.push(`${row.seat} (${row.family}) ${row.step}: ${row.reason}`)
    });

    journey.rows.filter(row => row.step === 'recover').forEach(row => {
        const offer = offers?.[row.seat];

        offer?.offered || failures.push(`${row.seat} (${row.family}) start-offer: ${offer ? `the roster reads '${offer.state ?? 'absent'}' and offers no Start` : 'the roster was not read after the restart'}`)
    });

    return {failures, ok: failures.length === 0}
}

/**
 * @summary Probes own-mode MCP server health once, runs the organism's seat journey against the smoke's own Fleet,
 * reads the roster's Start offer for each seat right after the unclean restart, and reads the first own-mode backup's
 * outcome before computing the rehearsal verdict.
 * @param {Object}        options
 * @param {Function|null} [options.backup=null] `async () => backupRow` reading the first own-mode backup outcome.
 * @param {Number}        options.bridgePort The run's Bridge port.
 * @param {Object}        options.client     The first Fleet's wire client.
 * @param {Function}      [options.log]
 * @param {Function}      options.mapRows    For {@link readStartOffers}.
 * @param {Object}        options.organism   `{runSeatJourney}` from the candidate's organism.
 * @param {Function|null} [options.probeServers=null] `async () => serverRows` probing MC + KB health once.
 * @param {Function}      options.reboot     `async ({beforeBoot}) => client`.
 * @param {Object[]}      options.seats      From {@link rehearsalSeats}.
 * @returns {Promise<{backup: Object|null, journey: Object, offers: Object|null, servers: Object[], verdict: Object}>}
 */
export async function runRehearsal({backup = null, bridgePort, client, log = () => {}, mapRows, organism, probeServers = null, reboot, seats}) {
    let offers = null;

    const
        servers = probeServers ? await probeServers() : [],
        journey = await organism.runSeatJourney({
            bridgePort,
            fleet       : client,
            log,
            restartFleet: async ({beforeBoot}) => {
                const next = await reboot({beforeBoot});

                offers = await readStartOffers({client: next, mapRows, seatIds: seats.map(seat => seat.definition.id)});
                return next
            },
            seats
        }),
        backupRow = backup ? await backup() : null;

    return {backup: backupRow, journey, offers, servers, verdict: judgeRehearsal({backup: backupRow, journey, offers, servers})}
}
