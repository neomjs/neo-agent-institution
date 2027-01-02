const {ipcRenderer} = require('electron');

// The credential window's own preload (credentialPrompt.mjs). The page has no script, so this
// isolated world wires the form: Enter or the submit button hands the value to main once and
// clears the field, Escape or Cancel cancels, Paste asks main for the browser's Paste command.
// When main rejects a submitted credential, the error channel keeps the window open, shows the
// message, re-enables entry, and reports the new height so nothing clips the footer.
// The channel names mirror PROMPT_CHANNELS: a sandboxed preload cannot import that ES module.
window.addEventListener('DOMContentLoaded', () => {
    const
        form       = document.querySelector('form'),
        input      = document.getElementById('credential'),
        submit     = form.querySelector('[type="submit"]'),
        paste      = form.querySelector('[data-action="paste"]'),
        errorEl    = form.querySelector('.error'),
        submitText = submit.textContent ?? '';

    let checking = false;

    // the body's own height (content + padding), not the viewport's, so the window can shrink too
    ipcRenderer.send('credential-prompt-size', document.body.scrollHeight);

    input.addEventListener('input', () => {
        input.classList?.remove('is-invalid');
        submit.disabled = checking || !input.value.trim()
    });

    form.addEventListener('submit', event => {
        event.preventDefault();

        if (checking) return;

        const value = input.value;

        input.value     = '';
        submit.disabled = true;
        value.trim() && ipcRenderer.send('credential-prompt-submit', value)
    });

    form.addEventListener('click', event => {
        const action = event.target.closest('[data-action]')?.dataset.action;

        if (action === 'cancel') {
            !checking && input.focus();
            ipcRenderer.send('credential-prompt-action', 'cancel')
        } else if (action && !checking) {
            input.focus();
            ipcRenderer.send('credential-prompt-action', action)
        }
    });

    window.addEventListener('keydown', event => {
        event.key === 'Escape' && ipcRenderer.send('credential-prompt-action', 'cancel')
    });

    ipcRenderer.on?.('credential-prompt-error', (ipcEvent, payload) => {
        checking = payload?.checking === true;

        if (checking) {
            input.disabled = true;
            if (paste) paste.disabled = true;
            submit.disabled = true;
            if ('textContent' in submit) submit.textContent = 'Checking…';

            if (errorEl) {
                errorEl.hidden      = true;
                errorEl.textContent = ''
            }

            return
        }

        const message = typeof payload?.message === 'string' ? payload.message : '';

        input.disabled = false;
        if (paste) paste.disabled = false;
        submit.disabled = !input.value.trim();
        if ('textContent' in submit) submit.textContent = submitText;

        if (errorEl) {
            errorEl.textContent = message;
            errorEl.hidden      = !message
        }

        if (message) {
            input.classList?.add('is-invalid');
            input.focus();
            ipcRenderer.send('credential-prompt-size', document.body.scrollHeight)
        }
    })
});
