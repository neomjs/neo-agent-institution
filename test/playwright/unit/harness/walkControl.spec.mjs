import {expect, test} from '@playwright/test';
import {EventEmitter} from 'node:events';
import fs             from 'node:fs';
import net            from 'node:net';
import os             from 'node:os';
import path           from 'node:path';
import * as seats     from '../../../../node_modules/neo-agent-brain/ai/mcp/server/shared/helpers/seatToken.mjs';
import {allocatePort} from '../../../../harness/brain.mjs';
import {
    createPlaneProcess,
    FIXTURE_IDENTITY,
    FIXTURE_PLANE_ID,
    FIXTURE_REMAP_IDENTITY
} from '../../../../harness/fixturePlane.mjs';
import {
    assertWalkTarget,
    cleanupHeldRun,
    keepWindowHidden,
    readWalkManifest,
    remapFixtureToken,
    requestPlane,
    resolveSmokeHold,
    revokeFixtureToken,
    runWalkControl,
    walkPaths,
    watchPlaneControl,
    writeWalkManifest
} from '../../../../harness/walkControl.mjs';

/**
 * @summary A walker's handle on a held smoke run, on real temp roots and real seat-token registries: hold
 * acts only in the fixture-plane arm, the control script acts only on the smoke's own plane, a token
 * revoke or remap is what the plane's verifier reads next, plane stop/start reach the held run and come
 * back answered, and cleanup removes the root only once the run and its plane are gone.
 */
test.describe('harness walk control', () => {
    let smokeRoot, registryPath, token;

    const manifestFor = (overrides = {}) => writeWalkManifest({smokeRoot, manifest: {
        identities  : [FIXTURE_IDENTITY, FIXTURE_REMAP_IDENTITY],
        planeId     : FIXTURE_PLANE_ID,
        registryPath,
        runtimeRoot : '/brain',
        ...overrides
    }});

    const verify = () => seats.verifySeatToken({planeId: FIXTURE_PLANE_ID, registry: seats.readSeatTokenRegistry(registryPath), token});

    test.beforeEach(() => {
        smokeRoot    = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-control-'));
        registryPath = path.join(smokeRoot, 'plane', 'auth', 'seat-tokens.json');

        const minted = seats.mintSeatToken({agentIdentityNodeId: `AGENT_IDENTITY:${FIXTURE_IDENTITY}`});

        token = minted.token;
        fs.mkdirSync(path.dirname(registryPath), {recursive: true});
        seats.writeSeatTokenRegistry(registryPath, seats.buildSeatTokenRegistry({generation: 1, planeId: FIXTURE_PLANE_ID, rows: [minted.row]}))
    });

    // what a sealed runtime store needs before anything under it can go; a failing arm leaves one behind
    const unseal = dir => {
        fs.chmodSync(dir, fs.statSync(dir).mode | 0o200);

        for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
            entry.isDirectory() && unseal(path.join(dir, entry.name))
        }
    };

    test.afterEach(() => {
        fs.existsSync(smokeRoot) && unseal(smokeRoot);
        fs.rmSync(smokeRoot, {force: true, recursive: true})
    });

    test('hold acts only in the fixture-plane arm; set anywhere else it refuses with its reason', () => {
        expect(resolveSmokeHold({env: {}, smokePlaneMode: true}), 'unset').toEqual({hidden: false, hold: false, refusal: null});
        expect(resolveSmokeHold({env: {NEO_HARNESS_SMOKE_HOLD: '1'}, smokePlaneMode: true})).toEqual({hidden: false, hold: true, refusal: null});

        const refused = resolveSmokeHold({env: {NEO_HARNESS_SMOKE_HOLD: '1'}, smokePlaneMode: false});

        expect(refused.hold).toBe(false);
        expect(refused.refusal).toContain('NEO_HARNESS_SMOKE_PLANE=1');
        expect(refused.refusal).toContain('attach to or take over')
    });

    test('hidden acts only on a held run; on any other start it refuses, so no harness runs unseen', () => {
        const hidden = {NEO_HARNESS_SMOKE_HIDDEN: '1'},
              held   = {...hidden, NEO_HARNESS_SMOKE_HOLD: '1'};

        expect(resolveSmokeHold({env: held, smokePlaneMode: true})).toEqual({hidden: true, hold: true, refusal: null});
        expect(resolveSmokeHold({env: held, smokePlaneMode: false}), 'the hold refuses first')
            .toEqual({hidden: false, hold: false, refusal: expect.stringContaining('NEO_HARNESS_SMOKE_PLANE=1')});

        for (const smokePlaneMode of [false, true]) {
            expect(resolveSmokeHold({env: hidden, smokePlaneMode}))
                .toEqual({hidden: false, hold: false, refusal: expect.stringContaining('hides only a held run (NEO_HARNESS_SMOKE_HOLD=1)')})
        }
    });

    test('a hidden run\'s window stays off the screen whoever asks for it, still closes, and is reported if the platform shows it', () => {
        const
            raising = ['focus', 'maximize', 'restore', 'show', 'showInactive'],
            reached = [],
            shown   = [],
            win     = Object.assign(new EventEmitter(), Object.fromEntries([...raising, 'close'].map(name => [name, () => reached.push(name)])));

        keepWindowHidden(win, target => shown.push(target));
        [...raising, 'close'].forEach(name => win[name]());

        expect(reached).toEqual(['close']);
        expect(shown).toEqual([]);

        win.emit('show');
        expect(shown).toEqual([win])
    });

    test('main creates no window that a hidden run would show', () => {
        const
            mainSource = fs.readFileSync(new URL('../../../../harness/main.mjs', import.meta.url), 'utf8'),
            created    = [...mainSource.matchAll(/new BrowserWindow\(\{([^]*?)\}\)/g)].map(match => match[1]);

        expect(created.length).toBeGreaterThan(0);
        created.forEach(options => expect(options).toMatch(/\.\.\.hiddenWindow|show: false/));
        expect(mainSource, 'the popups').toContain('overrideBrowserWindowOptions: {...hiddenWindow, ')
    });

    test('the script acts only on the smoke\'s own fixture plane: another plane id, root or registry is refused', () => {
        expect(readWalkManifest({smokeRoot: manifestFor().smokeRoot}).planeId).toBe(FIXTURE_PLANE_ID);

        expect(() => assertWalkTarget({manifest: {...manifestFor(), planeId: 'neo-agent-os'}, smokeRoot})).toThrow("refuses plane 'neo-agent-os'");
        expect(() => assertWalkTarget({manifest: manifestFor(), smokeRoot: os.tmpdir()})).toThrow('refuses a manifest for root');
        expect(() => assertWalkTarget({manifest: manifestFor({registryPath: path.join(os.homedir(), '.neo-ai', 'seat-tokens.json')}), smokeRoot})).toThrow('is not inside the smoke root');

        fs.rmSync(walkPaths(smokeRoot).dir, {force: true, recursive: true});
        expect(() => readWalkManifest({smokeRoot}), 'no held run').toThrow('no held smoke run under')
    });

    test('a link inside the root cannot lead a write outside it; a link that stays inside is followed to the file it names', async () => {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-outside-')),
              escaped = path.join(outside, 'seat-tokens.json'),
              run     = argv => runWalkControl({argv, env: {NEO_HARNESS_BRAIN_ROOT: smokeRoot}, importSeats: async () => seats});

        try {
            fs.copyFileSync(registryPath, escaped);
            fs.symlinkSync(outside, path.join(smokeRoot, 'linked'));
            manifestFor({registryPath: path.join(smokeRoot, 'linked', 'seat-tokens.json')});

            await expect(run(['token', 'revoke'])).rejects.toThrow('resolved, it is not inside the smoke root');
            expect(seats.readSeatTokenRegistry(escaped).generation, 'the outside registry is untouched').toBe(1);

            fs.symlinkSync(path.join(smokeRoot, 'plane'), path.join(smokeRoot, 'alias'));

            const accepted = assertWalkTarget({manifest: manifestFor({registryPath: path.join(smokeRoot, 'alias', 'auth', 'seat-tokens.json')}), smokeRoot});

            expect(accepted.registryPath, 'the check hands on the file it accepted').toBe(fs.realpathSync(registryPath));
            expect(await run(['token', 'revoke'])).toEqual({generation: 2, rows: 0});
            expect(verify().reason).toBe('stale-generation')
        } finally {
            fs.rmSync(outside, {force: true, recursive: true})
        }
    });

    test('a revoke is what the plane reads next: the stored token is a stale generation', () => {
        expect(verify().ok).toBe(true);
        expect(revokeFixtureToken({manifest: manifestFor(), seats})).toEqual({generation: 2, rows: 0});
        expect(verify()).toEqual({ok: false, reason: 'stale-generation'})
    });

    test('a remap names the stored token as the other account the plane holds, and refuses an identity it does not', () => {
        const manifest = manifestFor();

        expect(remapFixtureToken({identity: FIXTURE_REMAP_IDENTITY, manifest, seats})).toEqual({generation: 2, identity: FIXTURE_REMAP_IDENTITY});
        expect(verify().row.agentIdentityNodeId).toBe(`AGENT_IDENTITY:${FIXTURE_REMAP_IDENTITY}`);

        expect(() => remapFixtureToken({identity: '@neo-opus-ada', manifest, seats})).toThrow("refuses identity '@neo-opus-ada'");
        expect(verify().row.agentIdentityNodeId, 'a refused remap writes nothing').toBe(`AGENT_IDENTITY:${FIXTURE_REMAP_IDENTITY}`)
    });

    test('a remap after a revoke re-admits the revoked token: to the seat\'s own identity it restores the seat, to the other it names the other account', () => {
        const manifest = manifestFor();

        revokeFixtureToken({manifest, seats});
        expect(remapFixtureToken({identity: FIXTURE_IDENTITY, manifest, now: '2026-10-28T12:00:00.000Z', seats})).toEqual({generation: 3, identity: FIXTURE_IDENTITY});
        expect(verify().ok, 'the restored seat is admitted again').toBe(true);
        expect(verify().row).toMatchObject({agentIdentityNodeId: `AGENT_IDENTITY:${FIXTURE_IDENTITY}`, mintedAt: '2026-10-28T12:00:00.000Z'});

        revokeFixtureToken({manifest, seats});
        remapFixtureToken({identity: FIXTURE_REMAP_IDENTITY, manifest, seats});
        expect(verify().row.agentIdentityNodeId).toBe(`AGENT_IDENTITY:${FIXTURE_REMAP_IDENTITY}`)
    });

    test('plane stop and start reach the held run once each and come back answered, a failure included', async () => {
        manifestFor();

        const
            calls   = [],
            watcher = watchPlaneControl({handlers: {
                'plane-start': async () => {throw new Error('port taken')},
                'plane-stop' : async () => calls.push('stop')
            }, pollMs: 20, smokeRoot});

        try {
            expect(await requestPlane({command: 'plane-stop', pollMs: 20, smokeRoot, timeoutMs: 5000})).toMatchObject({command: 'plane-stop', ok: true});
            expect(await requestPlane({command: 'plane-start', pollMs: 20, smokeRoot, timeoutMs: 5000})).toMatchObject({error: 'port taken', ok: false});

            await new Promise(resolve => setTimeout(resolve, 100));
            expect(calls, 'each request runs once').toEqual(['stop'])
        } finally {
            await watcher.close()
        }

        await expect(requestPlane({command: 'plane-reset', smokeRoot})).rejects.toThrow("knows no plane command 'plane-reset'")
    });

    test('a stop is answered by its result: the plane\'s report rides the answer, and a plane whose group survived answers not ok', async () => {
        manifestFor();

        const
            port    = await allocatePort(),
            reports = [{exited: true, forced: true, groupEmpty: false}, {exited: true, forced: true, groupEmpty: true}],
            plane   = createPlaneProcess({
                env          : {},
                port,
                registerChild: () => {},
                repoRoot     : '/brain',
                startChild   : ({entry}) => Object.assign(new EventEmitter(), {entry, exitCode: null, neoHarnessIdentity: {pgid: 1}, server: net.createServer().listen(port, '127.0.0.1'), signalCode: null}),
                stopChild    : async child => {
                    const report = reports.shift();

                    report.groupEmpty && await new Promise(resolve => child.server.close(resolve));
                    return report
                },
                timeoutMs    : 5000
            }),
            watcher = watchPlaneControl({handlers: {'plane-start': plane.start, 'plane-stop': plane.stop}, pollMs: 20, smokeRoot});

        try {
            expect(await requestPlane({command: 'plane-start', pollMs: 20, smokeRoot, timeoutMs: 5000})).toMatchObject({ok: true, result: null});
            expect(await requestPlane({command: 'plane-stop', pollMs: 20, smokeRoot, timeoutMs: 5000}), 'a fulfilled stop that left the group alive')
                .toMatchObject({error: expect.stringContaining('the fixture plane did not stop'), ok: false});
            expect(await requestPlane({command: 'plane-stop', pollMs: 20, smokeRoot, timeoutMs: 5000}))
                .toMatchObject({ok: true, result: {exited: true, forced: true, groupEmpty: true}})
        } finally {
            await watcher.close()
        }
    });

    test('close stops admission and settles the request in flight, so a plane a late start launches is in the drain', async () => {
        manifestFor();

        let release;

        const
            calls    = [],
            children = ['plane-old'],
            listened = new Promise(resolve => {release = resolve}),
            watcher  = watchPlaneControl({handlers: {
                'plane-start': async () => {
                    calls.push('start');
                    await listened;
                    children.push('plane-restarted')
                },
                'plane-stop' : async () => calls.push('stop')
            }, pollMs: 20, smokeRoot}),
            started  = requestPlane({command: 'plane-start', pollMs: 20, smokeRoot, timeoutMs: 5000});

        await expect.poll(() => calls, {message: 'the start is in flight'}).toEqual(['start']);

        // the teardown's order: close the control, then take the children it drains
        let drained = null;

        const closing = watcher.close().then(() => {drained = children.slice()});

        await new Promise(resolve => setTimeout(resolve, 100));
        expect(drained, 'close waits for the start in flight').toBeNull();

        release();
        await closing;
        expect(drained, 'the late start\'s child is in the drain').toEqual(['plane-old', 'plane-restarted']);
        expect(await started).toMatchObject({command: 'plane-start', ok: true});

        await expect(requestPlane({command: 'plane-stop', pollMs: 20, smokeRoot, timeoutMs: 300}), 'nothing is admitted after close').rejects.toThrow('did not answer');
        expect(calls).toEqual(['start'])
    });

    test('a new manifest clears an earlier run\'s request, so a stale command never runs', async () => {
        fs.mkdirSync(walkPaths(smokeRoot).dir, {recursive: true});
        fs.writeFileSync(walkPaths(smokeRoot).control, JSON.stringify({command: 'plane-stop', id: 'stale'}));

        manifestFor();

        const calls   = [],
              watcher = watchPlaneControl({handlers: {'plane-stop': async () => calls.push('stop')}, pollMs: 20, smokeRoot});

        await new Promise(resolve => setTimeout(resolve, 150));
        await watcher.close();
        expect(calls).toEqual([])
    });

    test('cleanup refuses while the held run or its plane still runs, then removes only the smoke root', async () => {
        const manifest = manifestFor({ingressPort: 41002, pid: 4242, planePort: 41001});

        await expect(cleanupHeldRun({isAlive: () => true, manifest, probePortFn: async () => false, smokeRoot})).rejects.toThrow('(pid 4242) still runs');
        await expect(cleanupHeldRun({isAlive: () => false, manifest, probePortFn: async ({port}) => port === 41001, smokeRoot})).rejects.toThrow("fixture plane's port 41001");
        expect(fs.existsSync(smokeRoot), 'a refusal removes nothing').toBe(true);

        expect(await cleanupHeldRun({isAlive: () => false, manifest, probePortFn: async () => false, smokeRoot}))
            .toEqual({planeStopped: true, rootRemoved: true, smokeRoot: path.resolve(smokeRoot)})
    });

    test('cleanup removes a root whose seat-runtime store is sealed read-only', async () => {
        const manifest = manifestFor({ingressPort: 41002, pid: 4242, planePort: 41001}),
              store    = path.join(smokeRoot, 'userData', 'brain', 'runtime'),
              sealed   = path.join(store, 'a1b2', 'host.runtime', 'Contents');

        fs.mkdirSync(sealed, {recursive: true});
        fs.writeFileSync(path.join(sealed, 'Info.plist'), '<plist/>');

        // the store's own shape: every directory from the runtime's hash down is r-x
        for (let dir = sealed; dir !== store; dir = path.dirname(dir)) {
            fs.chmodSync(dir, 0o500)
        }

        expect(await cleanupHeldRun({isAlive: () => false, manifest, probePortFn: async () => false, smokeRoot}))
            .toEqual({planeStopped: true, rootRemoved: true, smokeRoot: path.resolve(smokeRoot)})
    });

    test('a cleanup that fails partway keeps the walk manifest, so it can run again', async () => {
        const manifest = manifestFor({ingressPort: 41002, pid: 4242, planePort: 41001}),
              busy     = path.join(smokeRoot, 'userData'),
              stopped  = {isAlive: () => false, manifest, probePortFn: async () => false, smokeRoot},
              fsModule = {...fs, rmSync(target, options) {
                  if (target === busy) {
                      throw Object.assign(new Error(`EBUSY: resource busy, rm '${target}'`), {code: 'EBUSY'})
                  }

                  return fs.rmSync(target, options)
              }};

        fs.mkdirSync(path.join(busy, 'brain'), {recursive: true});

        await expect(cleanupHeldRun({...stopped, fsModule})).rejects.toThrow('EBUSY');
        expect(fs.existsSync(walkPaths(smokeRoot).manifest), 'the manifest outlives the failed removal').toBe(true);

        expect(await cleanupHeldRun(stopped)).toEqual({planeStopped: true, rootRemoved: true, smokeRoot: path.resolve(smokeRoot)})
    });

    test('the CLI resolves the held run\'s root and revokes through the runtime\'s own seat-token helpers', async () => {
        manifestFor();

        const run = argv => runWalkControl({argv, env: {NEO_HARNESS_BRAIN_ROOT: smokeRoot}, importSeats: async root => {
            expect(root).toBe('/brain');
            return seats
        }});

        expect(await run(['token', 'revoke'])).toEqual({generation: 2, rows: 0});
        expect(verify().reason).toBe('stale-generation');
        await expect(run(['plane', 'reset'])).rejects.toThrow('usage: walkControl.mjs')
    })
});
