import fs                  from 'node:fs';
import path                from 'node:path';
import {isDeepStrictEqual} from 'node:util';

/**
 * @module harness/wakeReceiver
 * @summary Where the installed shell finds the host wake receiver, so the Fleet it starts can arm the wake
 * route of every GUI seat it launches (the Brain's `armFleetSeatWake`). A Finder-launched app inherits no
 * shell exports, so when the launch carries no receiver, the shell reads the receiver's own LaunchAgent.
 *
 * Settled once per launch, in this order:
 * - the launch environment, when it carries both `NEO_WAKE_RECEIVER_MANIFEST` and `NEO_WAKE_RECEIVER_BASE`
 *   (origin `environment`); its optional state directory comes only from that same environment;
 * - else the receiver's LaunchAgent (origin `launch-agent`). Its `--manifest` is the manifest, and its
 *   `--port` gives the base the dockerized plane reaches, `http://host.docker.internal:<port>`. That base
 *   applies only while the Fleet attaches to a plane on this host: a remote plane cannot reach a host
 *   receiver, and a plane running natively on the host declares its base through the environment. Its
 *   optional `--state-dir` is read from this same declaration, never inferred from the manifest;
 * - else none (origin `none`).
 *
 * Anything short of both coordinates passes neither, and the Fleet's seats report `unarmed` with the
 * Brain's own reason. A LaunchAgent that exists but cannot be read is a named refusal, never a guess. It
 * is read as a property list, strictly: a construct a plist reader would skip can never name the
 * receiver, and a document that is not a whole property list refuses.
 */

/**
 * The receiver's LaunchAgent, as the local-agent-os runbook installs it under `~/Library/LaunchAgents`.
 * @type {String}
 */
export const WAKE_RECEIVER_LAUNCH_AGENT = 'com.neomjs.agent-os-wake.plist';

/**
 * The receiver's setup custody sidecar under `<stateRoot>/wake-receiver`.
 * @type {String}
 */
export const WAKE_RECEIVER_CUSTODY_FILE = 'setup-custody.json';

const
    LOCAL_HOSTS              = ['127.0.0.1', 'localhost', '[::1]'],
    MAX_WAKE_METADATA_BYTES  = 1024 * 1024,
    GENERATION_ID_RE         = /^[a-f0-9]{64}$/,
    RUNTIME_GENERATION_FLAG  = '--neo-runtime-generation=',
    // One token per comment, processing instruction, declaration, tag or text run. Anything else (a stray
    // `<`, a CDATA section) matches no token, so the tokens no longer add up to the document.
    PLIST_TOKEN              = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<![A-Za-z][^>]*>|<\/?[A-Za-z][^<>]*>|[^<]+/g,
    // the escapes Apple's property-list writer emits
    XML_ENTITIES             = {amp: '&', apos: '\'', gt: '>', lt: '<', quot: '"'};

/**
 * @summary Reads an XML property list into plain values, strictly. The XML declaration and the plist
 * DOCTYPE may open it; otherwise nothing stands outside its one `<plist>` root, and no comment or
 * processing instruction stands anywhere, so nothing a plist reader would skip can carry a key. Truncation,
 * duplicate keys, unknown entities and stray text refuse. Strings come back as strings; every other leaf
 * comes back typed, so it can never pass for one.
 * @param {String} xml
 * @returns {Object} The root dictionary.
 * @throws {Error} Naming why the document is not such a property list.
 * @private
 */
function parsePlist(xml) {
    const tokens = xml.match(PLIST_TOKEN) ?? [];

    if (tokens.join('') !== xml) {
        throw new Error('it is not well-formed XML')
    }

    let at = 0;

    const
        fail  = reason => { throw new Error(reason) },
        // Whitespace between elements carries nothing; any other text there is not a property list.
        peek  = () => { while (at < tokens.length && !tokens[at].trim()) at++; return tokens[at] },
        tag   = () => { const token = peek() ?? fail('the document ends early'); at++; return token.startsWith('<') ? token : fail('text stands outside an element') },
        close = name => tag() === `</${name}>` || fail(`<${name}> is not closed`),
        text  = name => {
            const raw = tokens[at]?.startsWith('<') === false ? tokens[at++] : '';

            close(name);
            /&(?!(?:amp|apos|gt|lt|quot);)/.test(raw) && fail('it uses an entity a property list does not');
            return raw.replace(/&(amp|apos|gt|lt|quot);/g, (entity, entityName) => XML_ENTITIES[entityName])
        },
        value = () => {
            const token = tag();

            if (token === '<dict>') {
                const dict = {};

                while (peek() !== '</dict>') {
                    tag() === '<key>' || fail('a dictionary entry has no key');

                    const key = text('key');

                    Object.hasOwn(dict, key) && fail(`the key ${key} appears twice`);
                    dict[key] = value()
                }

                at++;
                return dict
            }

            if (token === '<array>') {
                const array = [];

                while (peek() !== '</array>') array.push(value());

                at++;
                return array
            }

            const [, name, empty] = /^<([a-z]+)(\/?)>$/.exec(token) ?? [];

            if (name === 'true' || name === 'false') return empty ? name === 'true' : fail(`<${name}> must be empty`);
            if (name === 'string') return empty ? '' : text(name);
            if (['data', 'date', 'integer', 'real'].includes(name)) return {[name]: empty ? '' : text(name)};
            if ((name === 'dict' || name === 'array') && empty) return name === 'dict' ? {} : [];

            return fail(`${token.slice(0, 40)} is not a property-list value`)
        };

    // The writer's prolog: the declaration, then the DOCTYPE, then the root.
    if (/^<\?xml\s[^>]*\?>$/.test(peek() ?? '')) at++;
    if (/^<!DOCTYPE\s+plist\b[^>]*>$/.test(peek() ?? '')) at++;

    /^<plist(?:\s+version="1\.0")?\s*>$/.test(tag()) || fail('it has no <plist> root');

    const root = value();

    close('plist');
    peek() === undefined || fail('content follows the </plist> root');

    return root && typeof root === 'object' && !Array.isArray(root) ? root : fail('its root is not a dictionary')
}

/**
 * @summary Whether the Fleet attaches to a plane on this host, which is the dockerized plane the runbook
 * installs. An absent or unparsable plane base is not local.
 * @param {String} [planeBase]
 * @returns {Boolean}
 */
export function isLocalPlane(planeBase) {
    try {
        return LOCAL_HOSTS.includes(new URL(planeBase).hostname)
    } catch {
        return false
    }
}

/** @summary An explicit, unambiguous absolute native receiver state directory, or null. */
function stateDirectory(value) {
    return typeof value === 'string' && path.isAbsolute(value) && path.normalize(value) === value &&
        value !== path.parse(value).root ? value : null
}

/** @summary A native receiver base must be an HTTP(S) origin, not an inherited path or credentials. */
function isReceiverOrigin(value) {
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
            url.pathname === '/' && !url.search && !url.hash
    } catch { return false }
}

/**
 * @summary Reads and strictly parses a LaunchAgent XML property list using {@link parsePlist}.
 * Returns `null` only on `ENOENT`; unreadable, binary, symlinked (when `rejectSymlinks` is set),
 * oversized, or malformed files throw a named error.
 * @param {Object} options
 * @param {String} options.plistPath
 * @param {Object} [options.fsModule=fs]
 * @param {Boolean} [options.rejectSymlinks=false]
 * @returns {Object|null} Parsed root dictionary, or `null` when absent.
 * @private
 */
function readLaunchAgentPlist({plistPath, fsModule = fs, rejectSymlinks = false}) {
    if (rejectSymlinks && typeof fsModule.lstatSync === 'function') {
        let stat;

        try {
            stat = fsModule.lstatSync(plistPath)
        } catch (error) {
            if (error?.code === 'ENOENT') {
                return null
            }

            throw new Error(`${plistPath} cannot be read (${error.message})`)
        }

        if (stat.isSymbolicLink() || !stat.isFile()) {
            throw new Error(`${plistPath} is not a regular file`)
        }

        if (stat.size > MAX_WAKE_METADATA_BYTES) {
            throw new Error(`${plistPath} exceeds maximum property-list size`)
        }
    }

    let xml;

    try {
        xml = fsModule.readFileSync(plistPath, 'utf8')
    } catch (error) {
        if (error?.code === 'ENOENT') {
            return null
        }

        throw new Error(`${plistPath} cannot be read (${error.message})`)
    }

    if (xml.startsWith('bplist')) {
        throw new Error(`${plistPath} is a binary property list; \`plutil -convert xml1\` restores the XML the runbook installs`)
    }

    try {
        return parsePlist(xml)
    } catch (error) {
        throw new Error(`${plistPath} is not a whole property list: ${error.message}`)
    }
}

/**
 * @summary Canonicalizes an observed path through `realpathSync` (or its deepest existing ancestor)
 * so macOS `/var` vs `/private/var` aliases compare identically against sealed runtime generation roots.
 * @param {String} candidate
 * @param {Object} fsModule
 * @returns {String}
 * @private
 */
function canonicalizeObservedPath(candidate, fsModule) {
    const resolved = path.resolve(candidate);

    if (typeof fsModule.realpathSync !== 'function') {
        return resolved
    }

    let current = resolved;
    const tail  = [];

    while (true) {
        try {
            const real = fsModule.realpathSync(current);

            return tail.length ? path.join(real, ...tail.reverse()) : real
        } catch (error) {
            if (error?.code !== 'ENOENT') {
                return resolved
            }

            const parent = path.dirname(current);

            if (parent === current) {
                return resolved
            }

            tail.push(path.basename(current));
            current = parent
        }
    }
}

/**
 * @summary Validates a canonical absolute path string without NUL bytes.
 * @param {*} value
 * @returns {Boolean}
 * @private
 */
function isAbsolutePathString(value) {
    return typeof value === 'string' && value.length > 0 && !value.includes('\0') && path.isAbsolute(value)
}

/**
 * @summary Validates a persisted 5-field runtime generation pin, delegating to `verifier` when supplied.
 * @param {*} pin
 * @param {Object|null} verifier
 * @returns {Boolean}
 * @private
 */
function isValidRuntimePin(pin, verifier) {
    if (typeof verifier?.isRuntimeGenerationPin === 'function') {
        return verifier.isRuntimeGenerationPin(pin)
    }

    if (!pin || typeof pin !== 'object' || Array.isArray(pin) ||
        Object.keys(pin).sort().join(',') !== 'directory,executable,id,payloadDigest,runtimeRoot') {
        return false
    }

    if (!GENERATION_ID_RE.test(pin.id ?? '') || !GENERATION_ID_RE.test(pin.payloadDigest ?? '')) {
        return false
    }

    if (![pin.directory, pin.runtimeRoot, pin.executable].every(value => isAbsolutePathString(value) && path.resolve(value) === value)) {
        return false
    }

    const
        payload = path.join(pin.directory, 'host.runtime'),
        inside  = target => {
            const rel = path.relative(payload, target);

            return rel !== '' && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)
        };

    return path.basename(pin.directory) === pin.id && inside(pin.runtimeRoot) && inside(pin.executable)
}

/**
 * @summary The receiver's own declaration: the manifest, port and optional native state directory.
 * @param {Object} options
 * @param {String} options.plistPath
 * @param {Object} [options.fsModule=fs]
 * @returns {{manifest: String, port: Number, stateDir: String|null}|null} `null` when no LaunchAgent is installed.
 * @throws {Error} When the LaunchAgent exists but does not readably declare both.
 */
export function readReceiverLaunchAgent({plistPath, fsModule = fs}) {
    const plist = readLaunchAgentPlist({plistPath, fsModule});

    if (!plist) {
        return null
    }

    const
        declared = plist.ProgramArguments,
        args     = Array.isArray(declared) && declared.every(arg => typeof arg === 'string') ? declared : [],
        after    = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined,
        manifest = after('--manifest'),
        port     = Number(after('--port')),
        // The receiver uses first-occurrence flags. Any duplicate or alternate spelling makes the
        // native tuple ambiguous even when the legacy manifest/port remain usable.
        unique   = flag => args.filter(arg => arg === flag).length === 1 && !args.some(arg => arg.startsWith(flag + '=')),
        stateDir = unique('--manifest') && unique('--port') && unique('--state-dir') ? stateDirectory(after('--state-dir')) : null;

    if (!path.isAbsolute(manifest ?? '') || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`${plistPath} declares no absolute --manifest and valid --port in its ProgramArguments`)
    }

    return {manifest, port, stateDir}
}

/**
 * @summary Extracts runtime-generation execution coordinates (`executable`, `entrypoint`, `workingDirectory`,
 * `generationDirectory`) from an installed LaunchAgent plist using the shared strict {@link parsePlist}
 * reader. Returns `null` only when the plist is absent; unreadable, symlinked, binary, malformed, or
 * ambiguous `--neo-runtime-generation` declarations throw so callers fail safe and retain generations.
 * @param {Object} options
 * @param {String} options.plistPath
 * @param {Object} [options.fsModule=fs]
 * @returns {{executable: String, entrypoint: (String|null), workingDirectory: (String|null), generationDirectory: (String|null)}|null}
 * @throws {Error} When the LaunchAgent exists but cannot be parsed or declares invalid runtime arguments.
 */
export function readReceiverLaunchAgentRuntime({plistPath, fsModule = fs}) {
    const plist = readLaunchAgentPlist({plistPath, fsModule, rejectSymlinks: true});

    if (!plist) {
        return null
    }

    const declared = plist.ProgramArguments;

    if (!Array.isArray(declared) || declared.length === 0 || declared.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
        throw new Error(`${plistPath} declares invalid ProgramArguments`)
    }

    if (plist.WorkingDirectory !== undefined && !isAbsolutePathString(plist.WorkingDirectory)) {
        throw new Error(`${plistPath} declares an invalid WorkingDirectory`)
    }

    const workingDirectory = plist.WorkingDirectory ? path.resolve(plist.WorkingDirectory) : null;

    if (!declared[0]) {
        throw new Error(`${plistPath} declares an empty executable in ProgramArguments`)
    }

    let executable = declared[0];

    if (path.isAbsolute(executable)) {
        executable = path.resolve(executable)
    } else if (executable.includes('/') || executable.includes('\\')) {
        if (!workingDirectory) {
            throw new Error(`${plistPath} declares a relative executable without WorkingDirectory`)
        }

        executable = path.resolve(workingDirectory, executable)
    }

    const
        splitFlags = declared.filter(arg => arg === '--neo-runtime-generation'),
        genFlags   = declared.filter(arg => arg.startsWith(RUNTIME_GENERATION_FLAG));

    if (splitFlags.length > 0 || genFlags.length > 1) {
        throw new Error(`${plistPath} declares ambiguous --neo-runtime-generation arguments`)
    }

    let generationDirectory = null;

    if (genFlags.length === 1) {
        const rawDir = genFlags[0].slice(RUNTIME_GENERATION_FLAG.length);

        if (!isAbsolutePathString(rawDir) || !GENERATION_ID_RE.test(path.basename(path.resolve(rawDir)))) {
            throw new Error(`${plistPath} declares an invalid --neo-runtime-generation directory`)
        }

        generationDirectory = path.resolve(rawDir)
    }

    let entrypoint = null;

    if (typeof declared[1] === 'string' && declared[1].length > 0) {
        if (path.isAbsolute(declared[1])) {
            entrypoint = path.resolve(declared[1])
        } else if (workingDirectory) {
            entrypoint = path.resolve(workingDirectory, declared[1])
        }
    }

    return {executable, entrypoint, workingDirectory, generationDirectory}
}

/**
 * @summary Observes runtime-generation references held by the installed wake-receiver LaunchAgent plist
 * (`~/Library/LaunchAgents/com.neomjs.agent-os-wake.plist`) and setup custody sidecar
 * (`<stateRoot>/wake-receiver/setup-custody.json`, including `previousOwned` during in-flight upgrades).
 * Never duplicates plist parsing: reads the plist via {@link readReceiverLaunchAgentRuntime}. Missing
 * files contribute no references; any omitted path, symlink, read failure, malformed plist/JSON,
 * unrecognized custody schema, or invalid generation pin produces `state: 'unknown'` so maintenance
 * fails safe and never prunes a live referenced generation while still preserving any positive holders
 * observed from the other readable file.
 * @param {Object} options
 * @param {String|null} options.plistPath Absolute LaunchAgent plist path.
 * @param {String|null} options.custodyPath Absolute setup custody JSON path.
 * @param {Object|null} [options.verifier=null] Optional runtime-generation verifier for pin validation.
 * @param {Object} [options.fsModule=fs]
 * @returns {{state: ('observed'|'unknown'), reason: (String|null), references: Object[]}}
 */
export function inspectWakeReceiverRuntimeReferences({plistPath, custodyPath, verifier = null, fsModule = fs} = {}) {
    if (!isAbsolutePathString(plistPath) || !isAbsolutePathString(custodyPath)) {
        return {state: 'unknown', reason: 'wake-receiver-paths-missing', references: []}
    }

    const
        references = [],
        reasons    = [];

    try {
        const runtime = readReceiverLaunchAgentRuntime({plistPath, fsModule});

        if (runtime) {
            references.push({
                source             : 'launch-agent',
                pin                : null,
                generationDirectory: runtime.generationDirectory ? canonicalizeObservedPath(runtime.generationDirectory, fsModule) : null,
                runtimeRoot        : runtime.workingDirectory ? canonicalizeObservedPath(runtime.workingDirectory, fsModule) : null,
                executable         : path.isAbsolute(runtime.executable) ? canonicalizeObservedPath(runtime.executable, fsModule) : null,
                entrypoint         : runtime.entrypoint && path.isAbsolute(runtime.entrypoint) ? canonicalizeObservedPath(runtime.entrypoint, fsModule) : null
            })
        }
    } catch (error) {
        reasons.push(`launch-agent: ${error.message}`)
    }

    const readCustodySpec = spec => {
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
            reasons.push('setup-custody: record entry is not an object');
            return
        }

        let pin         = null,
            runtimeRoot = null,
            executable  = null;

        if (spec.runtimeGeneration !== undefined && spec.runtimeGeneration !== null) {
            if (!isValidRuntimePin(spec.runtimeGeneration, verifier)) {
                reasons.push('setup-custody: runtimeGeneration is not a valid runtime pin')
            } else {
                const
                    canonicalDir  = canonicalizeObservedPath(spec.runtimeGeneration.directory, fsModule),
                    canonicalRoot = canonicalizeObservedPath(spec.runtimeGeneration.runtimeRoot, fsModule),
                    canonicalExec = canonicalizeObservedPath(spec.runtimeGeneration.executable, fsModule);

                pin = {
                    id           : spec.runtimeGeneration.id,
                    directory    : canonicalDir,
                    runtimeRoot  : canonicalRoot,
                    executable   : canonicalExec,
                    payloadDigest: spec.runtimeGeneration.payloadDigest
                }
            }
        }

        if (spec.runtimeRoot !== undefined && spec.runtimeRoot !== null) {
            if (!isAbsolutePathString(spec.runtimeRoot)) {
                reasons.push('setup-custody: runtimeRoot is not a valid absolute path')
            } else {
                runtimeRoot = canonicalizeObservedPath(spec.runtimeRoot, fsModule)
            }
        }

        if (spec.executable !== undefined && spec.executable !== null) {
            if (!isAbsolutePathString(spec.executable)) {
                reasons.push('setup-custody: executable is not a valid absolute path')
            } else {
                executable = canonicalizeObservedPath(spec.executable, fsModule)
            }
        }

        if (pin || runtimeRoot || executable) {
            references.push({
                source             : 'setup-custody',
                pin,
                generationDirectory: pin?.directory ?? null,
                runtimeRoot,
                executable,
                entrypoint         : null
            })
        }
    };

    try {
        let absent = false;

        if (typeof fsModule.lstatSync === 'function') {
            try {
                const stat = fsModule.lstatSync(custodyPath);

                if (stat.isSymbolicLink() || !stat.isFile()) {
                    throw new Error(`${custodyPath} is not a regular file`)
                }

                if (stat.size > MAX_WAKE_METADATA_BYTES) {
                    throw new Error(`${custodyPath} exceeds maximum custody record size`)
                }
            } catch (error) {
                if (error?.code === 'ENOENT') {
                    absent = true
                } else {
                    throw error
                }
            }
        }

        if (!absent) {
            let raw;

            try {
                raw = fsModule.readFileSync(custodyPath, 'utf8')
            } catch (error) {
                if (error?.code === 'ENOENT') {
                    absent = true
                } else {
                    throw error
                }
            }

            if (!absent) {
                const custody = JSON.parse(raw);

                if (!custody || typeof custody !== 'object' || Array.isArray(custody) || custody.schemaVersion !== 1) {
                    reasons.push(`setup-custody: ${custodyPath} has an unsupported or malformed schema`)
                } else {
                    readCustodySpec(custody);

                    if (custody.previousOwned !== undefined && custody.previousOwned !== null) {
                        readCustodySpec(custody.previousOwned)
                    }
                }
            }
        }
    } catch (error) {
        reasons.push(`setup-custody: ${error.message}`)
    }

    return {
        state : reasons.length === 0 ? 'observed' : 'unknown',
        reason: reasons.length === 0 ? null : reasons.join('; '),
        references
    }
}

/**
 * @summary The receiver for this launch, with its origin and, when it is not settled, why.
 * @param {Object} options
 * @param {Object} options.env The launch environment.
 * @param {String} [options.planeBase] The plane the Fleet attaches to, as the Brain resolved it.
 * @param {String} options.plistPath The receiver's LaunchAgent.
 * @param {Object} [options.fsModule=fs]
 * @returns {{origin: String, manifest: String|null, base: String|null, stateDir: String|null, reason: String|null}}
 */
export function settleWakeReceiver({env, planeBase, plistPath, fsModule = fs}) {
    if (env.NEO_WAKE_RECEIVER_MANIFEST && env.NEO_WAKE_RECEIVER_BASE) {
        return {origin: 'environment', manifest: env.NEO_WAKE_RECEIVER_MANIFEST, base: env.NEO_WAKE_RECEIVER_BASE,
            stateDir: stateDirectory(env.NEO_WAKE_RECEIVER_MANIFEST) && isReceiverOrigin(env.NEO_WAKE_RECEIVER_BASE)
                ? stateDirectory(env.NEO_WAKE_RECEIVER_STATE_DIR) : null, reason: null}
    }

    const unsettled = (origin, reason) => ({origin, manifest: null, base: null, stateDir: null, reason});
    let agent;

    try {
        agent = readReceiverLaunchAgent({plistPath, fsModule})
    } catch (error) {
        return unsettled('launch-agent', error.message)
    }

    if (!agent) {
        return unsettled('none', `neither the launch environment nor ${plistPath} declares a wake receiver`)
    }

    return isLocalPlane(planeBase)
        ? {origin: 'launch-agent', manifest: agent.manifest, base: `http://host.docker.internal:${agent.port}`,
            stateDir: agent.stateDir, reason: null}
        : unsettled('launch-agent', 'the Fleet attaches to no plane on this host, and only a local plane reaches the host receiver')
}

/**
 * @summary The Fleet child's environment fragment. A settled receiver passes its legacy coordinates and
 * independently its proven state directory. An unsettled packaged launch clears all three: the child inherits
 * the launch environment beneath this fragment, and a stale declaration must not reach the Fleet. `null` (an
 * unpackaged launch) leaves the inherited environment alone.
 * @param {Object|null} receiver A {@link settleWakeReceiver} result, or `null` for an unpackaged launch.
 * @returns {Object}
 */
export function wakeReceiverEnv(receiver) {
    if (!receiver) return {};

    return receiver.manifest && receiver.base
        ? {NEO_WAKE_RECEIVER_BASE: receiver.base, NEO_WAKE_RECEIVER_MANIFEST: receiver.manifest,
            NEO_WAKE_RECEIVER_STATE_DIR: stateDirectory(receiver.stateDir) || ''}
        : {NEO_WAKE_RECEIVER_BASE: '', NEO_WAKE_RECEIVER_MANIFEST: '', NEO_WAKE_RECEIVER_STATE_DIR: ''}
}

/**
 * @summary Keeps the receiver the running Fleet child was started with, and restarts that child when the host
 * declares another one. The first run installs the receiver after the shell has booted, so a declaration read
 * only at boot would leave its Fleet unable to wake a seat until somebody restarts the app.
 *
 * Every child gets the declaration as it stands at its own spawn. A new reason alone is no change: only the
 * three values the child receives count. A restart that fails leaves nothing behind that a later look could
 * take for a running child, so that look tries again.
 * @param {Object}   options
 * @param {Function} options.booted       `async () => {}`: waits for a boot that is still running. The child it is
 *     about to start reads the declaration itself, so afterwards there may be nothing left to do.
 * @param {Function} options.onSettled    `receiver => {}`: called at the start, and when a child is about to start
 *     with another receiver than the one before.
 * @param {Function} options.restartFleet `async () => Boolean`: restarts the owned Fleet child and waits until it
 *     answers. `false` when the shell owns none, then nothing changes here.
 * @param {Function} options.settle       `() => receiver`: a {@link settleWakeReceiver} result as of now.
 * @returns {{env: Function, refresh: Function}} `env()` is the environment fragment for the child about to start.
 *     `refresh()` resolves to whether the child was restarted, and calls that overlap share one run.
 */
export function createWakeReceiverCustody({booted, onSettled, restartFleet, settle}) {
    let again   = false,
        current = null,
        pending = null;

    const
        differs = next => !current || !isDeepStrictEqual(wakeReceiverEnv(next), wakeReceiverEnv(current)),
        adopt   = () => {
            const
                next    = settle(),
                changed = differs(next);

            current = next;
            changed && onSettled(next)
        },
        run     = async () => {
            let restarted = false;

            do {
                again = false;
                await booted();

                if (differs(settle())) {
                    try {
                        restarted = await restartFleet() || restarted
                    } catch (error) {
                        current = null;
                        throw error
                    }
                }
            } while (again);

            return restarted
        };

    adopt();

    return {
        env() {
            adopt();
            return wakeReceiverEnv(current)
        },
        refresh() {
            again = true;
            return pending ??= run().finally(() => pending = null)
        }
    }
}
