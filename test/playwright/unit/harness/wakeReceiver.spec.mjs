import {expect, test}                   from '@playwright/test';
import {EventEmitter}                   from 'node:events';
import fs, {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir}                         from 'node:os';
import path                             from 'node:path';
import {startBrainChild}                from '../../../../harness/brain.mjs';
import {
    WAKE_RECEIVER_CUSTODY_FILE,
    createWakeReceiverCustody,
    inspectWakeReceiverRuntimeReferences,
    readReceiverLaunchAgent,
    readReceiverLaunchAgentRuntime,
    settleWakeReceiver,
    wakeReceiverEnv
} from '../../../../harness/wakeReceiver.mjs';

const
    MANIFEST         = '/Users/operator/Library/Application Support/Neo/AgentOS/wake/routes.json',
    LOCAL_PLANE      = 'http://127.0.0.1:3102',
    NO_ENV           = {},
    SETTLED          = Object.freeze({origin: 'launch-agent', manifest: MANIFEST, base: 'http://host.docker.internal:3199', stateDir: '/tmp/wake/state', reason: null}),
    DECLINED         = Object.freeze({origin: 'launch-agent', manifest: null, base: null, stateDir: null, reason: 'declined'}),
    PSEUDO_ARGUMENTS = '<key>ProgramArguments</key><array><string>--manifest</string><string>/tmp/pseudo/routes.json</string><string>--port</string><string>4299</string></array>';

/** @summary The parts of a spawned child that `startBrainChild` touches after the spawn. */
function fakeChild() {
    return Object.assign(new EventEmitter(), {pid: 4242, stderr: new EventEmitter(), stdout: new EventEmitter()})
}

/**
 * @summary The receiver's LaunchAgent as the local-agent-os runbook installs it (`plutil` writes tabs), with
 * its `ProgramArguments` replaceable.
 */
function launchAgentXml(args = ['/opt/homebrew/bin/node', 'ai/daemons/wake/receiver.mjs', '--manifest', MANIFEST, '--state-dir', '/tmp/wake/state', '--host', '127.0.0.1', '--port', '3199']) {
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        '<dict>',
        '\t<key>KeepAlive</key>',
        '\t<true/>',
        '\t<key>Label</key>',
        '\t<string>com.neomjs.agent-os-wake</string>',
        '\t<key>ProgramArguments</key>',
        '\t<array>',
        ...args.map(arg => `\t\t${arg.startsWith('<') ? arg : `<string>${arg}</string>`}`),
        '\t</array>',
        '</dict>',
        '</plist>',
        ''
    ].join('\n')
}

/** @summary A LaunchAgents directory holding the given plist content, or none. */
function launchAgent(content) {
    const plistPath = path.join(mkdtempSync(path.join(tmpdir(), 'wake-receiver-')), 'com.neomjs.agent-os-wake.plist');

    if (content !== undefined) {
        writeFileSync(plistPath, content)
    }

    return plistPath
}

test.describe('harness/wakeReceiver — the host receiver the installed Fleet arms its seats against', () => {
    test('a launch environment carrying both coordinates wins, and the LaunchAgent is never read', () => {
        const
            env      = {NEO_WAKE_RECEIVER_BASE: 'http://host.docker.internal:4199', NEO_WAKE_RECEIVER_MANIFEST: '/srv/wake/routes.json'},
            fsModule = {...fs, readFileSync: () => { throw new Error('the LaunchAgent must not be read') }};

        expect(settleWakeReceiver({env, planeBase: LOCAL_PLANE, plistPath: launchAgent(launchAgentXml()), fsModule})).toEqual({
            origin  : 'environment',
            manifest: '/srv/wake/routes.json',
            base    : 'http://host.docker.internal:4199',
            stateDir: null,
            reason  : null
        });
    });

    test('a Finder launch reads the receiver\'s LaunchAgent: its manifest, and its port as the docker host\'s', () => {
        const plistPath = launchAgent(launchAgentXml());

        for (const planeBase of [LOCAL_PLANE, 'http://localhost:3102', 'http://[::1]:3102']) {
            expect(settleWakeReceiver({env: NO_ENV, planeBase, plistPath})).toEqual({
                origin  : 'launch-agent',
                manifest: MANIFEST,
                base    : 'http://host.docker.internal:3199',
                stateDir: '/tmp/wake/state',
                reason  : null
            });
        }
    });

    test('half an environment is not a declaration: the LaunchAgent settles both coordinates', () => {
        const receiver = settleWakeReceiver({env: {NEO_WAKE_RECEIVER_MANIFEST: '/srv/wake/routes.json'}, planeBase: LOCAL_PLANE, plistPath: launchAgent(launchAgentXml())});

        expect(receiver).toMatchObject({origin: 'launch-agent', manifest: MANIFEST, base: 'http://host.docker.internal:3199'});
        expect(receiver.stateDir).toBe('/tmp/wake/state');
    });

    test('the chosen declaration owns its state directory; absent or unsafe state never breaks legacy coordinates', () => {
        const custom = '/srv/private/receiver-records', plistPath = launchAgent(launchAgentXml([
            'node', 'receiver.mjs', '--manifest', MANIFEST, '--state-dir', custom, '--port', '3199'
        ]));
        expect(settleWakeReceiver({env:NO_ENV, planeBase:LOCAL_PLANE, plistPath}).stateDir).toBe(custom);
        const env = {NEO_WAKE_RECEIVER_MANIFEST:'/other/routes.json', NEO_WAKE_RECEIVER_BASE:'http://host.docker.internal:4199'};
        expect(settleWakeReceiver({env:{...env, NEO_WAKE_RECEIVER_STATE_DIR:'/other/custom-state'}, planeBase:LOCAL_PLANE, plistPath}))
            .toMatchObject({origin:'environment',manifest:env.NEO_WAKE_RECEIVER_MANIFEST,base:env.NEO_WAKE_RECEIVER_BASE,stateDir:'/other/custom-state'});
        for (const state of [undefined, '', 'relative/state', '/tmp/../wrong', '/']) {
            const result = settleWakeReceiver({env:{...env, NEO_WAKE_RECEIVER_STATE_DIR:state}, planeBase:LOCAL_PLANE, plistPath});
            expect(result).toMatchObject({origin:'environment',manifest:env.NEO_WAKE_RECEIVER_MANIFEST,base:env.NEO_WAKE_RECEIVER_BASE,stateDir:null});
            expect(wakeReceiverEnv(result).NEO_WAKE_RECEIVER_STATE_DIR).toBe('')
        }
        for (const partial of [{NEO_WAKE_RECEIVER_STATE_DIR:'/other/state'}, {NEO_WAKE_RECEIVER_BASE:'http://other:4199'},
            {NEO_WAKE_RECEIVER_MANIFEST:'/other/routes.json',NEO_WAKE_RECEIVER_STATE_DIR:'/other/state'}]) {
            const selected = settleWakeReceiver({env:partial, planeBase:LOCAL_PLANE, plistPath});
            expect(selected).toMatchObject({origin:'launch-agent',manifest:MANIFEST,base:'http://host.docker.internal:3199',stateDir:custom});
            expect(wakeReceiverEnv(selected)).toEqual({NEO_WAKE_RECEIVER_MANIFEST:MANIFEST,
                NEO_WAKE_RECEIVER_BASE:'http://host.docker.internal:3199',NEO_WAKE_RECEIVER_STATE_DIR:custom})
        }
        for (const altered of [{NEO_WAKE_RECEIVER_MANIFEST:'relative/routes.json'}, {NEO_WAKE_RECEIVER_BASE:'not a URL'},
            {NEO_WAKE_RECEIVER_BASE:'http://host.docker.internal:4199/a-path'}]) {
            expect(settleWakeReceiver({env:{...env,...altered,NEO_WAKE_RECEIVER_STATE_DIR:'/other/state'},planeBase:LOCAL_PLANE,plistPath}).stateDir).toBeNull()
        }
    });

    test('missing, duplicate, alternate or invalid state declarations never arm native delivery', () => {
        const base = ['node','receiver.mjs','--manifest',MANIFEST,'--port','3199'];
        for (const tail of [[], ['--state-dir'], ['--state-dir','relative'], ['--state-dir','/tmp/../wrong'],
            ['--state-dir','/tmp/one','--state-dir','/tmp/two'], ['--state-dir=/tmp/one'],
            ['--state-dir','/tmp/one','--state-dir=/tmp/two'], ['--state-dir','/tmp/one','--manifest','/tmp/other'],
            ['--state-dir','/tmp/one','--port','4299']]) {
            const receiver = settleWakeReceiver({env:NO_ENV,planeBase:LOCAL_PLANE,plistPath:launchAgent(launchAgentXml([...base,...tail]))});
            expect(receiver).toMatchObject({origin:'launch-agent',manifest:MANIFEST,base:'http://host.docker.internal:3199',stateDir:null});
            expect(wakeReceiverEnv(receiver)).toMatchObject({NEO_WAKE_RECEIVER_MANIFEST:MANIFEST,
                NEO_WAKE_RECEIVER_BASE:'http://host.docker.internal:3199',NEO_WAKE_RECEIVER_STATE_DIR:''})
        }
    });

    test('a plane that is not on this host cannot reach the host receiver, so nothing is settled', () => {
        const plistPath = launchAgent(launchAgentXml());

        for (const planeBase of ['https://plane.example.com', undefined, 'not a url']) {
            expect(settleWakeReceiver({env: NO_ENV, planeBase, plistPath})).toEqual({
                origin  : 'launch-agent',
                manifest: null,
                base    : null,
                stateDir: null,
                reason  : 'the Fleet attaches to no plane on this host, and only a local plane reaches the host receiver'
            });
        }
    });

    test('no receiver anywhere is origin none, with the reason', () => {
        const plistPath = launchAgent();

        expect(settleWakeReceiver({env: NO_ENV, planeBase: LOCAL_PLANE, plistPath})).toEqual({
            origin  : 'none',
            manifest: null,
            base    : null,
            stateDir: null,
            reason  : `neither the launch environment nor ${plistPath} declares a wake receiver`
        });
    });

    const MALFORMED = [
        ['a binary property list',       'bplist00\u0000\u0001',                                                         /is a binary property list/],
        ['no ProgramArguments',          launchAgentXml().replace('ProgramArguments', 'Arguments'),                       /declares no absolute --manifest and valid --port/],
        ['no --port',                    launchAgentXml(['node', 'receiver.mjs', '--manifest', MANIFEST]),               /declares no absolute --manifest and valid --port/],
        ['a relative --manifest',        launchAgentXml(['node', '--manifest', 'wake/routes.json', '--port', '3199']),   /declares no absolute --manifest and valid --port/],
        ['a port that is not a port',    launchAgentXml(['node', '--manifest', MANIFEST, '--port', '31x9']),             /declares no absolute --manifest and valid --port/],
        ['an argument that is no string', launchAgentXml(['node', '<integer>3199</integer>', '--manifest', MANIFEST, '--port', '3199']), /declares no absolute --manifest and valid --port/],
        // What a plist reader skips must never name the receiver: each of these carries a pseudo array that
        // a pattern match would read, ahead of the real one.
        ['a processing instruction holding a pseudo array', launchAgentXml().replace('<dict>', `<dict>\n\t<?neo ${PSEUDO_ARGUMENTS} ?>`), /is not a whole property list/],
        ['a comment holding a pseudo array',                launchAgentXml().replace('<dict>', `<dict>\n\t<!-- ${PSEUDO_ARGUMENTS} -->`), /is not a whole property list/],
        ['a document cut off after its array',              launchAgentXml().split('\t</array>')[0] + '\t</array>\n',  /is not a whole property list: the document ends early/],
        ['content after its root',                          `${launchAgentXml()}<plist version="1.0"><dict/></plist>\n`, /is not a whole property list: content follows/],
        ['the key twice',                                   launchAgentXml().replace('\t<key>Label</key>', `\t${PSEUDO_ARGUMENTS}\n\t<key>Label</key>`), /is not a whole property list: the key ProgramArguments appears twice/],
        ['an entity no property list uses',                 launchAgentXml(['node', '--manifest', '/Users/operator/R&#38;D/routes.json', '--port', '3199']), /is not a whole property list: it uses an entity/]
    ];

    for (const [label, content, reason] of MALFORMED) {
        test(`a LaunchAgent with ${label} is a named refusal, never a guess`, () => {
            const
                plistPath = launchAgent(content),
                receiver  = settleWakeReceiver({env: NO_ENV, planeBase: LOCAL_PLANE, plistPath});

            expect(receiver).toMatchObject({origin: 'launch-agent', manifest: null, base: null});
            expect(receiver.reason).toContain(plistPath);
            expect(receiver.reason).toMatch(reason);
        });
    }

    test('escaped characters in a path read back as written', () => {
        const manifest = '/Users/operator/R&D <wake>/routes.json';

        expect(readReceiverLaunchAgent({plistPath: launchAgent(launchAgentXml(['node', '--manifest', '/Users/operator/R&amp;D &lt;wake&gt;/routes.json', '--port', '3199']))}))
            .toEqual({manifest, port: 3199, stateDir: null});
    });

    test('a settled receiver passes both coordinates, a declined one clears both, and an unpackaged launch adds none', () => {
        expect(wakeReceiverEnv(SETTLED)).toEqual({NEO_WAKE_RECEIVER_BASE: 'http://host.docker.internal:3199', NEO_WAKE_RECEIVER_MANIFEST: MANIFEST, NEO_WAKE_RECEIVER_STATE_DIR: '/tmp/wake/state'});

        for (const declined of [DECLINED, {origin: 'environment', manifest: MANIFEST, base: '', reason: null}]) {
            expect(wakeReceiverEnv(declined)).toEqual({NEO_WAKE_RECEIVER_BASE: '', NEO_WAKE_RECEIVER_MANIFEST: '', NEO_WAKE_RECEIVER_STATE_DIR: ''});
        }

        expect(wakeReceiverEnv(null)).toEqual({});
    });

    test('at the child boundary, an inherited half never reaches the Fleet, while an unpackaged launch still inherits', () => {
        const childEnv = receiver => {
            let options;

            startBrainChild({
                entry   : 'fleet.mjs',
                env     : wakeReceiverEnv(receiver),
                repoRoot: mkdtempSync(path.join(tmpdir(), 'wake-receiver-child-')),
                spawnFn : (command, args, spawnOptions) => { options = spawnOptions; return fakeChild() }
            });

            return options.env
        };

        for (const half of ['NEO_WAKE_RECEIVER_MANIFEST', 'NEO_WAKE_RECEIVER_BASE', 'NEO_WAKE_RECEIVER_STATE_DIR']) {
            const saved = process.env[half];

            process.env[half] = 'stale-half-declaration';

            try {
                expect(childEnv(DECLINED)).toMatchObject({NEO_WAKE_RECEIVER_BASE: '', NEO_WAKE_RECEIVER_MANIFEST: '', NEO_WAKE_RECEIVER_STATE_DIR: ''});
                expect(childEnv(SETTLED)).toMatchObject({NEO_WAKE_RECEIVER_BASE: SETTLED.base, NEO_WAKE_RECEIVER_MANIFEST: MANIFEST, NEO_WAKE_RECEIVER_STATE_DIR: SETTLED.stateDir});
                expect(childEnv(null)[half]).toBe('stale-half-declaration');
            } finally {
                saved === undefined ? delete process.env[half] : process.env[half] = saved;
            }
        }
    });

    test('readReceiverLaunchAgentRuntime and inspectWakeReceiverRuntimeReferences reuse strict plist parsing and fail safe on malformed or symlinked files', () => {
        const
            dir        = mkdtempSync(path.join(tmpdir(), 'wake-receiver-rt-')),
            genId      = 'a'.repeat(64),
            genDir     = path.join(dir, 'runtime', genId),
            runtimeDir = path.join(genDir, 'host.runtime', 'Contents', 'Resources', 'organism'),
            execPath   = path.join(genDir, 'host.runtime', 'Contents', 'MacOS', 'Neo Harness'),
            plistPath  = path.join(dir, 'com.neomjs.agent-os-wake.plist'),
            custodyPath = path.join(dir, WAKE_RECEIVER_CUSTODY_FILE),
            packagedXml = [
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
                '<plist version="1.0">',
                '<dict>',
                '\t<key>Label</key><string>com.neomjs.agent-os-wake</string>',
                '\t<key>WorkingDirectory</key><string>' + runtimeDir + '</string>',
                '\t<key>ProgramArguments</key>',
                '\t<array>',
                `\t\t<string>${execPath}</string>`,
                '\t\t<string>ai/daemons/wake/receiver.mjs</string>',
                `\t\t<string>--manifest</string><string>${MANIFEST}</string>`,
                '\t\t<string>--state-dir</string><string>/tmp/wake/state</string>',
                '\t\t<string>--port</string><string>3199</string>',
                `\t\t<string>--neo-runtime-generation=${genDir}</string>`,
                '\t</array>',
                '</dict>',
                '</plist>'
            ].join('\n');

        // Absent files -> observed empty references.
        expect(readReceiverLaunchAgentRuntime({plistPath})).toBeNull();
        expect(inspectWakeReceiverRuntimeReferences({plistPath, custodyPath})).toEqual({
            state     : 'observed',
            reason    : null,
            references: []
        });

        writeFileSync(plistPath, packagedXml, 'utf8');
        expect(readReceiverLaunchAgentRuntime({plistPath})).toEqual({
            executable         : execPath,
            entrypoint         : path.join(runtimeDir, 'ai/daemons/wake/receiver.mjs'),
            workingDirectory   : runtimeDir,
            generationDirectory: genDir
        });

        const observed = inspectWakeReceiverRuntimeReferences({plistPath, custodyPath});
        const realDir  = fs.realpathSync(dir);

        expect(observed.state).toBe('observed');
        expect(observed.references).toEqual([{
            source             : 'launch-agent',
            pin                : null,
            generationDirectory: path.join(realDir, 'runtime', genId),
            runtimeRoot        : path.join(realDir, 'runtime', genId, 'host.runtime', 'Contents', 'Resources', 'organism'),
            executable         : path.join(realDir, 'runtime', genId, 'host.runtime', 'Contents', 'MacOS', 'Neo Harness'),
            entrypoint         : path.join(realDir, 'runtime', genId, 'host.runtime', 'Contents', 'Resources', 'organism', 'ai/daemons/wake/receiver.mjs')
        }]);

        // Corrupt custody keeps launch-agent positive holder while marking state unknown.
        writeFileSync(custodyPath, '{not json', 'utf8');
        const partial = inspectWakeReceiverRuntimeReferences({plistPath, custodyPath});

        expect(partial.state).toBe('unknown');
        expect(partial.reason).toContain('setup-custody');
        expect(partial.references).toHaveLength(1);
        expect(partial.references[0].source).toBe('launch-agent');

        // Missing paths fail safe.
        expect(inspectWakeReceiverRuntimeReferences({plistPath: null, custodyPath})).toEqual({
            state     : 'unknown',
            reason    : 'wake-receiver-paths-missing',
            references: []
        });
    });
});

test.describe('harness/wakeReceiver — the running Fleet follows a receiver that arrives later', () => {
    const ARMED = {NEO_WAKE_RECEIVER_BASE: SETTLED.base, NEO_WAKE_RECEIVER_MANIFEST: SETTLED.manifest, NEO_WAKE_RECEIVER_STATE_DIR: SETTLED.stateDir};

    /**
     * @summary A shell whose restart keeps the order of the real one: stop the child, start the next one with its
     * environment, wait until it answers. `host.receiver` is what the host declares now, `children` the environment
     * each child was started with. `owned: false` is a shell without a Fleet child of its own.
     */
    function createShell({booted = async () => {}, owned = true, ready = null, receiver = DECLINED, stop = null} = {}) {
        const
            children = [],
            host     = {owned, receiver},
            settled  = [],
            start    = () => children.push(custody.env()),
            custody  = createWakeReceiverCustody({
                booted,
                onSettled   : value => settled.push(value.origin + ':' + Boolean(value.base)),
                restartFleet: async () => {
                    if (!host.owned) return false;

                    await stop?.();
                    start();
                    await ready?.();
                    return true
                },
                settle: () => host.receiver
            });

        return {children, custody, host, settled, start}
    }

    test('a receiver installed after the boot reaches the Fleet by one restart, all three values together', async () => {
        const {children, custody, host, settled, start} = createShell();

        start();
        expect(children[0].NEO_WAKE_RECEIVER_BASE).toBe('');

        host.receiver = SETTLED;
        expect(await custody.refresh()).toBe(true);
        expect(children.slice(1)).toEqual([ARMED]);

        expect(await custody.refresh(), 'the second look finds nothing new').toBe(false);
        expect(children).toHaveLength(2);
        expect(settled).toEqual(['launch-agent:false', 'launch-agent:true'])
    });

    test('a child that starts later reads the declaration itself, so no restart follows', async () => {
        let boot;

        const {children, custody, host, start} = createShell({booted: () => new Promise(resolve => boot = resolve)});

        host.receiver = SETTLED;

        const refreshed = custody.refresh();

        // the boot that is still running starts its child now
        start();
        boot();

        expect(await refreshed).toBe(false);
        expect(children).toEqual([ARMED])
    });

    test('another reason with the same values is no change', async () => {
        const {children, custody, host} = createShell();

        host.receiver = {...DECLINED, origin: 'none', reason: 'no receiver on this host'};
        expect(await custody.refresh()).toBe(false);
        expect(children).toEqual([])
    });

    test('overlapping calls share one restart, and a change that lands behind it gets its own', async () => {
        const
            NEXT                      = {...SETTLED, base: 'http://host.docker.internal:3299'},
            {children, custody, host} = createShell({ready: () => {
                // the host moves its receiver just after the first new child has read it
                if (children.length === 1) {
                    host.receiver = NEXT;
                    custody.refresh()
                }
            }});

        host.receiver = SETTLED;

        const [first, second] = [custody.refresh(), custody.refresh()];

        expect(second).toBe(first);
        await first;
        expect(children.map(env => env.NEO_WAKE_RECEIVER_BASE)).toEqual([SETTLED.base, NEXT.base])
    });

    for (const step of ['stop', 'ready']) {
        test(`a restart that fails at "${step}" reaches the caller, and the next look tries again`, async () => {
            let fail = true;

            const {children, custody, host} = createShell({[step]: async () => {
                if (fail) throw new Error(`the Fleet failed at ${step}`)
            }});

            host.receiver = SETTLED;
            await expect(custody.refresh()).rejects.toThrow(`the Fleet failed at ${step}`);

            fail = false;
            expect(await custody.refresh()).toBe(true);
            expect(children.at(-1)).toEqual(ARMED);
            expect(await custody.refresh(), 'and then it is settled').toBe(false)
        })
    }

    test('a shell without a Fleet child of its own restarts nothing and reports nothing, until a boot starts one', async () => {
        const {children, custody, host, settled, start} = createShell({owned: false});

        host.receiver = SETTLED;
        expect(await custody.refresh()).toBe(false);
        expect(await custody.refresh()).toBe(false);
        expect(children).toEqual([]);
        expect(settled).toEqual(['launch-agent:false']);

        host.owned = true;
        start();
        expect(children).toEqual([ARMED]);
        expect(settled).toEqual(['launch-agent:false', 'launch-agent:true']);
        expect(await custody.refresh()).toBe(false)
    })
});
