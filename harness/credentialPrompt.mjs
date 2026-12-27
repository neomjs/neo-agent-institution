/**
 * @module harness/credentialPrompt
 * @summary The window in which the packaged shell asks for a credential: a native password field in
 * a window of its own. The cockpit's renderer and the App Worker never hold the credential.
 *
 * The field is the platform's own, so macOS turns on Secure Event Input while it has focus (typed
 * keys stay invisible to processes holding Input Monitoring), and caret, selection and undo come
 * with it. The document carries no script, and its policy allows none. A
 * preload that belongs to this window alone hands the value to main once, on submit, over the
 * window's own `webContents.ipc`, and main destroys the window on every settle path.
 */

/**
 * @type {Number}
 */
export const MAX_CREDENTIAL_LENGTH = 1024;

/**
 * The channels between the window's preload and main: `submit` carries the value once, `action`
 * carries `cancel` or `paste`, `size` carries the document's natural height once.
 * @type {{action: String, size: String, submit: String}}
 */
export const PROMPT_CHANNELS = Object.freeze({
    action: 'credential-prompt-action',
    size  : 'credential-prompt-size',
    submit: 'credential-prompt-submit'
});

/**
 * The window's content area in CSS pixels. The height starts at a value the known content fits, and
 * is then set to the document's own measured height, within `minHeight`…`maxHeight`.
 * @type {{height: Number, maxHeight: Number, minHeight: Number, width: Number}}
 */
export const PROMPT_SIZE = Object.freeze({height: 320, maxHeight: 720, minHeight: 200, width: 540});

/**
 * @summary The content height a size report may set: the measured height rounded up and clamped to
 * the band, or `null` for anything that is not a positive finite number.
 * @param {*} value What the window's preload reported.
 * @returns {Number|null}
 */
export function acceptContentHeight(value) {
    if (!Number.isFinite(value) || value <= 0) return null;

    return Math.min(PROMPT_SIZE.maxHeight, Math.max(PROMPT_SIZE.minHeight, Math.ceil(value)))
}

/**
 * What the field asks for. A plane signs in with the forge its repositories live on, so the label
 * names both.
 * @type {String}
 */
export const CREDENTIAL_LABEL = 'GitHub or GitLab PAT';

/**
 * The submit button's text, keyed by the credential-bearing request.
 * @type {Object}
 */
const SUBMIT_TEXT = {
    connectTenant        : 'Admit',
    defineAgent          : 'Add agent',
    'plane-attach'       : 'Connect',
    replaceSeatCredential: 'Replace token',
    setPlaneCredential   : 'Update token'
};

/**
 * The line under the heading, keyed like {@link SUBMIT_TEXT}. Add collects the account token once
 * for repositories and the connected Agent OS; the legacy plane prompt changes that binding only;
 * seat token replacement carries distinct copy per operator-selected scope (`forge` vs
 * `forge-and-bound-plane`).
 * @type {Object}
 */
const HINT_TEXT = {
    default              : 'Use the one your team\'s plane signs in with. Only this app\'s main process receives it.',
    defineAgent          : 'Use this agent\'s account token for repository access and the connected Agent OS. Enter it once; Fleet reuses it at Start.',
    replaceSeatCredential: {
        forge                  : 'Use a new account token for this agent\'s repository access. Any bound Agent OS credential stays unchanged.',
        'forge-and-bound-plane': 'Use a new account token for this agent\'s repository access and the connected Agent OS.'
    },
    setPlaneCredential   : 'Use this agent\'s account token for the connected Agent OS.'
};

/**
 * The model providers whose key the setup asks for, keyed by the consented preset's
 * `NEO_MODEL_PROVIDER`: the name people know, and the page that issues the key.
 * @type {Object}
 */
const KEY_PROVIDERS = {
    gemini: {name: 'Gemini', page: 'aistudio.google.com/apikey'}
};

/**
 * @summary The credential a submit may settle with: trimmed, non-empty and within the cap, or `null`,
 * which keeps the window open.
 * @param {*} value What the window's preload sent.
 * @returns {String|null}
 */
export function acceptSubmittedCredential(value) {
    if (typeof value !== 'string') return null;

    const credential = value.trim();

    return credential && credential.length <= MAX_CREDENTIAL_LENGTH ? credential : null
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"]/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[char])
}

function formatPlaneTarget(plane) {
    const raw = typeof plane === 'string' ? plane.trim() : '';

    if (!raw) return 'the connected Agent OS';

    try {
        return `Agent OS (${new URL(raw).host || raw})`
    } catch {
        return `Agent OS (${raw})`
    }
}

/**
 * @summary The setup's two secrets, each in its own words: the GitHub token of a team that is just being
 * created, and the key of the model provider. One text for both would put one secret in the other's place.
 * @param {Object|null} intent `{stepId, provider}`
 * @returns {{heading: String, hint: String, label: String, submit: String, title: String}}
 */
function describeSetupCredential(intent) {
    const
        kept     = 'The app keeps it in a file that only you can read.',
        provider = KEY_PROVIDERS[intent?.provider],
        isKey    = intent?.stepId === 'provider-key',
        label    = isKey ? `${provider?.name ?? 'provider'} API key` : 'GitHub token',
        heading  = `Enter your ${label}`;

    return {
        heading,
        hint  : isKey
            ? `${provider ? `Create one at ${provider.page}. ` : ''}Your GitHub token doesn't work here. ${kept}`
            : `It lets your agents read and write your repositories, and it signs you in here. ${kept}`,
        label,
        submit: isKey ? 'Save key' : 'Save token',
        title : heading
    }
}

/**
 * @summary Resolves the heading, field label, hint and submit verb for a credential prompt request.
 * @param {Object} [options={}]
 * @param {Object|null} [options.intent=null]
 * @param {String} [options.method='plane-attach']
 * @param {String|null} [options.plane=null]
 * @returns {{heading: String, hint: String, label: String, submit: String, title: String}}
 */
export function describeCredentialPrompt({intent = null, method = 'plane-attach', plane = null} = {}) {
    if (method === 'setup-credential') return describeSetupCredential(intent);

    const
        submit = SUBMIT_TEXT[method] || SUBMIT_TEXT['plane-attach'],
        agent  = typeof intent?.githubUsername === 'string' ? intent.githubUsername.trim() : '',
        forge  = intent?.forge === 'gitlab' ? 'GitLab' : (agent || intent?.forge === 'github' ? 'GitHub' : null);

    if (method === 'defineAgent' && (agent || forge || plane)) {
        const
            forgeName = forge || 'GitHub',
            label     = `${forgeName} PAT`,
            heading   = agent ? `Enter ${agent}'s ${label}` : `Enter your ${label}`,
            subject   = agent ? `${agent}'s ${forgeName} token` : 'this agent\'s account token',
            target    = formatPlaneTarget(plane);

        return {
            heading,
            hint : `Use ${subject} for repository access and ${target}. Enter it once; Fleet reuses it at Start.`,
            label,
            submit,
            title: heading
        }
    }

    if (method === 'replaceSeatCredential') {
        const
            seatId    = typeof intent?.id === 'string' ? intent.id.trim() : '',
            withPlane = intent?.scope === 'forge-and-bound-plane',
            subject   = seatId ? `${seatId}'s` : 'this agent\'s',
            target    = formatPlaneTarget(plane),
            heading   = withPlane
                ? `Replace ${subject} repository and Agent OS token`
                : `Replace ${subject} repository token`,
            hint      = withPlane
                ? (plane
                    ? `Use a new account token for ${subject} repository access and ${target}.`
                    : HINT_TEXT.replaceSeatCredential['forge-and-bound-plane'])
                : HINT_TEXT.replaceSeatCredential.forge;

        return {
            heading,
            hint,
            label: CREDENTIAL_LABEL,
            submit,
            title: heading
        }
    }

    return {
        heading: `Enter your ${CREDENTIAL_LABEL}`,
        hint   : HINT_TEXT[method] || HINT_TEXT.default,
        label  : CREDENTIAL_LABEL,
        submit,
        title  : `Enter ${CREDENTIAL_LABEL}`
    }
}

/**
 * @summary The page the window loads: a heading, the password field with a Paste button, and the
 * Cancel and submit buttons.
 * @param {Object} options
 * @param {String} options.label What the field asks for, e.g. {@link CREDENTIAL_LABEL}.
 * @param {String} options.submit The submit button's text.
 * @param {String} [options.heading] The heading text.
 * @param {String} [options.hint] The line under the heading; defaults to the plane's own sign-in.
 * @param {String} [options.title] The document title.
 * @returns {String}
 */
export function renderCredentialPromptDocument({label, submit, heading = `Enter your ${label}`, hint = HINT_TEXT.default, title = `Enter ${label}`}) {
    const
        safeHeading = escapeHtml(heading),
        safeHint    = escapeHtml(hint),
        safeLabel   = escapeHtml(label),
        safeSubmit  = escapeHtml(submit),
        safeTitle   = escapeHtml(title);

    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${safeTitle}</title><style>
*{box-sizing:border-box}
body{background:#151922;color:#edf2ff;font:14px/1.5 system-ui,sans-serif;margin:0;padding:28px 32px}
h1{font-size:18px;font-weight:600;margin:0 0 6px}
p{color:#b9c4d8;margin:0 0 18px}
label{display:block;font-size:12px;font-weight:600;margin:0 0 6px}
.field{display:flex;gap:8px}
input{background:#0e1118;border:1px solid #3a4458;border-radius:6px;color:#edf2ff;flex:1;font:inherit;height:36px;padding:0 12px}
input:focus{border-color:#4f7cff;box-shadow:0 0 0 3px rgba(79,124,255,.25);outline:none}
input::placeholder{color:#8ea4c8}
button{background:#232a38;border:1px solid #3a4458;border-radius:6px;color:#edf2ff;cursor:pointer;font:inherit;padding:5px 14px}
button:hover{background:#2c3547}
button:disabled{cursor:default;opacity:.45}
footer{display:flex;gap:10px;justify-content:flex-end;margin-top:22px}
.primary{background:#4f7cff;border-color:#4f7cff;font-weight:600}
.primary:hover:not(:disabled){background:#3d6af0}
</style></head><body>
<form>
<h1>${safeHeading}</h1>
<p>${safeHint}</p>
<label for="credential">${safeLabel}</label>
<div class="field"><input id="credential" type="password" autocomplete="off" spellcheck="false" maxlength="${MAX_CREDENTIAL_LENGTH}" placeholder="Paste with ⌘V, or type" autofocus><button type="button" data-action="paste">Paste</button></div>
<footer><button type="button" data-action="cancel">Cancel</button><button type="submit" class="primary" disabled>${safeSubmit}</button></footer>
</form>
</body></html>`
}

/**
 * @summary Creates the prompt the plane broker and the Fleet capability share.
 * @param {Object} options
 * @param {Function} options.BrowserWindow Electron `BrowserWindow`.
 * @param {Object} options.Menu Electron `Menu`, for the field's right-click menu.
 * @param {Function} [options.getPlane] Optional resolver returning the bound Agent OS plane URL/label.
 * @param {String} options.preloadPath Absolute path of `credentialPrompt.preload.cjs`.
 * @returns {Function} `({event, intent, method, plane}) => Promise<String|null>`: the credential, or `null` when canceled.
 */
export function createCredentialPrompt({BrowserWindow, Menu, getPlane = null, preloadPath}) {
    return function promptCredential({event, intent = null, method, plane = null}) {
        const
            text   = describeCredentialPrompt({intent, method, plane: plane ?? getPlane?.() ?? null}),
            parent = BrowserWindow.fromWebContents(event.sender),
            win    = new BrowserWindow({
                backgroundColor: '#151922',
                fullscreenable : false,
                height         : PROMPT_SIZE.height,
                maximizable    : false,
                minimizable    : false,
                modal          : Boolean(parent),
                parent         : parent?.isDestroyed() ? undefined : parent,
                resizable      : false,
                show           : false,
                title          : text.title,
                // the size is the page's, with or without a title bar (modal on macOS is a sheet)
                useContentSize : true,
                width          : PROMPT_SIZE.width,
                webPreferences : {
                    contextIsolation: true,
                    nodeIntegration : false,
                    preload         : preloadPath,
                    sandbox         : true,
                    webSecurity     : true
                }
            }),
            contents = win.webContents;

        return new Promise(resolve => {
            let settled = false;

            const complete = value => {
                if (settled) return;

                settled = true;
                !win.isDestroyed() && win.destroy();
                resolve(value)
            };

            contents.ipc.on(PROMPT_CHANNELS.submit, (ipcEvent, value) => {
                const credential = acceptSubmittedCredential(value);

                credential && complete(credential)
            });

            // the window fits its content, so no wording, font or label length scrolls the page
            contents.ipc.once(PROMPT_CHANNELS.size, (ipcEvent, value) => {
                const height = acceptContentHeight(value);

                height && !win.isDestroyed() && win.setContentSize(PROMPT_SIZE.width, height)
            });

            contents.ipc.on(PROMPT_CHANNELS.action, (ipcEvent, action) => {
                if (action === 'cancel') complete(null);
                // the browser's own Paste command, the one ⌘V reaches through the Edit menu
                else if (action === 'paste') contents.paste()
            });

            contents.on('context-menu', () => {
                Menu.buildFromTemplate([{role: 'paste'}, {role: 'selectAll'}]).popup({window: win})
            });

            win.once('closed', () => complete(null));
            contents.once('render-process-gone', () => complete(null));
            win.once('ready-to-show', () => {
                win.show();
                win.focus()
            });
            win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(renderCredentialPromptDocument(text))).catch(() => complete(null))
        })
    }
}
