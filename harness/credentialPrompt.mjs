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

import {
    acceptContentHeight,
    escapeHtml,
    openSheetWindow,
    PROMPT_SIZE,
    renderSheetDocument
} from './sheetPrompt.mjs';

export {acceptContentHeight, PROMPT_SIZE};

/**
 * @type {Number}
 */
export const MAX_CREDENTIAL_LENGTH = 1024;

/**
 * The channels between the window's preload and main: `submit` carries the value once, `action`
 * carries `cancel` or `paste`, `size` carries the document's natural height, and `error` carries
 * main-process validation state (`checking` / rejection message) when a caller supplies `validate`.
 * @type {{action: String, error: String, size: String, submit: String}}
 */
export const PROMPT_CHANNELS = Object.freeze({
    action: 'credential-prompt-action',
    error : 'credential-prompt-error',
    size  : 'credential-prompt-size',
    submit: 'credential-prompt-submit'
});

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
 * @summary The page the window loads: a heading, the password field with a Paste button, an inline
 * validation alert line (hidden until a submitted credential is rejected), and the Cancel and submit
 * buttons.
 * @param {Object} options
 * @param {String} options.label What the field asks for, e.g. {@link CREDENTIAL_LABEL}.
 * @param {String} options.submit The submit button's text.
 * @param {String|null} [options.error=null] Optional initial validation error sentence.
 * @param {String} [options.heading] The heading text.
 * @param {String} [options.hint] The line under the heading; defaults to the plane's own sign-in.
 * @param {String} [options.title] The document title.
 * @returns {String}
 */
export function renderCredentialPromptDocument({label, submit, error = null, heading = `Enter your ${label}`, hint = HINT_TEXT.default, title = `Enter ${label}`}) {
    const
        safeError   = typeof error === 'string' && error.trim() ? escapeHtml(error.trim()) : '',
        safeHeading = escapeHtml(heading),
        safeHint    = escapeHtml(hint),
        safeLabel   = escapeHtml(label),
        safeSubmit  = escapeHtml(submit),
        styles      = [
            'label{display:block;font-size:12px;font-weight:600;margin:0 0 6px}',
            '.field{display:flex;gap:8px}',
            'input{background:#0e1118;border:1px solid #3a4458;border-radius:6px;color:#edf2ff;flex:1;font:inherit;height:36px;padding:0 12px}',
            'input:focus{border-color:#4f7cff;box-shadow:0 0 0 3px rgba(79,124,255,.25);outline:none}',
            'input.is-invalid{border-color:#e05a68}',
            'input.is-invalid:focus{border-color:#ff7b88;box-shadow:0 0 0 3px rgba(224,90,104,.25)}',
            'input::placeholder{color:#8ea4c8}',
            '.error{color:#ff8a93;font-size:13px;line-height:1.45;margin:10px 0 0}',
            '.error[hidden]{display:none}'
        ].join('\n'),
        bodyHtml    = `<form>
<h1>${safeHeading}</h1>
<p>${safeHint}</p>
<label for="credential">${safeLabel}</label>
<div class="field"><input id="credential" type="password" autocomplete="off" spellcheck="false" maxlength="${MAX_CREDENTIAL_LENGTH}" placeholder="Paste with ⌘V, or type"${safeError ? ' class="is-invalid"' : ''} autofocus><button type="button" data-action="paste">Paste</button></div>
<p class="error" role="alert"${safeError ? '' : ' hidden'}>${safeError}</p>
<footer><button type="button" data-action="cancel">Cancel</button><button type="submit" class="primary" disabled>${safeSubmit}</button></footer>
</form>`;

    return renderSheetDocument({bodyHtml, styles, title})
}

/**
 * @summary Creates the prompt the plane broker, setup broker, and Fleet capability share. When a
 * caller passes `validate(credential)`, the window stays open while the check runs and on any
 * `{ok: false, message}` rejection, showing the one-sentence message and letting the operator retry
 * or cancel without closing the sheet.
 * @param {Object} options
 * @param {Function} options.BrowserWindow Electron `BrowserWindow`.
 * @param {Object} options.Menu Electron `Menu`, for the field's right-click menu.
 * @param {Function} [options.getPlane] Optional resolver returning the bound Agent OS plane URL/label.
 * @param {String} options.preloadPath Absolute path of `credentialPrompt.preload.cjs`.
 * @returns {Function} `({event, intent, method, plane, validate}) => Promise<String|null>`: the credential, or `null` when canceled.
 */
export function createCredentialPrompt({BrowserWindow, Menu, getPlane = null, preloadPath}) {
    return function promptCredential({event, intent = null, method, plane = null, validate = null}) {
        const text = describeCredentialPrompt({intent, method, plane: plane ?? getPlane?.() ?? null});

        return openSheetWindow({
            BrowserWindow,
            cancelValue: null,
            event,
            html       : renderCredentialPromptDocument(text),
            onSetup({complete, contents, win}) {
                let settled       = false,
                    validating    = false,
                    pendingResize = null;

                const finish = value => {
                    if (settled) return;

                    settled = true;

                    if (pendingResize) {
                        contents.ipc.removeListener?.(PROMPT_CHANNELS.size, pendingResize);
                        pendingResize = null
                    }

                    complete(value)
                };

                win.once('closed', () => { settled = true });
                contents.once('render-process-gone', () => { settled = true });

                const resizeOnce = () => {
                    if (pendingResize) {
                        contents.ipc.removeListener?.(PROMPT_CHANNELS.size, pendingResize)
                    }

                    pendingResize = (ipcEvent, value) => {
                        pendingResize = null;

                        const height = acceptContentHeight(value, PROMPT_SIZE);

                        height && !win.isDestroyed() && win.setContentSize(PROMPT_SIZE.width, height);
                        !win.isDestroyed() && contents.send(PROMPT_CHANNELS.size, height)
                    };

                    contents.ipc.once(PROMPT_CHANNELS.size, pendingResize)
                };

                contents.ipc.on(PROMPT_CHANNELS.submit, async (ipcEvent, value) => {
                    if (settled || validating) return;

                    const credential = acceptSubmittedCredential(value);

                    if (!credential) return;

                    if (typeof validate !== 'function') {
                        finish(credential);
                        return
                    }

                    validating = true;
                    !win.isDestroyed() && contents.send(PROMPT_CHANNELS.error, {checking: true, message: ''});

                    let verdict;

                    try {
                        verdict = await validate(credential)
                    } catch {
                        verdict = {message: 'Could not check that credential. Try again.', ok: false}
                    }

                    validating = false;

                    if (settled || win.isDestroyed()) return;

                    if (verdict?.ok) {
                        finish(credential);
                        return
                    }

                    const message = typeof verdict?.message === 'string' && verdict.message.trim()
                        ? verdict.message.trim()
                        : 'That credential was not accepted. Check it and try again.';

                    resizeOnce();
                    contents.send(PROMPT_CHANNELS.error, {checking: false, message})
                });

                contents.ipc.on(PROMPT_CHANNELS.action, (ipcEvent, action) => {
                    if (action === 'cancel') finish(null);
                    // the browser's own Paste command, the one ⌘V reaches through the Edit menu
                    else if (action === 'paste' && !validating) contents.paste()
                });

                contents.on('context-menu', () => {
                    Menu.buildFromTemplate([{role: 'paste'}, {role: 'selectAll'}]).popup({window: win})
                })
            },
            preloadPath,
            size       : PROMPT_SIZE,
            sizeChannel: PROMPT_CHANNELS.size,
            title      : text.title
        })
    }
}
