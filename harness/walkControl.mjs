import crypto                                         from 'node:crypto';
import fs                                             from 'node:fs';
import os                                             from 'node:os';
import path                                           from 'node:path';
import {fileURLToPath, pathToFileURL}                 from 'node:url';
import {probePort, resolveRealPath, resolveSmokeRoot} from './brain.mjs';
import {FIXTURE_PLANE_ID}                             from './fixturePlane.mjs';

/**
 * @module harness/walkControl
 * @summary A walker's handle on a HELD smoke run. `NEO_HARNESS_SMOKE_HOLD=1` keeps the fixture-plane
 * smoke's organism and window open instead of posting its verdict, so a peer can walk the installed
 * candidate's failures against a plane that is the run's own. The held run writes a walk manifest
 * under its smoke root; this module reads it and acts only on what it names:
 *
 * - `plane stop` / `plane start`: the held harness owns the plane child, so the request goes through a
 *   control file it watches, and the script waits for its acknowledgement;
 * - `token revoke` / `token remap <identity>`: rewrites of the fixture's seat-token registry, which the
 *   plane's verifier re-reads on its next request, with no restart;
 * - `cleanup`: after the walker closed the window, removes the smoke root and proves the plane gone.
 *
 * A manifest that names another plane id, another root, or a registry outside the root once its links
 * are resolved is refused, so nothing here can reach the operator's live plane or profile.
 */

/**
 * @type {String}
 */
export const WALK_DIR = 'walk';

/**
 * @type {String[]}
 */
export const PLANE_COMMANDS = Object.freeze(['plane-stop', 'plane-start']);

/**
 * @summary Whether this boot holds, and whether it holds without a window. Hold acts only in the
 * fixture-plane arm; set anywhere else it is a refusal with its reason, because a held harness without a
 * plane of its own would attach to, or take over, the organism already running on this machine. Hidden
 * acts only on a held run, by the same rule: a harness nobody can see must never run a real organism.
 * @param {Object} options
 * @param {Object} options.env
 * @param {Boolean} options.smokePlaneMode The fixture-plane arm: smoke, the Brain leg, and its own plane.
 * @returns {{hidden: Boolean, hold: Boolean, refusal: String|null}}
 */
export function resolveSmokeHold({env, smokePlaneMode}) {
    const hidden = env.NEO_HARNESS_SMOKE_HIDDEN === '1';

    if (env.NEO_HARNESS_SMOKE_HOLD !== '1') {
        return {
            hidden : false,
            hold   : false,
            refusal: hidden ? 'NEO_HARNESS_SMOKE_HIDDEN=1 hides only a held run (NEO_HARNESS_SMOKE_HOLD=1); a harness nobody can see does not start on its own' : null
        }
    }

    return smokePlaneMode
        ? {hidden, hold: true, refusal: null}
        : {hidden: false, hold: false, refusal: 'NEO_HARNESS_SMOKE_HOLD=1 holds only a smoke run on its own fixture plane (NEO_HARNESS_SMOKE=1, the Brain leg on, NEO_HARNESS_SMOKE_PLANE=1); without one this harness would attach to or take over the organism running here, so it does not start'}
}

/**
 * @summary Keeps one window of a hidden held run off the screen. It is created with `show: false`; here
 * every call that would bring it up later, from the cockpit's own `openCockpit()` to the credential
 * prompt's `ready-to-show`, does nothing. The page still mounts, draws and can be captured. A window that
 * the platform shows all the same is reported, so a run can prove that none was.
 * @param {Electron.BrowserWindow} win
 * @param {Function} onShown `(win) => void`
 */
export function keepWindowHidden(win, onShown) {
    for (const method of ['focus', 'maximize', 'restore', 'show', 'showInactive']) {
        win[method] = () => {}
    }

    win.on('show', () => onShown(win))
}

/**
 * @summary The walk files under one smoke root.
 * @param {String} smokeRoot
 * @returns {{ack: String, control: String, dir: String, manifest: String}}
 */
export function walkPaths(smokeRoot) {
    const dir = path.join(smokeRoot, WALK_DIR);

    return {
        ack     : path.join(dir, 'ack.json'),
        control : path.join(dir, 'control.json'),
        dir,
        manifest: path.join(dir, 'manifest.json')
    }
}

/**
 * @summary Writes a JSON document through a scratch file and a rename, so a reader never sees half of it.
 * @param {String} file
 * @param {Object} document
 */
function writeJsonAtomic(file, document) {
    const scratch = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;

    fs.writeFileSync(scratch, JSON.stringify(document, null, 4) + '\n', {mode: 0o600});
    fs.renameSync(scratch, file)
}

/**
 * @summary The held run's manifest: what a walker may act on. Written once the organism is up and attached
 * to the fixture plane; any walk files of an earlier run are cleared first, so a stale request never runs.
 * @param {Object} options
 * @param {String} options.smokeRoot
 * @param {Object} options.manifest `{planeId, registryPath, runtimeRoot, identities, planePort, ingressPort, pid, candidate, auth}`
 * @returns {Object} The manifest as written, with its `smokeRoot`.
 */
export function writeWalkManifest({smokeRoot, manifest}) {
    const paths    = walkPaths(smokeRoot),
          document = {...manifest, smokeRoot: path.resolve(smokeRoot)};

    fs.rmSync(paths.dir, {force: true, recursive: true});
    fs.mkdirSync(paths.dir, {mode: 0o700, recursive: true});
    writeJsonAtomic(paths.manifest, document);

    return document
}

/**
 * @summary Accepts a manifest only for the smoke's own fixture plane under this root: its plane id, its
 * root, and a registry inside that root. Both paths are compared after their links resolve, so a link
 * inside the root cannot lead a write outside it.
 * @param {Object} options
 * @param {String} options.smokeRoot
 * @param {Object} options.manifest
 * @returns {Object} The manifest, its `registryPath` the resolved file the check accepted.
 * @throws {Error} Naming what does not match.
 */
export function assertWalkTarget({smokeRoot, manifest}) {
    if (manifest?.planeId !== FIXTURE_PLANE_ID) {
        throw new Error(`walkControl refuses plane '${manifest?.planeId}': it acts only on the smoke's fixture plane, '${FIXTURE_PLANE_ID}'`)
    }

    const root = resolveRealPath(smokeRoot);

    if (typeof manifest.smokeRoot !== 'string' || resolveRealPath(manifest.smokeRoot) !== root) {
        throw new Error(`walkControl refuses a manifest for root '${manifest.smokeRoot}': this walk's smoke root is '${root}'`)
    }

    const registry = typeof manifest.registryPath === 'string' ? resolveRealPath(manifest.registryPath) : null,
          relative = registry ? path.relative(root, registry) : '..';

    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error(`walkControl refuses registry '${manifest.registryPath}': resolved, it is not inside the smoke root '${root}'`)
    }

    return {...manifest, registryPath: registry}
}

/**
 * @summary Reads and checks the held run's manifest under a smoke root.
 * @param {Object} options
 * @param {String} options.smokeRoot
 * @returns {Object}
 * @throws {Error} When no run holds there, or its manifest names anything else.
 */
export function readWalkManifest({smokeRoot}) {
    let manifest;

    try {
        manifest = JSON.parse(fs.readFileSync(walkPaths(smokeRoot).manifest, 'utf8'))
    } catch (error) {
        throw new Error(`no held smoke run under '${path.resolve(smokeRoot)}' (${error.code ?? error.message}): start one with NEO_HARNESS_SMOKE_HOLD=1 on the fixture-plane arm`)
    }

    return assertWalkTarget({manifest, smokeRoot})
}

/**
 * @summary Revokes the fixture seat: the next registry generation holds no row, so the plane refuses the
 * stored token (`stale-generation`) on its next request.
 * @param {Object} options
 * @param {Object} options.manifest A checked manifest.
 * @param {Object} options.seats The Brain's `seatToken` helpers.
 * @returns {{generation: Number, rows: Number}}
 */
export function revokeFixtureToken({manifest, seats}) {
    const previous = seats.readSeatTokenRegistry(manifest.registryPath),
          next     = seats.buildSeatTokenRegistry({generation: previous.generation + 1, planeId: previous.planeId, previousRegistry: previous, rows: []});

    seats.writeSeatTokenRegistry(manifest.registryPath, next);

    return {generation: next.generation, rows: next.rows.length}
}

/**
 * @summary Re-maps the fixture seat's token to another identity the fixture plane's graph holds, so the
 * plane names the stored token as another account on its next request. After a revoke the registry holds
 * no rows and the token's hash sits among the previous generation's, so the remap re-admits that hash: a
 * remap to the seat's own identity is how a walker restores the seat after a revoke.
 * @param {Object} options
 * @param {Object} options.manifest A checked manifest.
 * @param {Object} options.seats The Brain's `seatToken` helpers.
 * @param {String} options.identity
 * @param {String} [options.now] ISO time a re-admitted row is minted at.
 * @returns {{generation: Number, identity: String}}
 * @throws {Error} For an identity the plane's graph does not hold: the plane would refuse it as unknown
 *     rather than name it, which is a different failure from the one a remap walks.
 */
export function remapFixtureToken({manifest, seats, identity, now = new Date().toISOString()}) {
    if (!manifest.identities?.includes(identity)) {
        throw new Error(`walkControl refuses identity '${identity}': the fixture plane's graph holds only ${manifest.identities?.join(', ')}, and a token bound to anything else is refused as unknown, not named as another account`)
    }

    const previous = seats.readSeatTokenRegistry(manifest.registryPath),
          source   = previous.rows.length > 0 ? previous.rows
                   : previous.previousGenerationHashes.map(tokenHash => ({tokenHash, mintedAt: now})),
          rows     = source.map(row => ({...row, agentIdentityNodeId: `AGENT_IDENTITY:${identity}`})),
          next     = seats.buildSeatTokenRegistry({generation: previous.generation + 1, planeId: previous.planeId, previousRegistry: previous, rows});

    seats.writeSeatTokenRegistry(manifest.registryPath, next);

    return {generation: next.generation, identity}
}

/**
 * @summary Asks the held run to stop or start its plane, and waits for its acknowledgement.
 * @param {Object} options
 * @param {String} options.smokeRoot
 * @param {String} options.command One of {@link PLANE_COMMANDS}.
 * @param {Number} [options.timeoutMs=60000] A plane start reseeds nothing but still waits for its port.
 * @param {Number} [options.pollMs=200]
 * @returns {Promise<{command: String, id: String, ok: Boolean, error?: String}>}
 * @throws {Error} For an unknown command, or when the held run does not answer in time.
 */
export async function requestPlane({smokeRoot, command, timeoutMs = 60000, pollMs = 200}) {
    if (!PLANE_COMMANDS.includes(command)) {
        throw new Error(`walkControl knows no plane command '${command}' (${PLANE_COMMANDS.join(', ')})`)
    }

    const paths    = walkPaths(smokeRoot),
          id       = crypto.randomUUID(),
          deadline = Date.now() + timeoutMs;

    writeJsonAtomic(paths.control, {command, id, requestedAt: new Date().toISOString()});

    while (Date.now() < deadline) {
        try {
            const ack = JSON.parse(fs.readFileSync(paths.ack, 'utf8'));

            if (ack.id === id) {
                return ack
            }
        } catch {
            // no answer yet
        }

        await new Promise(resolve => setTimeout(resolve, pollMs))
    }

    throw new Error(`the held run did not answer '${command}' within ${timeoutMs} ms: is its window still open?`)
}

/**
 * @summary The held run's side of the plane commands: polls the control file, runs each new request once,
 * one at a time, and answers it in the acknowledgement file with what its handler returned. A handler
 * that throws answers `ok: false`, so a handler must throw for any outcome that is not the one asked for.
 * @param {Object} options
 * @param {String} options.smokeRoot
 * @param {Object} options.handlers `{'plane-stop': async () => report, 'plane-start': async () => {}}`
 * @param {Function} [options.onLog]
 * @param {Number} [options.pollMs=300]
 * @returns {{close: Function}} `close()` stops admission and resolves once the request in flight has
 *     settled; after it, no handler runs again. The run's teardown awaits it before it drains its children,
 *     so a plane a late start launches is in the drain, not outside it.
 */
export function watchPlaneControl({smokeRoot, handlers, onLog = () => {}, pollMs = 300}) {
    const paths = walkPaths(smokeRoot);

    let closed   = false,
        inFlight = null,
        lastId   = null;

    async function answer(request) {
        let ack;

        try {
            if (!Object.hasOwn(handlers, request.command)) {
                throw new Error(`unknown plane command '${request.command}'`)
            }

            ack = {command: request.command, id: request.id, ok: true, result: await handlers[request.command]() ?? null}
        } catch (error) {
            ack = {command: request.command, error: error.message, id: request.id, ok: false}
        }

        onLog(`[walk] ${request.command} ${ack.ok ? 'done' : `failed: ${ack.error}`}`);
        writeJsonAtomic(paths.ack, ack)
    }

    const timer = setInterval(() => {
        let request;

        if (closed || inFlight) return;

        try {
            request = JSON.parse(fs.readFileSync(paths.control, 'utf8'))
        } catch {
            return
        }

        if (!request?.id || request.id === lastId) return;

        lastId   = request.id;
        inFlight = answer(request)
            .catch(error => onLog(`[walk] ${request.command} could not be answered: ${error.message}`))
            .finally(() => {inFlight = null})
    }, pollMs);

    timer.unref?.();

    return {
        async close() {
            closed = true;
            clearInterval(timer);
            await inFlight
        }
    }
}

/**
 * @summary Gives the owner write access to every directory under a root, following no link. The seat-runtime
 * store publishes its runtime read-only, and a directory without its write bit keeps every entry it holds.
 * @param {String} dir
 * @param {Object} fsModule
 */
function unsealTree(dir, fsModule) {
    fsModule.chmodSync(dir, fsModule.statSync(dir).mode | 0o200);

    for (const entry of fsModule.readdirSync(dir, {withFileTypes: true})) {
        entry.isDirectory() && unsealTree(path.join(dir, entry.name), fsModule)
    }
}

/**
 * @summary After the walker closed the held run's window: proves the run and its plane gone, then removes
 * the smoke root. Only the root is removed; the held run wrote nothing outside it. A sealed runtime store is
 * made writable first, and the walk manifest goes last, so a cleanup that fails partway can run again.
 * @param {Object} options
 * @param {String} options.smokeRoot
 * @param {Object} options.manifest A checked manifest.
 * @param {Function} [options.isAlive]
 * @param {Function} [options.probePortFn=probePort]
 * @param {Object} [options.fsModule=fs]
 * @returns {Promise<{planeStopped: Boolean, rootRemoved: Boolean, smokeRoot: String}>}
 * @throws {Error} While the held run or its plane still runs.
 */
export async function cleanupHeldRun({smokeRoot, manifest, isAlive = pid => {
    try {
        process.kill(pid, 0);
        return true
    } catch {
        return false
    }
}, probePortFn = probePort, fsModule = fs}) {
    if (Number.isInteger(manifest.pid) && isAlive(manifest.pid)) {
        throw new Error(`the held run (pid ${manifest.pid}) still runs: close its window, which stops the organism and the plane, then clean up`)
    }

    for (const [port, what] of [[manifest.planePort, 'fixture plane'], [manifest.ingressPort, 'fixture ingress']]) {
        if (Number.isInteger(port) && await probePortFn({port})) {
            throw new Error(`something still listens on the ${what}'s port ${port}`)
        }
    }

    const {dir} = walkPaths(smokeRoot);

    unsealTree(smokeRoot, fsModule);

    for (const entry of fsModule.readdirSync(smokeRoot)) {
        const target = path.join(smokeRoot, entry);

        target !== dir && fsModule.rmSync(target, {force: true, recursive: true})
    }

    fsModule.rmSync(smokeRoot, {force: true, recursive: true});

    return {planeStopped: true, rootRemoved: !fsModule.existsSync(smokeRoot), smokeRoot: path.resolve(smokeRoot)}
}

/**
 * @summary The CLI: `node harness/walkControl.mjs [--packaged] plane stop|start | token revoke |
 * token remap <identity> | cleanup`. The smoke root resolves as the held run resolved it
 * (`NEO_HARNESS_BRAIN_ROOT`, else the packaged temp root with `--packaged`, else the checkout's).
 * @param {Object} options
 * @param {String[]} options.argv
 * @param {Object} [options.env=process.env]
 * @param {String} [options.harnessDir]
 * @param {String} [options.tempDir]
 * @param {Function} [options.importSeats] Loads the Brain's `seatToken` helpers from the runtime root.
 * @returns {Promise<Object>} The receipt.
 */
export async function runWalkControl({
    argv,
    env         = process.env,
    harnessDir  = path.dirname(fileURLToPath(import.meta.url)),
    tempDir     = os.tmpdir(),
    importSeats = runtimeRoot => import(pathToFileURL(path.join(runtimeRoot, 'ai/mcp/server/shared/helpers/seatToken.mjs')).href)
}) {
    const
        packaged          = argv.includes('--packaged'),
        [noun, verb, arg] = argv.filter(value => value !== '--packaged'),
        smokeRoot         = resolveSmokeRoot({env, harnessDir, packaged, tempDir}),
        manifest          = readWalkManifest({smokeRoot});

    if (noun === 'plane' && (verb === 'stop' || verb === 'start')) {
        return requestPlane({command: `plane-${verb}`, smokeRoot})
    }

    if (noun === 'token' && verb === 'revoke') {
        return revokeFixtureToken({manifest, seats: await importSeats(manifest.runtimeRoot)})
    }

    if (noun === 'token' && verb === 'remap' && arg) {
        return remapFixtureToken({identity: arg, manifest, seats: await importSeats(manifest.runtimeRoot)})
    }

    if (noun === 'cleanup') {
        return cleanupHeldRun({manifest, smokeRoot})
    }

    throw new Error('usage: walkControl.mjs [--packaged] plane stop|start | token revoke | token remap <identity> | cleanup')
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
    runWalkControl({argv: process.argv.slice(2)}).then(
        receipt => console.log(JSON.stringify(receipt, null, 4)),
        error => {
            console.error(error.message);
            process.exit(1)
        }
    )
}
