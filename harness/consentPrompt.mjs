/**
 * @module harness/consentPrompt
 * @summary The Electron main-owned confirmation sheet shown whenever the Brain answers a Fleet
 * verb with `requiresConfirmation: true` (`answerPermission`, `approvePublishRevision`,
 * `setModelLaneState`, `setPublishSwitch`, `setSeatOption`, or any future verb). Decides heading
 * and confirm-button copy strictly from the trusted RPC `method` and `option.kind` — never
 * agent-authored text or `asked.kind` — renders every field the Brain sent inside one scrollable
 * middle region between sticky header and footer, starts a single main-owned 500 ms settle clock
 * when the sheet is shown, blocks Enter from confirming, and allows only one sheet open at a time
 * (`busy`).
 */

import {
    escapeHtml,
    openSheetWindow,
    renderSheetDocument
} from './sheetPrompt.mjs';

/**
 * The IPC channels between `consentPrompt.preload.cjs` and main.
 * @type {Readonly<{action: String, ready: String, size: String}>}
 */
export const CONSENT_CHANNELS = Object.freeze({
    action: 'consent-prompt-action',
    ready : 'consent-prompt-ready',
    size  : 'consent-prompt-size'
});

/**
 * Minimum dwell time in milliseconds after the sheet is shown before main enables and accepts
 * Confirm.
 * @type {Number}
 */
export const CONSENT_DELAY_MS = 500;

/**
 * Content-area dimensions in CSS pixels for the confirmation sheet.
 * @type {Readonly<{height: Number, maxHeight: Number, minHeight: Number, width: Number}>}
 */
export const CONSENT_SIZE = Object.freeze({height: 360, maxHeight: 720, minHeight: 240, width: 600});

/**
 * Maximum character length displayed for agent-authored names and titles (`option.name`,
 * `asked.agentTitle`). Longer strings are cut with an ellipsis so agent prose never crowds the
 * structured action fields.
 * @type {Number}
 */
export const MAX_AGENT_NAME_LENGTH = 80;

/**
 * The ten tool kinds defined by the Agent Client Protocol (`ToolKind`). Any other `asked.kind`
 * value is ignored so agent-supplied text never appears in the fixed header.
 * @type {ReadonlySet<String>}
 */
export const KNOWN_TOOL_KINDS = Object.freeze(new Set([
    'delete',
    'edit',
    'execute',
    'fetch',
    'move',
    'other',
    'read',
    'search',
    'switch_mode',
    'think'
]));

/**
 * Shell-owned primary button wording keyed by the four ACP permission `option.kind` values.
 * Uses a null-prototype lookup so inherited object properties (such as `constructor` or
 * `toString`) never match, and agent-authored `option.name` never supplies button text.
 * @type {Readonly<Record<String, String>>}
 */
const PERMISSION_CONFIRM_LABELS = Object.freeze(Object.assign(Object.create(null), {
    allow_always : 'Allow always',
    allow_once   : 'Allow once',
    reject_always: 'Refuse always',
    reject_once  : 'Refuse once'
}));

/**
 * The four ACP permission option kinds that may appear beside trusted action copy.
 * @type {ReadonlySet<String>}
 */
export const KNOWN_OPTION_KINDS = Object.freeze(new Set(Object.keys(PERMISSION_CONFIRM_LABELS)));

function isKnownOptionKind(kind) {
    return typeof kind === 'string' && Object.hasOwn(PERMISSION_CONFIRM_LABELS, kind)
}

function isKnownToolKind(kind) {
    return typeof kind === 'string' && KNOWN_TOOL_KINDS.has(kind)
}

function permissionConfirmLabel(optionKind) {
    return isKnownOptionKind(optionKind) ? PERMISSION_CONFIRM_LABELS[optionKind] : 'Yes, do it'
}

/**
 * @summary Trims and bounds an agent-authored label or title to `maxLength` Unicode code points
 * with a trailing ellipsis when truncated.
 * @param {*}      value
 * @param {Number} [maxLength=MAX_AGENT_NAME_LENGTH]
 * @returns {String|null}
 */
function truncateAgentName(value, maxLength = MAX_AGENT_NAME_LENGTH) {
    if (typeof value !== 'string') return null;

    const trimmed = value.trim();

    if (!trimmed.length) return null;

    const chars = Array.from(trimmed);

    if (chars.length <= maxLength) return trimmed;

    return `${chars.slice(0, maxLength - 1).join('').trimEnd()}…`
}

/**
 * Trusted RPC-method presentation table. `method` comes from the validated Fleet request in main,
 * never from agent-authored `asked.kind`.
 * @type {Readonly<Record<String, Object>>}
 */
const METHOD_SPECS = Object.freeze(Object.assign(Object.create(null), {
    answerPermission: Object.freeze({
        cancelHint   : 'Cancel leaves the request open.',
        confirmLabel : ({optionKind}) => permissionConfirmLabel(optionKind),
        detailsLabel : 'Requested input',
        heading      : ({seat}) => seat ? `Confirm action for ${seat}` : 'Confirm action',
        optionHeading: 'Selected option',
        optionIsAgent: true,
        primaryLabel : 'Command',
        subject      : ({seat}) => seat || 'Agent'
    }),
    approvePublishRevision: Object.freeze({
        cancelHint   : 'Cancel leaves the post waiting.',
        confirmLabel : () => 'Approve the post',
        detailsLabel : 'Post',
        heading      : () => 'Publish this post?',
        optionHeading: null,
        optionIsAgent: false,
        primaryLabel : 'Post',
        subject      : () => 'Publishing'
    }),
    setModelLaneState: Object.freeze({
        cancelHint   : 'Cancel leaves the model lane unchanged.',
        confirmLabel : () => 'Change it',
        detailsLabel : 'Requested change',
        heading      : ({lane}) => lane ? `Confirm ${lane} model lane change` : 'Confirm model lane change',
        optionHeading: 'Target lane state',
        optionIsAgent: false,
        primaryLabel : 'Requested change',
        subject      : ({lane}) => lane ? `LM Studio · ${lane}` : 'LM Studio'
    }),
    setPublishSwitch: Object.freeze({
        cancelHint   : 'Cancel leaves automatic posting unchanged.',
        confirmLabel : () => 'Change it',
        detailsLabel : 'Requested change',
        heading      : () => 'Change how posts go out?',
        optionHeading: null,
        optionIsAgent: false,
        primaryLabel : 'Requested change',
        subject      : ({peer}) => peer ? `Publishing · ${peer}` : 'Publishing'
    }),
    setSeatOption: Object.freeze({
        cancelHint   : 'Cancel leaves the setting unchanged.',
        confirmLabel : () => 'Change it',
        detailsLabel : 'Requested input',
        heading      : ({seat}) => seat ? `Confirm setting change for ${seat}` : 'Confirm setting change',
        optionHeading: 'Selected setting',
        optionIsAgent: true,
        primaryLabel : 'Requested change',
        subject      : ({seat}) => seat || 'Agent'
    })
}));

const UNKNOWN_METHOD_SPEC = Object.freeze({
    cancelHint   : 'Cancel leaves the request open.',
    confirmLabel : ({optionKind}) => permissionConfirmLabel(optionKind),
    detailsLabel : 'Requested input',
    heading      : ({seat}) => seat ? `Confirm action for ${seat}` : 'Confirm action',
    optionHeading: 'Selected option',
    optionIsAgent: true,
    primaryLabel : 'Command',
    subject      : ({seat}) => seat || 'Fleet'
});

const CONSENT_CSS = [
    'html,body{height:100%;margin:0;overflow:hidden;padding:0}',
    '.consent-root{display:flex;flex-direction:column;height:100%;overflow:hidden}',
    '.consent-top{border-bottom:1px solid #252d3d;flex-shrink:0;padding:20px 28px 14px}',
    '.consent-top h1{margin:0;overflow-wrap:anywhere}',
    '.consent-header{display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}',
    '.badge{background:#232a38;border:1px solid #3a4458;border-radius:999px;color:#c9d6f0;font-size:11px;font-weight:600;max-width:100%;overflow-wrap:anywhere;padding:2px 9px;letter-spacing:.02em}',
    '.badge-kind{background:#1b2640;border-color:#3b5899;color:#9cc0ff}',
    '.badge-method{background:#2a223b;border-color:#5a4585;color:#d6c2ff}',
    '.consent-body{flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto}',
    '.consent-body-inner{padding:16px 28px}',
    '.warning{background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.55);border-radius:6px;color:#fde68a;font-size:12px;line-height:1.45;margin:0 0 14px;overflow-wrap:anywhere;padding:9px 12px}',
    '.section{margin:0 0 14px}',
    '.section:last-child{margin-bottom:0}',
    '.section-label{color:#9aa7c0;font-size:11px;font-weight:600;letter-spacing:.04em;margin:0 0 5px;text-transform:uppercase}',
    '.code-box{background:#0e1118;border:1px solid #2e374a;border-radius:6px;color:#edf2ff;font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;margin:0;overflow-wrap:anywhere;padding:10px 12px;white-space:pre-wrap}',
    '.code-box:focus{border-color:#4f7cff;outline:none}',
    '.agent-quote{background:#11151f;border-left:3px solid #64748b;border-radius:0 6px 6px 0;color:#cbd5e1;font-style:italic;margin:0;overflow-wrap:anywhere;padding:8px 12px;white-space:pre-wrap}',
    '.option-box{background:#1a2130;border:1px solid #313d54;border-radius:6px;color:#edf2ff;font-size:13px;overflow-wrap:anywhere;padding:9px 12px}',
    '.option-trusted{font-weight:600}',
    '.option-kind{color:#9aa7c0;font-size:12px;font-weight:400;margin-left:6px}',
    '.agent-option{border-top:1px solid #2b364c;color:#cbd5e1;font-size:12px;margin-top:7px;overflow-wrap:anywhere;padding-top:7px}',
    '.agent-option-tag{color:#9aa7c0;font-weight:600}',
    '.agent-option-value{font-style:italic;overflow-wrap:anywhere;word-break:break-word}',
    '.consent-bottom{background:#151922;border-top:1px solid #252d3d;flex-shrink:0;padding:12px 28px 18px}',
    '.scroll-cue{background:#1b2640;border:1px solid #3b5899;border-radius:6px;color:#9cc0ff;font-size:12px;font-weight:600;margin:0 0 10px;padding:6px 10px;text-align:center}',
    '.scroll-cue[hidden]{display:none}',
    'footer{align-items:center;display:flex;gap:14px;justify-content:space-between;margin-top:0}',
    '.hint{color:#9aa7c0;font-size:12px;margin:0}',
    '.actions{display:flex;flex-shrink:0;gap:10px;white-space:nowrap}',
    'button:focus{border-color:#4f7cff;box-shadow:0 0 0 3px rgba(79,124,255,.28);outline:none}'
].join('\n');

const KNOWN_ASKED_KEYS = new Set([
    'agentTitle', 'command', 'details', 'env',
    'hasHiddenCharacters', 'hiddenCodePoints', 'kind', 'paths', 'summary'
]);

const ENVELOPE_PROMPT_KEYS = new Set([
    'asked', 'ok', 'option', 'requiresConfirmation', 'seatId', 'status'
]);

function defineOwnProp(target, key, value) {
    Object.defineProperty(target, key, {
        configurable: true,
        enumerable  : true,
        value,
        writable    : true
    })
}

function stringifyField(value) {
    if (typeof value === 'string') return value.length > 0 ? value : null;

    if (value && typeof value === 'object') {
        if (!Array.isArray(value) && Object.keys(value).length === 0) return null;

        try {
            return JSON.stringify(value, null, 2)
        } catch {
            return String(value)
        }
    }

    return null
}

function extractExtraAsked(asked) {
    if (!asked) return null;

    const extras = {};
    let   count  = 0;

    for (const [key, value] of Object.entries(asked)) {
        if (KNOWN_ASKED_KEYS.has(key) || value === undefined || value === null || value === '') continue;

        defineOwnProp(extras, key, value);
        count++
    }

    return count > 0 ? stringifyField(extras) : null
}

function extractExtraPromptFields(prompt) {
    if (!prompt || typeof prompt !== 'object') return null;

    const extras = {};
    let   count  = 0;

    for (const [key, value] of Object.entries(prompt)) {
        if (ENVELOPE_PROMPT_KEYS.has(key) || value === undefined || value === null || value === '') continue;
        if (key === 'reason' && value === 'confirmation-required') continue;

        defineOwnProp(extras, key, value);
        count++
    }

    return count > 0 ? stringifyField(extras) : null
}

/**
 * @summary Normalizes the Brain's `requiresConfirmation` response into explicit display sections
 * keyed strictly by the trusted RPC `method`, without ever trusting `asked.kind` to alter layout,
 * emitting protocol kinds only from their known allow-lists, bounding agent-authored names, and
 * preserving `asked.summary` plus extra payload fields beside `asked` on unknown verbs.
 * @param {Object} [options={}]
 * @param {String|null} [options.method=null] Trusted Fleet RPC method name from main.
 * @param {Object|null} [options.prompt=null] Brain response payload carrying `asked`, `option`, `seatId`, `lane`, `enabled`, etc.
 * @returns {Object}
 */
export function describeConsentPrompt({method = null, prompt = null} = {}) {
    const
        methodName          = typeof method === 'string' && method.trim() ? method.trim() : null,
        knownMethod         = Boolean(methodName && Object.hasOwn(METHOD_SPECS, methodName)),
        spec                = knownMethod ? METHOD_SPECS[methodName] : UNKNOWN_METHOD_SPEC,
        asked               = prompt?.asked && typeof prompt.asked === 'object' ? prompt.asked : null,
        seat                = typeof prompt?.seatId === 'string' && prompt.seatId.trim() ? prompt.seatId.trim() : null,
        peer                = typeof prompt?.peer === 'string' && prompt.peer.trim() ? prompt.peer.trim() : null,
        lane                = typeof prompt?.lane === 'string' && prompt.lane.trim() ? prompt.lane.trim() : null,
        enabled             = typeof prompt?.enabled === 'boolean' ? prompt.enabled : null,
        rawKind             = typeof asked?.kind === 'string' && asked.kind.trim() ? asked.kind.trim() : null,
        kind                = isKnownToolKind(rawKind) ? rawKind : null,
        command             = typeof asked?.command === 'string' && asked.command.length > 0 ? asked.command : null,
        paths               = Array.isArray(asked?.paths) ? asked.paths.filter(item => typeof item === 'string' && item.length > 0) : [],
        details             = stringifyField(asked?.details),
        env                 = stringifyField(asked?.env),
        extraDetails        = extractExtraAsked(asked),
        promptExtras        = knownMethod ? null : extractExtraPromptFields(prompt),
        agentTitle          = truncateAgentName(asked?.agentTitle),
        rawSummary          = typeof asked?.summary === 'string' && asked.summary.trim().length > 0
            ? asked.summary
            : (typeof prompt?.asked === 'string' && prompt.asked.trim().length > 0 ? prompt.asked : null),
        summary             = rawSummary ?? '(no description provided)',
        hiddenCodePoints    = Array.isArray(asked?.hiddenCodePoints) ? asked.hiddenCodePoints.filter(cp => typeof cp === 'string' && cp.length > 0) : [],
        hasHiddenCharacters = Boolean(asked?.hasHiddenCharacters) || hiddenCodePoints.length > 0,
        optionName          = truncateAgentName(prompt?.option?.name),
        rawOptionKind       = typeof prompt?.option?.kind === 'string' && prompt.option.kind.trim().length > 0 ? prompt.option.kind.trim() : null,
        optionKind          = isKnownOptionKind(rawOptionKind) ? rawOptionKind : null,
        value               = typeof prompt?.value === 'string' || typeof prompt?.value === 'boolean' || typeof prompt?.value === 'number' ? String(prompt.value) : null,
        heading             = spec.heading({lane, method: methodName, peer, seat}),
        subject             = spec.subject({lane, method: methodName, peer, seat}),
        confirmLabel        = spec.confirmLabel({optionKind});

    return {
        agentTitle,
        cancelHint   : spec.cancelHint,
        command,
        confirmLabel,
        details,
        detailsLabel : spec.detailsLabel || 'Requested input',
        enabled,
        env,
        extraDetails,
        hasHiddenCharacters,
        heading,
        hiddenCodePoints,
        kind,
        knownMethod,
        lane,
        method       : methodName,
        optionHeading: spec.optionHeading,
        optionIsAgent: spec.optionIsAgent,
        optionKind,
        optionName,
        paths,
        peer,
        primaryLabel : spec.primaryLabel,
        promptExtras,
        rawSummary,
        seat,
        subject,
        summary,
        value
    }
}

/**
 * @summary Renders the scriptless HTML confirmation sheet from a normalized Brain prompt description
 * with a pinned header, single scrollable middle region, scroll-overflow cue, and pinned footer.
 * @param {Object} description Output of {@link describeConsentPrompt}.
 * @returns {String}
 */
export function renderConsentPromptDocument(description) {
    const
        sections        = [],
        renderedSummary = !description.knownMethod && Boolean(description.rawSummary);

    if (description.hasHiddenCharacters) {
        const codes = description.hiddenCodePoints.length
            ? `: ${escapeHtml(description.hiddenCodePoints.join(', '))}`
            : '';

        sections.push(`<div class="warning" role="alert"><strong>Hidden or direction-changing characters detected${codes}.</strong> Invisible code points are shown explicitly as <code>[U+XXXX]</code>.</div>`)
    }

    if (renderedSummary) {
        sections.push(`<div class="section"><div class="section-label">Summary</div><pre class="code-box" data-section="summary" tabindex="0">${escapeHtml(description.rawSummary)}</pre></div>`)
    }

    if (description.command) {
        sections.push(`<div class="section"><div class="section-label">${escapeHtml(description.primaryLabel)}</div><pre class="code-box" data-section="command" tabindex="0">${escapeHtml(description.command)}</pre></div>`)
    }

    if (description.paths.length) {
        sections.push(`<div class="section"><div class="section-label">Paths (${description.paths.length})</div><pre class="code-box" data-section="paths" tabindex="0">${escapeHtml(description.paths.join('\n'))}</pre></div>`)
    }

    if (description.details) {
        const label = description.command || description.paths.length
            ? 'Additional arguments'
            : (description.detailsLabel || 'Requested input');

        sections.push(`<div class="section"><div class="section-label">${escapeHtml(label)}</div><pre class="code-box" data-section="details" tabindex="0">${escapeHtml(description.details)}</pre></div>`)
    }

    if (description.env) {
        sections.push(`<div class="section"><div class="section-label">Environment</div><pre class="code-box" data-section="env" tabindex="0">${escapeHtml(description.env)}</pre></div>`)
    }

    if (description.extraDetails) {
        sections.push(`<div class="section"><div class="section-label">Additional fields</div><pre class="code-box" data-section="extra" tabindex="0">${escapeHtml(description.extraDetails)}</pre></div>`)
    }

    if (description.promptExtras) {
        sections.push(`<div class="section"><div class="section-label">Request details</div><pre class="code-box" data-section="prompt-details" tabindex="0">${escapeHtml(description.promptExtras)}</pre></div>`)
    }

    if (!renderedSummary && !description.command && !description.paths.length && !description.details && !description.env && !description.extraDetails && !description.promptExtras) {
        sections.push(`<div class="section"><div class="section-label">Requested action</div><pre class="code-box" data-section="summary" tabindex="0">${escapeHtml(description.summary)}</pre></div>`)
    }

    const safeAgentTitle = truncateAgentName(description.agentTitle);

    if (safeAgentTitle) {
        sections.push(`<div class="section"><div class="section-label">Agent&apos;s own title (unverified quote)</div><blockquote class="agent-quote" data-section="agent-title">${escapeHtml(safeAgentTitle)}</blockquote></div>`)
    }

    if (description.optionHeading) {
        if (description.method === 'setModelLaneState') {
            const parts = [];

            description.lane && parts.push(`${description.lane} lane`);
            description.enabled !== null && parts.push(description.enabled ? 'On' : 'Off');

            const targetDisplay = parts.length ? parts.join(' -> ') : description.confirmLabel;

            sections.push(`<div class="section"><div class="section-label">${escapeHtml(description.optionHeading)}</div><div class="option-box" data-section="option"><div class="option-trusted">${escapeHtml(targetDisplay)}</div></div></div>`)
        } else if (description.method === 'setSeatOption') {
            const
                safeOptionName = truncateAgentName(description.optionName),
                valueTag       = description.value !== null
                    ? `<span class="option-kind" data-field="option-value">(value: ${escapeHtml(description.value)})</span>`
                    : '',
                agentLabel     = safeOptionName
                    ? `<div class="agent-option"><span class="agent-option-tag">Agent&apos;s choice label (unverified):</span> <span class="agent-option-value" data-field="agent-option-name">${escapeHtml(safeOptionName)}</span></div>`
                    : '';

            sections.push(`<div class="section"><div class="section-label">${escapeHtml(description.optionHeading)}</div><div class="option-box" data-section="option"><div class="option-trusted">${escapeHtml(description.confirmLabel)}${valueTag}</div>${agentLabel}</div></div>`)
        } else {
            const
                safeOptionName = truncateAgentName(description.optionName),
                kindTag        = isKnownOptionKind(description.optionKind)
                    ? `<span class="option-kind">(${escapeHtml(description.optionKind)})</span>`
                    : '',
                agentLabel     = safeOptionName
                    ? `<div class="agent-option"><span class="agent-option-tag">Agent&apos;s option label (unverified):</span> <span class="agent-option-value" data-field="agent-option-name">${escapeHtml(safeOptionName)}</span></div>`
                    : '';

            sections.push(`<div class="section"><div class="section-label">${escapeHtml(description.optionHeading)}</div><div class="option-box" data-section="option"><div class="option-trusted">${escapeHtml(description.confirmLabel)}${kindTag}</div>${agentLabel}</div></div>`)
        }
    }

    const
        badges = [
            `<span class="badge" data-field="subject">${escapeHtml(description.subject)}</span>`,
            ...(description.method && !description.knownMethod ? [`<span class="badge badge-method" data-field="method">${escapeHtml(description.method)}</span>`] : []),
            ...(isKnownToolKind(description.kind) ? [`<span class="badge badge-kind" data-field="kind">${escapeHtml(description.kind)}</span>`] : [])
        ].join(''),
        bodyHtml = `<div class="consent-root">
<header class="consent-top">
<div class="consent-header">${badges}</div>
<h1>${escapeHtml(description.heading)}</h1>
</header>
<main class="consent-body"><div class="consent-body-inner">
${sections.join('\n')}
</div></main>
<div class="consent-bottom">
<div class="scroll-cue" data-role="scroll-cue" aria-live="polite" hidden>&#8595; More details below &mdash; scroll to review</div>
<footer><p class="hint">${escapeHtml(description.cancelHint)}</p><div class="actions"><button type="button" data-action="cancel" autofocus>Cancel</button><button type="button" data-action="confirm" class="primary" disabled>${escapeHtml(description.confirmLabel)}</button></div></footer>
</div>
</div>`;

    return renderSheetDocument({
        bodyHtml,
        styles: CONSENT_CSS,
        title : description.heading
    })
}

/**
 * @summary Creates the single-at-a-time confirmation sheet provider wired into `fleetCapability`.
 * Main owns the single settle clock, started right after the sheet is shown; once `delayMs`
 * elapses, main marks itself ready and sends `CONSENT_CHANNELS.ready` to enable Confirm. Returns
 * `'confirm'` only after that signal, `'busy'` immediately if another sheet is already open, or
 * `'cancel'` on Cancel, Escape, close, or error — always releasing the `open` guard in `finally`.
 * @param {Object} options
 * @param {Function} options.BrowserWindow Electron `BrowserWindow`.
 * @param {Function} [options.clearTimer=clearTimeout] Timer cleanup hook for deterministic tests.
 * @param {Number} [options.delayMs=CONSENT_DELAY_MS] Minimum dwell time after show before confirm is enabled.
 * @param {String} options.preloadPath Absolute path of `consentPrompt.preload.cjs`.
 * @param {Function} [options.setTimer=setTimeout] Timer hook for deterministic tests.
 * @returns {Function} `({event, method, prompt}) => Promise<'busy'|'cancel'|'confirm'>`
 */
export function createConsentPrompt({
    BrowserWindow,
    clearTimer  = clearTimeout,
    delayMs     = CONSENT_DELAY_MS,
    preloadPath,
    setTimer    = setTimeout
}) {
    let open = false;

    return async function promptConsent({event, method = null, prompt = null} = {}) {
        if (open) {
            return 'busy'
        }

        open = true;

        let readyTimer = null;

        const clearReadyTimer = () => {
            if (readyTimer) {
                clearTimer(readyTimer);
                readyTimer = null
            }
        };

        try {
            const
                effectiveDelay = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : CONSENT_DELAY_MS,
                description    = describeConsentPrompt({method, prompt});

            let ready = false;

            return await openSheetWindow({
                BrowserWindow,
                cancelValue: 'cancel',
                event,
                html       : renderConsentPromptDocument(description),
                onSetup({complete, contents}) {
                    contents.ipc.on(CONSENT_CHANNELS.action, (ipcEvent, action) => {
                        if (action === 'cancel') {
                            complete('cancel')
                        } else if (action === 'confirm' && ready) {
                            complete('confirm')
                        }
                    })
                },
                onShow({contents, win}) {
                    const markReady = () => {
                        readyTimer = null;
                        ready      = true;
                        !win.isDestroyed() && contents.send(CONSENT_CHANNELS.ready)
                    };

                    if (effectiveDelay === 0) {
                        markReady();
                        return
                    }

                    readyTimer = setTimer(markReady, effectiveDelay);
                    readyTimer.unref()
                },
                preloadPath,
                size       : CONSENT_SIZE,
                sizeChannel: CONSENT_CHANNELS.size,
                title      : description.heading
            })
        } finally {
            clearReadyTimer();
            open = false
        }
    }
}
