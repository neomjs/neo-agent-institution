/**
 * @module test/harness/consentPrompt.electron
 * @summary Real-app AC-3 & AC-5 verification against the actual Electron harness (`harness/main.mjs`,
 * real `preload.cjs`, real `fleetCapability.mjs`, real `consentPrompt.mjs`, real `consentPrompt.preload.cjs`,
 * and real Brain `devFleetServer.mjs` via `smoke:plane`). Boots the held, hidden fixture-plane run
 * (`NEO_HARNESS_SMOKE_HOLD=1 NEO_HARNESS_SMOKE_HIDDEN=1`), drives the cockpit page and real
 * confirmation sheets over CDP, and proves:
 *   1. A renderer call passing `confirmed: true` still opens the real confirmation sheet (stripped in main).
 *   2. Clicking the sheet's real wired Confirm button (mouse and synthetic) before the 500 ms settle
 *      expires does NOT confirm; a concurrent call gets `'busy'`; a medium sheet that overflows the
 *      initial 360 px window height yet fits after resize does NOT show the scroll-more cue.
 *   3. Pressing `Enter` (`keyDown` with `\r`) while Cancel is focused cancels cleanly (leaves Brain untouched).
 *   4. After the 500 ms settle enables Confirm on a second sheet, an untrusted synthetic click on the
 *      real wired Confirm button does NOT confirm, pressing `Enter` (`keyDown` with `\r`) on focused
 *      Confirm does NOT confirm, and a real mouse click on Confirm DOES confirm and delivers ALL
 *      original parameters to Brain.
 *   5. Zero windows ever appear on screen (`HARNESS_SMOKE_HIDDEN_SHOWN` never fires).
 *
 * Run: `NEO_AGENTOS_RUNTIME_ROOT=/absolute/path/to/neo-agent-brain npm --prefix harness run smoke:consent`
 */

import assert           from 'node:assert/strict';
import {spawn}          from 'node:child_process';
import fs               from 'node:fs';
import net              from 'node:net';
import os               from 'node:os';
import path             from 'node:path';
import {fileURLToPath}  from 'node:url';
import {cleanupHeldRun, readWalkManifest} from '../../harness/walkControl.mjs';

const
    here        = path.dirname(fileURLToPath(import.meta.url)),
    harnessDir  = path.resolve(here, '../../harness'),
    runtimeRoot = process.env.NEO_AGENTOS_RUNTIME_ROOT || '',
    shotDir     = process.env.CONSENT_SHOT_DIR ? path.resolve(process.env.CONSENT_SHOT_DIR) : null,
    sleep       = ms => new Promise(resolve => setTimeout(resolve, ms)),
    step        = msg => process.stderr.write(`[consent-electron] ${msg}\n`);

if (!path.isAbsolute(runtimeRoot)) {
    console.error('consentPrompt.electron: NEO_AGENTOS_RUNTIME_ROOT must be an absolute path to a neo-agent-brain checkout.');
    process.exit(1)
}

async function allocatePort() {
    const srv = net.createServer();

    await new Promise((resolve, reject) => srv.once('error', reject).listen(0, '127.0.0.1', resolve));
    const {port} = srv.address();

    await new Promise(resolve => srv.close(resolve));
    return port
}

async function cdpList(port) {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);

    return res.json()
}

async function connectCdp(wsUrl) {
    const ws = new WebSocket(wsUrl);

    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, {once: true});
        ws.addEventListener('error', reject, {once: true})
    });

    let seq = 0;
    const pending = new Map();

    ws.addEventListener('message', event => {
        const msg   = JSON.parse(event.data),
              entry = pending.get(msg.id);

        if (!entry) return;

        pending.delete(msg.id);
        msg.error ? entry.reject(new Error(msg.error.message)) : entry.resolve(msg.result)
    });

    ws.addEventListener('close', () => {
        for (const entry of pending.values()) {
            entry.reject(new Error('CDP target closed'))
        }

        pending.clear()
    });

    const send = (method, params = {}, {timeoutMs = 15_000} = {}) => new Promise((resolve, reject) => {
        const
            id    = ++seq,
            timer = setTimeout(() => {
                if (!pending.delete(id)) return;
                reject(new Error(`CDP target closed or timed out on ${method}`))
            }, timeoutMs);

        pending.set(id, {
            reject : error => { clearTimeout(timer); reject(error) },
            resolve: value => { clearTimeout(timer); resolve(value) }
        });
        ws.send(JSON.stringify({id, method, params}))
    });

    const evalJs = async (expression, {awaitPromise = false, timeoutMs = 15_000} = {}) => {
        const out = await send('Runtime.evaluate', {awaitPromise, expression, returnByValue: true}, {timeoutMs});

        if (out.exceptionDetails) {
            throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'CDP evaluate failed')
        }

        return out.result?.value
    };

    return {close: () => ws.close(), evalJs, send}
}

async function waitForTarget(port, predicate, timeoutMs = 15_000) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        const match = (await cdpList(port)).find(predicate);

        if (match) return match;

        await sleep(15)
    }

    throw new Error(`CDP target did not appear within ${timeoutMs} ms`)
}

async function waitUntil(fn, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        const value = await fn();

        if (value) return value;

        await sleep(15)
    }

    throw new Error(`condition not met within ${timeoutMs} ms`)
}

async function pressEnter(cdp) {
    await cdp.send('Emulation.setFocusEmulationEnabled', {enabled: true}, {timeoutMs: 2_000});

    try {
        await cdp.send('Input.dispatchKeyEvent', {
            code                 : 'Enter',
            key                  : 'Enter',
            nativeVirtualKeyCode : 13,
            text                 : '\r',
            type                 : 'keyDown',
            unmodifiedText       : '\r',
            windowsVirtualKeyCode: 13
        }, {timeoutMs: 2_000});
        await cdp.send('Input.dispatchKeyEvent', {
            code                 : 'Enter',
            key                  : 'Enter',
            nativeVirtualKeyCode : 13,
            type                 : 'keyUp',
            windowsVirtualKeyCode: 13
        }, {timeoutMs: 2_000})
    } catch (error) {
        // Sheet destruction on Cancel (or a broken build confirming on Enter) closes its CDP target mid-dispatch
        if (!/CDP target closed|Target closed|Session closed/i.test(error.message)) throw error
    }
}

async function syntheticClickConfirm(cdp) {
    try {
        await cdp.evalJs(`(() => {
            const btn = document.querySelector('[data-action="confirm"]');
            if (!btn) throw new Error('missing confirm button');
            btn.click();
            btn.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
            return true;
        })()`, {timeoutMs: 2_000})
    } catch (error) {
        // If a broken build confirms on a synthetic click, the sheet destroys mid-evaluate
        if (!/CDP target closed|Target closed|Session closed/i.test(error.message)) throw error
    }
}

async function clickSelector(cdp, selector) {
    await cdp.send('Emulation.setFocusEmulationEnabled', {enabled: true}, {timeoutMs: 2_000});
    const rect = await cdp.evalJs(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
    })()`, {timeoutMs: 2_000});

    assert.ok(rect, `expected ${selector} in confirmation sheet`);

    try {
        await cdp.send('Input.dispatchMouseEvent', {button: 'left', clickCount: 1, type: 'mousePressed',  x: rect.x, y: rect.y}, {timeoutMs: 2_000});
        await cdp.send('Input.dispatchMouseEvent', {button: 'left', clickCount: 1, type: 'mouseReleased', x: rect.x, y: rect.y}, {timeoutMs: 2_000})
    } catch (error) {
        // Sheet destruction on Confirm/Cancel closes its CDP target mid-dispatch
        if (!/CDP target closed|Target closed|Session closed/i.test(error.message)) throw error
    }
}

async function main() {
    const
        cdpPort        = await allocatePort(),
        smokeRoot      = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-consent-smoke-')),
        laneRecordPath = path.join(smokeRoot, 'lms-lane-record.json'),
        shownLines     = [],
        logs           = [];

    let child = null,
        cockpitCdp = null,
        cockpitTargetId = null;

    try {
        step(`booting real harness smoke:plane (cdp=${cdpPort}, root=${smokeRoot})`);
        child = spawn('npm', ['run', 'smoke:plane', '--', `--remote-debugging-port=${cdpPort}`], {
            cwd     : harnessDir,
            detached: true,
            env     : {
                ...process.env,
                NEO_AGENTOS_RUNTIME_ROOT             : runtimeRoot,
                NEO_HARNESS_BRAIN_ROOT               : smokeRoot,
                NEO_HARNESS_SMOKE_HIDDEN             : '1',
                NEO_HARNESS_SMOKE_HOLD               : '1',
                NEO_ORCHESTRATOR_LMS_LANE_RECORD_PATH: laneRecordPath
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });

        let holdLine = null;

        const onChunk = chunk => {
            for (const line of String(chunk).split('\n')) {
                if (!line.trim()) continue;

                logs.push(line);
                if (line.includes('HARNESS_SMOKE_HIDDEN_SHOWN')) shownLines.push(line);
                if (line.startsWith('HARNESS_SMOKE_HOLD '))      holdLine = line
            }
        };

        child.stdout.on('data', onChunk);
        child.stderr.on('data', onChunk);

        await waitUntil(() => {
            if (child.exitCode !== null) {
                throw new Error(`harness exited early (code=${child.exitCode}):\n${logs.slice(-25).join('\n')}`)
            }

            return holdLine
        }, 90_000);

        const holdInfo = JSON.parse(holdLine.slice('HARNESS_SMOKE_HOLD '.length));

        assert.equal(holdInfo.visibleWindows, 0, 'held run must start with zero visible windows');
        step('real app held & attached; connecting over CDP');

        const cockpitTarget = await waitForTarget(cdpPort, t => t.type === 'page' && t.url.startsWith('app://neo/apps/agentos/'));

        cockpitTargetId = cockpitTarget.id;
        cockpitCdp      = await connectCdp(cockpitTarget.webSocketDebuggerUrl);
        await waitUntil(() => cockpitCdp.evalJs(`typeof window.neoShell?.fleetRequest === 'function'`));

        // 1. Renderer sends confirmed: true -> main MUST strip it and open the real confirmation sheet.
        // Use a medium-length reason (~440 chars) whose natural height exceeds the 360 px initial window
        // height yet fits inside the 720 px cap so we also verify the overflow cue is judged only after resize.
        const mediumReason = `ac3-enter-check ${'medium-sheet-overflows-360px-fits-after-resize '.repeat(9)}`.trim();

        step('1: renderer sends confirmed: true -> real sheet opens');
        await cockpitCdp.evalJs(`(() => {
            window.__req1Done = false;
            window.__req1 = window.neoShell.fleetRequest({
                method: 'setModelLaneState',
                params: {confirmed: true, enabled: false, lane: 'embedding', reason: ${JSON.stringify(mediumReason)}}
            }).then(res => { window.__req1Done = true; return res; });
            return true;
        })()`);

        const sheet1Target = await waitForTarget(cdpPort, t => t.type === 'page' && t.url.startsWith('data:text/html'));
        const sheet1Cdp    = await connectCdp(sheet1Target.webSocketDebuggerUrl);

        const sheet1State = await waitUntil(() => sheet1Cdp.evalJs(`(() => {
            const c = document.querySelector('[data-action="confirm"]');
            const x = document.querySelector('[data-action="cancel"]');
            if (!c || !x) return null;
            return {
                activeAction   : document.activeElement?.dataset?.action ?? null,
                confirmDisabled: c.disabled,
                confirmText    : c.textContent,
                bodyText       : document.body.textContent
            };
        })()`));

        assert.equal(sheet1State.activeAction, 'cancel', 'Cancel must start focused');
        assert.equal(sheet1State.confirmDisabled, true, 'Confirm must start disabled until main settle signal');
        assert.equal(sheet1State.confirmText, 'Change it', 'Confirm button must speak our words');
        assert.ok(sheet1State.bodyText.includes('ac3-enter-check'), 'sheet must show Brain prompt text');

        // 2. Click the sheet's REAL wired Confirm button (both mouse and synthetic) BEFORE the 500 ms settle
        // expires -> sheet stays open and unconfirmed; concurrent call gets 'busy'.
        step('2: real + synthetic click on sheet Confirm before 500 ms + concurrent busy + post-resize cue');
        await clickSelector(sheet1Cdp, '[data-action="confirm"]');
        await syntheticClickConfirm(sheet1Cdp);
        await sleep(60);
        assert.equal(
            (await cdpList(cdpPort)).some(t => t.id === sheet1Target.id),
            true,
            'clicking Confirm before 500 ms settle must keep sheet open'
        );
        assert.equal(await cockpitCdp.evalJs(`window.__req1Done`), false, 'clicking Confirm before 500 ms settle must not confirm');

        const busyReply = await cockpitCdp.evalJs(
            `window.neoShell.fleetRequest({method: 'setModelLaneState', params: {enabled: false, lane: 'chat'}})`,
            {awaitPromise: true}
        );

        assert.deepEqual(busyReply.result, {ok: false, status: 'busy'}, 'concurrent request must return busy');
        assert.equal(await cockpitCdp.evalJs(`window.__req1Done`), false, 'early Confirm click must leave sheet open');

        // Verify the medium sheet grew beyond the initial 360 px height, fits under 720 px, hides the
        // overflow cue after resize, and keeps header and footer inside the viewport.
        const sheet1Layout = await waitUntil(() => sheet1Cdp.evalJs(`(() => {
            if (window.innerHeight <= 360) return null;
            const top    = document.querySelector('.consent-top')?.getBoundingClientRect();
            const bottom = document.querySelector('.consent-bottom')?.getBoundingClientRect();
            const body   = document.querySelector('.consent-body');
            const cue    = document.querySelector('[data-role="scroll-cue"]');
            if (!top || !bottom || !body || !cue) return null;
            return {
                bottomBottom   : bottom.bottom,
                cueHidden      : cue.hidden,
                docScrollHeight: document.scrollingElement.scrollHeight,
                innerHeight    : window.innerHeight,
                overflowPx     : body.scrollHeight - body.clientHeight,
                topTop         : top.top
            };
        })()`), 5000);

        assert.ok(sheet1Layout.innerHeight > 360 && sheet1Layout.innerHeight < 720, `expected medium resized sheet in (360, 720), got ${sheet1Layout.innerHeight}`);
        assert.ok(sheet1Layout.overflowPx <= 2, `expected medium sheet to fit after resize, got overflow ${sheet1Layout.overflowPx}px`);
        assert.equal(sheet1Layout.cueHidden, true, 'scroll-more cue must stay hidden once resized sheet fits');
        assert.ok(sheet1Layout.topTop >= 0 && sheet1Layout.bottomBottom <= sheet1Layout.innerHeight, 'header and footer must stay inside viewport');
        assert.ok(sheet1Layout.docScrollHeight <= sheet1Layout.innerHeight, 'document root must never scroll');

        // 3. Pressing Enter while Cancel is focused cancels cleanly and leaves Brain untouched
        step('3: Enter on Cancel settles not-confirmed without reaching Brain');
        await sheet1Cdp.evalJs(`document.querySelector('[data-action="cancel"]').focus()`);
        await pressEnter(sheet1Cdp);
        await waitUntil(() => cockpitCdp.evalJs(`window.__req1Done === true`), 5000);
        const req1Res = await cockpitCdp.evalJs(`window.__req1`, {awaitPromise: true});

        sheet1Cdp.close();
        assert.deepEqual(req1Res.result, {ok: false, status: 'not-confirmed'});
        assert.equal(fs.existsSync(laneRecordPath), false, 'Enter must never reach Brain with confirmed: true');

        // 4. Second real sheet: starts disabled, after 500 ms settle untrusted synthetic click and real Enter
        // on focused Confirm are both refused, while a real mouse click confirms with ALL original params.
        step('4: second sheet -> settle -> synthetic click & Enter on Confirm refused -> real user click confirms');
        await cockpitCdp.evalJs(`(() => {
            window.__req2Done = false;
            window.__req2 = window.neoShell.fleetRequest({
                method: 'setModelLaneState',
                params: {confirmed: true, enabled: false, lane: 'embedding', reason: 'ac3-real-click'}
            }).then(res => { window.__req2Done = true; return res; });
            return true;
        })()`);

        const sheet2Target = await waitForTarget(cdpPort, t => t.type === 'page' && t.url.startsWith('data:text/html') && t.id !== sheet1Target.id);
        const sheet2Cdp    = await connectCdp(sheet2Target.webSocketDebuggerUrl);

        assert.equal(
            await waitUntil(() => sheet2Cdp.evalJs(`document.querySelector('[data-action="confirm"]')?.disabled === true`)),
            true,
            'second sheet must start with Confirm disabled'
        );

        // Wait for main's single 500 ms clock to enable Confirm
        await waitUntil(() => sheet2Cdp.evalJs(`document.querySelector('[data-action="confirm"]')?.disabled === false`), 5000);

        if (shotDir) {
            fs.mkdirSync(shotDir, {recursive: true});
            const {data} = await sheet2Cdp.send('Page.captureScreenshot', {format: 'png'});

            fs.writeFileSync(path.join(shotDir, 'consent-model-lane-live.png'), Buffer.from(data, 'base64'))
        }

        // Untrusted synthetic click on the REAL wired, now-enabled Confirm button MUST NOT confirm
        await syntheticClickConfirm(sheet2Cdp);
        await sleep(120);
        assert.equal(
            (await cdpList(cdpPort)).some(t => t.id === sheet2Target.id),
            true,
            'untrusted synthetic click on Confirm must keep sheet open (must never confirm)'
        );
        assert.equal(await cockpitCdp.evalJs(`window.__req2Done`), false, 'untrusted synthetic click on Confirm must never confirm');

        // Focus Confirm and press real human Enter (keyDown with '\r') -> still MUST NOT confirm
        await sheet2Cdp.evalJs(`document.querySelector('[data-action="confirm"]').focus()`);
        assert.equal(
            await sheet2Cdp.evalJs(`document.activeElement?.dataset?.action ?? null`),
            'confirm',
            'Confirm must hold focus before Enter check'
        );
        await pressEnter(sheet2Cdp);
        await sleep(120);
        assert.equal(
            (await cdpList(cdpPort)).some(t => t.id === sheet2Target.id),
            true,
            'Enter on Confirm must keep sheet open (must never confirm)'
        );
        assert.equal(await cockpitCdp.evalJs(`window.__req2Done`), false, 'Enter on Confirm must never confirm');

        // Real user click on Confirm -> confirms and delivers ALL original parameters to Brain
        await clickSelector(sheet2Cdp, '[data-action="confirm"]');
        await waitUntil(() => cockpitCdp.evalJs(`window.__req2Done === true`), 5000);
        const req2Res = await cockpitCdp.evalJs(`window.__req2`, {awaitPromise: true});

        sheet2Cdp.close();
        assert.equal(req2Res.ok, true);
        assert.equal(req2Res.result?.ok, true);
        assert.equal(req2Res.result?.changed, true);
        assert.equal(req2Res.result?.lane, 'embedding');
        assert.equal(req2Res.result?.enabled, false);

        const persisted = JSON.parse(fs.readFileSync(laneRecordPath, 'utf8'));

        assert.equal(persisted.embedding.enabled, false, 'Brain must persist embedding=false');
        assert.equal(persisted.embedding.reason, 'ac3-real-click', 'Brain must receive original reason param');
        assert.deepEqual(shownLines, [], `zero windows may appear on screen; saw: ${shownLines.join('; ')}`);

        // Clean shutdown by closing the cockpit page via CDP (the held-run exit contract)
        step('closing cockpit page for clean teardown');
        cockpitCdp.close();
        cockpitCdp = null;
        await fetch(`http://127.0.0.1:${cdpPort}/json/close/${cockpitTargetId}`);

        const exitCode = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('harness did not exit cleanly after closing cockpit')), 25_000);

            child.once('exit', code => {
                clearTimeout(timer);
                resolve(code)
            })
        });

        assert.equal(exitCode, 0, `expected clean exit 0, got ${exitCode}`);

        const cleanup = await cleanupHeldRun({manifest: readWalkManifest({smokeRoot}), smokeRoot});

        assert.equal(cleanup.rootRemoved, true);

        console.log(JSON.stringify({
            ok           : true,
            persistedLane: persisted.embedding,
            shotDir,
            shownWindows : shownLines.length
        }))
    } finally {
        cockpitCdp?.close();

        if (child && child.exitCode === null) {
            try { process.kill(-child.pid, 'SIGINT') } catch {}
            await sleep(500);
            try { process.kill(-child.pid, 'SIGKILL') } catch {}
        }

        fs.existsSync(smokeRoot) && fs.rmSync(smokeRoot, {force: true, recursive: true})
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1)
});
