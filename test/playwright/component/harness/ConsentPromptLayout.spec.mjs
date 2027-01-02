import {expect, test} from '@playwright/test';
import {
    CONSENT_SIZE,
    describeConsentPrompt,
    renderConsentPromptDocument
} from '../../../../harness/consentPrompt.mjs';

/**
 * @summary Real Chromium layout geometry witnesses for the confirmation sheet document: verifies
 * that sticky header and footer stay locked inside the viewport with zero vertical drift while
 * `.consent-body` scrolls across a 5,000-character command and 40 paths, that an unknown 3,000-char
 * `asked.kind` never expands the fixed header, and that a medium sheet overflowing the initial
 * 360 px window height fits with zero body overflow once resized to its natural height.
 */
test.describe('harness/consentPrompt — real browser layout geometry', () => {
    test('fixed header and footer stay locked with zero vertical drift while middle body scrolls (5,000-char command + 40 paths)', async ({page}) => {
        const
            longTail    = 'END_OF_5000_CHAR_COMMAND_TOKEN',
            longCommand = `git commit -m "[U+202E]${'a'.repeat(5000 - longTail.length - 20)}${longTail}"`,
            fortyPaths  = Array.from({length: 40}, (_, i) => `/workspace/project/src/module-${String(i + 1).padStart(2, '0')}.mjs`),
            desc        = describeConsentPrompt({
                method: 'answerPermission',
                prompt: {
                    asked : {
                        command            : longCommand,
                        details            : '{"env":{"NODE_ENV":"production"}}',
                        hasHiddenCharacters: true,
                        hiddenCodePoints   : ['U+202C', 'U+202E'],
                        kind               : 'execute',
                        paths              : fortyPaths,
                        summary            : `execute: ${longCommand}`
                    },
                    option: {kind: 'allow_once', name: 'Allow once', optionId: 'yes'},
                    seatId: 'seat-long'
                }
            });

        await page.setViewportSize({height: CONSENT_SIZE.maxHeight, width: CONSENT_SIZE.width});
        await page.setContent(renderConsentPromptDocument(desc), {waitUntil: 'domcontentloaded'});

        const before = await page.evaluate(() => {
            const
                top     = document.querySelector('.consent-top').getBoundingClientRect(),
                body    = document.querySelector('.consent-body'),
                bodyBox = body.getBoundingClientRect(),
                bottom  = document.querySelector('.consent-bottom').getBoundingClientRect(),
                confirm = document.querySelector('[data-action="confirm"]').getBoundingClientRect(),
                cancel  = document.querySelector('[data-action="cancel"]').getBoundingClientRect();

            return {
                bodyClientHeight: body.clientHeight,
                bodyHeight      : bodyBox.height,
                bodyScrollHeight: body.scrollHeight,
                bottomBottom    : bottom.bottom,
                bottomTop       : bottom.top,
                cancelBottom    : cancel.bottom,
                confirmBottom   : confirm.bottom,
                docScrollHeight : document.scrollingElement.scrollHeight,
                innerHeight     : window.innerHeight,
                topBottom       : top.bottom,
                topHeight       : top.height,
                topTop          : top.top
            }
        });

        expect(before.docScrollHeight, 'document root must never scroll').toBeLessThanOrEqual(before.innerHeight);
        expect(before.bodyScrollHeight, 'middle body must overflow and scroll').toBeGreaterThan(before.bodyClientHeight + 100);
        expect(before.topTop).toBeGreaterThanOrEqual(0);
        expect(before.topHeight).toBeGreaterThan(20);
        expect(before.topBottom).toBeLessThanOrEqual(before.innerHeight);
        expect(before.bottomTop).toBeGreaterThanOrEqual(before.topBottom);
        expect(before.bottomBottom).toBeLessThanOrEqual(before.innerHeight);
        expect(before.confirmBottom).toBeLessThanOrEqual(before.innerHeight);
        expect(before.cancelBottom).toBeLessThanOrEqual(before.innerHeight);
        expect(before.bodyHeight).toBeGreaterThan(200);

        const after = await page.evaluate(() => {
            const body = document.querySelector('.consent-body');

            window.scrollTo(0, 9999);
            body.scrollTop = body.scrollHeight;

            const
                top     = document.querySelector('.consent-top').getBoundingClientRect(),
                bottom  = document.querySelector('.consent-bottom').getBoundingClientRect(),
                confirm = document.querySelector('[data-action="confirm"]').getBoundingClientRect();

            return {
                bodyScrollTop : body.scrollTop,
                bottomBottom  : bottom.bottom,
                bottomTop     : bottom.top,
                confirmBottom : confirm.bottom,
                innerHeight   : window.innerHeight,
                topBottom     : top.bottom,
                topTop        : top.top,
                windowScrollY : window.scrollY
            }
        });

        expect(after.windowScrollY, 'window must remain unscrolled').toBe(0);
        expect(after.bodyScrollTop, 'middle container must scroll').toBeGreaterThan(100);
        expect(after.topTop, 'header top must not drift on scroll').toBe(before.topTop);
        expect(after.topBottom, 'header bottom must not drift on scroll').toBe(before.topBottom);
        expect(after.bottomTop, 'footer top must not drift on scroll').toBe(before.bottomTop);
        expect(after.bottomBottom, 'footer bottom must not drift on scroll').toBe(before.bottomBottom);
        expect(after.topTop).toBeGreaterThanOrEqual(0);
        expect(after.bottomBottom).toBeLessThanOrEqual(after.innerHeight);
        expect(after.confirmBottom).toBeLessThanOrEqual(after.innerHeight)
    });

    test('unknown 3,000-char asked.kind is omitted from fixed header so command keeps full viewport space', async ({page}) => {
        const desc = describeConsentPrompt({
            method: 'answerPermission',
            prompt: {
                asked : {
                    command: 'rm -rf /tmp/sensitive-dir',
                    kind   : 'K'.repeat(3000),
                    paths  : [],
                    summary: 'rm -rf /tmp/sensitive-dir'
                },
                option: {kind: 'allow_once', name: 'Allow once', optionId: 'yes'},
                seatId: 'seat-a'
            }
        });

        await page.setViewportSize({height: CONSENT_SIZE.height, width: CONSENT_SIZE.width});
        await page.setContent(renderConsentPromptDocument(desc), {waitUntil: 'domcontentloaded'});

        const metrics = await page.evaluate(() => ({
            bodyHeight   : document.querySelector('.consent-body').getBoundingClientRect().height,
            commandHeight: document.querySelector('[data-section="command"]').getBoundingClientRect().height,
            kindBadges   : document.querySelectorAll('[data-field="kind"]').length,
            topHeight    : document.querySelector('.consent-top').getBoundingClientRect().height
        }));

        expect(metrics.kindBadges).toBe(0);
        expect(metrics.topHeight).toBeLessThan(120);
        expect(metrics.bodyHeight).toBeGreaterThan(150);
        expect(metrics.commandHeight).toBeGreaterThan(20)
    });

    test('medium sheet overflowing initial 360 px fits cleanly with zero overflow once resized to measured natural height', async ({page}) => {
        const desc = describeConsentPrompt({
            method: 'setModelLaneState',
            prompt: {
                asked  : {
                    command: `LM Studio embedding lane: On -> Off — ${'medium-sheet-overflows-360px-fits-after-resize '.repeat(9)}`.trim(),
                    kind   : 'model_lane',
                    paths  : [],
                    summary: 'model_lane change'
                },
                enabled: false,
                lane   : 'embedding'
            }
        });

        await page.setViewportSize({height: CONSENT_SIZE.height, width: CONSENT_SIZE.width});
        await page.setContent(renderConsentPromptDocument(desc), {waitUntil: 'domcontentloaded'});

        const initial = await page.evaluate(() => {
            const
                top       = document.querySelector('.consent-top'),
                body      = document.querySelector('.consent-body'),
                bodyInner = document.querySelector('.consent-body-inner'),
                bottom    = document.querySelector('.consent-bottom');

            return {
                initialOverflow: body.scrollHeight - body.clientHeight,
                naturalHeight  : Math.ceil(top.offsetHeight + bodyInner.offsetHeight + bottom.offsetHeight) + 2
            }
        });

        expect(initial.initialOverflow, 'sheet should overflow initial 360 px viewport').toBeGreaterThan(10);
        expect(initial.naturalHeight).toBeGreaterThan(CONSENT_SIZE.height);
        expect(initial.naturalHeight).toBeLessThan(CONSENT_SIZE.maxHeight);

        await page.setViewportSize({height: initial.naturalHeight, width: CONSENT_SIZE.width});

        const afterResize = await page.evaluate(() => {
            const body = document.querySelector('.consent-body');

            return {
                docScrollHeight: document.scrollingElement.scrollHeight,
                innerHeight    : window.innerHeight,
                overflow       : body.scrollHeight - body.clientHeight
            }
        });

        expect(afterResize.overflow).toBeLessThanOrEqual(2);
        expect(afterResize.docScrollHeight).toBeLessThanOrEqual(afterResize.innerHeight)
    })
});
