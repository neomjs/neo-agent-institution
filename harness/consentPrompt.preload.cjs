const {ipcRenderer} = require('electron');

// The consent window's own preload (consentPrompt.mjs). The page carries no script, so this
// isolated world enforces the anti-accidental-yes rules: focus starts on Cancel, Enter never
// confirms (even if focus moves to Confirm), Confirm stays disabled for the initial dwell pause,
// Escape cancels, and the body's natural height is reported once so main fits the sheet to it.
// Channel names mirror CONSENT_CHANNELS: a sandboxed preload cannot import that ES module.
window.addEventListener('DOMContentLoaded', () => {
    const
        root       = document.querySelector('.consent-root'),
        cancelBtn  = document.querySelector('[data-action="cancel"]'),
        confirmBtn = document.querySelector('[data-action="confirm"]'),
        rawDelay   = Number(root?.dataset?.delayMs),
        delayMs    = Number.isFinite(rawDelay) && rawDelay >= 0 ? rawDelay : 500;

    let ready   = delayMs === 0,
        settled = false;

    const sendAction = action => {
        if (settled) return;

        settled = true;
        cancelBtn && (cancelBtn.disabled = true);
        confirmBtn && (confirmBtn.disabled = true);
        ipcRenderer.send('consent-prompt-action', action)
    };

    cancelBtn?.focus();
    ipcRenderer.send('consent-prompt-size', document.body.scrollHeight);

    const enableConfirm = () => {
        if (!settled) {
            ready = true;
            confirmBtn && (confirmBtn.disabled = false)
        }
    };

    if (confirmBtn) {
        if (ready) {
            confirmBtn.disabled = false
        } else {
            confirmBtn.disabled = true;
            ipcRenderer.once?.('consent-prompt-ready', enableConfirm);
            setTimeout(enableConfirm, delayMs)
        }
    }

    document.addEventListener('click', event => {
        const action = event.target?.closest?.('[data-action]')?.dataset?.action;

        if (action === 'cancel') {
            sendAction('cancel')
        } else if (action === 'confirm' && ready && confirmBtn && !confirmBtn.disabled) {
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
