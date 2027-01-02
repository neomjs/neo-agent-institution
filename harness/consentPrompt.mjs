/**
 * @module harness/consentPrompt
 * @summary The Electron main-owned confirmation sheet shown whenever the Brain answers a Fleet
 * verb with `requiresConfirmation: true` (permission approvals and oversight-affecting option
 * changes). Renders strictly what the Brain sent for this exact call — never page-authored copy —
 * puts initial focus on Cancel, blocks Enter from ever confirming, enforces a 500 ms confirm delay
 * in both preload and main, and allows only one sheet open at a time (`busy`).
 */

import {
    escapeHtml,
    openSheetWindow,
    renderSheetDocument
} from './sheetPrompt.mjs';

/**
 * The IPC channels between `consentPrompt.preload.cjs` and main.
 * @type {Readonly<{action: String, size: String}>}
 */
export const CONSENT_CHANNELS = Object.freeze({
    action: 'consent-prompt-action',
    ready : 'consent-prompt-ready',
    size  : 'consent-prompt-size'
});

/**
 * Minimum dwell time in milliseconds before the Confirm button accepts input (enforced independently
 * in preload and main).
 * @type {Number}
 */
export const CONSENT_DELAY_MS = 500;

/**
 * Content-area dimensions in CSS pixels for the confirmation sheet.
 * @type {Readonly<{height: Number, maxHeight: Number, minHeight: Number, width: Number}>}
 */
export const CONSENT_SIZE = Object.freeze({height: 360, maxHeight: 720, minHeight: 240, width: 600});

const CONSENT_CSS = [
    '.consent-header{display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}',
    '.badge{background:#232a38;border:1px solid #3a4458;border-radius:999px;color:#c9d6f0;font-size:11px;font-weight:600;padding:2px 9px;letter-spacing:.02em}',
    '.badge-kind{background:#1b2640;border-color:#3b5899;color:#9cc0ff}',
    '.warning{background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.55);border-radius:6px;color:#fde68a;font-size:12px;line-height:1.45;margin:0 0 14px;padding:9px 12px}',
    '.section{margin:0 0 14px}',
    '.section-label{color:#9aa7c0;font-size:11px;font-weight:600;letter-spacing:.04em;margin:0 0 5px;text-transform:uppercase}',
    '.code-box{background:#0e1118;border:1px solid #2e374a;border-radius:6px;color:#edf2ff;font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;margin:0;max-height:220px;overflow-y:auto;overflow-wrap:anywhere;padding:10px 12px;white-space:pre-wrap}',
    '.code-box:focus{border-color:#4f7cff;outline:none}',
    '.agent-quote{background:#11151f;border-left:3px solid #64748b;border-radius:0 6px 6px 0;color:#cbd5e1;font-style:italic;margin:0;overflow-wrap:anywhere;padding:8px 12px;white-space:pre-wrap}',
    '.option-box{background:#1a2130;border:1px solid #313d54;border-radius:6px;color:#edf2ff;font-size:13px;padding:9px 12px}',
    '.option-kind{color:#9aa7c0;font-size:12px;margin-left:6px}',
    '.hint{color:#9aa7c0;font-size:12px;margin:10px 0 0}',
    'button:focus{border-color:#4f7cff;box-shadow:0 0 0 3px rgba(79,124,255,.28);outline:none}'
].join('\n');

/**
 * @summary Normalizes the Brain's `requiresConfirmation` response into explicit display sections
 * without ever consulting page-supplied fields.
 * @param {Object} [options={}]
 * @param {String} [options.method='answerPermission']
 * @param {Object|null} [options.prompt=null] Brain response payload carrying `asked`, `option`, and `seatId`.
 * @returns {Object}
 */
export function describeConsentPrompt({method = 'answerPermission', prompt = null} = {}) {
    const
        asked               = prompt?.asked && typeof prompt.asked === 'object' ? prompt.asked : null,
        seat                = typeof prompt?.seatId === 'string' && prompt.seatId.trim() ? prompt.seatId.trim() : 'Agent',
        kind                = typeof asked?.kind === 'string' && asked.kind.trim() ? asked.kind.trim() : (method === 'setSeatOption' ? 'config_option' : 'action'),
        isOptionChange      = kind === 'config_option' || method === 'setSeatOption',
        command             = typeof asked?.command === 'string' && asked.command.length > 0 ? asked.command : null,
        paths               = Array.isArray(asked?.paths) ? asked.paths.filter(item => typeof item === 'string' && item.length > 0) : [],
        details             = typeof asked?.details === 'string' && asked.details.length > 0 ? asked.details : null,
        agentTitle          = typeof asked?.agentTitle === 'string' && asked.agentTitle.trim().length > 0 ? asked.agentTitle.trim() : null,
        summary             = typeof asked?.summary === 'string' && asked.summary.trim().length > 0 ? asked.summary : '(no description provided)',
        hiddenCodePoints    = Array.isArray(asked?.hiddenCodePoints) ? asked.hiddenCodePoints.filter(cp => typeof cp === 'string' && cp.length > 0) : [],
        hasHiddenCharacters = Boolean(asked?.hasHiddenCharacters) || hiddenCodePoints.length > 0,
        optionName          = typeof prompt?.option?.name === 'string' && prompt.option.name.trim().length > 0 ? prompt.option.name.trim() : null,
        optionKind          = typeof prompt?.option?.kind === 'string' && prompt.option.kind.trim().length > 0 ? prompt.option.kind.trim() : null,
        heading             = isOptionChange ? `Confirm setting change for ${seat}` : `Confirm action for ${seat}`,
        confirmLabel        = isOptionChange
            ? (optionName ? `Apply: ${optionName}` : 'Confirm change')
            : (optionName || 'Allow');

    return {
        agentTitle,
        command,
        confirmLabel,
        details,
        hasHiddenCharacters,
        heading,
        hiddenCodePoints,
        isOptionChange,
        kind,
        optionKind,
        optionName,
        paths,
        seat,
        summary,
        title: heading
    }
}

/**
 * @summary Renders the scriptless HTML confirmation sheet from a normalized Brain prompt description.
 * @param {Object} description Output of {@link describeConsentPrompt}.
 * @param {Object} [options={}]
 * @param {Number} [options.delayMs=CONSENT_DELAY_MS]
 * @returns {String}
 */
export function renderConsentPromptDocument(description, {delayMs = CONSENT_DELAY_MS} = {}) {
    const
        safeDelay = Number.isFinite(delayMs) && delayMs >= 0 ? Math.floor(delayMs) : CONSENT_DELAY_MS,
        sections  = [];

    if (description.hasHiddenCharacters) {
        const codes = description.hiddenCodePoints.length
            ? `: ${escapeHtml(description.hiddenCodePoints.join(', '))}`
            : '';

        sections.push(`<div class="warning" role="alert"><strong>Hidden or direction-changing characters detected${codes}.</strong> Invisible code points are shown explicitly as <code>[U+XXXX]</code>.</div>`)
    }

    if (description.isOptionChange) {
        sections.push(`<div class="section"><div class="section-label">Requested change</div><pre class="code-box" data-section="change" tabindex="0">${escapeHtml(description.command || description.summary)}</pre></div>`)
    } else {
        if (description.command) {
            sections.push(`<div class="section"><div class="section-label">Command</div><pre class="code-box" data-section="command" tabindex="0">${escapeHtml(description.command)}</pre></div>`)
        }

        if (description.paths.length) {
            sections.push(`<div class="section"><div class="section-label">Paths</div><pre class="code-box" data-section="paths" tabindex="0">${escapeHtml(description.paths.join('\n'))}</pre></div>`)
        }

        if (description.details) {
            const label = description.command || description.paths.length ? 'Additional arguments' : 'Requested input';

            sections.push(`<div class="section"><div class="section-label">${label}</div><pre class="code-box" data-section="details" tabindex="0">${escapeHtml(description.details)}</pre></div>`)
        } else if (!description.command && !description.paths.length) {
            sections.push(`<div class="section"><div class="section-label">Requested action</div><pre class="code-box" data-section="summary" tabindex="0">${escapeHtml(description.summary)}</pre></div>`)
        }
    }

    if (description.agentTitle) {
        sections.push(`<div class="section"><div class="section-label">Agent&apos;s own title (unverified quote)</div><blockquote class="agent-quote" data-section="agent-title">${escapeHtml(description.agentTitle)}</blockquote></div>`)
    }

    const
        optionDisplay = description.optionName || description.confirmLabel,
        optionKindTag = description.optionKind && description.optionKind !== 'config_option'
            ? `<span class="option-kind">(${escapeHtml(description.optionKind)})</span>`
            : '',
        optionHeading = description.isOptionChange ? 'Selected setting' : 'Selected option',
        bodyHtml      = `<div class="consent-root" data-delay-ms="${safeDelay}">
<div class="consent-header"><span class="badge" data-field="seat">${escapeHtml(description.seat)}</span><span class="badge badge-kind" data-field="kind">${escapeHtml(description.kind)}</span></div>
<h1>${escapeHtml(description.heading)}</h1>
${sections.join('\n')}
<div class="section"><div class="section-label">${optionHeading}</div><div class="option-box" data-section="option">${escapeHtml(optionDisplay)}${optionKindTag}</div></div>
<p class="hint">Cancel stays focused by default. Enter never confirms.</p>
<footer><button type="button" data-action="cancel" autofocus>Cancel</button><button type="button" data-action="confirm" class="primary" disabled>${escapeHtml(description.confirmLabel)}</button></footer>
</div>`;

    return renderSheetDocument({
        bodyHtml,
        styles: CONSENT_CSS,
        title : description.title
    })
}

/**
 * @summary Creates the single-at-a-time confirmation sheet provider wired into `fleetCapability`.
 * Returns `'confirm'` only after the user clicks Confirm past `delayMs`, `'busy'` immediately if
 * another confirmation sheet is already open, or `'cancel'` on Cancel, Escape, close, or error.
 * @param {Object} options
 * @param {Function} options.BrowserWindow Electron `BrowserWindow`.
 * @param {Number} [options.delayMs=CONSENT_DELAY_MS] Minimum dwell time before confirm is accepted.
 * @param {Function} [options.now=Date.now] Clock hook for deterministic tests.
 * @param {String} options.preloadPath Absolute path of `consentPrompt.preload.cjs`.
 * @returns {Function} `({event, method, prompt}) => Promise<'busy'|'cancel'|'confirm'>`
 */
export function createConsentPrompt({BrowserWindow, delayMs = CONSENT_DELAY_MS, now = () => Date.now(), preloadPath}) {
    let open = false;

    return function promptConsent({event, method = 'answerPermission', prompt = null}) {
        if (open) {
            return Promise.resolve('busy')
        }

        open = true;

        const
            effectiveDelay = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : CONSENT_DELAY_MS,
            description    = describeConsentPrompt({method, prompt});

        let openedAt   = now(),
            readyTimer = null;

        const clearReadyTimer = () => {
            if (readyTimer) {
                clearTimeout(readyTimer);
                readyTimer = null
            }
        };

        return openSheetWindow({
            BrowserWindow,
            cancelValue: 'cancel',
            event,
            html       : renderConsentPromptDocument(description, {delayMs: effectiveDelay}),
            onReady() {
                openedAt = Math.max(openedAt, now())
            },
            onSetup({complete, contents, win}) {
                const scheduleReady = () => {
                    clearReadyTimer();

                    if (typeof contents.send !== 'function') return;

                    readyTimer = setTimeout(() => {
                        readyTimer = null;
                        !win.isDestroyed() && contents.send(CONSENT_CHANNELS.ready)
                    }, effectiveDelay);
                    readyTimer.unref?.()
                };

                contents.ipc.on(CONSENT_CHANNELS.action, (ipcEvent, action) => {
                    if (action === 'cancel') {
                        complete('cancel')
                    } else if (action === 'confirm' && now() - openedAt >= effectiveDelay) {
                        complete('confirm')
                    }
                });

                contents.ipc.once(CONSENT_CHANNELS.size, () => {
                    openedAt = Math.max(openedAt, now());
                    scheduleReady()
                })
            },
            preloadPath,
            size       : CONSENT_SIZE,
            sizeChannel: CONSENT_CHANNELS.size,
            title      : description.title
        }).finally(() => {
            clearReadyTimer();
            open = false
        })
    }
}
