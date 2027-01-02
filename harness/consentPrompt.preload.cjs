const {ipcRenderer} = require('electron');

// The consent window's own preload (consentPrompt.mjs). The page carries no script, so this
// isolated world enforces the anti-accidental-yes rules: focus starts on Cancel, Enter never
// confirms (even if focus moves to Confirm), Confirm stays disabled until main's single settle
// clock sends `consent-prompt-ready`, Escape cancels immediately, the overflow cue tracks the
// single scrollable middle region, and the natural height is reported once so main fits the sheet.
// Channel names mirror CONSENT_CHANNELS: a sandboxed preload cannot import that ES module.
let mainReady = false,
    onReady   = null;

ipcRenderer.once('consent-prompt-ready', () => {
    mainReady = true;
    onReady?.()
});

window.addEventListener('DOMContentLoaded', () => {
    const
        top        = document.querySelector('.consent-top'),
        scrollBody = document.querySelector('.consent-body'),
        bodyInner  = document.querySelector('.consent-body-inner'),
        bottom     = document.querySelector('.consent-bottom'),
        scrollCue  = document.querySelector('[data-role="scroll-cue"]'),
        cancelBtn  = document.querySelector('[data-action="cancel"]'),
        confirmBtn = document.querySelector('[data-action="confirm"]');

    let settled      = false,
        resized      = false,
        sized        = false,
        targetHeight = null;

    const sendAction = action => {
        if (settled) return;

        settled = true;
        cancelBtn && (cancelBtn.disabled = true);
        confirmBtn && (confirmBtn.disabled = true);
        ipcRenderer.send('consent-prompt-action', action)
    };

    const updateOverflowCue = () => {
        if (!scrollBody || !scrollCue || !sized) return;

        // Measure natural fit with the cue hidden so the cue's own height never holds itself open.
        if (!scrollCue.hidden) {
            scrollCue.hidden = true
        }

        if (scrollBody.scrollHeight - scrollBody.clientHeight <= 2) {
            return
        }

        if (scrollBody.scrollHeight - scrollBody.clientHeight - scrollBody.scrollTop > 2) {
            scrollCue.hidden = false;

            if (scrollBody.scrollHeight - scrollBody.clientHeight - scrollBody.scrollTop <= 2) {
                scrollCue.hidden = true
            }
        }
    };

    const tryJudgeAfterSize = () => {
        const viewportHeight = window.innerHeight;

        if (!resized && targetHeight !== null && typeof viewportHeight === 'number' && viewportHeight > 0 &&
            Math.abs(viewportHeight - targetHeight) > 2) {
            return
        }

        sized = true;
        updateOverflowCue()
    };

    const enableConfirm = () => {
        if (!sized) {
            sized = true;
            updateOverflowCue()
        }

        if (!settled && confirmBtn) {
            confirmBtn.disabled = false
        }
    };

    onReady = enableConfirm;

    if (confirmBtn) {
        confirmBtn.disabled = !mainReady
    }

    cancelBtn?.focus();

    const naturalHeight = top && bodyInner && bottom
        ? Math.ceil(top.offsetHeight + bodyInner.offsetHeight + bottom.offsetHeight) + 2
        : document.body.scrollHeight;

    ipcRenderer.once('consent-prompt-size', (ipcEvent, appliedHeight) => {
        targetHeight = Number.isFinite(appliedHeight) ? appliedHeight : null;
        tryJudgeAfterSize()
    });
    ipcRenderer.send('consent-prompt-size', naturalHeight);

    if (scrollBody) {
        scrollBody.scrollTop = 0;
        scrollBody.addEventListener('scroll', updateOverflowCue)
    }

    window.addEventListener('resize', () => {
        resized = true;

        if (targetHeight !== null || sized) {
            sized = true;
            updateOverflowCue()
        }
    });

    document.addEventListener('click', event => {
        const action = event.target?.closest?.('[data-action]')?.dataset?.action;

        if (action === 'cancel') {
            sendAction('cancel')
        } else if (action === 'confirm' && event.isTrusted === true && mainReady && confirmBtn && !confirmBtn.disabled) {
            sendAction('confirm')
        }
    });

    window.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            sendAction('cancel');
            return
        }

        if (event.key === 'Enter') {
            const focusedAction = document.activeElement?.dataset?.action;

            if (focusedAction === 'cancel') {
                event.preventDefault();
                sendAction('cancel')
            } else {
                event.preventDefault();
                event.stopPropagation()
            }
        }
    }, true)
});
