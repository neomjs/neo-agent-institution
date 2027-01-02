/**
 * @module harness/sheetPrompt
 * @summary Shared window shell, CSP document frame, auto-sizing clamp, and settle/destroy lifecycle
 * used by the Electron main-owned sheet prompts ({@link module:harness/credentialPrompt} and
 * {@link module:harness/consentPrompt}).
 */

/**
 * Default content area in CSS pixels for main-owned prompt sheets. The window opens at `height`
 * and resizes once to the document's measured height clamped to `minHeight`…`maxHeight`.
 * @type {Readonly<{height: Number, maxHeight: Number, minHeight: Number, width: Number}>}
 */
export const PROMPT_SIZE = Object.freeze({height: 320, maxHeight: 720, minHeight: 200, width: 540});

/**
 * Shared baseline styles for scriptless main-owned sheet documents.
 * @type {String}
 */
export const SHEET_BASE_CSS = [
    '*{box-sizing:border-box}',
    'body{background:#151922;color:#edf2ff;font:14px/1.5 system-ui,sans-serif;margin:0;padding:28px 32px}',
    'h1{font-size:18px;font-weight:600;margin:0 0 6px}',
    'p{color:#b9c4d8;margin:0 0 18px}',
    'button{background:#232a38;border:1px solid #3a4458;border-radius:6px;color:#edf2ff;cursor:pointer;font:inherit;padding:5px 14px}',
    'button:hover{background:#2c3547}',
    'button:disabled{cursor:default;opacity:.45}',
    'footer{display:flex;gap:10px;justify-content:flex-end;margin-top:22px}',
    '.primary{background:#4f7cff;border-color:#4f7cff;font-weight:600}',
    '.primary:hover:not(:disabled){background:#3d6af0}'
].join('\n');

/**
 * @summary Escapes HTML metacharacters so untrusted text is rendered strictly as literal characters.
 * @param {*} value
 * @returns {String}
 */
export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"]/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[char])
}

/**
 * @summary The content height a size report may set: the measured height rounded up and clamped to
 * `bounds`, or `null` for anything that is not a positive finite number.
 * @param {*} value What the window's preload reported.
 * @param {{maxHeight: Number, minHeight: Number}} [bounds=PROMPT_SIZE]
 * @returns {Number|null}
 */
export function acceptContentHeight(value, bounds = PROMPT_SIZE) {
    if (!Number.isFinite(value) || value <= 0) return null;

    return Math.min(bounds.maxHeight, Math.max(bounds.minHeight, Math.ceil(value)))
}

/**
 * @summary Wraps `bodyHtml` in the strict scriptless CSP document shared by all main-owned sheets.
 * @param {Object} options
 * @param {String} options.bodyHtml
 * @param {String} [options.styles='']
 * @param {String} options.title
 * @returns {String}
 */
export function renderSheetDocument({bodyHtml, styles = '', title}) {
    const
        safeTitle = escapeHtml(title),
        css       = styles ? `${SHEET_BASE_CSS}\n${styles}` : SHEET_BASE_CSS;

    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${safeTitle}</title><style>
${css}
</style></head><body>
${bodyHtml}
</body></html>`
}

/**
 * @summary Opens one sandboxed, isolated, modal-sheet `BrowserWindow`, auto-fits its height on the
 * preload's size report, runs `onSetup` to wire sheet-specific channels, invokes `onShow` right
 * after showing the painted sheet, and destroys the window on every settle path.
 * @param {Object} options
 * @param {Function} options.BrowserWindow Electron `BrowserWindow`.
 * @param {*} [options.cancelValue=null] Value resolved on close, crash, or load failure.
 * @param {Object} options.event Originating IPC event used to resolve the parent window.
 * @param {String} options.html Complete scriptless HTML document.
 * @param {Function} [options.onSetup] Callback `({complete, contents, win}) => void`.
 * @param {Function} [options.onShow] Optional callback invoked right after `win.show()`.
 * @param {String} options.preloadPath Absolute path of the sheet's dedicated `.preload.cjs`.
 * @param {{height: Number, maxHeight: Number, minHeight: Number, width: Number}} [options.size=PROMPT_SIZE]
 * @param {String} options.sizeChannel IPC channel carrying the document's natural height once.
 * @param {String} options.title Window title.
 * @returns {Promise<*>}
 */
export function openSheetWindow({
    BrowserWindow,
    cancelValue = null,
    event,
    html,
    onSetup     = null,
    onShow      = null,
    preloadPath,
    size        = PROMPT_SIZE,
    sizeChannel,
    title
}) {
    const
        parent   = BrowserWindow.fromWebContents(event.sender),
        win      = new BrowserWindow({
            backgroundColor: '#151922',
            fullscreenable : false,
            height         : size.height,
            maximizable    : false,
            minimizable    : false,
            modal          : Boolean(parent),
            parent         : parent?.isDestroyed() ? undefined : parent,
            resizable      : false,
            show           : false,
            title,
            // the size is the page's, with or without a title bar (modal on macOS is a sheet)
            useContentSize : true,
            width          : size.width,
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

        // the window fits its content, so no wording, font or label length clips the footer
        contents.ipc.once(sizeChannel, (ipcEvent, value) => {
            const height = acceptContentHeight(value, size);

            height && !win.isDestroyed() && win.setContentSize(size.width, height);
            !win.isDestroyed() && contents.send(sizeChannel, height)
        });

        onSetup?.({complete, contents, win});

        win.once('closed', () => complete(cancelValue));
        contents.once('render-process-gone', () => complete(cancelValue));
        win.once('ready-to-show', () => {
            if (settled || win.isDestroyed()) return;

            win.show();
            win.focus();
            onShow?.({contents, win})
        });
        win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => complete(cancelValue))
    })
}
