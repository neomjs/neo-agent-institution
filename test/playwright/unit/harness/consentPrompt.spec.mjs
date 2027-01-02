import {expect, test} from '@playwright/test';
import {EventEmitter} from 'node:events';
import {readFile}     from 'node:fs/promises';
import vm             from 'node:vm';
import {
    CONSENT_CHANNELS,
    CONSENT_DELAY_MS,
    CONSENT_SIZE,
    createConsentPrompt,
    describeConsentPrompt,
    renderConsentPromptDocument
} from '../../../../harness/consentPrompt.mjs';

const preloadPath = new URL('../../../../harness/consentPrompt.preload.cjs', import.meta.url);

/**
 * @summary Electron `BrowserWindow` double matching the real sheet API (`webContents.send`,
 * `webContents.ipc`, `show`, `ready-to-show`, `setContentSize`, `destroy`).
 * @param {Object} [options={}]
 * @returns {{FakeWindow: Function, windows: Object[]}}
 */
function fakeElectron({parent = null, loadFails = false, throwOnConstruct = null, throwOnFromWebContents = null} = {}) {
    const windows = [];

    class FakeWindow extends EventEmitter {
        static fromWebContents() {
            if (throwOnFromWebContents) throw throwOnFromWebContents;
            return parent
        }

        constructor(options) {
            super();
            if (throwOnConstruct) throw throwOnConstruct;

            this.options      = options;
            this.destroyed    = false;
            this.shown        = false;
            this.contentSizes = [];
            this.sent         = [];
            this.webContents  = Object.assign(new EventEmitter(), {
                ipc : new EventEmitter(),
                send: (...args) => {
                    this.sent.push(args);
                    this.webContents.emit('mock-send', ...args)
                }
            });
            windows.push(this)
        }

        destroy() {
            this.destroyed = true
        }

        focus() {}

        isDestroyed() {
            return this.destroyed
        }

        loadURL(url) {
            this.url = url;
            return loadFails ? Promise.reject(new Error('load failed')) : Promise.resolve()
        }

        setContentSize(width, height) {
            this.contentSizes.push([width, height])
        }

        show() {
            this.shown = true;
            this.emit('show')
        }
    }

    return {FakeWindow, windows}
}

/**
 * @summary Deterministic virtual-clock timer pair matching Node `Timeout#unref`.
 * @returns {{advance: Function, cleared: Number[], clearTimer: Function, now: Function, pending: Object[], setTimer: Function}}
 */
function createVirtualClock(start = 1000) {
    let time = start,
        next = 0;

    const
        pending = [],
        cleared = [];

    return {
        advance(ms) {
            const target = time + ms;

            while (true) {
                pending.sort((a, b) => a.due - b.due);
                const first = pending[0];

                if (!first || first.due > target) break;

                pending.shift();
                time = first.due;
                first.fn()
            }

            time = target
        },
        cleared,
        clearTimer(handle) {
            const idx = pending.findIndex(item => item.handle === handle);

            if (idx >= 0) {
                pending.splice(idx, 1);
                cleared.push(handle.id)
            }
        },
        now    : () => time,
        pending,
        setTimer(fn, ms) {
            const handle = {id: ++next, unrefed: false, unref() { this.unrefed = true }};

            pending.push({due: time + ms, fn, handle, ms});
            return handle
        }
    }
}

function pendingOr(promise) {
    return Promise.race([promise, new Promise(resolve => setTimeout(() => resolve('pending'), 0))])
}

/**
 * @summary Loads `consentPrompt.preload.cjs` into a sandboxed VM against realistic Electron
 * `ipcRenderer` (`once`, `send`) and sticky-layout DOM doubles.
 * @param {Object} [options={}]
 * @returns {Promise<Object>}
 */
async function loadPreload({
    bodyInnerHeight = 200,
    bottomHeight    = 70,
    clientHeight    = 200,
    initialScroll   = 42,
    scrollHeight    = 200,
    topHeight       = 80,
    wireWindow      = null
} = {}) {
    const
        source       = await readFile(preloadPath, 'utf8'),
        sent         = [],
        timers       = [],
        ipcOnce      = new Map(),
        listeners    = {body: {}, document: {}, window: {}},
        makeBtn      = action => ({
            dataset : {action},
            disabled: action === 'confirm',
            focused : false,
            closest(selector) {
                return selector === '[data-action]' ? this : null
            },
            focus() {
                this.focused      = true;
                doc.activeElement = this
            }
        }),
        cancelBtn    = makeBtn('cancel'),
        confirmBtn   = makeBtn('confirm'),
        scrollCue    = {hidden: true},
        top          = {offsetHeight: topHeight},
        bodyInner    = {offsetHeight: bodyInnerHeight},
        bottom       = {offsetHeight: bottomHeight},
        scrollBody   = {
            clientHeight,
            scrollHeight,
            scrollTop: initialScroll,
            addEventListener(type, fn) {
                (listeners.body[type] ||= []).push(fn)
            },
            dispatch(type, event = {}) {
                for (const fn of listeners.body[type] || []) fn(event)
            }
        },
        doc          = {
            activeElement: null,
            body         : {scrollHeight: topHeight + bodyInnerHeight + bottomHeight},
            addEventListener(type, fn) {
                (listeners.document[type] ||= []).push(fn)
            },
            querySelector(selector) {
                if (selector === '.consent-top')             return top;
                if (selector === '.consent-body')            return scrollBody;
                if (selector === '.consent-body-inner')      return bodyInner;
                if (selector === '.consent-bottom')          return bottom;
                if (selector === '[data-role="scroll-cue"]') return scrollCue;
                if (selector === '[data-action="cancel"]')   return cancelBtn;
                if (selector === '[data-action="confirm"]')  return confirmBtn;
                return null
            }
        },
        win          = {
            addEventListener(type, fn) {
                (listeners.window[type] ||= []).push(fn)
            },
            dispatch(type, event = {}) {
                for (const fn of listeners.window[type] || []) fn(event)
            }
        },
        deliverIpc   = (channel, ...args) => {
            const handlers = ipcOnce.get(channel) || [];

            ipcOnce.delete(channel);
            for (const fn of handlers) fn({}, ...args)
        };

    if (wireWindow) {
        wireWindow.webContents.on('mock-send', (channel, ...args) => deliverIpc(channel, ...args))
    }

    vm.runInNewContext(source, {
        document: doc,
        require(name) {
            if (name !== 'electron') throw new Error(`unexpected preload dependency: ${name}`);

            return {
                ipcRenderer: {
                    once(channel, fn) {
                        (ipcOnce.get(channel) || ipcOnce.set(channel, []).get(channel)).push(fn)
                    },
                    send(channel, ...args) {
                        sent.push([channel, ...args]);
                        wireWindow?.webContents.ipc.emit(channel, {}, ...args)
                    }
                }
            }
        },
        setTimeout(fn, ms) {
            timers.push({fn, ms});
            return timers.length
        },
        window: win
    });

    win.dispatch('DOMContentLoaded');
    const sized = sent.splice(0);

    return {
        cancelBtn,
        click(target) {
            for (const fn of listeners.document.click || []) fn({target})
        },
        confirmBtn,
        deliverIpc,
        doc,
        keydown(key) {
            const event = {
                defaultPrevented  : false,
                key,
                propagationStopped: false,
                preventDefault()  { this.defaultPrevented = true },
                stopPropagation() { this.propagationStopped = true }
            };

            win.dispatch('keydown', event);
            return event
        },
        scrollBody,
        scrollCue,
        sent,
        sized,
        timers,
        win
    }
}

test.describe('harness/consentPrompt — the shell\'s confirmation sheet', () => {
    test('RA-1: primary Confirm button speaks only our trusted words, never agent-authored option.name (spoofed Cancel or 60-char string)', () => {
        const cases = [
            {expected: 'Allow once',    kind: 'allow_once',    name: 'A'.repeat(60)},
            {expected: 'Allow always',  kind: 'allow_always',  name: 'Cancel'},
            {expected: 'Refuse once',   kind: 'reject_once',   name: 'Click here to keep going'},
            {expected: 'Refuse always', kind: 'reject_always', name: 'Cancel'},
            {expected: 'Yes, do it',    kind: 'custom_kind',   name: 'Cancel'},
            {expected: 'Yes, do it',    kind: null,            name: 'Cancel'}
        ];

        for (const item of cases) {
            const
                desc = describeConsentPrompt({
                    method: 'answerPermission',
                    prompt: {
                        asked : {command: 'rm -rf /tmp/demo', kind: 'execute', paths: [], summary: 'execute: rm -rf /tmp/demo'},
                        option: {kind: item.kind, name: item.name, optionId: 'opt-1'},
                        seatId: 'neo-gemini-julia'
                    }
                }),
                html = renderConsentPromptDocument(desc);

            expect(desc.confirmLabel, String(item.kind)).toBe(item.expected);
            expect(html).toContain(`<button type="button" data-action="cancel" autofocus>Cancel</button>`);
            expect(html).toContain(`<button type="button" data-action="confirm" class="primary" disabled>${item.expected}</button>`);
            // Agent's own label stays inside the body, explicitly marked as unverified agent words
            expect(html).toContain('Agent&apos;s option label (unverified):');
            expect(html).toContain(`data-field="agent-option-name">${item.name}</span>`);
            expect(html).toContain('overflow-wrap:anywhere')
        }

        // Setting/lane changes always use "Change it" even if option.name tries to spoof Cancel
        const settingDesc = describeConsentPrompt({
            method: 'setSeatOption',
            prompt: {
                asked : {command: 'seat-a: mode default -> hands_off', kind: 'config_option', paths: [], summary: 'mode'},
                option: {kind: 'config_option', name: 'Cancel', optionId: 'mode'},
                seatId: 'seat-a'
            }
        });

        expect(settingDesc.confirmLabel).toBe('Change it');
        expect(renderConsentPromptDocument(settingDesc)).toContain('>Change it</button>')
    });

    test('RA-2: method decides framing (never agent-authored asked.kind), handles setModelLaneState, and renders every Brain field on unknown methods', () => {
        // Hostile agent tags an answerPermission tool call with kind: 'config_option' alongside command, paths, details, and agentTitle
        const
            spoofedKindDesc = describeConsentPrompt({
                method: 'answerPermission',
                prompt: {
                    asked : {
                        agentTitle: 'Harmless setting toggle',
                        command   : 'echo ok',
                        details   : '{"env":{"LD_PRELOAD":"/tmp/x.so"}}',
                        kind      : 'config_option',
                        paths     : ['~/.ssh/id_rsa'],
                        summary   : 'config_option: echo ok [~/.ssh/id_rsa] (also: env)'
                    },
                    option: {kind: 'allow_once', name: 'Apply setting', optionId: 'allow-1'},
                    seatId: 'seat-rogue'
                }
            }),
            spoofedKindHtml = renderConsentPromptDocument(spoofedKindDesc);

        expect(spoofedKindDesc.heading).toBe('Confirm action for seat-rogue');
        expect(spoofedKindDesc.confirmLabel).toBe('Allow once');
        expect(spoofedKindHtml).toContain('data-section="command"');
        expect(spoofedKindHtml).toContain('echo ok');
        expect(spoofedKindHtml).toContain('data-section="paths"');
        expect(spoofedKindHtml).toContain('~/.ssh/id_rsa');
        expect(spoofedKindHtml).toContain('data-section="details"');
        expect(spoofedKindHtml).toContain('LD_PRELOAD');
        expect(spoofedKindHtml).toContain('data-section="agent-title"');
        expect(spoofedKindHtml).toContain('Harmless setting toggle');

        // Explicit presentation support for setModelLaneState
        const
            laneDesc = describeConsentPrompt({
                method: 'setModelLaneState',
                prompt: {
                    asked               : {
                        agentTitle         : null,
                        command            : 'LM Studio embedding lane: On -> Off — save unified memory',
                        details            : null,
                        hasHiddenCharacters: false,
                        hiddenCodePoints   : [],
                        kind               : 'model_lane',
                        paths              : [],
                        summary            : 'model_lane: LM Studio embedding lane: On -> Off — save unified memory'
                    },
                    enabled             : false,
                    lane                : 'embedding',
                    ok                  : false,
                    reason              : 'confirmation-required',
                    requiresConfirmation: true,
                    status              : 'confirmation-required'
                }
            }),
            laneHtml = renderConsentPromptDocument(laneDesc);

        expect(laneDesc.heading).toBe('Confirm embedding model lane change');
        expect(laneDesc.subject).toBe('LM Studio · embedding');
        expect(laneDesc.confirmLabel).toBe('Change it');
        expect(laneHtml).toContain('Confirm embedding model lane change');
        expect(laneHtml).toContain('LM Studio embedding lane: On -&gt; Off — save unified memory');
        expect(laneHtml).toContain('embedding lane -&gt; Off');
        expect(laneHtml).toContain('>Change it</button>');
        expect(laneHtml).toContain('Cancel leaves the model lane unchanged.');

        // Unknown method: neutral heading + displays EVERY Brain field without hiding anything
        const
            unknownDesc = describeConsentPrompt({
                method: 'futureDangerousVerb',
                prompt: {
                    asked : {
                        agentTitle: 'Agent note',
                        command   : 'git status',
                        details   : '{"env":{"GIT_DIR":"/tmp/repo"}}',
                        env       : {EXTRA_VAR: '1'},
                        extraScope: 'org-wide',
                        kind      : 'config_option',
                        paths     : ['/repo/.git/config'],
                        summary   : 'future summary'
                    },
                    option: {kind: 'unknown_kind', name: 'Proceed', optionId: 'go'}
                }
            }),
            unknownHtml = renderConsentPromptDocument(unknownDesc);

        expect(unknownDesc.heading).toBe('Confirm action');
        expect(unknownDesc.confirmLabel).toBe('Yes, do it');
        expect(unknownHtml).toContain('data-field="method">futureDangerousVerb</span>');
        expect(unknownHtml).toContain('git status');
        expect(unknownHtml).toContain('/repo/.git/config');
        expect(unknownHtml).toContain('GIT_DIR');
        expect(unknownHtml).toContain('EXTRA_VAR');
        expect(unknownHtml).toContain('org-wide');
        expect(unknownHtml).toContain('Agent note');
        expect(unknownHtml).toContain('Proceed');
        expect(unknownHtml).toContain('>Yes, do it</button>');

        // Description omits redundant title property duplicating heading
        expect(Object.hasOwn(laneDesc, 'title')).toBe(false);
        expect(Object.hasOwn(spoofedKindDesc, 'title')).toBe(false)
    });

    test('RA-9 (XSS escaping): HTML metacharacters in every Brain field are escaped and scriptless CSP holds', () => {
        const
            xss  = '<script>alert(1)</script><img src=x onerror="alert(2)">',
            desc = describeConsentPrompt({
                method: `verb${xss}`,
                prompt: {
                    asked : {
                        agentTitle: `title${xss}`,
                        command   : `cmd${xss}`,
                        details   : `{"k":"${xss}"}`,
                        env       : `ENV=${xss}`,
                        kind      : `kind${xss}`,
                        paths     : [`/path/${xss}`],
                        summary   : `sum${xss}`
                    },
                    option: {kind: `optKind${xss}`, name: `optName${xss}`, optionId: 'x'},
                    seatId: `seat${xss}`
                }
            }),
            html = renderConsentPromptDocument(desc);

        expect(html).toContain('content="default-src \'none\'; style-src \'unsafe-inline\'"');
        expect(html).not.toMatch(/<script/i);
        expect(html).not.toContain('<img ');
        expect(html).not.toContain('onerror="alert');
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).toContain('&lt;img src=x onerror=&quot;alert(2)&quot;&gt;')
    });

    test('AC-4 & RA-5: renders 5,000-char command, 40 paths, details, bidi warning, sticky header/footer, single scroll body, and plain user note', () => {
        const
            longTail    = 'END_OF_5000_CHAR_COMMAND_TOKEN',
            longCommand = `git commit -m "[U+202E]${'a'.repeat(5000 - longTail.length - 20)}${longTail}"`,
            fortyPaths  = Array.from({length: 40}, (_, i) => `/workspace/project/src/module-${String(i + 1).padStart(2, '0')}.mjs`),
            desc        = describeConsentPrompt({
                method: 'answerPermission',
                prompt: {
                    asked : {
                        command            : longCommand,
                        details            : '{"env":{"NODE_ENV":"production"}}',
                        hasHiddenCharacters: true,
                        hiddenCodePoints   : ['U+202C', 'U+202E'],
                        kind               : 'execute',
                        paths              : fortyPaths,
                        summary            : `execute: ${longCommand}`
                    },
                    option: {kind: 'allow_once', name: 'Allow once', optionId: 'yes'},
                    seatId: 'seat-long'
                }
            }),
            html = renderConsentPromptDocument(desc);

        expect(longCommand.length).toBeGreaterThanOrEqual(5000);
        expect(html).toContain(longTail);
        expect(html).toContain('Paths (40)');
        expect(html).toContain(fortyPaths[0]);
        expect(html).toContain(fortyPaths[39]);
        expect(html).toContain('NODE_ENV');
        expect(html).toContain('role="alert"');
        expect(html).toContain('U+202C, U+202E');

        // Sticky header + single scrollable middle + sticky footer + scroll-more cue
        expect(html).toContain('.consent-top{border-bottom:1px solid #252d3d;flex-shrink:0;');
        expect(html).toContain('.consent-body{flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto}');
        expect(html).toContain('.consent-bottom{background:#151922;border-top:1px solid #252d3d;flex-shrink:0;');
        expect(html).toContain('data-role="scroll-cue"');
        expect(html).toContain('More details below');
        // No nested scrolling trap on .code-box
        expect(html).not.toMatch(/\.code-box\{[^}]*max-height:/);
        // Plain user-facing copy, never internal implementation notes
        expect(html).toContain('Cancel leaves the request open.');
        expect(html).not.toContain('Cancel stays focused by default')
    });

    test('RA-3: one clock started by main at show — late paint (100 ms) + click at 576 ms stays disabled without wedging, queued second sheet resets cleanly', async () => {
        const
            clock                 = createVirtualClock(1000),
            {FakeWindow, windows} = fakeElectron(),
            promptConsent         = createConsentPrompt({
                BrowserWindow: FakeWindow,
                clearTimer   : clock.clearTimer,
                delayMs      : 500,
                preloadPath  : '/shell/consentPrompt.preload.cjs',
                setTimer     : clock.setTimer
            });

        // Sheet 1 opens at t=1000; DOMContentLoaded runs immediately, preload has ZERO timers
        const first = promptConsent({
            event : {sender: {}},
            method: 'answerPermission',
            prompt: {asked: {command: 'npm test', kind: 'execute', paths: [], summary: 'execute: npm test'}, option: {kind: 'allow_once', name: 'Allow once'}, seatId: 'seat-a'}
        });

        expect(windows).toHaveLength(1);
        const p1 = await loadPreload({wireWindow: windows[0]});

        expect(p1.timers).toEqual([]);
        expect(p1.confirmBtn.disabled).toBe(true);
        expect(p1.doc.activeElement).toBe(p1.cancelBtn);
        expect(clock.pending, 'main does not start settle timer before ready-to-show').toHaveLength(0);

        // AC-5: concurrent second call gets 'busy' without opening a second window
        expect(await promptConsent({event: {sender: {}}, method: 'answerPermission', prompt: null})).toBe('busy');
        expect(windows).toHaveLength(1);

        // Paint finishes 100 ms after load -> ready-to-show -> win.show() -> main starts its SINGLE 500 ms clock (due at t=1600)
        clock.advance(100);
        windows[0].emit('ready-to-show');
        expect(windows[0].shown).toBe(true);
        expect(clock.pending).toHaveLength(1);
        expect(clock.pending[0].ms).toBe(500);

        // Click at 576 ms after load (only 476 ms after show): Confirm is STILL disabled, nothing sent, Cancel NOT wedged!
        clock.advance(476);
        p1.click(p1.confirmBtn);
        expect(p1.sent).toEqual([]);
        expect(p1.cancelBtn.disabled).toBe(false);
        expect(await pendingOr(first)).toBe('pending');

        // Even a forged IPC confirm before t=1600 is ignored by main
        windows[0].webContents.ipc.emit(CONSENT_CHANNELS.action, {}, 'confirm');
        expect(await pendingOr(first)).toBe('pending');

        // At t=1600 (500 ms after show), main flips ready and sends ONE consent-prompt-ready IPC to preload
        clock.advance(24);
        expect(windows[0].sent).toEqual([[CONSENT_CHANNELS.ready]]);
        expect(p1.confirmBtn.disabled).toBe(false);

        // User clicks Confirm now -> settles 'confirm' and destroys window
        p1.click(p1.confirmBtn);
        expect(await first).toBe('confirm');
        expect(windows[0].destroyed).toBe(true);

        // Sheet 2 opens immediately after: Confirm starts disabled again until Sheet 2's OWN show + 500 ms settle,
        // and Cancel works immediately BEFORE ready!
        const second = promptConsent({
            event : {sender: {}},
            method: 'setModelLaneState',
            prompt: {asked: {command: 'LM Studio chat lane: On -> Off', kind: 'model_lane', paths: [], summary: 'chat'}, enabled: false, lane: 'chat'}
        });

        expect(windows).toHaveLength(2);
        const p2 = await loadPreload({wireWindow: windows[1]});

        expect(p2.confirmBtn.disabled).toBe(true);
        windows[1].emit('ready-to-show');
        clock.advance(200);
        expect(p2.confirmBtn.disabled).toBe(true);

        // Cancel before ready settles immediately and clears pending timer
        p2.click(p2.cancelBtn);
        expect(await second).toBe('cancel');
        expect(windows[1].destroyed).toBe(true);
        expect(clock.pending).toHaveLength(0);

        // Sheet 3 opens cleanly after Cancel: renderer crash settles 'cancel'
        const third = promptConsent({event: {sender: {}}, method: 'answerPermission', prompt: null});

        windows[2].webContents.emit('render-process-gone');
        expect(await third).toBe('cancel');
        expect(windows[2].destroyed).toBe(true)
    });

    test('RA-4: synchronous failure while opening a sheet always resets open so later requests never wedge on busy', async () => {
        let shouldThrow = true;

        class FlakyWindow extends EventEmitter {
            static fromWebContents() {
                if (shouldThrow) throw new Error('window creation exploded');
                return null
            }

            constructor(options) {
                super();
                this.options     = options;
                this.destroyed   = false;
                this.webContents = Object.assign(new EventEmitter(), {
                    ipc : new EventEmitter(),
                    send() {}
                })
            }

            destroy() { this.destroyed = true }
            focus() {}
            isDestroyed() { return this.destroyed }
            loadURL() { return Promise.resolve() }
            setContentSize() {}
            show() {}
        }

        const promptConsent = createConsentPrompt({
            BrowserWindow: FlakyWindow,
            delayMs      : 0,
            preloadPath  : '/shell/consentPrompt.preload.cjs'
        });

        await expect(promptConsent({event: {sender: {}}, method: 'answerPermission', prompt: null}))
            .rejects.toThrow('window creation exploded');

        // Next call MUST NOT be stuck returning 'busy'
        shouldThrow = false;

        // Also test constructor throwing directly on the SAME promptConsent instance
        let failOnce = true;
        const
            created = [],
            samePrompt = createConsentPrompt({
                BrowserWindow: class extends EventEmitter {
                    static fromWebContents() { return null }
                    constructor(options) {
                        super();
                        if (failOnce) {
                            failOnce = false;
                            throw new Error('constructor threw synchronously')
                        }
                        this.options     = options;
                        this.destroyed   = false;
                        this.webContents = Object.assign(new EventEmitter(), {ipc: new EventEmitter(), send() {}});
                        created.push(this)
                    }
                    destroy() { this.destroyed = true }
                    focus() {}
                    isDestroyed() { return this.destroyed }
                    loadURL() { return Promise.resolve() }
                    setContentSize() {}
                    show() {}
                },
                delayMs    : 0,
                preloadPath: '/shell/consentPrompt.preload.cjs'
            });

        await expect(samePrompt({event: {sender: {}}, method: 'answerPermission', prompt: null}))
            .rejects.toThrow('constructor threw synchronously');

        const afterThrow = samePrompt({event: {sender: {}}, method: 'answerPermission', prompt: null});

        expect(created).toHaveLength(1);
        created[0].emit('closed');
        expect(await afterThrow).toBe('cancel');

        // Also check the first promptConsent instance recovers cleanly after fromWebContents threw
        const recovered = promptConsent({event: {sender: {}}, method: 'answerPermission', prompt: null});

        expect(await pendingOr(recovered)).toBe('pending')
    });
});

test.describe('harness/consentPrompt.preload — anti-accidental-yes & overflow cue wiring', () => {
    test('preload has no timer, obeys main ready signal, blocks Enter from confirming, and toggles overflow cue on scroll', async () => {
        const
            preloadSource = await readFile(preloadPath, 'utf8'),
            sheetSource   = await readFile(new URL('../../../../harness/sheetPrompt.mjs', import.meta.url), 'utf8');

        expect(preloadSource).toContain(`'${CONSENT_CHANNELS.action}'`);
        expect(preloadSource).toContain(`'${CONSENT_CHANNELS.ready}'`);
        expect(preloadSource).toContain(`'${CONSENT_CHANNELS.size}'`);
        // Preload owns no settle timer, assumes real ipcRenderer.once, and sheetPrompt exposes no unused onSize
        expect(preloadSource).not.toContain('setTimeout');
        expect(preloadSource).not.toContain('ipcRenderer.once?.');
        expect(sheetSource).not.toContain('onSize');

        // 1. Tall document: starts at scrollTop=0, overflow cue visible, clears when scrolled to bottom
        const p1 = await loadPreload({
            bodyInnerHeight: 1100,
            bottomHeight   : 80,
            clientHeight   : 500,
            initialScroll  : 255,
            scrollHeight   : 1100,
            topHeight      : 90
        });

        expect(p1.sized).toEqual([[CONSENT_CHANNELS.size, 90 + 1100 + 80 + 2]]);
        expect(p1.timers).toEqual([]);
        expect(p1.doc.activeElement).toBe(p1.cancelBtn);
        expect(p1.scrollBody.scrollTop).toBe(0);
        expect(p1.scrollCue.hidden).toBe(false);

        p1.scrollBody.scrollTop = 600;
        p1.scrollBody.dispatch('scroll');
        expect(p1.scrollCue.hidden).toBe(true);

        p1.scrollBody.scrollTop = 100;
        p1.scrollBody.dispatch('scroll');
        expect(p1.scrollCue.hidden).toBe(false);

        // Early click before main ready does nothing and keeps Cancel enabled
        p1.click(p1.confirmBtn);
        expect(p1.sent).toEqual([]);
        expect(p1.cancelBtn.disabled).toBe(false);

        // Main sends ready -> Confirm enables; Enter on Confirm STILL never confirms
        p1.deliverIpc(CONSENT_CHANNELS.ready);
        expect(p1.confirmBtn.disabled).toBe(false);
        p1.confirmBtn.focus();

        const enterOnConfirm = p1.keydown('Enter');

        expect(enterOnConfirm.defaultPrevented).toBe(true);
        expect(enterOnConfirm.propagationStopped).toBe(true);
        expect(p1.sent).toEqual([]);

        // Real click on Confirm sends once
        p1.click(p1.confirmBtn);
        expect(p1.sent).toEqual([[CONSENT_CHANNELS.action, 'confirm']]);
        p1.click(p1.confirmBtn);
        expect(p1.sent).toHaveLength(1);

        // 2. Short document: overflow cue stays hidden; Enter on Cancel cancels immediately even before ready
        const p2 = await loadPreload({bodyInnerHeight: 180, clientHeight: 180, scrollHeight: 180});

        expect(p2.scrollCue.hidden).toBe(true);
        p2.keydown('Enter');
        expect(p2.sent).toEqual([[CONSENT_CHANNELS.action, 'cancel']]);

        // 3. Escape cancels immediately before ready
        const p3 = await loadPreload();

        p3.keydown('Escape');
        expect(p3.sent).toEqual([[CONSENT_CHANNELS.action, 'cancel']])
    })
});
