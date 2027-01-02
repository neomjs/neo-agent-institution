import {expect, test} from '@playwright/test';
import {EventEmitter} from 'node:events';
import {readFile}     from 'node:fs/promises';
import vm             from 'node:vm';
import {
    acceptContentHeight,
    acceptSubmittedCredential,
    createCredentialPrompt,
    CREDENTIAL_LABEL,
    describeCredentialPrompt,
    MAX_CREDENTIAL_LENGTH,
    PROMPT_CHANNELS,
    PROMPT_SIZE,
    renderCredentialPromptDocument
} from '../../../../harness/credentialPrompt.mjs';

const
    PAT         = 'ghp_promptFixture000000000000000000000000',
    preloadPath = new URL('../../../../harness/credentialPrompt.preload.cjs', import.meta.url);

/**
 * @summary An Electron `BrowserWindow` double: records its options and loaded URL, owns a
 * `webContents` whose `ipc` is its own emitter, and settles `loadURL` the way the test says.
 * @param {Object} [options={}]
 * @param {Object|null} [options.parent=null] What `fromWebContents` answers.
 * @param {Boolean} [options.loadFails=false]
 * @returns {{FakeWindow: Function, windows: Object[]}}
 */
function fakeElectron({parent = null, loadFails = false} = {}) {
    const windows = [];

    class FakeWindow extends EventEmitter {
        static fromWebContents() {
            return parent
        }

        constructor(options) {
            super();
            this.options      = options;
            this.destroyed    = false;
            this.contentSizes = [];
            this.webContents  = Object.assign(new EventEmitter(), {
                ipc       : new EventEmitter(),
                pasteCalls: 0,
                sent      : [],
                paste() { this.pasteCalls++ },
                send(...args) { this.sent.push(args) }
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

        show() {}
    }

    return {FakeWindow, windows}
}

/**
 * @summary Opens one prompt against the doubles and hands back its window and settle promise.
 * @param {Object} [options={}] Forwarded to {@link fakeElectron}, plus `method`.
 * @returns {{settled: Promise, win: Object}}
 */
function openPrompt({getPlane, intent, method = 'plane-attach', validate = null, ...options} = {}) {
    const
        {FakeWindow, windows} = fakeElectron(options),
        prompt                = createCredentialPrompt({BrowserWindow: FakeWindow, getPlane, Menu: {}, preloadPath: '/shell/credentialPrompt.preload.cjs'}),
        settled               = prompt({event: {sender: {}}, intent, method, validate});

    return {settled, win: windows[0]}
}

/**
 * @summary Races a promise against one macrotask, so a test can assert it is still pending.
 * @param {Promise} promise
 * @returns {Promise<*>} The settled value, or the string `'pending'`.
 */
function pendingOr(promise) {
    return Promise.race([promise, new Promise(resolve => setTimeout(() => resolve('pending'), 0))])
}

test.describe('harness/credentialPrompt — the shell\'s one credential window', () => {
    test('a submit settles only with a trimmed, non-empty credential within the cap', () => {
        expect(acceptSubmittedCredential(`  ${PAT}\n`)).toBe(PAT);
        expect(acceptSubmittedCredential('x'.repeat(MAX_CREDENTIAL_LENGTH))).toHaveLength(MAX_CREDENTIAL_LENGTH);

        for (const value of ['', '   \n', 'x'.repeat(MAX_CREDENTIAL_LENGTH + 1), null, undefined, 42, {PAT}]) {
            expect(acceptSubmittedCredential(value)).toBeNull()
        }
    });

    test('the document is one native password field and carries no script', () => {
        const html = renderCredentialPromptDocument({label: CREDENTIAL_LABEL, submit: 'Connect'});

        expect(html.match(/<input/g)).toHaveLength(1);
        expect(html).toContain(`type="password" autocomplete="off" spellcheck="false" maxlength="${MAX_CREDENTIAL_LENGTH}"`);
        expect(html).not.toMatch(/<script/i);
        expect(html).toContain('content="default-src \'none\'; style-src \'unsafe-inline\'"');
        expect(html).toContain('<label for="credential">GitHub or GitLab PAT</label>');
        expect(html).toContain('<button type="submit" class="primary" disabled>Connect</button>');
        expect(html).toContain('data-action="paste"');
        expect(html).toContain('data-action="cancel"')
    });

    test('the window is sandboxed, isolated, preloaded, and loads exactly that document', () => {
        const {win} = openPrompt({method: 'connectTenant'});

        expect(win.options.webPreferences).toEqual({
            contextIsolation: true,
            nodeIntegration : false,
            preload         : '/shell/credentialPrompt.preload.cjs',
            sandbox         : true,
            webSecurity     : true
        });
        expect(win.options.title).toBe('Enter GitHub or GitLab PAT');
        expect(win.options.modal).toBe(false);
        expect(decodeURIComponent(win.url.replace('data:text/html;charset=utf-8,', ''))).toBe(
            renderCredentialPromptDocument({label: CREDENTIAL_LABEL, submit: 'Admit'})
        )
    });

    test('Add explains one-token admission, names the agent, the chosen forge, and the bound plane, and later plane repair never demands a separate token (#724 AC-5)', () => {
        const
            loaded = (method, extra = {}) => decodeURIComponent(openPrompt({method, ...extra}).win.url.replace('data:text/html;charset=utf-8,', '')),
            seat   = loaded('setPlaneCredential'),
            maryam = openPrompt({
                getPlane: () => 'http://127.0.0.1:3102',
                intent  : {forge: 'github', githubUsername: 'neo-gemini-maryam'},
                method  : 'defineAgent'
            }).win,
            maryamDoc = decodeURIComponent(maryam.url.replace('data:text/html;charset=utf-8,', '')),
            gitlabDoc = loaded('defineAgent', {
                getPlane: () => 'https://plane.neo.test:8443',
                intent  : {forge: 'gitlab', githubUsername: 'neo-gemini-maryam'}
            });

        expect(loaded('defineAgent')).toContain('<p>Use this agent\'s account token for repository access and the connected Agent OS. Enter it once; Fleet reuses it at Start.</p>');
        expect(maryam.options.title).toBe('Enter neo-gemini-maryam\'s GitHub PAT');
        expect(maryamDoc).toContain('<h1>Enter neo-gemini-maryam\'s GitHub PAT</h1>');
        expect(maryamDoc).toContain('<label for="credential">GitHub PAT</label>');
        expect(maryamDoc).not.toContain('GitHub or GitLab PAT');
        expect(maryamDoc).toContain('<p>Use neo-gemini-maryam\'s GitHub token for repository access and Agent OS (127.0.0.1:3102). Enter it once; Fleet reuses it at Start.</p>');
        expect(gitlabDoc).toContain('<h1>Enter neo-gemini-maryam\'s GitLab PAT</h1>');
        expect(gitlabDoc).toContain('<label for="credential">GitLab PAT</label>');
        expect(gitlabDoc).toContain('<p>Use neo-gemini-maryam\'s GitLab token for repository access and Agent OS (plane.neo.test:8443). Enter it once; Fleet reuses it at Start.</p>');
        expect(seat).toContain('<p>Use this agent\'s account token for the connected Agent OS.</p>');
        expect(seat).toContain('<button type="submit" class="primary" disabled>Update token</button>');
        expect(seat).not.toMatch(/no repository access|never its checkout PAT|second token/i);

        // every other request keeps the plane's own sign-in line
        for (const method of ['connectTenant', 'plane-attach']) {
            expect(loaded(method), method).toContain('<p>Use the one your team\'s plane signs in with. Only this app\'s main process receives it.</p>')
        }
    });

    test('the setup asks for each of its two secrets in that secret\'s own words (#1361)', () => {
        const
            words   = intent => describeCredentialPrompt({intent, method: 'setup-credential'}),
            token   = words({provider: 'gemini', stepId: 'plane-credential'}),
            key     = words({provider: 'gemini', stepId: 'provider-key'}),
            unknown = words({provider: null, stepId: 'provider-key'}),
            {win}   = openPrompt({intent: {provider: 'gemini', stepId: 'provider-key'}, method: 'setup-credential'});

        expect(token).toEqual({
            heading: 'Enter your GitHub token',
            hint   : 'It lets your agents read and write your repositories, and it signs you in here. The app keeps it in a file that only you can read.',
            label  : 'GitHub token',
            submit : 'Save token',
            title  : 'Enter your GitHub token'
        });
        expect(key).toEqual({
            heading: 'Enter your Gemini API key',
            hint   : 'Create one at aistudio.google.com/apikey. Your GitHub token doesn\'t work here. The app keeps it in a file that only you can read.',
            label  : 'Gemini API key',
            submit : 'Save key',
            title  : 'Enter your Gemini API key'
        });

        // the words of a team that already runs reach neither of them
        for (const text of [token, key]) {
            expect(Object.values(text).join(' ')).not.toMatch(/\bPAT\b|GitLab|plane/)
        }

        expect(unknown.label, 'an unknown provider is never given a name or a page').toBe('provider API key');
        expect(unknown.hint).not.toContain('Create one at');

        expect(win.options.title).toBe(key.title);
        expect(decodeURIComponent(win.url.replace('data:text/html;charset=utf-8,', ''))).toBe(renderCredentialPromptDocument(key))
    });

    test('replaceSeatCredential renders distinct title and copy for forge vs forge-and-bound-plane scopes (#902)', () => {
        const
            forgeWin = openPrompt({
                getPlane: () => 'http://127.0.0.1:3102',
                intent  : {id: 'neo-fable-clio', scope: 'forge'},
                method  : 'replaceSeatCredential'
            }).win,
            forgeDoc = decodeURIComponent(forgeWin.url.replace('data:text/html;charset=utf-8,', '')),
            bothWin  = openPrompt({
                getPlane: () => 'http://127.0.0.1:3102',
                intent  : {id: 'neo-fable-clio', scope: 'forge-and-bound-plane'},
                method  : 'replaceSeatCredential'
            }).win,
            bothDoc  = decodeURIComponent(bothWin.url.replace('data:text/html;charset=utf-8,', '')),
            noPlaneDoc = decodeURIComponent(openPrompt({
                intent: {scope: 'forge-and-bound-plane'},
                method: 'replaceSeatCredential'
            }).win.url.replace('data:text/html;charset=utf-8,', ''));

        expect(forgeWin.options.title).toBe('Replace neo-fable-clio\'s repository token');
        expect(forgeDoc).toContain('<h1>Replace neo-fable-clio\'s repository token</h1>');
        expect(forgeDoc).toContain('<p>Use a new account token for this agent\'s repository access. Any bound Agent OS credential stays unchanged.</p>');
        expect(forgeDoc).toContain('<button type="submit" class="primary" disabled>Replace token</button>');

        expect(bothWin.options.title).toBe('Replace neo-fable-clio\'s repository and Agent OS token');
        expect(bothWin.options.title).not.toBe(forgeWin.options.title);
        expect(bothDoc).toContain('<h1>Replace neo-fable-clio\'s repository and Agent OS token</h1>');
        expect(bothDoc).toContain('<p>Use a new account token for neo-fable-clio\'s repository access and Agent OS (127.0.0.1:3102).</p>');
        expect(bothDoc).toContain('<button type="submit" class="primary" disabled>Replace token</button>');

        expect(noPlaneDoc).toContain('<h1>Replace this agent\'s repository and Agent OS token</h1>');
        expect(noPlaneDoc).toContain('<p>Use a new account token for this agent\'s repository access and the connected Agent OS.</p>')
    });

    test('the window starts at a height its content fits, measured as content, not frame', () => {
        const {win} = openPrompt();

        expect(win.options).toMatchObject({height: PROMPT_SIZE.height, useContentSize: true, width: PROMPT_SIZE.width})
    });

    test('a size report fits the window to its content, rounded up and clamped, once', () => {
        const {win} = openPrompt();

        win.webContents.ipc.emit(PROMPT_CHANNELS.size, {}, 287.2);
        win.webContents.ipc.emit(PROMPT_CHANNELS.size, {}, 400);

        expect(win.contentSizes).toEqual([[PROMPT_SIZE.width, 288]])
    });

    test('a size report that is not a positive finite number sizes nothing', () => {
        const {win} = openPrompt();

        win.webContents.ipc.emit(PROMPT_CHANNELS.size, {}, Number.NaN);

        expect(win.contentSizes).toEqual([])
    });

    test('the accepted height stays within the band', () => {
        expect(acceptContentHeight(287.2)).toBe(288);
        expect(acceptContentHeight(40)).toBe(PROMPT_SIZE.minHeight);
        expect(acceptContentHeight(5000)).toBe(PROMPT_SIZE.maxHeight);

        for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '300', null, undefined]) {
            expect(acceptContentHeight(value)).toBeNull()
        }
    });

    test('a live parent makes the window modal to it', () => {
        const parent = {isDestroyed: () => false}, {win} = openPrompt({parent});

        expect(win.options.modal).toBe(true);
        expect(win.options.parent).toBe(parent)
    });

    test('submit settles with the credential once and destroys the window', async () => {
        const {settled, win} = openPrompt();

        win.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, `${PAT} `);
        win.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, 'a-second-submit');

        await expect(settled).resolves.toBe(PAT);
        expect(win.destroyed).toBe(true)
    });

    test('a blank submit keeps the window open', async () => {
        const {settled, win} = openPrompt();

        win.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, '   ');

        expect(await pendingOr(settled)).toBe('pending');
        expect(win.destroyed).toBe(false)
    });

    test('Paste runs the browser\'s own Paste command and settles nothing', async () => {
        const {settled, win} = openPrompt();

        win.webContents.ipc.emit(PROMPT_CHANNELS.action, {}, 'paste');

        expect(win.webContents.pasteCalls).toBe(1);
        expect(await pendingOr(settled)).toBe('pending')
    });

    for (const [path, settle] of [
        ['Cancel',                win => win.webContents.ipc.emit(PROMPT_CHANNELS.action, {}, 'cancel')],
        ['closing the window',    win => win.emit('closed')],
        ['a renderer crash',      win => win.webContents.emit('render-process-gone')],
        ['an unknown intent then closing', win => {
            win.webContents.ipc.emit(PROMPT_CHANNELS.action, {}, 'submit');
            win.emit('closed')
        }]
    ]) {
        test(`${path} settles null and destroys the window`, async () => {
            const {settled, win} = openPrompt();

            settle(win);

            await expect(settled).resolves.toBeNull();
            expect(win.destroyed).toBe(true)
        })
    }

    test('a document that fails to load settles null', async () => {
        const {settled, win} = openPrompt({loadFails: true});

        await expect(settled).resolves.toBeNull();
        expect(win.destroyed).toBe(true)
    });

    test('validate keeps the window open on rejection, shows one sentence, resizes once for the alert, and settles once a later submit passes', async () => {
        const
            seen = [],
            {settled, win} = openPrompt({
                intent  : {provider: null, stepId: 'plane-credential'},
                method  : 'setup-credential',
                validate: async value => {
                    seen.push(value);

                    return value === PAT
                        ? {ok: true}
                        : {message: 'GitHub didn\'t accept that token. Check it and try again.', ok: false}
                }
            });

        // Initial height report
        win.webContents.ipc.emit(PROMPT_CHANNELS.size, {}, 260);
        expect(win.contentSizes).toEqual([[PROMPT_SIZE.width, 260]]);

        // Bad token: rejected inside the open window
        win.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, 'ghp_madeUpTokenNeverAccepted');
        expect(await pendingOr(settled)).toBe('pending');
        expect(win.destroyed, 'window stays open on rejected token').toBe(false);
        expect(win.webContents.sent.filter(([ch]) => ch === PROMPT_CHANNELS.error)).toEqual([
            [PROMPT_CHANNELS.error, {checking: true, message: ''}],
            [PROMPT_CHANNELS.error, {checking: false, message: 'GitHub didn\'t accept that token. Check it and try again.'}]
        ]);

        // Preload reports grown height after error line appears -> main fits once
        win.webContents.ipc.emit(PROMPT_CHANNELS.size, {}, 304);
        win.webContents.ipc.emit(PROMPT_CHANNELS.size, {}, 390);
        expect(win.contentSizes).toEqual([[PROMPT_SIZE.width, 260], [PROMPT_SIZE.width, 304]]);

        // Valid token on second try -> closes and settles
        win.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, PAT);
        await expect(settled).resolves.toBe(PAT);
        expect(win.destroyed).toBe(true);
        expect(seen).toEqual(['ghp_madeUpTokenNeverAccepted', PAT])
    });

    test('canceling while validate is in-flight settles null immediately and ignores a late ok verdict', async () => {
        let resolveValidation;

        const {settled, win} = openPrompt({
            method  : 'setup-credential',
            validate: () => new Promise(resolve => { resolveValidation = resolve })
        });

        win.webContents.ipc.emit(PROMPT_CHANNELS.submit, {}, PAT);
        expect(await pendingOr(settled)).toBe('pending');

        win.webContents.ipc.emit(PROMPT_CHANNELS.action, {}, 'cancel');
        await expect(settled).resolves.toBeNull();
        expect(win.destroyed).toBe(true);

        resolveValidation({ok: true});
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(win.webContents.sent.filter(([ch]) => ch === PROMPT_CHANNELS.error)).toEqual([
            [PROMPT_CHANNELS.error, {checking: true, message: ''}]
        ])
    });

    test('renderCredentialPromptDocument renders a hidden alert by default and an escaped visible alert when error is provided', () => {
        const
            clean  = renderCredentialPromptDocument({label: 'GitHub token', submit: 'Save token'}),
            failed = renderCredentialPromptDocument({
                error : 'GitHub didn\'t accept <that> token.',
                label : 'GitHub token',
                submit: 'Save token'
            });

        expect(clean).toContain('<p class="error" role="alert" hidden></p>');
        expect(failed).toContain('<p class="error" role="alert">GitHub didn\'t accept &lt;that&gt; token.</p>');
        expect(failed).toContain('class="is-invalid"');
        expect(failed).not.toMatch(/<script/i)
    });
});

/**
 * @summary A DOM element double with listeners, `closest()` over a parent chain, and `dataset`.
 * @param {Object} [props={}]
 * @returns {Object}
 */
function element(props = {}) {
    const
        classes   = new Set(),
        listeners = {};

    return {
        classList: {
            add(name) { classes.add(name) },
            contains(name) { return classes.has(name) },
            remove(name) { classes.delete(name) }
        },
        dataset: {},
        parent : null,
        ...props,
        addEventListener(type, fn) { (listeners[type] ??= []).push(fn) },
        closest(selector) {
            const attr = selector.match(/^\[data-(\w+)\]$/)?.[1];

            for (let node = this; node; node = node.parent) {
                if (attr && node.dataset[attr] !== undefined) return node
            }

            return null
        },
        dispatch(type, event = {}) {
            for (const fn of listeners[type] ?? []) fn({preventDefault() {}, target: this, ...event})
        },
        focus() { this.focused = true }
    }
}

/**
 * @summary Runs the preload against DOM and `ipcRenderer` doubles, then fires `DOMContentLoaded`.
 * @returns {Promise<Object>} The doubles and every message the preload sent.
 */
async function loadPreload() {
    const
        body         = {scrollHeight: 287},
        ipcListeners = {},
        sent         = [],
        input        = element({disabled: false, id: 'credential', value: ''}),
        submit       = element({disabled: true, textContent: 'Save token'}),
        paste        = element({dataset: {action: 'paste'}, disabled: false}),
        cancel       = element({dataset: {action: 'cancel'}}),
        errorEl      = element({hidden: true, textContent: ''}),
        form         = element({
            querySelector: selector => {
                if (selector === '[type="submit"]') return submit;
                if (selector === '[data-action="paste"]') return paste;
                if (selector === '.error') return errorEl;
                return null
            }
        }),
        win          = element();

    vm.runInNewContext(await readFile(preloadPath, 'utf8'), {
        document: {
            body,
            getElementById: id => id === 'credential' ? input : null,
            querySelector : selector => selector === 'form' ? form : null
        },
        require(name) {
            if (name !== 'electron') throw new Error(`unexpected preload dependency: ${name}`);

            return {
                ipcRenderer: {
                    on  : (channel, fn) => { (ipcListeners[channel] ??= []).push(fn) },
                    send: (...args) => sent.push(args)
                }
            }
        },
        window: win
    });

    win.dispatch('DOMContentLoaded');

    // the load-time size report, set aside so each arm below sees only what its own input sent
    const
        sized   = sent.splice(0),
        receive = (channel, payload) => {
            for (const fn of ipcListeners[channel] ?? []) fn({}, payload)
        };

    return {body, cancel, errorEl, form, input, paste, receive, sent, sized, submit, win}
}

test.describe('harness/credentialPrompt.preload — the window\'s own wiring', () => {
    test('the preload speaks exactly the channels main listens on', async () => {
        const source = await readFile(preloadPath, 'utf8');

        expect(source).toContain(`'${PROMPT_CHANNELS.submit}'`);
        expect(source).toContain(`'${PROMPT_CHANNELS.action}'`);
        expect(source).toContain(`'${PROMPT_CHANNELS.size}'`);
        expect(source).toContain(`'${PROMPT_CHANNELS.error}'`)
    });

    test('the preload reports the body\'s natural height once, on load', async () => {
        const {sized} = await loadPreload();

        expect(sized).toEqual([[PROMPT_CHANNELS.size, 287]])
    });

    test('typing enables the submit button only for a non-blank value', async () => {
        const {input, submit} = await loadPreload();

        input.value = '  ';
        input.dispatch('input');
        expect(submit.disabled).toBe(true);

        input.value = PAT;
        input.dispatch('input');
        expect(submit.disabled).toBe(false)
    });

    test('a submit hands the value to main once and clears the field', async () => {
        const {form, input, sent, submit} = await loadPreload();

        input.value = PAT;
        form.dispatch('submit');

        expect(sent).toEqual([[PROMPT_CHANNELS.submit, PAT]]);
        expect(input.value).toBe('');
        expect(submit.disabled).toBe(true);

        form.dispatch('submit');
        expect(sent).toHaveLength(1)
    });

    test('Paste and Cancel reach main as intents, with the field focused', async () => {
        const {cancel, form, input, paste, sent} = await loadPreload();

        form.dispatch('click', {target: paste});
        form.dispatch('click', {target: cancel});
        form.dispatch('click', {target: element()});

        expect(sent).toEqual([[PROMPT_CHANNELS.action, 'paste'], [PROMPT_CHANNELS.action, 'cancel']]);
        expect(input.focused).toBe(true)
    });

    test('Escape cancels; other keys stay in the page', async () => {
        const {sent, win} = await loadPreload();

        win.dispatch('keydown', {key: 'a'});
        win.dispatch('keydown', {key: 'Escape'});

        expect(sent).toEqual([[PROMPT_CHANNELS.action, 'cancel']])
    });

    test('validation channel toggles checking state, displays a rejected message with focus and height refit, and clears invalid border on next input', async () => {
        const {body, cancel, errorEl, form, input, paste, receive, sent, submit} = await loadPreload();

        receive(PROMPT_CHANNELS.error, {checking: true, message: ''});
        expect(input.disabled).toBe(true);
        expect(paste.disabled).toBe(true);
        expect(submit.disabled).toBe(true);
        expect(submit.textContent).toBe('Checking…');
        expect(errorEl.hidden).toBe(true);

        // Paste is ignored while checking; Cancel still goes through
        form.dispatch('click', {target: paste});
        form.dispatch('click', {target: cancel});
        expect(sent).toEqual([[PROMPT_CHANNELS.action, 'cancel']]);
        sent.length = 0;

        body.scrollHeight = 324;
        receive(PROMPT_CHANNELS.error, {checking: false, message: 'GitHub didn\'t accept that token. Check it and try again.'});
        expect(input.disabled).toBe(false);
        expect(paste.disabled).toBe(false);
        expect(submit.textContent).toBe('Save token');
        expect(errorEl.hidden).toBe(false);
        expect(errorEl.textContent).toBe('GitHub didn\'t accept that token. Check it and try again.');
        expect(input.classList.contains('is-invalid')).toBe(true);
        expect(input.focused).toBe(true);
        expect(sent).toEqual([[PROMPT_CHANNELS.size, 324]]);

        input.value = PAT;
        input.dispatch('input');
        expect(input.classList.contains('is-invalid')).toBe(false);
        expect(submit.disabled).toBe(false)
    });
});
