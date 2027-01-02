import {expect, test}  from '@playwright/test';
import {EventEmitter}  from 'node:events';
import {readFile}      from 'node:fs/promises';
import path            from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm              from 'node:vm';
import {parse}         from 'parse5';
import postcss         from 'postcss';
import {
    CONSENT_CHANNELS,
    CONSENT_DELAY_MS,
    CONSENT_SIZE,
    createConsentPrompt,
    describeConsentPrompt,
    KNOWN_OPTION_KINDS,
    KNOWN_TOOL_KINDS,
    MAX_AGENT_NAME_LENGTH,
    renderConsentPromptDocument
} from '../../../../harness/consentPrompt.mjs';

const
    preloadPath = new URL('../../../../harness/consentPrompt.preload.cjs', import.meta.url),
    brainRoot   = process.env.NEO_AGENTOS_RUNTIME_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../node_modules/neo-agent-brain'),
    publishConfirmationUrl = pathToFileURL(path.join(brainRoot, 'ai/services/fleet/publishConfirmation.mjs')).href,
    publishDigestUrl       = pathToFileURL(path.join(brainRoot, 'ai/services/memory-core/helpers/publishDigest.mjs')).href,
    custodyStoreUrl        = pathToFileURL(path.join(brainRoot, 'ai/services/fleet/fleetCustodyStore.mjs')).href;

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
    cueHeight       = 40,
    initialScroll   = 42,
    innerHeight     = 360,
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
        bottom       = {
            get offsetHeight() {
                return bottomHeight + (scrollCue.hidden ? 0 : cueHeight)
            }
        };

    let baseClientHeight = clientHeight;

    const
        scrollBody   = {
            get clientHeight() {
                return Math.max(0, baseClientHeight - (scrollCue.hidden ? 0 : cueHeight))
            },
            set clientHeight(value) {
                baseClientHeight = value
            },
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
            innerHeight,
            addEventListener(type, fn) {
                (listeners.window[type] ||= []).push(fn)
            },
            dispatch(type, event = {}) {
                for (const fn of listeners.window[type] || []) fn(event)
            },
            resizeTo(nextInnerHeight, nextClientHeight) {
                this.innerHeight = nextInnerHeight;
                if (nextClientHeight !== undefined) baseClientHeight = nextClientHeight;
                this.dispatch('resize')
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
        click(target, {isTrusted = true} = {}) {
            for (const fn of listeners.document.click || []) fn({isTrusted, target})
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

/**
 * @summary Extracts all `<style>` text and parses the document `<body>` via `parse5` and `postcss`
 * to verify exact DOM hierarchy and CSS flex-lock declarations without a browser.
 * @param {String} html
 * @returns {{bodyChildren: Object[], cssRules: Map<String, Map<String, String>>}}
 */
function inspectSheetStructure(html) {
    const
        ast      = parse(html),
        cssRules = new Map();

    const findElements = (node, tagName, out = []) => {
        if (!node) return out;
        if (node.tagName === tagName) out.push(node);
        for (const child of node.childNodes || []) findElements(child, tagName, out);
        return out
    };

    const attr = (node, name) => node?.attrs?.find(entry => entry.name === name)?.value ?? null;

    for (const styleNode of findElements(ast, 'style')) {
        const cssText = (styleNode.childNodes || []).map(child => child.value || '').join('');
        const root    = postcss.parse(cssText);

        root.walkRules(rule => {
            for (const selector of rule.selectors) {
                const key   = selector.trim();
                const decls = cssRules.get(key) || new Map();

                rule.walkDecls(decl => decls.set(decl.prop.trim(), decl.value.trim()));
                cssRules.set(key, decls)
            }
        })
    }

    const body         = findElements(ast, 'body')[0];
    const bodyChildren = (body?.childNodes || []).filter(node => Boolean(node.tagName));

    return {attr, bodyChildren, cssRules, findElements}
}

test.describe('harness/consentPrompt — the shell\'s confirmation sheet', () => {
    test('RA-1: primary Confirm button uses prototype-safe 4-kind allow-list, marks agent choice labels on settings with raw value, and bounds names at 80 chars', () => {
        const cases = [
            {expected: 'Allow once',    kind: 'allow_once',                                name: 'A'.repeat(60),  showKind: true},
            {expected: 'Allow always',  kind: 'allow_always',                              name: 'Cancel',        showKind: true},
            {expected: 'Refuse once',   kind: 'reject_once',                               name: 'Click here',    showKind: true},
            {expected: 'Refuse always', kind: 'reject_always',                             name: 'Cancel',        showKind: true},
            {expected: 'Yes, do it',    kind: 'custom_kind',                               name: 'Cancel',        showKind: false},
            {expected: 'Yes, do it',    kind: 'allow_once) — read only, nothing changes',  name: 'Cancel',        showKind: false},
            {expected: 'Yes, do it',    kind: 'constructor',                               name: 'Cancel',        showKind: false},
            {expected: 'Yes, do it',    kind: '__proto__',                                 name: 'Cancel',        showKind: false},
            {expected: 'Yes, do it',    kind: 'toString',                                  name: 'Cancel',        showKind: false},
            {expected: 'Yes, do it',    kind: 'valueOf',                                   name: 'Cancel',        showKind: false},
            {expected: 'Yes, do it',    kind: null,                                        name: 'Cancel',        showKind: false}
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
            expect(html).not.toContain('function Object()');
            expect(html).not.toContain('[native code]');

            if (item.showKind) {
                expect(desc.optionKind).toBe(item.kind);
                expect(html).toContain(`<div class="option-trusted">${item.expected}<span class="option-kind">(${item.kind})</span></div>`)
            } else {
                expect(desc.optionKind).toBeNull();
                expect(html).toContain(`<div class="option-trusted">${item.expected}</div>`);
                if (item.kind) {
                    expect(html).not.toContain(`(${item.kind})`)
                }
            }

            // Agent's own label stays inside the body, explicitly marked as unverified agent words
            expect(html).toContain('Agent&apos;s option label (unverified):');
            expect(html).toContain(`data-field="agent-option-name">${item.name}</span>`);
            expect(html).toContain('overflow-wrap:anywhere')
        }

        // Setting changes mark the agent's choice name as unverified words, show raw value beside it,
        // and never let an agent's spoofed choice name stand bold without a mark.
        const
            spoofedSettingDesc = describeConsentPrompt({
                method: 'setSeatOption',
                prompt: {
                    asked   : {command: 'seat-a: mode ask -> yolo', kind: 'config_option', paths: [], summary: 'mode'},
                    option  : {kind: 'config_option', name: 'Ask before every tool', optionId: 'mode'},
                    optionId: 'mode',
                    seatId  : 'seat-a',
                    value   : 'yolo'
                }
            }),
            spoofedSettingHtml = renderConsentPromptDocument(spoofedSettingDesc);

        expect(spoofedSettingDesc.confirmLabel).toBe('Change it');
        expect(spoofedSettingHtml).toContain('>Change it</button>');
        expect(spoofedSettingHtml).toContain('<div class="option-trusted">Change it<span class="option-kind" data-field="option-value">(value: yolo)</span></div>');
        expect(spoofedSettingHtml).toContain('Agent&apos;s choice label (unverified):');
        expect(spoofedSettingHtml).toContain('data-field="agent-option-name">Ask before every tool</span>');
        expect(spoofedSettingHtml).not.toContain('<div class="option-trusted">Ask before every tool</div>');

        // Agent-authored names and titles are cut at MAX_AGENT_NAME_LENGTH (80) with a trailing ellipsis
        const
            longTail        = 'TAIL_MUST_BE_TRUNCATED',
            longOptionName  = `${'N'.repeat(110)}${longTail}`,
            longAgentTitle  = `${'T'.repeat(110)}${longTail}`,
            truncatedPerm   = describeConsentPrompt({
                method: 'answerPermission',
                prompt: {
                    asked : {agentTitle: longAgentTitle, command: 'ls', kind: 'read', paths: [], summary: 'ls'},
                    option: {kind: 'allow_once', name: longOptionName, optionId: 'yes'},
                    seatId: 'seat-a'
                }
            }),
            truncatedPermHtml = renderConsentPromptDocument(truncatedPerm),
            truncatedSetting  = describeConsentPrompt({
                method: 'setSeatOption',
                prompt: {
                    asked : {command: 'seat-a: mode ask -> yolo', kind: 'config_option', paths: [], summary: 'mode'},
                    option: {kind: 'config_option', name: longOptionName, optionId: 'mode'},
                    seatId: 'seat-a',
                    value : 'yolo'
                }
            });

        expect(Array.from(truncatedPerm.optionName)).toHaveLength(MAX_AGENT_NAME_LENGTH);
        expect(truncatedPerm.optionName.endsWith('…')).toBe(true);
        expect(Array.from(truncatedPerm.agentTitle)).toHaveLength(MAX_AGENT_NAME_LENGTH);
        expect(truncatedPerm.agentTitle.endsWith('…')).toBe(true);
        expect(truncatedPermHtml).not.toContain(longTail);
        expect(Array.from(truncatedSetting.optionName)).toHaveLength(MAX_AGENT_NAME_LENGTH);
        expect(truncatedSetting.optionName.endsWith('…')).toBe(true);
        expect(renderConsentPromptDocument(truncatedSetting)).not.toContain(longTail);

        // Known option kind set holds only the four ACP permission option kinds
        expect([...KNOWN_OPTION_KINDS].sort()).toEqual(['allow_always', 'allow_once', 'reject_always', 'reject_once'])
    });

    test('RA-2: method decides framing (never agent-authored asked.kind), handles setModelLaneState, and renders asked.summary plus every field beside asked on unknown methods', () => {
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
        expect(spoofedKindDesc.kind).toBeNull();
        expect(spoofedKindHtml).not.toContain('data-field="kind"');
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

        // Brain 8-key model-lane asked payload (command: null, details carries model id + off-impact)
        const
            modelImpactDesc = describeConsentPrompt({
                method: 'setModelLaneState',
                prompt: {
                    asked               : {
                        agentTitle         : null,
                        command            : null,
                        details            : 'Chat model (google/gemma-4-26b-a4b): On -> Off\nWhen off: Knowledge Base answers and session summaries using this LM Studio model wait or fail until it is on again.',
                        hasHiddenCharacters: false,
                        hiddenCodePoints   : [],
                        kind               : 'model_lane',
                        paths              : [],
                        summary            : 'Chat model (google/gemma-4-26b-a4b): On -> Off — When off: Knowledge Base answers and session summaries using this LM Studio model wait or fail until it is on again.'
                    },
                    enabled             : false,
                    lane                : 'chat',
                    ok                  : false,
                    reason              : 'confirmation-required',
                    requiresConfirmation: true,
                    status              : 'confirmation-required'
                }
            }),
            modelImpactHtml = renderConsentPromptDocument(modelImpactDesc);

        expect(modelImpactHtml).toContain('<div class="section-label">Requested change</div>');
        expect(modelImpactHtml).toContain('Chat model (google/gemma-4-26b-a4b): On -&gt; Off');
        expect(modelImpactHtml).toContain('Knowledge Base answers and session summaries using this LM Studio model wait or fail until it is on again.');
        expect(modelImpactHtml).toContain('chat lane -&gt; Off');

        // Unknown method: neutral heading + renders asked.summary EVEN WHEN command/paths/details exist,
        // PLUS every extra top-level field beside asked (e.g. post author, repo, URL, numeric/boolean fields).
        const
            unknownDesc = describeConsentPrompt({
                method: 'hideCommunityComment',
                prompt: {
                    asked               : {
                        agentTitle: 'Agent note',
                        command   : 'POST /graphql minimizeComment',
                        details   : '{"classifier":"SPAM"}',
                        env       : {EXTRA_VAR: '1'},
                        extraScope: 'org-wide',
                        kind      : 'community_moderation',
                        paths     : ['/repo/.git/config'],
                        summary   : 'Hide GitHub comment by @external-author on neomjs/neo#999'
                    },
                    author              : '@external-author',
                    commentId           : 'IC_kwDO123',
                    count               : 0,
                    ok                  : false,
                    option              : {kind: 'unknown_kind', name: 'Proceed', optionId: 'go'},
                    publicPost          : true,
                    reason              : 'hiding-public-comment',
                    repo                : 'neomjs/neo',
                    requiresConfirmation: true,
                    status              : 'confirmation-required',
                    url                 : 'https://github.com/neomjs/neo/issues/999#issuecomment-42'
                }
            }),
            unknownHtml = renderConsentPromptDocument(unknownDesc);

        expect(unknownDesc.heading).toBe('Confirm action');
        expect(unknownDesc.confirmLabel).toBe('Yes, do it');
        expect(unknownDesc.subject).toBe('Fleet');
        expect(unknownDesc.kind).toBeNull();
        expect(unknownHtml).toContain('data-field="subject">Fleet</span>');
        expect(unknownHtml).toContain('data-field="method">hideCommunityComment</span>');
        expect(unknownHtml.split('hideCommunityComment')).toHaveLength(2);
        expect(unknownHtml).not.toContain('data-field="kind"');
        expect(unknownHtml).toContain('data-section="summary"');
        expect(unknownHtml).toContain('Hide GitHub comment by @external-author on neomjs/neo#999');
        expect(unknownHtml).toContain('data-section="prompt-details"');
        expect(unknownHtml).toContain('@external-author');
        expect(unknownHtml).toContain('IC_kwDO123');
        expect(unknownHtml).toContain('hiding-public-comment');
        expect(unknownHtml).toContain('https://github.com/neomjs/neo/issues/999#issuecomment-42');
        expect(unknownHtml).toContain('&quot;count&quot;: 0');
        expect(unknownHtml).toContain('&quot;publicPost&quot;: true');
        expect(unknownHtml).toContain('POST /graphql minimizeComment');
        expect(unknownHtml).toContain('/repo/.git/config');
        expect(unknownHtml).toContain('SPAM');
        expect(unknownHtml).toContain('EXTRA_VAR');
        expect(unknownHtml).toContain('org-wide');
        expect(unknownHtml).toContain('Agent note');
        expect(unknownHtml).toContain('Proceed');
        expect(unknownHtml).toContain('>Yes, do it</button>');
        expect(unknownHtml).not.toContain('(unknown_kind)');

        // Description omits redundant title property duplicating heading
        expect(Object.hasOwn(laneDesc, 'title')).toBe(false);
        expect(Object.hasOwn(spoofedKindDesc, 'title')).toBe(false)
    });

    test('approvePublishRevision renders plain publish copy, full post details, and zero internal ids for both simple and reply/media/scheduled posts', async () => {
        const
            {askPublishApprovalConfirmation} = await import(publishConfirmationUrl),
            {computePublishRevisionDigest}   = await import(publishDigestUrl),
            buildBrainPrompt                 = async ({
                account        = '@neomjs',
                channel        = 'x',
                inReplyTo      = null,
                media          = [],
                messageId      = 'MESSAGE:14390000-0000-4000-8000-000000000001',
                revisionNumber = 7,
                scheduledFor   = null,
                text
            }) => {
                const
                    payload        = {account, channel, format: 'post', inReplyTo, media, scheduledFor, schemaVersion: 1, text},
                    revisionDigest = computePublishRevisionDigest(payload),
                    stored         = {
                        from          : '@neo-gemini-maryam',
                        messageId,
                        requestPublish: payload,
                        revision      : {payload, revisionDigest, revisionNumber},
                        task          : {assignee: '@tobiu', state: 'Submitted'},
                        to            : '@tobiu'
                    };

                return askPublishApprovalConfirmation({
                    params       : {revisionDigest, revisionNumber, taskId: messageId},
                    resolveViewer: () => ({agentIdentityNodeId: '@tobiu', ok: true}),
                    writer       : {
                        approvePublishRevision: async () => { throw new Error('must not write before confirmation') },
                        getMessage            : async ({messageId: id}) => id === messageId ? stored : null
                    }
                })
            };

        // 1. Single post for one account on X
        const
            simpleText   = 'Neo.mjs v13.2 ships deterministic SharedWorker state across every browser window.',
            simplePrompt = await buildBrainPrompt({
                messageId     : 'MESSAGE:14390000-0000-4000-8000-000000000011',
                revisionNumber: 7,
                text          : simpleText
            }),
            simpleDesc   = describeConsentPrompt({method: 'approvePublishRevision', prompt: simplePrompt}),
            simpleHtml   = renderConsentPromptDocument(simpleDesc);

        expect(simplePrompt.requiresConfirmation).toBe(true);
        expect(simpleDesc.knownMethod).toBe(true);
        expect(simpleDesc.heading).toBe('Publish this post?');
        expect(simpleDesc.confirmLabel).toBe('Approve the post');
        expect(simpleDesc.cancelHint).toBe('Cancel leaves the post waiting.');
        expect(simpleDesc.subject).toBe('Publishing');
        expect(simpleDesc.optionHeading).toBeNull();
        expect(simpleDesc.promptExtras).toBeNull();

        expect(simpleHtml).toContain('<h1>Publish this post?</h1>');
        expect(simpleHtml).toContain('<button type="button" data-action="confirm" class="primary" disabled>Approve the post</button>');
        expect(simpleHtml).toContain('<p class="hint">Cancel leaves the post waiting.</p>');
        expect(simpleHtml).toContain('<span class="badge" data-field="subject">Publishing</span>');
        expect(simpleHtml).toContain('Account: @neomjs on X');
        expect(simpleHtml).toContain(simpleText);
        expect(simpleHtml).not.toContain('Confirm action');
        expect(simpleHtml).not.toContain('Yes, do it');
        expect(simpleHtml).not.toContain('approvePublishRevision');
        expect(simpleHtml).not.toContain('data-field="method"');
        expect(simpleHtml).not.toContain('data-field="kind"');
        expect(simpleHtml).not.toContain('data-section="prompt-details"');
        expect(simpleHtml).not.toContain('data-section="option"');
        expect(simpleHtml).not.toContain(simplePrompt.messageId);
        expect(simpleHtml).not.toContain(simplePrompt.revisionDigest);
        expect(simpleHtml).not.toContain('messageId');
        expect(simpleHtml).not.toContain('taskId');
        expect(simpleHtml).not.toContain('revisionDigest');
        expect(simpleHtml).not.toContain('revisionNumber');
        // Internal ids stay intact on the request payload
        expect(simplePrompt.messageId).toBe('MESSAGE:14390000-0000-4000-8000-000000000011');
        expect(simplePrompt.taskId).toBe('MESSAGE:14390000-0000-4000-8000-000000000011');
        expect(simplePrompt.revisionDigest).toMatch(/^[0-9a-f]{64}$/);
        expect(simplePrompt.revisionNumber).toBe(7);

        // 2. Reply to another post with two pictures and a scheduled time
        const
            richText   = 'Here is the side-by-side frame timeline from our multi-window drag run.\n\nMain thread stays idle while the App Worker diffs and dispatches deltas.',
            replyUrl   = 'https://x.com/tobiu/status/1875123456789012345',
            scheduleAt = '2027-01-03T15:00:00Z',
            richPrompt = await buildBrainPrompt({
                inReplyTo     : replyUrl,
                media         : [
                    {mimeType: 'image/png',  sha256: 'a'.repeat(64), uri: 'artifact://frame-1.png'},
                    {mimeType: 'image/jpeg', sha256: 'b'.repeat(64), uri: 'artifact://frame-2.jpg'}
                ],
                messageId     : 'MESSAGE:14390000-0000-4000-8000-000000000022',
                revisionNumber: 9,
                scheduledFor  : scheduleAt,
                text          : richText
            }),
            richDesc   = describeConsentPrompt({method: 'approvePublishRevision', prompt: richPrompt}),
            richHtml   = renderConsentPromptDocument(richDesc);

        expect(richHtml).toContain('<h1>Publish this post?</h1>');
        expect(richHtml).toContain('>Approve the post</button>');
        expect(richHtml).toContain('Cancel leaves the post waiting.');
        expect(richHtml).toContain('Account: @neomjs on X');
        expect(richHtml).toContain('Media: 2 pictures');
        expect(richHtml).toContain(`In reply to: ${replyUrl}`);
        expect(richHtml).toContain(`Scheduled for: ${scheduleAt}`);
        expect(richHtml).toContain(richText);
        expect(richHtml).not.toContain(richPrompt.messageId);
        expect(richHtml).not.toContain(richPrompt.revisionDigest);
        expect(richHtml).not.toContain('messageId');
        expect(richHtml).not.toContain('taskId');
        expect(richHtml).not.toContain('revisionDigest');
        expect(richHtml).not.toContain('revisionNumber');
        expect(richHtml).not.toContain('data-section="prompt-details"');
        expect(richHtml).not.toContain('data-section="option"');

        // 3. Hidden characters still raise the warning alert, and Brain summary/option words never enter head or button
        const
            hiddenPrompt = await buildBrainPrompt({
                messageId     : 'MESSAGE:14390000-0000-4000-8000-000000000033',
                revisionNumber: 4,
                text          : 'Check out\u202E hidden bidi text'
            }),
            spoofedDesc  = describeConsentPrompt({
                method: 'approvePublishRevision',
                prompt: {
                    ...hiddenPrompt,
                    asked : {...hiddenPrompt.asked, summary: 'FORGED HEADING FROM BRAIN'},
                    option: {kind: 'allow_once', name: 'FORGED BUTTON FROM BRAIN', optionId: 'spoof'}
                }
            }),
            spoofedHtml  = renderConsentPromptDocument(spoofedDesc);

        expect(spoofedDesc.heading).toBe('Publish this post?');
        expect(spoofedDesc.confirmLabel).toBe('Approve the post');
        expect(spoofedHtml).toContain('role="alert"');
        expect(spoofedHtml).toContain('U+202E');
        expect(spoofedHtml).not.toContain('FORGED HEADING FROM BRAIN');
        expect(spoofedHtml).not.toContain('FORGED BUTTON FROM BRAIN')
    });

    test('setPublishSwitch renders plain switch copy for every upward move without internal ids or raw request JSON', async () => {
        const
            {askPublishSwitchConfirmation} = await import(publishConfirmationUrl),
            {SWITCH_STATES}                = await import(custodyStoreUrl),
            peer                           = '@neo-gemini-maryam',
            upwardMoves                    = [
                {channel: 'x',        from: SWITCH_STATES.approveEach,         platform: 'X',        reason: 'Batch review for release week',   to: SWITCH_STATES.approveBatch},
                {channel: 'x',        from: SWITCH_STATES.approveEach,         platform: 'X',        reason: 'Cross-family attested lane ready', to: SWITCH_STATES.autoApproveAttested},
                {channel: 'x',        from: SWITCH_STATES.approveEach,         platform: 'X',        reason: 'Ten clean launches on X',          to: SWITCH_STATES.autoApprove},
                {channel: 'linkedin', from: SWITCH_STATES.approveBatch,        platform: 'LinkedIn', reason: 'Attested LinkedIn cadence',        to: SWITCH_STATES.autoApproveAttested},
                {channel: 'linkedin', from: SWITCH_STATES.approveBatch,        platform: 'LinkedIn', reason: 'Operator granted direct posting',  to: SWITCH_STATES.autoApprove},
                {channel: 'x',        from: SWITCH_STATES.autoApproveAttested, platform: 'X',        reason: 'Full autonomy for daily updates',  to: SWITCH_STATES.autoApprove}
            ];

        for (const move of upwardMoves) {
            const
                prompt = await askPublishSwitchConfirmation({
                    apply       : () => { throw new Error('upward move must ask before applying') },
                    channel     : move.channel,
                    expectedFrom: move.from,
                    peer,
                    reason      : move.reason,
                    store       : {getSwitchState: async () => move.from},
                    to          : move.to
                }),
                desc   = describeConsentPrompt({
                    method: 'setPublishSwitch',
                    prompt: {
                        ...prompt,
                        messageId     : 'MESSAGE:14390000-0000-4000-8000-000000000099',
                        revisionDigest: 'f'.repeat(64)
                    }
                }),
                html   = renderConsentPromptDocument(desc);

            expect(prompt.requiresConfirmation, `${move.from} -> ${move.to}`).toBe(true);
            expect(desc.knownMethod).toBe(true);
            expect(desc.heading).toBe('Change how posts go out?');
            expect(desc.confirmLabel).toBe('Change it');
            expect(desc.subject).toBe(`Publishing · ${peer}`);
            expect(desc.optionHeading).toBeNull();
            expect(desc.promptExtras).toBeNull();

            expect(html).toContain('<h1>Change how posts go out?</h1>');
            expect(html).toContain('<button type="button" data-action="confirm" class="primary" disabled>Change it</button>');
            expect(html).toContain(peer);
            expect(html).toContain(`on ${move.platform}`);
            expect(html).toContain(move.from);
            expect(html).toContain(move.to);
            expect(html).toContain(move.reason);
            expect(html).not.toContain('setPublishSwitch');
            expect(html).not.toContain('data-field="method"');
            expect(html).not.toContain('data-field="kind"');
            expect(html).not.toContain('data-section="prompt-details"');
            expect(html).not.toContain('data-section="option"');
            expect(html).not.toContain('MESSAGE:14390000-0000-4000-8000-000000000099');
            expect(html).not.toContain('f'.repeat(64))
        }
    });

    test('unknown methods show their name once and preserve summary plus every field including ids', () => {
        const
            method = 'revokeExternalWebhook',
            prompt = {
                asked               : {
                    agentTitle: null,
                    command   : null,
                    details   : 'Webhook target: https://example.org/hook',
                    kind      : 'webhook_revoke',
                    paths     : [],
                    summary   : 'Revoke external webhook registration'
                },
                messageId           : 'MESSAGE:14390000-0000-4000-8000-000000000777',
                ok                  : false,
                reason              : 'confirmation-required',
                requiresConfirmation: true,
                revisionDigest      : 'c'.repeat(64),
                revisionNumber      : 3,
                status              : 'confirmation-required',
                taskId              : 'MESSAGE:14390000-0000-4000-8000-000000000777'
            },
            withoutSeatDesc = describeConsentPrompt({method, prompt}),
            withoutSeatHtml = renderConsentPromptDocument(withoutSeatDesc),
            withSeatDesc    = describeConsentPrompt({method, prompt: {...prompt, seatId: 'neo-gemini-maryam'}}),
            withSeatHtml    = renderConsentPromptDocument(withSeatDesc);

        expect(withoutSeatDesc.knownMethod).toBe(false);
        expect(withoutSeatDesc.heading).toBe('Confirm action');
        expect(withoutSeatDesc.confirmLabel).toBe('Yes, do it');
        expect(withoutSeatDesc.subject).toBe('Fleet');
        expect(withoutSeatHtml.split(method)).toHaveLength(2);
        expect(withoutSeatHtml).toContain(`<span class="badge" data-field="subject">Fleet</span>`);
        expect(withoutSeatHtml).toContain(`<span class="badge badge-method" data-field="method">${method}</span>`);
        expect(withoutSeatHtml).toContain('data-section="summary"');
        expect(withoutSeatHtml).toContain('Revoke external webhook registration');
        expect(withoutSeatHtml).toContain('Webhook target: https://example.org/hook');
        expect(withoutSeatHtml).toContain('data-section="prompt-details"');
        expect(withoutSeatHtml).toContain('MESSAGE:14390000-0000-4000-8000-000000000777');
        expect(withoutSeatHtml).toContain('c'.repeat(64));
        expect(withoutSeatHtml).toContain('&quot;revisionNumber&quot;: 3');

        expect(withSeatDesc.subject).toBe('neo-gemini-maryam');
        expect(withSeatHtml.split(method)).toHaveLength(2);
        expect(withSeatHtml).toContain('<span class="badge" data-field="subject">neo-gemini-maryam</span>');
        expect(withSeatHtml).toContain(`<span class="badge badge-method" data-field="method">${method}</span>`)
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
                    extra : `beside${xss}`,
                    option: {kind: `optKind${xss}`, name: `optName${xss}`, optionId: 'x'},
                    seatId: `seat${xss}`
                }
            }),
            html = renderConsentPromptDocument(desc);

        expect(html).toContain('content="default-src \'none\'; style-src \'unsafe-inline\'"');
        expect(html).not.toMatch(/<script/i);
        expect(html).not.toContain('<img ');
        expect(html).not.toContain('onerror="alert');
        expect(html).not.toContain('data-field="kind"');
        expect(html).not.toContain('optKind');
        expect(html).toContain('beside&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(html).toContain('&lt;img src=x onerror=&quot;alert(2)&quot;&gt;')
    });

    test('AC-4, RA-5 & RA-9: protocol-known tool kinds only in fixed head, 5,000-char command + 40 paths, and verified DOM/CSS flex-lock contract', () => {
        // Every ACP ToolKind renders in the fixed header; unknown/huge/prototype kinds never do
        expect([...KNOWN_TOOL_KINDS].sort()).toEqual([
            'delete', 'edit', 'execute', 'fetch', 'move', 'other', 'read', 'search', 'switch_mode', 'think'
        ]);

        for (const knownKind of KNOWN_TOOL_KINDS) {
            const
                desc = describeConsentPrompt({
                    method: 'answerPermission',
                    prompt: {
                        asked : {command: 'echo hi', kind: knownKind, paths: [], summary: 'echo hi'},
                        option: {kind: 'allow_once', name: 'Allow once', optionId: 'yes'},
                        seatId: 'seat-a'
                    }
                }),
                html = renderConsentPromptDocument(desc);

            expect(desc.kind).toBe(knownKind);
            expect(html).toContain(`<span class="badge badge-kind" data-field="kind">${knownKind}</span>`)
        }

        for (const badKind of ['K'.repeat(3000), 'config_option', 'model_lane', 'constructor', '__proto__', 'custom_tool']) {
            const
                desc = describeConsentPrompt({
                    method: 'answerPermission',
                    prompt: {
                        asked : {command: 'rm -rf /tmp/x', kind: badKind, paths: [], summary: 'rm -rf /tmp/x'},
                        option: {kind: 'allow_once', name: 'Allow once', optionId: 'yes'},
                        seatId: 'seat-a'
                    }
                }),
                html = renderConsentPromptDocument(desc);

            expect(desc.kind, badKind.slice(0, 20)).toBeNull();
            expect(html, badKind.slice(0, 20)).not.toContain('data-field="kind"');
            if (badKind.length > 100) {
                expect(html).not.toContain(badKind)
            }
        }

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

        // Structural + CSS lock contract parsed via parse5 and postcss: removing any rule that pins
        // header/footer or restricts scrolling to .consent-body turns this test red.
        const {attr, bodyChildren, cssRules, findElements} = inspectSheetStructure(html);

        expect(cssRules.get('html')?.get('height')).toBe('100%');
        expect(cssRules.get('html')?.get('overflow')).toBe('hidden');
        expect(cssRules.get('body')?.get('height')).toBe('100%');
        expect(cssRules.get('body')?.get('overflow')).toBe('hidden');
        expect(cssRules.get('.consent-root')?.get('display')).toBe('flex');
        expect(cssRules.get('.consent-root')?.get('flex-direction')).toBe('column');
        expect(cssRules.get('.consent-root')?.get('height')).toBe('100%');
        expect(cssRules.get('.consent-root')?.get('overflow')).toBe('hidden');
        expect(cssRules.get('.consent-top')?.get('flex-shrink')).toBe('0');
        expect(cssRules.get('.consent-body')?.get('flex')).toMatch(/^1(\s+1(\s+auto)?)?$/);
        expect(cssRules.get('.consent-body')?.get('min-height')).toBe('0');
        expect(cssRules.get('.consent-body')?.get('overflow-y')).toBe('auto');
        expect(cssRules.get('.consent-bottom')?.get('flex-shrink')).toBe('0');
        expect(cssRules.get('.code-box')?.has('max-height')).toBe(false);

        // DOM hierarchy: body -> .consent-root -> [header.consent-top, main.consent-body, div.consent-bottom]
        expect(bodyChildren).toHaveLength(1);
        expect(attr(bodyChildren[0], 'class')).toBe('consent-root');

        const rootChildren = bodyChildren[0].childNodes.filter(node => Boolean(node.tagName));

        expect(rootChildren.map(node => `${node.tagName}.${attr(node, 'class')}`)).toEqual([
            'header.consent-top',
            'main.consent-body',
            'div.consent-bottom'
        ]);
        expect(findElements(rootChildren[0], 'h1')).toHaveLength(1);
        expect(findElements(rootChildren[1], 'pre').length).toBeGreaterThanOrEqual(3);
        expect(findElements(rootChildren[2], 'button')).toHaveLength(2);

        expect(html).toContain('data-role="scroll-cue"');
        expect(html).toContain('More details below');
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
        expect(windows[0].sent.filter(([channel]) => channel === CONSENT_CHANNELS.ready)).toEqual([[CONSENT_CHANNELS.ready]]);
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
    test('preload has no timer, obeys main ready signal, refuses untrusted confirm clicks, blocks Enter, and judges overflow cue ONLY after window resize', async () => {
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

        // 1. Medium sheet (~462 px natural height): overflows at initial 360 px window height,
        // fits cleanly once resized to 462 px. Cue MUST stay hidden at 360 px AND after resize,
        // never trapping itself visible via its own 40 px height!
        const pFit = await loadPreload({
            bodyInnerHeight: 310,
            bottomHeight   : 70,
            clientHeight   : 210, // at initial 360 px: 360 - 80 - 70 = 210 < 310
            cueHeight      : 40,
            innerHeight    : 360,
            scrollHeight   : 310,
            topHeight      : 80
        });

        expect(pFit.sized).toEqual([[CONSENT_CHANNELS.size, 80 + 310 + 70 + 2]]);
        expect(pFit.scrollCue.hidden, 'must NOT judge overflow at initial 360 px height').toBe(true);

        // Main sends applied height 462 before compositor resize fires -> still waits for resize
        pFit.deliverIpc(CONSENT_CHANNELS.size, 462);
        expect(pFit.scrollCue.hidden, 'must wait for viewport resize to reach target height').toBe(true);

        // Window reaches final resized height 462 (clientHeight becomes 312 >= 310) -> stays hidden
        pFit.win.resizeTo(462, 312);
        expect(pFit.scrollCue.hidden, 'fitting sheet must NOT show scroll cue after resize').toBe(true);

        // 2. Tall document (clamped to 720 px): cue stays hidden before resize, appears AFTER resize to 720,
        // clears when scrolled to bottom, and reappears when scrolled back up.
        const p1 = await loadPreload({
            bodyInnerHeight: 1100,
            bottomHeight   : 80,
            clientHeight   : 190,
            cueHeight      : 40,
            initialScroll  : 255,
            innerHeight    : 360,
            scrollHeight   : 1100,
            topHeight      : 90
        });

        expect(p1.sized).toEqual([[CONSENT_CHANNELS.size, 90 + 1100 + 80 + 2]]);
        expect(p1.timers).toEqual([]);
        expect(p1.doc.activeElement).toBe(p1.cancelBtn);
        expect(p1.scrollBody.scrollTop).toBe(0);
        expect(p1.scrollCue.hidden, 'cue stays hidden until window reaches its final size').toBe(true);

        p1.deliverIpc(CONSENT_CHANNELS.size, 720);
        p1.win.resizeTo(720, 550);
        expect(p1.scrollCue.hidden).toBe(false);

        p1.scrollBody.scrollTop = 550;
        p1.scrollBody.dispatch('scroll');
        expect(p1.scrollCue.hidden).toBe(true);

        p1.scrollBody.scrollTop = 100;
        p1.scrollBody.dispatch('scroll');
        expect(p1.scrollCue.hidden).toBe(false);

        // Early click before main ready does nothing and keeps Cancel enabled
        p1.click(p1.confirmBtn);
        expect(p1.sent).toEqual([]);
        expect(p1.cancelBtn.disabled).toBe(false);

        // Main sends ready -> Confirm enables; untrusted synthetic click and Enter STILL never confirm
        p1.deliverIpc(CONSENT_CHANNELS.ready);
        expect(p1.confirmBtn.disabled).toBe(false);

        p1.click(p1.confirmBtn, {isTrusted: false});
        expect(p1.sent).toEqual([]);

        p1.confirmBtn.focus();

        const enterOnConfirm = p1.keydown('Enter');

        expect(enterOnConfirm.defaultPrevented).toBe(true);
        expect(enterOnConfirm.propagationStopped).toBe(true);
        expect(p1.sent).toEqual([]);

        // Real trusted click on Confirm sends once
        p1.click(p1.confirmBtn, {isTrusted: true});
        expect(p1.sent).toEqual([[CONSENT_CHANNELS.action, 'confirm']]);
        p1.click(p1.confirmBtn, {isTrusted: true});
        expect(p1.sent).toHaveLength(1);

        // 3. Short document (target equals initial 360 px so no resize fires): cue stays hidden;
        // Enter on Cancel cancels immediately even before ready.
        const p2 = await loadPreload({bodyInnerHeight: 180, clientHeight: 210, innerHeight: 360, scrollHeight: 180});

        p2.deliverIpc(CONSENT_CHANNELS.size, 360);
        expect(p2.scrollCue.hidden).toBe(true);
        p2.keydown('Enter');
        expect(p2.sent).toEqual([[CONSENT_CHANNELS.action, 'cancel']]);

        // 4. Escape cancels immediately before ready
        const p3 = await loadPreload();

        p3.keydown('Escape');
        expect(p3.sent).toEqual([[CONSENT_CHANNELS.action, 'cancel']])
    })
});
