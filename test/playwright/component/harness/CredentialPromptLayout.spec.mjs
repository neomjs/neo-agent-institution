import {expect, test} from '@playwright/test';
import {
    PROMPT_SIZE,
    acceptContentHeight,
    describeCredentialPrompt,
    renderCredentialPromptDocument
} from '../../../../harness/credentialPrompt.mjs';
import {VERIFY_MESSAGES} from '../../../../harness/credentialVerify.mjs';

/**
 * @summary Real Chromium layout geometry witnesses for the credential prompt sheet in its rejected
 * validation state: verifies that showing a one-sentence GitHub or Gemini rejection message keeps
 * the field, alert, Paste, Cancel, and submit controls inside the auto-fitted content height with
 * zero vertical or horizontal clipping.
 */
test.describe('harness/credentialPrompt — real browser layout geometry', () => {
    for (const [label, intent, error] of [
        ['GitHub rejected token', {provider: null, stepId: 'plane-credential'}, VERIFY_MESSAGES.githubInvalid],
        ['Gemini rejected API key', {provider: 'gemini', stepId: 'provider-key'}, VERIFY_MESSAGES.geminiInvalid],
        ['Forge token in provider-key slot', {provider: 'gemini', stepId: 'provider-key'}, VERIFY_MESSAGES.forgeTokenAsKey]
    ]) {
        test(`${label}: error alert fits inside the auto-fitted sheet with zero clipping or scrollbars`, async ({page}) => {
            const text = describeCredentialPrompt({intent, method: 'setup-credential'});

            await page.setViewportSize({height: PROMPT_SIZE.height, width: PROMPT_SIZE.width});
            await page.setContent(renderCredentialPromptDocument({...text, error}), {waitUntil: 'domcontentloaded'});

            const measured = await page.evaluate(() => document.body.scrollHeight);
            const fitted   = acceptContentHeight(measured, PROMPT_SIZE);

            expect(fitted).not.toBeNull();
            expect(fitted).toBeGreaterThanOrEqual(PROMPT_SIZE.minHeight);
            expect(fitted).toBeLessThanOrEqual(PROMPT_SIZE.maxHeight);

            await page.setViewportSize({height: fitted, width: PROMPT_SIZE.width});

            const metrics = await page.evaluate(() => {
                const
                    input  = document.getElementById('credential').getBoundingClientRect(),
                    alert  = document.querySelector('.error').getBoundingClientRect(),
                    cancel = document.querySelector('[data-action="cancel"]').getBoundingClientRect(),
                    submit = document.querySelector('[type="submit"]').getBoundingClientRect();

                return {
                    alertBottom  : alert.bottom,
                    alertHeight  : alert.height,
                    alertText    : document.querySelector('.error').textContent,
                    alertTop     : alert.top,
                    cancelBottom : cancel.bottom,
                    docScrollH   : document.scrollingElement.scrollHeight,
                    docScrollW   : document.scrollingElement.scrollWidth,
                    innerHeight  : window.innerHeight,
                    innerWidth   : window.innerWidth,
                    inputBottom  : input.bottom,
                    submitBottom : submit.bottom,
                    submitRight  : submit.right
                }
            });

            expect(metrics.alertText).toBe(error);
            expect(metrics.alertHeight).toBeGreaterThan(14);
            expect(metrics.alertTop).toBeGreaterThanOrEqual(metrics.inputBottom);
            expect(metrics.cancelBottom).toBeLessThanOrEqual(metrics.innerHeight);
            expect(metrics.submitBottom).toBeLessThanOrEqual(metrics.innerHeight);
            expect(metrics.submitRight).toBeLessThanOrEqual(metrics.innerWidth);
            expect(metrics.docScrollH).toBeLessThanOrEqual(metrics.innerHeight + 1);
            expect(metrics.docScrollW).toBeLessThanOrEqual(metrics.innerWidth)
        })
    }
});
