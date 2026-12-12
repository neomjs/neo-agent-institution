import {createHash, randomUUID} from 'node:crypto';
import nodeFs                   from 'node:fs';
import {createRequire}          from 'node:module';
import path                     from 'node:path';

/**
 * @module harness/codexHookLauncher
 * @summary Materializes the permanently stable, version-free host Codex hook launcher.
 * Lives at `<userData>/brain/hooks/codex-hook-launcher` (`0700` dir / `0500` regular non-symlink file)
 * outside `/Applications/Neo Harness.app` and every workspace so Codex `hooks.json` never embeds
 * generation IDs, artifact digests, or inline policy bodies.
 */

const fsSync = process.versions.electron ? createRequire(import.meta.url)('original-fs') : nodeFs;
const fs     = fsSync.promises;

/** Subdirectory under `<userData>/brain/` holding the version-free host launcher. */
export const CODEX_HOOK_LAUNCHER_DIR = 'hooks';

/** Fixed executable filename referenced by Codex `hooks.json` across all generations. */
export const CODEX_HOOK_LAUNCHER_NAME = 'codex-hook-launcher';

/** Launcher contract version. */
export const CODEX_HOOK_LAUNCHER_VERSION = 1;

const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;

/** @summary Creates a named refusal without turning an unknown custody state into a fallback. */
function refusal(code, detail, cause) {
    return Object.assign(new Error(code + ': ' + detail, cause ? {cause} : undefined), {code})
}

/** @summary Tests lexical containment without accepting sibling paths with a shared string prefix. */
function inside(root, target) {
    const relative = path.relative(root, target);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
}

/** @summary Requires one canonical absolute path without NUL bytes. */
function absolute(value) {
    return typeof value === 'string' && value.length > 0 && !value.includes('\0') && path.isAbsolute(value) && path.resolve(value) === value
}

/** @summary Escapes one POSIX single-quoted shell argument identically across all generations. */
function shellQuote(value) {
    return `'${value.replaceAll("'", "'\\''")}'`
}

/**
 * @summary Resolves the fixed host launcher path from an explicit hooks, userData, or runtime directory.
 * @param {Object} options
 * @param {String} [options.hooksDir] Explicit canonical `<userData>/brain/hooks` directory.
 * @param {String} [options.userData] Explicit canonical Electron `userData` directory.
 * @param {String} [options.directory] Explicit canonical `<userData>/brain/runtime` directory.
 * @returns {String} Canonical absolute path to `codex-hook-launcher`.
 */
export function resolveCodexHookLauncherPath({hooksDir, userData, directory} = {}) {
    let parent;

    if (hooksDir !== undefined) {
        if (!absolute(hooksDir)) throw refusal('codex-hook-launcher-binding-invalid', 'hooksDir must be a canonical absolute path');
        parent = hooksDir
    } else if (userData !== undefined) {
        if (!absolute(userData)) throw refusal('codex-hook-launcher-binding-invalid', 'userData must be a canonical absolute path');
        parent = path.join(userData, 'brain', CODEX_HOOK_LAUNCHER_DIR)
    } else if (directory !== undefined) {
        if (!absolute(directory)) throw refusal('codex-hook-launcher-binding-invalid', 'runtime directory must be a canonical absolute path');
        parent = path.join(path.dirname(directory), CODEX_HOOK_LAUNCHER_DIR)
    } else {
        throw refusal('codex-hook-launcher-binding-invalid', 'an explicit hooksDir, userData or runtime directory is required')
    }

    return path.join(parent, CODEX_HOOK_LAUNCHER_NAME)
}

/**
 * @summary Formats the permanently stable Codex `UserPromptSubmit` wake command string.
 * Contains zero generation IDs, zero content digests, and zero replaceable app-bundle paths.
 * @param {Object} options
 * @param {String} options.launcherPath Canonical absolute path to `codex-hook-launcher`.
 * @param {String} options.manifestPath Canonical absolute wake receiver manifest path.
 * @param {String} options.stateDir Canonical absolute wake receiver state directory.
 * @param {String} options.agentId Managed seat identifier.
 * @returns {String} Version-free shell command for Codex `hooks.json`.
 */
export function buildCodexWakeHookCommand({launcherPath, manifestPath, stateDir, agentId}) {
    if (![launcherPath, manifestPath, stateDir].every(absolute) || typeof agentId !== 'string' || !AGENT_ID_PATTERN.test(agentId)) {
        throw refusal('codex-hook-launcher-binding-invalid', 'wake command requires canonical absolute paths and a valid agentId')
    }

    return `${shellQuote(launcherPath)} wake --manifest ${shellQuote(manifestPath)} --state-dir ${shellQuote(stateDir)} --agent-id ${shellQuote(agentId)}`
}

/**
 * @summary Formats the permanently stable Codex `PreToolUse` helper-guard command string.
 * Keeps `fresh-helpers.py` and Fleet's allowed helper models outside Codex's hashed declaration.
 * @param {Object} options
 * @param {String} options.launcherPath Canonical absolute path to `codex-hook-launcher`.
 * @param {String} options.codexHome Canonical absolute Codex home directory.
 * @returns {String} Version-free shell command for Codex `hooks.json`.
 */
export function buildCodexHelperGuardCommand({launcherPath, codexHome}) {
    if (!absolute(launcherPath) || !absolute(codexHome)) {
        throw refusal('codex-hook-launcher-binding-invalid', 'helper-guard command requires canonical absolute paths')
    }

    return `${shellQuote(launcherPath)} helper-guard --home ${shellQuote(codexHome)} || { echo 'Neo helper policy unavailable; refusing helper call.' >&2; exit 2; }`
}

/**
 * @summary Returns the deterministic, version-free host launcher executable source.
 * Uses `/usr/bin/python3 -IS` (isolated, no-site) and `os.execve` so stdin/stdout and Desktop
 * process ancestry pass through untouched, with zero dependency on `/Applications/Neo Harness.app`,
 * any workspace, or a system Node install.
 * @returns {String} Complete UTF-8 executable script source.
 */
export function buildCodexHookLauncherSource() {
    return [
        '#!/usr/bin/python3 -IS',
        '"""Neo Fleet version-free host hook launcher for Codex Desktop (ADR 0034 s2.5)."""',
        'import hashlib',
        'import json',
        'import os',
        'import platform',
        'import re',
        'import stat',
        'import sys',
        '',
        'HEX64 = re.compile(r"^[a-f0-9]{64}$")',
        'HEX40_OR_64 = re.compile(r"^(?:[a-f0-9]{40}|[a-f0-9]{64})$")',
        'ELECTRON_VER = re.compile(r"^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$")',
        'AGENT_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,99}$")',
        'MODEL_SLUG = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$", re.IGNORECASE)',
        'MODEL_SLOT = "set()  # Filled from Fleet\'s allowed helper models before hashing."',
        'HELPER_MODELS_RE = re.compile(r"\\bhelperModels\\s*=\\s*\\[([^\\]]+)\\]", re.DOTALL)',
        'QUOTED_STR_RE = re.compile(r"\'([^\'\\\\\\n]+)\'|\\"([^\\"\\\\\\n]+)\\"")',
        'LAUNCH_PROTOCOL = "neo-fleet-mcp-launch/v1"',
        'MAX_META_BYTES = 8 * 1024 * 1024',
        'MAX_GEN_BYTES = 32 * 1024 * 1024',
        'ARCH_MAP = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "amd64": "x64"}',
        '',
        '',
        'def fail(reason):',
        '    sys.stderr.write("codex-hook-launcher: refused (" + reason + ")\\n")',
        '    sys.exit(2)',
        '',
        '',
        'def sha256_compact(value):',
        '    raw = json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")',
        '    return hashlib.sha256(raw).hexdigest()',
        '',
        '',
        'def is_canonical_abs(value):',
        '    return (isinstance(value, str) and bool(value) and "\\x00" not in value',
        '            and os.path.isabs(value) and os.path.normpath(value) == value)',
        '',
        '',
        'def is_canonical_rel(value):',
        '    return (isinstance(value, str) and bool(value) and "\\x00" not in value',
        '            and not os.path.isabs(value) and os.path.normpath(value) == value',
        '            and value != ".." and not value.startswith(".." + os.sep))',
        '',
        '',
        'def inside(root, target):',
        '    rel = os.path.relpath(target, root)',
        '    return rel == "." or (not os.path.isabs(rel) and rel != ".." and not rel.startswith(".." + os.sep))',
        '',
        '',
        'def check_dir(path_str, uid, mode_mask, reason):',
        '    if not is_canonical_abs(path_str):',
        '        fail(reason)',
        '    try:',
        '        st = os.lstat(path_str)',
        '    except OSError:',
        '        fail(reason)',
        '    if (not stat.S_ISDIR(st.st_mode) or stat.S_ISLNK(st.st_mode)',
        '            or st.st_uid != uid or (st.st_mode & mode_mask) != 0):',
        '        fail(reason)',
        '    try:',
        '        if os.path.realpath(path_str) != path_str:',
        '            fail(reason)',
        '    except OSError:',
        '        fail(reason)',
        '    return st',
        '',
        '',
        'def read_owned_file(file_path, uid, max_bytes, mode_mask, reason, optional=False, require_single_link=True, hash_only=False):',
        '    if not is_canonical_abs(file_path):',
        '        fail(reason)',
        '    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)',
        '    try:',
        '        fd = os.open(file_path, flags)',
        '    except FileNotFoundError:',
        '        if optional:',
        '            return None',
        '        fail(reason)',
        '    except OSError:',
        '        fail(reason)',
        '    try:',
        '        before = os.fstat(fd)',
        '        if (not stat.S_ISREG(before.st_mode) or before.st_uid != uid',
        '                or (before.st_mode & mode_mask) != 0 or before.st_size > max_bytes',
        '                or (require_single_link and before.st_nlink != 1)):',
        '            fail(reason)',
        '        if os.path.realpath(file_path) != file_path:',
        '            fail(reason)',
        '        digest = hashlib.sha256() if hash_only else None',
        '        chunks = None if hash_only else []',
        '        total = 0',
        '        limit = before.st_size + 1',
        '        while total < limit:',
        '            part = os.read(fd, min(65536, limit - total))',
        '            if not part:',
        '                break',
        '            if hash_only:',
        '                digest.update(part)',
        '            else:',
        '                chunks.append(part)',
        '            total += len(part)',
        '        after = os.fstat(fd)',
        '        named = os.lstat(file_path)',
        '        keys = ("st_dev", "st_ino", "st_uid", "st_mode", "st_size", "st_mtime_ns", "st_ctime_ns")',
        '        if total != before.st_size or any(getattr(after, k) != getattr(before, k) or getattr(named, k) != getattr(before, k) for k in keys):',
        '            fail(reason)',
        '        return (digest.hexdigest() if hash_only else b"".join(chunks)), before',
        '    except OSError:',
        '        fail(reason)',
        '    finally:',
        '        os.close(fd)',
        '',
        '',
        'def read_owned_json(file_path, uid, max_bytes, mode_mask, reason, optional=False):',
        '    result = read_owned_file(file_path, uid, max_bytes, mode_mask, reason, optional=optional)',
        '    if result is None:',
        '        return None',
        '    try:',
        '        return json.loads(result[0].decode("utf-8"))',
        '    except Exception:',
        '        fail(reason)',
        '',
        '',
        'def verify_self_and_roots():',
        '    uid = os.getuid()',
        '    self_path = os.path.abspath(__file__)',
        '    if not is_canonical_abs(self_path):',
        '        fail("launcher-path-invalid")',
        '    try:',
        '        st = os.lstat(self_path)',
        '        real = os.path.realpath(self_path)',
        '    except OSError:',
        '        fail("launcher-custody-unproven")',
        '    if (not stat.S_ISREG(st.st_mode) or stat.S_ISLNK(st.st_mode) or real != self_path',
        '            or st.st_uid != uid or st.st_nlink != 1 or (st.st_mode & 0o077) != 0 or (st.st_mode & 0o222) != 0):',
        '        fail("launcher-custody-unproven")',
        '    hooks_dir = os.path.dirname(self_path)',
        '    check_dir(hooks_dir, uid, 0o077, "launcher-dir-custody")',
        '    brain_dir = os.path.dirname(hooks_dir)',
        '    runtime_dir = os.path.join(brain_dir, "runtime")',
        '    check_dir(runtime_dir, uid, 0o022, "runtime-dir-custody")',
        '    journal_dir = os.path.join(brain_dir, "fleet", "launch-admission")',
        '    return uid, runtime_dir, journal_dir',
        '',
        '',
        'def valid_pin(pin, runtime_dir):',
        '    if not isinstance(pin, dict) or sorted(pin.keys()) != ["directory", "executable", "id", "payloadDigest", "runtimeRoot"]:',
        '        return False',
        '    if not (isinstance(pin["id"], str) and HEX64.match(pin["id"]) and isinstance(pin["payloadDigest"], str) and HEX64.match(pin["payloadDigest"])):',
        '        return False',
        '    if not all(is_canonical_abs(pin[k]) for k in ("directory", "runtimeRoot", "executable")):',
        '        return False',
        '    if pin["directory"] != os.path.join(runtime_dir, pin["id"]):',
        '        return False',
        '    payload = os.path.join(pin["directory"], "host.runtime")',
        '    return (pin["runtimeRoot"] != payload and pin["executable"] != payload',
        '            and inside(payload, pin["runtimeRoot"]) and inside(payload, pin["executable"]))',
        '',
        '',
        'def receipt_identity(receipt):',
        '    if not isinstance(receipt, dict):',
        '        fail("runtime-receipt-invalid")',
        '    owners = receipt.get("owners")',
        '    if not isinstance(owners, dict):',
        '        fail("runtime-receipt-invalid")',
        '    identity = []',
        '    for name in ("product", "brain", "engine"):',
        '        entry = owners.get(name)',
        '        rev = entry.get("revision") if isinstance(entry, dict) else None',
        '        if not isinstance(rev, str) or not HEX40_OR_64.match(rev):',
        '            fail("runtime-receipt-invalid")',
        '        identity.append(rev)',
        '    electron = receipt.get("electronVersion")',
        '    if not isinstance(electron, str) or not ELECTRON_VER.match(electron):',
        '        fail("runtime-receipt-invalid")',
        '    identity.append(electron)',
        '    return sha256_compact(identity)',
        '',
        '',
        'def verify_sealed_file(payload_dir, rel_path, entry_map, uid, require_exec=False, need_bytes=True):',
        '    if not is_canonical_rel(rel_path):',
        '        fail("runtime-binding-invalid")',
        '    row = entry_map.get(rel_path)',
        '    if not (isinstance(row, list) and len(row) == 5 and row[1] == "file"',
        '            and isinstance(row[2], int) and isinstance(row[3], int) and row[3] >= 0',
        '            and isinstance(row[4], str) and HEX64.match(row[4])):',
        '        fail("runtime-entry-missing")',
        '    full_path = os.path.join(payload_dir, rel_path)',
        '    if not inside(payload_dir, full_path):',
        '        fail("runtime-target-escaped")',
        '    try:',
        '        if os.path.realpath(full_path) != full_path:',
        '            fail("runtime-target-escaped")',
        '    except OSError:',
        '        fail("runtime-target-escaped")',
        '    content, st = read_owned_file(full_path, uid, max(row[3], 1), 0o222, "runtime-file-custody", optional=False, require_single_link=False, hash_only=(not need_bytes))',
        '    if (st.st_mode & 0o777) != row[2] or st.st_size != row[3]:',
        '        fail("runtime-file-tampered")',
        '    if require_exec and (st.st_mode & 0o111) == 0:',
        '        fail("runtime-executable-unusable")',
        '    digest = content if not need_bytes else hashlib.sha256(content).hexdigest()',
        '    if digest != row[4]:',
        '        fail("runtime-file-tampered")',
        '    return full_path, (None if not need_bytes else content)',
        '',
        '',
        'def verify_sealed_payload(payload_dir, expected_entries, expected_digest, uid):',
        '    entries = []',
        '    keys = ("st_dev", "st_ino", "st_uid", "st_mode", "st_size", "st_mtime_ns", "st_ctime_ns")',
        '    open_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)',
        '',
        '    def visit(relative):',
        '        full = payload_dir if not relative else os.path.join(payload_dir, relative)',
        '        try:',
        '            st = os.lstat(full)',
        '        except OSError:',
        '            fail("runtime-integrity-failed")',
        '        if st.st_uid != uid:',
        '            fail("runtime-payload-custody")',
        '        if stat.S_ISLNK(st.st_mode):',
        '            try:',
        '                target = os.readlink(full)',
        '                resolved = os.path.realpath(full)',
        '            except OSError:',
        '                fail("runtime-payload-invalid")',
        '            if os.path.isabs(target) or not inside(payload_dir, resolved):',
        '                fail("runtime-payload-invalid")',
        '            entries.append([relative, "link", target])',
        '            return',
        '        if (st.st_mode & 0o7000) != 0:',
        '            fail("runtime-payload-invalid")',
        '        if (st.st_mode & 0o222) != 0:',
        '            fail("runtime-payload-custody")',
        '        mode = st.st_mode & 0o777',
        '        if stat.S_ISDIR(st.st_mode):',
        '            entries.append([relative, "directory", mode])',
        '            try:',
        '                names = sorted(os.listdir(full))',
        '            except OSError:',
        '                fail("runtime-integrity-failed")',
        '            for name in names:',
        '                visit(name if not relative else relative + "/" + name)',
        '        elif stat.S_ISREG(st.st_mode):',
        '            try:',
        '                fd = os.open(full, open_flags)',
        '            except OSError:',
        '                fail("runtime-integrity-failed")',
        '            try:',
        '                before = os.fstat(fd)',
        '                if any(getattr(before, k) != getattr(st, k) for k in keys):',
        '                    fail("runtime-integrity-failed")',
        '                digest = hashlib.sha256()',
        '                total = 0',
        '                while True:',
        '                    chunk = os.read(fd, 262144)',
        '                    if not chunk:',
        '                        break',
        '                    digest.update(chunk)',
        '                    total += len(chunk)',
        '                after = os.fstat(fd)',
        '                named = os.lstat(full)',
        '                if total != before.st_size or any(getattr(after, k) != getattr(before, k) or getattr(named, k) != getattr(before, k) for k in keys):',
        '                    fail("runtime-integrity-failed")',
        '                entries.append([relative, "file", mode, before.st_size, digest.hexdigest()])',
        '            except OSError:',
        '                fail("runtime-integrity-failed")',
        '            finally:',
        '                os.close(fd)',
        '        else:',
        '            fail("runtime-payload-invalid")',
        '',
        '    visit("")',
        '    if entries != expected_entries or sha256_compact(entries) != expected_digest:',
        '        fail("runtime-integrity-failed")',
        '',
        '',
        'def verify_sealed_generation(runtime_dir, gen_id, uid, expected_pin=None):',
        '    if not isinstance(gen_id, str) or not HEX64.match(gen_id):',
        '        fail("runtime-id-invalid")',
        '    gen_dir = os.path.join(runtime_dir, gen_id)',
        '    check_dir(gen_dir, uid, 0o222, "runtime-generation-custody")',
        '    record = read_owned_json(os.path.join(gen_dir, "generation.json"), uid, MAX_GEN_BYTES, 0o277, "runtime-record-custody")',
        '    if (not isinstance(record, dict) or record.get("version") != 1 or record.get("id") != gen_id',
        '            or not isinstance(record.get("identity"), list) or len(record["identity"]) != 4',
        '            or sha256_compact(record["identity"]) != gen_id',
        '            or not isinstance(record.get("payloadDigest"), str) or not HEX64.match(record["payloadDigest"])',
        '            or not isinstance(record.get("entries"), list)',
        '            or sha256_compact(record["entries"]) != record["payloadDigest"]):',
        '        fail("runtime-record-invalid")',
        '    compat = record.get("compatibility")',
        '    host_platform = "darwin" if sys.platform == "darwin" else "linux" if sys.platform.startswith("linux") else sys.platform',
        '    host_arch = ARCH_MAP.get(platform.machine().lower(), platform.machine().lower())',
        '    if (not isinstance(compat, dict) or compat.get("platform") != host_platform',
        '            or compat.get("arch") != host_arch or compat.get("electronVersion") != record["identity"][3]',
        '            or compat.get("launchProtocol") != LAUNCH_PROTOCOL):',
        '        fail("runtime-compatibility-failed")',
        '    payload_dir = os.path.join(gen_dir, "host.runtime")',
        '    check_dir(payload_dir, uid, 0o222, "runtime-payload-custody")',
        '    runtime_rel = record.get("runtimeRelativePath")',
        '    exec_rel = record.get("executableRelativePath")',
        '    if not (is_canonical_rel(runtime_rel) and is_canonical_rel(exec_rel)):',
        '        fail("runtime-binding-invalid")',
        '    runtime_root = os.path.join(payload_dir, runtime_rel)',
        '    executable = os.path.join(payload_dir, exec_rel)',
        '    if (runtime_root == payload_dir or executable == payload_dir',
        '            or not inside(payload_dir, runtime_root) or not inside(payload_dir, executable)):',
        '        fail("runtime-binding-invalid")',
        '    check_dir(runtime_root, uid, 0o222, "runtime-root-custody")',
        '    if expected_pin is not None:',
        '        if (not valid_pin(expected_pin, runtime_dir) or expected_pin["id"] != gen_id',
        '                or expected_pin["directory"] != gen_dir or expected_pin["payloadDigest"] != record["payloadDigest"]',
        '                or expected_pin["runtimeRoot"] != runtime_root or expected_pin["executable"] != executable):',
        '            fail("runtime-pin-mismatch")',
        '    entry_map = {row[0]: row for row in record["entries"] if isinstance(row, list) and len(row) >= 3 and isinstance(row[0], str)}',
        '    _, receipt_bytes = verify_sealed_file(payload_dir, os.path.join(runtime_rel, "organism-build-info.json"), entry_map, uid)',
        '    try:',
        '        receipt_id = receipt_identity(json.loads(receipt_bytes.decode("utf-8")))',
        '    except Exception:',
        '        fail("runtime-receipt-invalid")',
        '    if receipt_id != gen_id:',
        '        fail("runtime-receipt-mismatch")',
        '    return {',
        '        "id": gen_id, "directory": gen_dir, "payload_dir": payload_dir,',
        '        "runtime_rel": runtime_rel, "runtime_root": runtime_root,',
        '        "exec_rel": exec_rel, "executable": executable, "entry_map": entry_map,',
        '        "entries": record["entries"], "payload_digest": record["payloadDigest"]',
        '    }',
        '',
        '',
        'def read_journal_snapshot(journal_dir, uid):',
        '    try:',
        '        os.lstat(journal_dir)',
        '    except FileNotFoundError:',
        '        return None',
        '    except OSError:',
        '        fail("journal-dir-custody")',
        '    check_dir(journal_dir, uid, 0o022, "journal-dir-custody")',
        '    fence = read_owned_json(os.path.join(journal_dir, "fence.json"), uid, MAX_META_BYTES, 0o077, "journal-fence-custody", optional=True)',
        '    state = read_owned_json(os.path.join(journal_dir, "issuer.json"), uid, MAX_META_BYTES, 0o077, "journal-state-custody", optional=True)',
        '    if fence is None and state is None:',
        '        return None',
        '    if fence is None or state is None:',
        '        fail("journal-incomplete")',
        '    if (not isinstance(fence, dict) or not isinstance(state, dict)',
        '            or fence.get("version") != 1 or state.get("version") != 1',
        '            or state.get("issuer") != fence.get("issuer") or state.get("epoch") != fence.get("epoch")',
        '            or state.get("phase") not in ("active", "handoff")):',
        '        fail("journal-invalid")',
        '    snapshot = state.get("snapshot")',
        '    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("seats"), list):',
        '        fail("journal-invalid")',
        '    return snapshot',
        '',
        '',
        'def read_seat_lease(instance_home, uid, optional=False):',
        '    if not is_canonical_abs(instance_home):',
        '        fail("seat-home-invalid")',
        '    try:',
        '        os.lstat(instance_home)',
        '    except FileNotFoundError:',
        '        if optional:',
        '            return None',
        '        fail("seat-home-missing")',
        '    except OSError:',
        '        fail("seat-home-custody")',
        '    check_dir(instance_home, uid, 0o022, "seat-home-custody")',
        '    lease = read_owned_json(os.path.join(instance_home, ".neo-fleet-seat-lease.json"), uid, 65536, 0o077, "seat-lease-custody", optional=optional)',
        '    if lease is None:',
        '        return None',
        '    if not isinstance(lease, dict) or lease.get("version") != 1 or not isinstance(lease.get("agentId"), str) or not AGENT_ID.match(lease["agentId"]):',
        '        fail("seat-lease-invalid")',
        '    return lease',
        '',
        '',
        'def lease_pin(lease, runtime_dir):',
        '    if lease.get("runtimeGeneration") is not None:',
        '        pin = lease["runtimeGeneration"]',
        '        if not valid_pin(pin, runtime_dir):',
        '            fail("seat-lease-pin-invalid")',
        '        return pin["id"], pin',
        '    if lease.get("runtimeGenerationId") is not None:',
        '        gid = lease["runtimeGenerationId"]',
        '        if not isinstance(gid, str) or not HEX64.match(gid):',
        '            fail("seat-lease-pin-invalid")',
        '        return gid, None',
        '    return None, None',
        '',
        '',
        'def infer_instance_home(codex_home):',
        '    if not is_canonical_abs(codex_home):',
        '        fail("codex-home-invalid")',
        '    return os.path.dirname(codex_home) if os.path.basename(codex_home) == "codex-home" else codex_home',
        '',
        '',
        'def corroborate_seat_and_lease(seat, lease, runtime_dir, expected_agent_id=None, expected_home=None):',
        '    if seat.get("state") not in ("running", "stopping"):',
        '        fail("seat-not-running")',
        '    start = seat.get("start")',
        '    if not isinstance(start, dict):',
        '        fail("journal-seat-invalid")',
        '    j_pin = start.get("runtime")',
        '    if not valid_pin(j_pin, runtime_dir):',
        '        fail("journal-pin-invalid")',
        '    start_home = start.get("instanceHome")',
        '    if not is_canonical_abs(start_home):',
        '        fail("journal-seat-home-invalid")',
        '    if expected_home is not None and expected_home != start_home:',
        '        fail("seat-home-mismatch")',
        '    if expected_agent_id is not None and start.get("agentId") != expected_agent_id:',
        '        fail("seat-agent-mismatch")',
        '    if lease is not None:',
        '        if (lease.get("agentId") != start.get("agentId") or lease.get("pid") != start.get("pid")',
        '                or lease.get("pidStartedAt") != start.get("pidStartedAt")',
        '                or lease.get("harnessType") != start.get("harnessType")):',
        '            fail("seat-lease-journal-mismatch")',
        '        l_id, l_pin = lease_pin(lease, runtime_dir)',
        '        if l_pin is not None and l_pin != j_pin:',
        '            fail("seat-pin-conflict")',
        '        if l_id is not None and l_id != j_pin["id"]:',
        '            fail("seat-pin-conflict")',
        '    return j_pin["id"], j_pin',
        '',
        '',
        'def resolve_seat_pin_for_wake(runtime_dir, journal_dir, agent_id, uid):',
        '    env_codex_home = os.environ.get("CODEX_HOME")',
        '    env_instance_home = None',
        '    env_lease = None',
        '    if env_codex_home:',
        '        env_instance_home = infer_instance_home(env_codex_home)',
        '        env_lease = read_seat_lease(env_instance_home, uid, optional=True)',
        '        if env_lease is not None and env_lease.get("agentId") != agent_id:',
        '            fail("seat-lease-agent-mismatch")',
        '    snapshot = read_journal_snapshot(journal_dir, uid)',
        '    if snapshot is not None:',
        '        matches = [s for s in snapshot["seats"] if isinstance(s, dict) and isinstance(s.get("start"), dict) and s["start"].get("agentId") == agent_id]',
        '        if len(matches) > 1:',
        '            fail("journal-seat-ambiguous")',
        '        if matches:',
        '            seat = matches[0]',
        '            start = seat["start"]',
        '            lease = env_lease',
        '            if lease is None:',
        '                start_home = start.get("instanceHome")',
        '                lease = read_seat_lease(start_home, uid, optional=(not bool(start.get("leaseRequired"))))',
        '            return corroborate_seat_and_lease(seat, lease, runtime_dir, expected_agent_id=agent_id, expected_home=env_instance_home)',
        '    if env_lease is None:',
        '        fail("seat-pin-missing")',
        '    l_id, l_pin = lease_pin(env_lease, runtime_dir)',
        '    if l_id is None:',
        '        fail("seat-pin-missing")',
        '    return l_id, l_pin',
        '',
        '',
        'def resolve_pin_for_helper_guard(runtime_dir, journal_dir, codex_home, uid):',
        '    slots_record = read_owned_json(os.path.join(runtime_dir, ".package-slots.json"), uid, 262144, 0o077, "package-slots-custody", optional=True)',
        '    if slots_record is not None:',
        '        if not isinstance(slots_record, dict) or slots_record.get("version") != 1 or slots_record.get("directory") != runtime_dir:',
        '            fail("package-slots-invalid")',
        '        selected = slots_record.get("selectedPaths")',
        '        slots = slots_record.get("slots")',
        '        if not (isinstance(selected, list) and len(selected) == 3 and isinstance(slots, list)):',
        '            fail("package-slots-invalid")',
        '        installed = next((s for s in slots if isinstance(s, dict) and s.get("path") == selected[0]), None)',
        '        if installed is None or installed.get("exists") is not True:',
        '            fail("installed-slot-unavailable")',
        '        return receipt_identity(installed.get("receipt")), None',
        '    instance_home = infer_instance_home(codex_home)',
        '    lease = read_seat_lease(instance_home, uid, optional=True)',
        '    snapshot = read_journal_snapshot(journal_dir, uid)',
        '    if snapshot is not None:',
        '        matches = [s for s in snapshot["seats"] if isinstance(s, dict) and isinstance(s.get("start"), dict) and s["start"].get("instanceHome") == instance_home]',
        '        if len(matches) > 1:',
        '            fail("journal-seat-ambiguous")',
        '        if matches:',
        '            seat = matches[0]',
        '            if lease is None and seat["start"].get("leaseRequired"):',
        '                fail("seat-lease-missing")',
        '            return corroborate_seat_and_lease(seat, lease, runtime_dir, expected_home=instance_home)',
        '    if lease is not None:',
        '        l_id, l_pin = lease_pin(lease, runtime_dir)',
        '        if l_id is not None:',
        '            return l_id, l_pin',
        '    fail("runtime-pin-missing")',
        '',
        '',
        'def parse_flags(argv, expected):',
        '    if len(argv) != len(expected) * 2:',
        '        fail("invalid-arguments")',
        '    values = {}',
        '    for index in range(0, len(argv), 2):',
        '        flag, val = argv[index], argv[index + 1]',
        '        if flag not in expected or flag in values or not val:',
        '            fail("invalid-arguments")',
        '        values[flag] = val',
        '    return values',
        '',
        '',
        'def clean_base_env():',
        '    env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TZ": "UTC"}',
        '    for key in ("HOME", "LANG", "TMPDIR"):',
        '        value = os.environ.get(key)',
        '        if value:',
        '            env[key] = value',
        '    return env',
        '',
        '',
        'def run_wake(argv, uid, runtime_dir, journal_dir):',
        '    flags = parse_flags(argv, ("--manifest", "--state-dir", "--agent-id"))',
        '    manifest_path = flags["--manifest"]',
        '    state_dir = flags["--state-dir"]',
        '    agent_id = flags["--agent-id"]',
        '    if not (is_canonical_abs(manifest_path) and is_canonical_abs(state_dir) and AGENT_ID.match(agent_id)):',
        '        fail("invalid-arguments")',
        '    gen_id, pin = resolve_seat_pin_for_wake(runtime_dir, journal_dir, agent_id, uid)',
        '    gen = verify_sealed_generation(runtime_dir, gen_id, uid, expected_pin=pin)',
        '    verify_sealed_file(gen["payload_dir"], gen["exec_rel"], gen["entry_map"], uid, require_exec=True, need_bytes=False)',
        '    hook_rel = os.path.join(gen["runtime_rel"], "ai", "daemons", "wake", "codexWakeHook.mjs")',
        '    hook_path, _ = verify_sealed_file(gen["payload_dir"], hook_rel, gen["entry_map"], uid, need_bytes=False)',
        '    verify_sealed_payload(gen["payload_dir"], gen["entries"], gen["payload_digest"], uid)',
        '    env = clean_base_env()',
        '    codex_home = os.environ.get("CODEX_HOME")',
        '    if codex_home:',
        '        env["CODEX_HOME"] = codex_home',
        '    env["ELECTRON_RUN_AS_NODE"] = "1"',
        '    exec_argv = [gen["executable"], hook_path, "--manifest", manifest_path, "--state-dir", state_dir, "--agent-id", agent_id]',
        '    try:',
        '        os.execve(gen["executable"], exec_argv, env)',
        '    except OSError:',
        '        fail("exec-failed")',
        '',
        '',
        'def extract_helper_models(policy_text):',
        '    match = HELPER_MODELS_RE.search(policy_text)',
        '    if not match:',
        '        fail("helper-models-missing")',
        '    models = [a or b for a, b in QUOTED_STR_RE.findall(match.group(1))]',
        '    if not models or not all(MODEL_SLUG.match(model) for model in models):',
        '        fail("helper-models-invalid")',
        '    return models',
        '',
        '',
        'def run_helper_guard(argv, uid, runtime_dir, journal_dir):',
        '    flags = parse_flags(argv, ("--home",))',
        '    codex_home = flags["--home"]',
        '    if not is_canonical_abs(codex_home):',
        '        fail("invalid-arguments")',
        '    gen_id, pin = resolve_pin_for_helper_guard(runtime_dir, journal_dir, codex_home, uid)',
        '    gen = verify_sealed_generation(runtime_dir, gen_id, uid, expected_pin=pin)',
        '    script_rel = os.path.join(gen["runtime_rel"], "ai", "scripts", "lifecycle", "hooks", "codex", "fresh-helpers.py")',
        '    script_path, script_bytes = verify_sealed_file(gen["payload_dir"], script_rel, gen["entry_map"], uid)',
        '    try:',
        '        script_text = script_bytes.decode("utf-8")',
        '    except UnicodeDecodeError:',
        '        fail("helper-script-invalid")',
        '    env = clean_base_env()',
        '    env["CODEX_HOME"] = codex_home',
        '    if MODEL_SLOT in script_text:',
        '        policy_rel = os.path.join(gen["runtime_rel"], "ai", "services", "fleet", "codexHelperPolicy.mjs")',
        '        _, policy_bytes = verify_sealed_file(gen["payload_dir"], policy_rel, gen["entry_map"], uid)',
        '        try:',
        '            models = extract_helper_models(policy_bytes.decode("utf-8"))',
        '        except UnicodeDecodeError:',
        '            fail("helper-policy-invalid")',
        '        rendered = script_text.replace(MODEL_SLOT, "{" + ", ".join(json.dumps(m) for m in models) + "}", 1)',
        '        exec_argv = ["/usr/bin/python3", "-I", "-S", "-c", rendered, codex_home]',
        '    else:',
        '        exec_argv = ["/usr/bin/python3", "-I", "-S", script_path, codex_home]',
        '    try:',
        '        os.execve("/usr/bin/python3", exec_argv, env)',
        '    except OSError:',
        '        fail("exec-failed")',
        '',
        '',
        'def main():',
        '    uid, runtime_dir, journal_dir = verify_self_and_roots()',
        '    if len(sys.argv) < 2:',
        '        fail("missing-subcommand")',
        '    subcommand = sys.argv[1]',
        '    if subcommand == "wake":',
        '        run_wake(sys.argv[2:], uid, runtime_dir, journal_dir)',
        '    elif subcommand == "helper-guard":',
        '        run_helper_guard(sys.argv[2:], uid, runtime_dir, journal_dir)',
        '    else:',
        '        fail("unknown-subcommand")',
        '',
        '',
        'if __name__ == "__main__":',
        '    main()',
        ''
    ].join('\n')
}

/** @summary Refuses any ancestor or target directory outside owner-only custody. */
async function ensureOwnedHooksDir(dir) {
    for (let ancestor = dir; ; ancestor = path.dirname(ancestor)) {
        try {
            const stat = await fs.lstat(ancestor);
            if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(ancestor) !== ancestor) {
                throw refusal('codex-hook-launcher-custody-unproven', 'hooks ancestor directory is redirected or not a real directory')
            }
            break
        } catch (error) {
            if (error.code !== 'ENOENT') throw error
        }
    }

    await fs.mkdir(dir, {recursive: true, mode: 0o700});
    const stat = await fs.lstat(dir);

    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() ||
        (stat.mode & 0o077) !== 0 || await fs.realpath(dir) !== dir) {
        throw refusal('codex-hook-launcher-custody-unproven', 'hooks directory fails owner-only (0700) non-symlink custody')
    }
}

/** @summary Flushes a directory entry update after atomic rename. */
function flushDirectory(dir) {
    const fd = fsSync.openSync(dir, 'r');
    try { fsSync.fsyncSync(fd) } finally { fsSync.closeSync(fd) }
}

/**
 * @summary Computes the canonical SHA-256 digest of a Codex hook launcher executable script without writing to disk.
 * Used during pre-quit runtime preparation so the sealed record carries the exact launcher digest while
 * leaving the running app's live host launcher untouched until after Quit.
 * @param {String} [source] Launcher executable bytes; defaults to {@link buildCodexHookLauncherSource}.
 * @returns {String} Lowercase 64-hex SHA-256 digest.
 */
export function codexHookLauncherDigest(source = buildCodexHookLauncherSource()) {
    if (typeof source !== 'string' || !source.startsWith('#!/usr/bin/python3')) {
        throw refusal('codex-hook-launcher-invalid', 'launcher source must be a non-empty python3 executable script')
    }

    return createHash('sha256').update(Buffer.from(source, 'utf8')).digest('hex')
}

/**
 * @summary Atomically materializes or updates `<userData>/brain/hooks/codex-hook-launcher` (`0700` dir, `0500` file).
 * Identical verified bytes are a no-op that preserves the existing inode. Refuses symlinks, foreign
 * owners, group/world-accessible directories, or destinations inside a replaceable source bundle.
 * @param {Object} options
 * @param {String} [options.hooksDir] Explicit canonical `<userData>/brain/hooks` directory.
 * @param {String} [options.userData] Explicit canonical Electron `userData` directory.
 * @param {String} [options.directory] Explicit canonical `<userData>/brain/runtime` directory.
 * @param {String} [options.sourceRoot] Optional replaceable source bundle root; destination must stay outside it.
 * @param {Function} [options.assertCurrent] Optional exclusion-lease guard rechecked before atomic rename.
 * @param {String} [options.source] Launcher executable bytes; defaults to {@link buildCodexHookLauncherSource}.
 * @returns {Promise<{path: String, directory: String, sha256: String, updated: Boolean}>}
 */
export async function materializeCodexHookLauncher({
    hooksDir, userData, directory, sourceRoot, assertCurrent, source = buildCodexHookLauncherSource()
} = {}) {
    const sha256 = codexHookLauncherDigest(source);

    const target    = resolveCodexHookLauncherPath({hooksDir, userData, directory});
    const targetDir = path.dirname(target);

    if (sourceRoot !== undefined) {
        const canonicalSource = await fs.realpath(sourceRoot);
        if (inside(canonicalSource, targetDir)) {
            throw refusal('codex-hook-launcher-binding-invalid', 'host hook launcher must live outside the replaceable app bundle')
        }
    }

    assertCurrent?.();
    await ensureOwnedHooksDir(targetDir);

    if (sourceRoot !== undefined) {
        const canonicalSource = await fs.realpath(sourceRoot);
        if (inside(canonicalSource, await fs.realpath(targetDir))) {
            throw refusal('codex-hook-launcher-binding-invalid', 'resolved host hook launcher escapes into the replaceable app bundle')
        }
    }

    const bytes = Buffer.from(source, 'utf8');

    let existing = null;
    try {
        existing = await fs.lstat(target)
    } catch (error) {
        if (error.code !== 'ENOENT') throw error
    }

    if (existing) {
        if (!existing.isFile() || existing.isSymbolicLink() || existing.uid !== process.getuid()) {
            throw refusal('codex-hook-launcher-custody-unproven', 'existing hook launcher is not an owned regular file')
        }

        if ((existing.mode & 0o777) === 0o500 && existing.nlink === 1 && existing.size === bytes.length) {
            const fd = fsSync.openSync(target, fsSync.constants.O_RDONLY | fsSync.constants.O_NOFOLLOW);
            try {
                const current = fsSync.readFileSync(fd);
                if (createHash('sha256').update(current).digest('hex') === sha256) {
                    assertCurrent?.();
                    return {path: target, directory: targetDir, sha256, updated: false}
                }
            } finally {
                fsSync.closeSync(fd)
            }
        }
    }

    const temp = path.join(targetDir, `.${CODEX_HOOK_LAUNCHER_NAME}.${randomUUID()}.tmp`);
    try {
        const fd = fsSync.openSync(temp, fsSync.constants.O_CREAT | fsSync.constants.O_EXCL | fsSync.constants.O_WRONLY | fsSync.constants.O_NOFOLLOW, 0o600);
        try {
            fsSync.writeFileSync(fd, bytes);
            fsSync.fsyncSync(fd);
            fsSync.fchmodSync(fd, 0o500)
        } finally {
            fsSync.closeSync(fd)
        }

        const staged = await fs.lstat(temp);
        if (!staged.isFile() || staged.isSymbolicLink() || staged.uid !== process.getuid() || (staged.mode & 0o777) !== 0o500) {
            throw refusal('codex-hook-launcher-custody-unproven', 'staged hook launcher failed 0500 owner-only verification')
        }

        assertCurrent?.();
        fsSync.renameSync(temp, target);
        flushDirectory(targetDir);

        const published = await fs.lstat(target);
        if (!published.isFile() || published.isSymbolicLink() || published.uid !== process.getuid() ||
            (published.mode & 0o777) !== 0o500 || await fs.realpath(target) !== target) {
            throw refusal('codex-hook-launcher-custody-unproven', 'published hook launcher failed post-rename verification')
        }

        return {path: target, directory: targetDir, sha256, updated: true}
    } finally {
        await fs.rm(temp, {force: true})
    }
}
