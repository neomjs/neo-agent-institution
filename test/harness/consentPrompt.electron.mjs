/**
 * @module test/harness/consentPrompt.electron
 * @summary Hidden real-Electron verification of `harness/consentPrompt.mjs` + `harness/fleetCapability.mjs`
 * (AC-3, AC-4, AC-5, and AC-7 screenshot capture). Keeps every window off-screen via `app.dock.hide()`
 * and `keepWindowHidden`, asserts zero windows become visible, drives real IPC + Electron input events
 * from a cockpit page and the confirmation sheet, and optionally saves PNG captures when
 * `CONSENT_SHOT_DIR` is set.
 */

import assert                                       from 'node:assert/strict';
import fs                                           from 'node:fs';
import http                                         from 'node:http';
import path                                         from 'node:path';
import {fileURLToPath}                              from 'node:url';
import {app, BrowserWindow, ipcMain}                from 'electron';
import {createConsentPrompt}                        from '../../harness/consentPrompt.mjs';
import {createFleetCapability}                      from '../../harness/fleetCapability.mjs';
import {keepWindowHidden}                           from '../../harness/walkControl.mjs';
import {
    createFleetWireOffer,
    createFleetWireRequest,
    createFleetWireResponse,
    FLEET_WIRE_METHODS,
    FLEET_WIRE_RESPONSE_STATES,
    inspectFleetWireResponse
}                                                   from '../../node_modules/neo-agent-brain/src/fleet/contract/wire.mjs';

const
    here       = path.dirname(fileURLToPath(import.meta.url)),
    harnessDir = path.resolve(here, '../../harness'),
    shotDir    = process.env.CONSENT_SHOT_DIR ? path.resolve(process.env.CONSENT_SHOT_DIR) : null,
    bearer     = 'E'.repeat(43),
    shownWins  = [],
    step       = name => process.stderr.write(`[consent-electron] ${name}\n`);

setTimeout(() => {
    process.stderr.write('[consent-electron] TIMEOUT\n');
    app.exit(2)
}, 20_000).unref();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * @summary Creates a loopback mock Brain `/fleet` HTTP server that enforces `requiresConfirmation`
 * until main re-sends with `confirmed: true` and records every wire request received.
 * @param {Function} getScenario `(method, params) => {prompt, settled}`
 * @returns {Promise<{calls: Object[], close: Function, port: Number}>}
 */
async function startMockBrain(getScenario) {
    const
        calls  = [],
        server = http.createServer(async (req, res) => {
            const chunks = [];

            for await (const chunk of req) chunks.push(chunk);

            const
                body     = JSON.parse(Buffer.concat(chunks).toString('utf8')),
                scenario = getScenario(body.method, body.params),
                result   = body.params?.confirmed === true ? scenario.settled : scenario.prompt,
                envelope = createFleetWireResponse(FLEET_WIRE_RESPONSE_STATES.ok, {result});

            calls.push({method: body.method, params: body.params});
            res.writeHead(200, {'content-type': 'application/json'});
            res.end(JSON.stringify(envelope))
        });

    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));

    return {
        calls,
        close: () => new Promise(resolve => server.close(resolve)),
        port : server.address().port
    }
}

/**
 * @summary Waits for the next non-cockpit `BrowserWindow` created by `createConsentPrompt` to load.
 * @param {BrowserWindow} cockpit
 * @returns {Promise<BrowserWindow>}
 */
function waitForConsentWindow(cockpit) {
    return new Promise(resolve => {
        const onCreated = (event, win) => {
            if (win === cockpit) return;

            app.off('browser-window-created', onCreated);
            if (win.webContents.isLoading()) {
                win.webContents.once('did-finish-load', () => resolve(win))
            } else {
                resolve(win)
            }
        };

        app.on('browser-window-created', onCreated)
    })
}

/**
 * @summary Captures a native PNG of `win` when `CONSENT_SHOT_DIR` is configured.
 * @param {BrowserWindow} win
 * @param {String} name
 */
async function captureShot(win, name) {
    if (!shotDir) return;

    fs.mkdirSync(shotDir, {recursive: true});
    // Allow one paint frame after size/button state update before capture
    await sleep(80);
    const image = await win.webContents.capturePage();

    fs.writeFileSync(path.join(shotDir, name), image.toPNG())
}

/**
 * @summary Sends a real Electron mouse click at the center of `selector` inside `win`.
 * @param {BrowserWindow} win
 * @param {String} selector
 */
async function clickElement(win, selector) {
    const rect = await win.webContents.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2)};
    })()`);

    assert.ok(rect, `expected element ${selector} to exist`);
    win.webContents.sendInputEvent({button: 'left', clickCount: 1, type: 'mouseDown', x: rect.x, y: rect.y});
    win.webContents.sendInputEvent({button: 'left', clickCount: 1, type: 'mouseUp',   x: rect.x, y: rect.y})
}

/**
 * @summary Sends a real Electron key press (`Return`, `Escape`, etc.) to `win`.
 * @param {BrowserWindow} win
 * @param {String} keyCode
 */
function pressKey(win, keyCode) {
    win.webContents.sendInputEvent({keyCode, type: 'keyDown'});
    win.webContents.sendInputEvent({keyCode, type: 'keyUp'})
}

app.dock?.hide();
app.on('browser-window-created', (event, win) => {
    keepWindowHidden(win, shown => shownWins.push(shown.getTitle()))
});

const
    longTail    = 'END_OF_5000_CHAR_COMMAND_VERIFIED',
    longCommand = `git commit -m "[U+202E]release: ${'x'.repeat(5000 - longTail.length - 32)}${longTail}"`,
    scenarios   = {
        'req-enter': {
            prompt : {
                asked               : {
                    agentTitle         : 'Run deploy script',
                    command            : 'npm run deploy -- --dry-run',
                    details            : '{"env":"staging"}',
                    hasHiddenCharacters: false,
                    hiddenCodePoints   : [],
                    kind               : 'execute',
                    paths              : ['/workspace/scripts/deploy.sh'],
                    summary            : 'execute: npm run deploy -- --dry-run [/workspace/scripts/deploy.sh] (also: env)'
                },
                ok                  : false,
                option              : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-once'},
                reason              : 'confirmation-required',
                requestId           : 'req-enter',
                requiresConfirmation: true,
                seatId              : 'neo-gemini-julia',
                status              : 'confirmation-required'
            },
            settled: {decidedBy: 'local:@viewer', ok: true, optionId: 'allow-once', requestId: 'req-enter', seatId: 'neo-gemini-julia', status: 'answered'}
        },
        'req-short': {
            prompt : {
                asked               : {
                    agentTitle         : 'Check release status',
                    command            : 'git push origin agent/1429-consent-prompt',
                    details            : '{"remote":"origin","force":false}',
                    hasHiddenCharacters: false,
                    hiddenCodePoints   : [],
                    kind               : 'execute',
                    paths              : [],
                    summary            : 'execute: git push origin agent/1429-consent-prompt (also: remote, force)'
                },
                ok                  : false,
                option              : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-once'},
                reason              : 'confirmation-required',
                requestId           : 'req-short',
                requiresConfirmation: true,
                seatId              : 'neo-gemini-julia',
                status              : 'confirmation-required'
            },
            settled: {decidedBy: 'local:@viewer', ok: true, optionId: 'allow-once', requestId: 'req-short', seatId: 'neo-gemini-julia', status: 'answered'}
        },
        'req-long': {
            prompt : {
                asked               : {
                    command            : longCommand,
                    hasHiddenCharacters: true,
                    hiddenCodePoints   : ['U+202E'],
                    kind               : 'execute',
                    paths              : [],
                    summary            : `execute: ${longCommand}`
                },
                ok                  : false,
                option              : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-once'},
                reason              : 'confirmation-required',
                requestId           : 'req-long',
                requiresConfirmation: true,
                seatId              : 'neo-gemini-julia',
                status              : 'confirmation-required'
            },
            settled: {decidedBy: 'local:@viewer', ok: true, optionId: 'allow-once', requestId: 'req-long', seatId: 'neo-gemini-julia', status: 'answered'}
        },
        'mode-change': {
            prompt : {
                asked               : {
                    command            : 'neo-gemini-julia: Session Mode (mode) Default (default) -> Hands-off (hands_off) — Runs tools without asking for confirmation',
                    hasHiddenCharacters: false,
                    hiddenCodePoints   : [],
                    kind               : 'config_option',
                    paths              : [],
                    summary            : 'config_option: neo-gemini-julia: Session Mode (mode) Default (default) -> Hands-off (hands_off) — Runs tools without asking for confirmation'
                },
                ok                  : false,
                option              : {kind: 'config_option', name: 'Hands-off', optionId: 'mode'},
                optionId            : 'mode',
                reason              : 'oversight-confirmation-required',
                requiresConfirmation: true,
                seatId              : 'neo-gemini-julia',
                status              : 'confirmation-required',
                value               : 'hands_off'
            },
            settled: {ok: true, optionId: 'mode', seatId: 'neo-gemini-julia', status: 'applied', value: 'hands_off'}
        }
    };

async function main() {
    let brain, cockpit;

    try {
        brain = await startMockBrain((method, params) => {
            if (method === 'setSeatOption') return scenarios['mode-change'];
            return scenarios[params?.requestId]
        });

    const
        cockpitPreload = path.join(app.getPath('temp'), `consent-cockpit-preload-${process.pid}.cjs`),
        promptConsent  = createConsentPrompt({
            BrowserWindow,
            preloadPath: path.join(harnessDir, 'consentPrompt.preload.cjs')
        }),
        capability     = createFleetCapability({
            bearerToken        : bearer,
            confirmProvider    : promptConsent,
            createWireOffer    : createFleetWireOffer,
            createWireRequest  : createFleetWireRequest,
            createWireResponse : createFleetWireResponse,
            credentialMethods  : ['defineAgent', 'connectTenant', 'setPlaneCredential', 'replaceSeatCredential'],
            getBrain           : async () => ({fleetPort: brain.port, up: true}),
            inspectWireResponse: inspectFleetWireResponse,
            isTrustedSender    : event => event.sender === cockpit.webContents,
            responseStates     : FLEET_WIRE_RESPONSE_STATES,
            wireMethods        : FLEET_WIRE_METHODS
        });

    fs.writeFileSync(cockpitPreload, [
        "const {contextBridge, ipcRenderer} = require('electron');",
        "contextBridge.exposeInMainWorld('fleetRequest', req => ipcRenderer.invoke('fleet-request', req));"
    ].join('\n'));

    ipcMain.handle('fleet-request', capability.request);

    cockpit = new BrowserWindow({
        height        : 480,
        show          : false,
        title         : 'Consent Probe Cockpit',
        width         : 640,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration : false,
            preload         : cockpitPreload,
            sandbox         : true,
            webSecurity     : true
        }
    });

    await cockpit.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
        '<!doctype html><html><body><button id="fake-yes">Allow</button></body></html>'
    ));

    // 1. AC-3a: Page script calls fleetRequest with confirmed: true; Enter pressed while sheet opens -> NOT confirmed
    step('1: enter-on-open');
    const
        enterWinPromise = waitForConsentWindow(cockpit),
        enterReqPromise = cockpit.webContents.executeJavaScript(
            `window.fleetRequest({method: 'answerPermission', params: {confirmed: true, optionId: 'allow-once', requestId: 'req-enter'}})`
        ),
        enterWin        = await enterWinPromise;

    step('1b: enterWin loaded');
    enterWin.webContents.focus();
    await sleep(60);
    const activeActionOnOpen = await enterWin.webContents.executeJavaScript(`document.activeElement?.dataset?.action ?? null`);
    const confirmDisabledOnOpen = await enterWin.webContents.executeJavaScript(`document.querySelector('[data-action="confirm"]')?.disabled`);

    assert.equal(activeActionOnOpen, 'cancel', 'focus must start on Cancel');
    assert.equal(confirmDisabledOnOpen, true, 'Confirm must start disabled during 500 ms dwell pause');

    step('1c: press Return');
    pressKey(enterWin, 'Return');
    const enterRes = await enterReqPromise;

    step('1d: enterRes settled');
    assert.deepEqual(enterRes.result, {ok: false, status: 'not-confirmed'});
    assert.equal(brain.calls.length, 1);
    assert.equal(Object.hasOwn(brain.calls[0].params, 'confirmed'), false);

    // 2. AC-3b + AC-5 + AC-7 (short command): made-up cockpit click, concurrent busy call, early click, and Enter on Confirm all fail; real click after 500 ms succeeds
    step('2: short-command');
    const
        shortWinPromise = waitForConsentWindow(cockpit),
        shortReqPromise = cockpit.webContents.executeJavaScript(
            `window.fleetRequest({method: 'answerPermission', params: {confirmed: true, optionId: 'allow-once', requestId: 'req-short'}})`
        ),
        shortWin        = await shortWinPromise;

    step('2b: shortWin loaded');
    shortWin.webContents.focus();
    // Made-up click inside the cockpit cannot confirm the sheet
    await cockpit.webContents.executeJavaScript(`document.getElementById('fake-yes').click()`);
    // Concurrent second request while sheet is open gets busy and opens no second window
    const busyRes = await cockpit.webContents.executeJavaScript(
        `window.fleetRequest({method: 'answerPermission', params: {optionId: 'allow-once', requestId: 'req-enter'}})`
    );

    assert.deepEqual(busyRes.result, {ok: false, status: 'busy'});
    assert.equal(BrowserWindow.getAllWindows().length, 2, 'busy call must not open a second confirmation window');

    // Early click before 500 ms pause does not confirm
    step('2c: early click');
    await sleep(100);
    await clickElement(shortWin, '[data-action="confirm"]');
    await sleep(80);
    assert.equal(shortWin.isDestroyed(), false, 'early click during 500 ms pause must not settle');

    // Wait past 500 ms, capture ready sheet with Cancel focused + Confirm enabled, then test Enter on Confirm
    step('2d: wait 500ms + capture + Enter on Confirm');
    await sleep(540);
    const confirmEnabledAfterPause = await shortWin.webContents.executeJavaScript(`document.querySelector('[data-action="confirm"]')?.disabled`);

    assert.equal(confirmEnabledAfterPause, false, 'Confirm must enable after 500 ms pause');
    step('2e: capture short-command.png');
    await captureShot(shortWin, 'consent-short-command.png');

    await shortWin.webContents.executeJavaScript(`document.querySelector('[data-action="confirm"]').focus()`);
    pressKey(shortWin, 'Return');
    await sleep(80);
    assert.equal(shortWin.isDestroyed(), false, 'Enter on Confirm must never confirm');

    // Real click after the pause DOES confirm
    step('2f: real click Confirm');
    await clickElement(shortWin, '[data-action="confirm"]');
    const shortRes = await shortReqPromise;

    assert.equal(shortRes.result.ok, true);
    assert.equal(shortRes.result.status, 'answered');
    assert.equal(brain.calls.at(-1).params.confirmed, true);

    // 3. AC-4 + AC-7 (5,000-char command + direction-changing char): readable to the very end, scrollable, then Escape cancels
    step('3: long-command');
    const
        longWinPromise = waitForConsentWindow(cockpit),
        longReqPromise = cockpit.webContents.executeJavaScript(
            `window.fleetRequest({method: 'answerPermission', params: {optionId: 'allow-once', requestId: 'req-long'}})`
        ),
        longWin        = await longWinPromise;

    longWin.webContents.focus();
    await sleep(600);
    const longMetrics = await longWin.webContents.executeJavaScript(`(() => {
        const box = document.querySelector('[data-section="command"]');
        const warn = document.querySelector('.warning');
        box.scrollTop = box.scrollHeight;
        return {
            clientHeight : box.clientHeight,
            hasTail      : box.textContent.includes(${JSON.stringify(longTail)}),
            hasWarning   : Boolean(warn && warn.textContent.includes('U+202E')),
            length       : box.textContent.length,
            scrollHeight : box.scrollHeight,
            scrolledToEnd: box.scrollTop > 0
        };
    })()`);

    assert.ok(longMetrics.length >= 5000, `expected >= 5000 chars, got ${longMetrics.length}`);
    assert.equal(longMetrics.hasTail, true, '5000-char command must contain its final characters');
    assert.equal(longMetrics.hasWarning, true, 'direction-changing U+202E must trigger warning');
    assert.ok(longMetrics.scrollHeight > longMetrics.clientHeight, '5000-char command box must scroll');
    assert.equal(longMetrics.scrolledToEnd, true, 'command box must scroll to the end');

    // Reset scroll to top for legible top-of-sheet capture (showing warning + start + scrollbar)
    await longWin.webContents.executeJavaScript(`document.querySelector('[data-section="command"]').scrollTop = 0`);
    step('3b: capture long-command.png');
    await captureShot(longWin, 'consent-long-command.png');

    pressKey(longWin, 'Escape');
    const longRes = await longReqPromise;

    assert.deepEqual(longRes.result, {ok: false, status: 'not-confirmed'});

    // 4. AC-7 (mode change via setSeatOption)
    step('4: mode-change');
    const
        modeWinPromise = waitForConsentWindow(cockpit),
        modeReqPromise = cockpit.webContents.executeJavaScript(
            `window.fleetRequest({method: 'setSeatOption', params: {confirmed: true, optionId: 'mode', seatId: 'neo-gemini-julia', value: 'hands_off'}})`
        ),
        modeWin        = await modeWinPromise;

    modeWin.webContents.focus();
    await sleep(600);
    step('4b: capture mode-change.png');
    await captureShot(modeWin, 'consent-mode-change.png');

    await clickElement(modeWin, '[data-action="confirm"]');
    const modeRes = await modeReqPromise;

    assert.equal(modeRes.result.ok, true);
    assert.equal(modeRes.result.status, 'applied');
    assert.equal(brain.calls.at(-1).method, 'setSeatOption');
    assert.equal(brain.calls.at(-1).params.confirmed, true);

    // Zero windows ever became visible on screen!
    assert.deepEqual(shownWins, [], `expected zero visible windows, saw: ${shownWins.join(', ')}`);

    fs.rmSync(cockpitPreload, {force: true});
    console.log(JSON.stringify({
        brainCalls  : brain.calls.length,
        longMetrics,
        ok          : true,
        shotDir,
        shownWindows: shownWins.length
    }));
        cockpit.destroy();
        await brain.close();
        app.exit(0)
    } catch (error) {
        console.error(error);
        cockpit && !cockpit.isDestroyed() && cockpit.destroy();
        brain && await brain.close();
        app.exit(1)
    }
}

app.whenReady().then(main, error => {
    console.error(error);
    app.exit(1)
});
