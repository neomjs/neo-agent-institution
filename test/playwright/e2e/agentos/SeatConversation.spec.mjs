import fs   from 'node:fs';
import path from 'node:path';
import {
    expect,
    landFleetRoster,
    pushSeatStreamEvent,
    readSeatConversationStats,
    serveSeatConversation,
    test
} from '../../fixtures.mjs';

const captureDir = process.env.SEAT_CONVERSATION_CAPTURE_DIR || '';

/**
 * @summary Builds the 5-seat roster covering active ACP seats, a seat without a session, a stopped
 * ACP seat, and a non-ACP desktop seat.
 * @returns {Object[]}
 */
function buildRoster() {
    const wired = {
        roster : {confidence: 'observed', source: 'fleet:listAgents', state: 'wired'},
        runtime: {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'wired'}
    };

    return [
        {
            agentId            : 'acp-alpha',
            avatarUrl          : null,
            displayName        : 'Alpha',
            engineTag          : 'acp-v1',
            family             : 'claude',
            githubUsername     : 'neo-acp-alpha',
            harnessType        : 'acp',
            laneLine           : 'Running verification checks',
            participationStatus: 'active',
            sources            : wired,
            state              : 'ok'
        },
        {
            agentId            : 'acp-beta',
            avatarUrl          : null,
            displayName        : 'Beta',
            engineTag          : 'acp-v1',
            family             : 'gpt',
            githubUsername     : 'neo-acp-beta',
            harnessType        : 'acp',
            laneLine           : 'Reviewing PR changes',
            participationStatus: 'active',
            sources            : wired,
            state              : 'ok'
        },
        {
            agentId            : 'acp-empty',
            avatarUrl          : null,
            displayName        : 'Gamma',
            engineTag          : 'acp-v1',
            family             : 'gemini',
            githubUsername     : 'neo-acp-gamma',
            harnessType        : 'acp',
            laneLine           : 'Awaiting first prompt',
            participationStatus: 'active',
            sources            : wired,
            state              : 'idle'
        },
        {
            agentId            : 'acp-stopped',
            avatarUrl          : null,
            displayName        : 'Delta',
            engineTag          : 'acp-v1',
            family             : 'kimi',
            githubUsername     : 'neo-acp-delta',
            harnessType        : 'acp',
            laneLine           : 'Seat stopped',
            participationStatus: 'active',
            sources            : wired,
            state              : 'off'
        },
        {
            agentId            : 'desktop-ada',
            avatarUrl          : null,
            displayName        : 'Ada Desktop',
            engineTag          : 'opus-5',
            family             : 'claude',
            githubUsername     : 'neo-opus-ada',
            harnessType        : 'claude-desktop',
            laneLine           : 'Desktop harness seat',
            participationStatus: 'active',
            sources            : wired,
            state              : 'ok'
        }
    ]
}

/**
 * @summary Builds recorded multi-turn transcript data for Alpha (rich session with thought, plan,
 * tool call + result, permission question + answer, cancelled turn, plus earlier turns to scroll)
 * and Beta (distinct messages for AC-4 isolation).
 * @returns {{entriesBySession: Object, sessionsBySeat: Object}}
 */
function buildConversationData() {
    const alphaEntries = [];
    let seq = 0;

    // Earlier filler turns (turns 1..10) so the message list overflows vertically and supports
    // real scroll-up verification (AC-3) without pulling the reader back down.
    for (let turn = 1; turn <= 10; turn++) {
        const tsBase = Date.UTC(2027, 0, 1, 10, turn, 0);

        alphaEntries.push(
            {
                agentId  : 'acp-alpha',
                kind     : 'message',
                role     : 'user',
                seq      : ++seq,
                sessionId: 'sess-alpha',
                text     : `Earlier request #${turn}: inspect subsystem ${turn} and report readiness.`,
                ts       : new Date(tsBase).toISOString(),
                turn
            },
            {
                agentId  : 'acp-alpha',
                kind     : 'message',
                role     : 'agent',
                seq      : ++seq,
                sessionId: 'sess-alpha',
                text     : `Subsystem ${turn} verified clean. All checks passed with zero regressions across module ${turn}.`,
                ts       : new Date(tsBase + 15000).toISOString(),
                turn
            },
            {
                agentId   : 'acp-alpha',
                kind      : 'turn_end',
                seq       : ++seq,
                sessionId : 'sess-alpha',
                stopReason: 'end_turn',
                ts        : new Date(tsBase + 20000).toISOString(),
                turn
            }
        )
    }

    // Turn 11: wake-triggered turn that was cancelled (full-width left-aligned Wake card)
    alphaEntries.push(
        {
            agentId  : 'acp-alpha',
            author   : '@neo-opus-ada',
            kind     : 'message',
            role     : 'user',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            source   : 'wake',
            text     : 'Start the long fuzz suite.',
            ts       : '2027-01-01T11:58:00.000Z',
            turn     : 11
        },
        {
            agentId    : 'acp-alpha',
            interrupted: true,
            kind       : 'message',
            role       : 'agent',
            seq        : ++seq,
            sessionId  : 'sess-alpha',
            text       : 'Launching the fuzz harness…',
            ts         : '2027-01-01T11:58:02.000Z',
            turn       : 11
        },
        {
            agentId    : 'acp-alpha',
            interrupted: true,
            kind       : 'turn_end',
            seq        : ++seq,
            sessionId  : 'sess-alpha',
            stopReason : 'cancelled',
            ts         : '2027-01-01T11:58:03.000Z',
            turn       : 11
        },
        // Rich turn 12: unstamped prompt ('Prompt'), thought, plan, permission Q&A (Engine Interrupt),
        // tool call (no fake 0ms duration), and long truncated history answer
        {
            agentId  : 'acp-alpha',
            kind     : 'session_info',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            title    : 'Cockpit verification run',
            ts       : '2027-01-01T11:59:59.000Z',
            turn     : 12
        },
        {
            agentId  : 'acp-alpha',
            kind     : 'message',
            role     : 'user',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            text     : 'Audit the workspace and summarize every module status.',
            ts       : '2027-01-01T12:00:00.000Z',
            turn     : 12
        },
        {
            agentId  : 'acp-alpha',
            kind     : 'thought',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            text     : 'I will outline the verification steps, request approval to run tests, and report the outcome.',
            ts       : '2027-01-01T12:00:02.000Z',
            turn     : 12
        },
        {
            agentId  : 'acp-alpha',
            entries  : [
                {content: 'Run translator unit tests', priority: 'high', status: 'completed'},
                {content: 'Verify conversation pane in dark and light themes', priority: 'medium', status: 'in_progress'},
                {content: 'Summarize findings', priority: 'low', status: 'pending'}
            ],
            kind     : 'plan',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            ts       : '2027-01-01T12:00:03.000Z',
            turn     : 12
        },
        {
            agentId  : 'acp-alpha',
            asked    : {
                command            : 'npm run test-unit',
                hasHiddenCharacters: false,
                hiddenCodePoints   : [],
                kind               : 'execute',
                paths              : [],
                summary            : 'execute: npm run test-unit'
            },
            decidedAt: '2027-01-01T12:00:05.000Z',
            decidedBy: '@operator',
            kind     : 'permission',
            option   : {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
            optionId : 'allow-1',
            options  : [
                {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
                {kind: 'reject_once', name: 'Deny', optionId: 'deny-1'}
            ],
            outcome  : 'selected',
            reason   : null,
            requestId: 'perm-alpha-1',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            toolCall : {
                kind      : 'execute',
                rawInput  : {command: 'npm run test-unit'},
                title     : 'Run unit tests',
                toolCallId: 'tc-alpha-1'
            },
            ts       : '2027-01-01T12:00:05.000Z',
            turn     : 12
        },
        {
            agentId   : 'acp-alpha',
            kind      : 'tool_call',
            rawInput  : {command: 'npm run test-unit'},
            rawOutput : {exitCode: 0, passed: 96},
            seq       : ++seq,
            sessionId : 'sess-alpha',
            status    : 'completed',
            title     : 'Run unit tests',
            toolCallId: 'tc-alpha-1',
            toolKind  : 'execute',
            ts        : '2027-01-01T12:00:08.000Z',
            turn      : 12
        },
        {
            agentId  : 'acp-alpha',
            kind     : 'message',
            role     : 'agent',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            text     : {
                artifact : '0038-text.txt',
                bytes    : 20018,
                preview  : 'All 96 unit tests passed cleanly. Full workspace audit report across 48 modules completed with zero regressions.',
                truncated: true
            },
            ts       : '2027-01-01T12:00:10.000Z',
            turn     : 12
        },
        {
            agentId   : 'acp-alpha',
            kind      : 'turn_end',
            seq       : ++seq,
            sessionId : 'sess-alpha',
            stopReason: 'end_turn',
            ts        : '2027-01-01T12:00:11.000Z',
            turn      : 12
        },
        // Turn 13: cockpit-authored turn that failed after partial output, carrying concrete reason
        {
            agentId  : 'acp-alpha',
            kind     : 'message',
            role     : 'user',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            source   : 'cockpit',
            text     : 'Run the live smoke verification against staging.',
            ts       : '2027-01-01T12:00:30.000Z',
            turn     : 13
        },
        {
            agentId  : 'acp-alpha',
            kind     : 'message',
            role     : 'agent',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            text     : 'Connecting to staging smoke runner…',
            ts       : '2027-01-01T12:00:32.000Z',
            turn     : 13
        },
        {
            agentId   : 'acp-alpha',
            error     : 'Model provider returned HTTP 429 rate limit exceeded',
            kind      : 'turn_end',
            seq       : ++seq,
            sessionId : 'sess-alpha',
            stopReason: 'error',
            ts        : '2027-01-01T12:00:35.000Z',
            turn      : 13
        }
    );

    const betaEntries = [
        {
            agentId  : 'acp-beta',
            kind     : 'message',
            role     : 'user',
            seq      : 1,
            sessionId: 'sess-beta',
            text     : 'Summarize open review items.',
            ts       : '2027-01-01T12:10:00.000Z',
            turn     : 1
        },
        {
            agentId  : 'acp-beta',
            kind     : 'message',
            role     : 'agent',
            seq      : 2,
            sessionId: 'sess-beta',
            text     : 'Beta review queue is completely clear.',
            ts       : '2027-01-01T12:10:04.000Z',
            turn     : 1
        },
        {
            agentId   : 'acp-beta',
            kind      : 'turn_end',
            seq       : 3,
            sessionId : 'sess-beta',
            stopReason: 'end_turn',
            ts        : '2027-01-01T12:10:05.000Z',
            turn      : 1
        }
    ];

    return {
        entriesBySession: {
            'sess-alpha': alphaEntries,
            'sess-beta' : betaEntries
        },
        sessionsBySeat: {
            'acp-alpha': [{sessionId: 'sess-alpha', title: 'Cockpit verification run'}],
            'acp-beta' : [{sessionId: 'sess-beta', title: 'Beta review summary'}],
            'acp-empty': []
        },
        lastAlphaSeq: seq
    }
}

/**
 * @summary Boots AgentOS, lands our test roster + conversation bridge, and activates the Conversation tab.
 * @param {import('@playwright/test').Page} page
 * @param {Object} data
 */
async function openConversationCockpit(page, data, extraBridge = {}) {
    await page.goto('/apps/agentos/index.html');
    await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

    await serveSeatConversation(page, {
        entriesBySession: data.entriesBySession,
        sessionsBySeat  : data.sessionsBySeat,
        ...extraBridge
    });
    await landFleetRoster(page, buildRoster());

    await expect(page.locator('.fm-agent-card').first()).toBeVisible({timeout: 30000});

    const tab = page.getByRole('tab', {exact: true, name: 'Conversation'});

    await expect(tab).toBeVisible({timeout: 15000});
    await tab.click();
    await expect(page.locator('.fm-conversation-pane')).toBeVisible({timeout: 15000})
}

/**
 * @summary Clicks the roster card whose display name matches `name`.
 * @param {import('@playwright/test').Page} page
 * @param {String} name
 */
async function selectSeatCard(page, name) {
    const card = page.locator('.fm-agent-card', {hasText: name}).first();

    await expect(card).toBeVisible({timeout: 15000});
    await card.click();

    // Dismiss the railed Agent detail overlay if it opened over the roster so subsequent
    // screenshots and interactions focus cleanly on the Conversation pane.
    await page.keyboard.press('Escape')
}

/**
 * @summary Saves a crisp element screenshot into `captureDir` when `SEAT_CONVERSATION_CAPTURE_DIR` is set.
 * @param {import('@playwright/test').Locator} locator
 * @param {String} filename
 */
async function maybeCapture(locator, filename) {
    if (!captureDir) return;

    fs.mkdirSync(captureDir, {recursive: true});
    await locator.page().evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await locator.screenshot({path: path.join(captureDir, filename)})
}

test.describe('AgentOS Fleet Cockpit — Seat Conversation Pane', () => {
    test.setTimeout(120000);

    test('AC-3: selects an ACP seat, renders history + live streamed text, and stays pinned when scrolled up', async ({page}) => {
        await page.setViewportSize({height: 960, width: 1440});
        const data = buildConversationData();

        await openConversationCockpit(page, data);

        const pane = page.locator('.fm-conversation-pane');

        await expect(pane.locator('.fm-conversation-state')).toBeVisible();
        await expect(pane.locator('.fm-conversation-state-headline')).toContainText('Select a seated agent');

        // Select Alpha and dismiss the railed detail overlay while preserving selection
        await page.locator('.fm-agent-card', {hasText: 'Alpha'}).first().click();
        await pane.locator('.fm-conversation-title').click();

        const rows = pane.locator('.neo-chat-message-rows');

        await expect(rows).toBeVisible({timeout: 15000});
        await expect(pane).toContainText('All 96 unit tests passed cleanly.', {timeout: 15000});
        await expect(pane).toContainText('Truncated in transcript history — full text was 20,018 bytes (19.5 KB).');
        await expect(pane).toContainText('1/3 done');
        await expect(pane.locator('.neo-chat-part-interrupt')).toBeVisible();
        await expect(pane).toContainText('execute: npm run test-unit');
        await expect(pane).toContainText('Allow once · by @operator');
        await expect(pane.locator('.neo-chat-part-interrupt-resolution-time')).toBeVisible();
        await expect(pane).toContainText('Model provider returned HTTP 429 rate limit exceeded');
        await expect(pane.locator('.neo-chat-status-failed')).toBeVisible();
        await expect(pane.locator('.fm-conversation-turn-error')).toContainText('HTTP 429 rate limit exceeded');
        await expect(pane).toContainText('Launching the fuzz harness…');
        await expect(pane.locator('.neo-chat-status-stopped')).toBeVisible();

        // Verify named agent label, neutral 'Prompt' label (never 'You'), and zero fabricated '0ms' duration
        await expect(pane.locator('.neo-chat-role-assistant .neo-chat-message-role').first()).toHaveText('Alpha');
        await expect(pane.locator('.neo-chat-part-tool-call-duration')).toBeHidden();
        const roleTexts = await pane.locator('.neo-chat-message-role').allTextContents();
        expect(roleTexts).not.toContain('You');
        expect(roleTexts).not.toContain('Assistant');
        expect(roleTexts).toContain('Prompt');

        // Verify right-aligned compact user bubble from Engine MessageView.css
        const userBubbleBox = await pane.locator('.neo-chat-role-user:not(.fm-conversation-origin-wake)').first().boundingBox({timeout: 5000});
        const rowsBox       = await rows.boundingBox({timeout: 5000});
        expect(userBubbleBox).not.toBeNull();
        expect(rowsBox).not.toBeNull();
        expect(userBubbleBox.width).toBeLessThan(rowsBox.width * 0.85);
        expect(userBubbleBox.x + userBubbleBox.width).toBeGreaterThan(rowsBox.x + rowsBox.width - 40);

        // Stream new live text chunks while pinned at the bottom (followEnd === true)
        const baseSeq = data.lastAlphaSeq;

        await pushSeatStreamEvent(page, {
            data  : {after: baseSeq, seatId: 'acp-alpha', sessionId: 'sess-alpha'},
            event : 'ready',
            seatId: 'acp-alpha'
        });
        await expect(pane.locator('.fm-conversation-badge')).toContainText('Live');

        await pushSeatStreamEvent(page, {
            data  : {baseSeq, kind: 'message', offset: 0, role: 'agent', seatId: 'acp-alpha', sessionId: 'sess-alpha', text: 'Live streaming ', totalLen: 15, turn: 15},
            event : 'chunk',
            seatId: 'acp-alpha'
        });
        await pushSeatStreamEvent(page, {
            data  : {baseSeq, kind: 'message', offset: 15, role: 'agent', seatId: 'acp-alpha', sessionId: 'sess-alpha', text: 'reply from Alpha!', totalLen: 32, turn: 15},
            event : 'chunk',
            seatId: 'acp-alpha'
        });

        await expect(pane).toContainText('Live streaming reply from Alpha!', {timeout: 10000});

        // Scroll UP away from the bottom using real pointer wheel events over the message list
        const beforeMetrics = await rows.evaluate(el => ({
            clientHeight: el.clientHeight,
            scrollHeight: el.scrollHeight,
            scrollTop   : el.scrollTop
        }));

        expect(beforeMetrics.scrollHeight).toBeGreaterThan(beforeMetrics.clientHeight + 80);

        const box = await rows.boundingBox();

        expect(box).not.toBeNull();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

        for (let i = 0; i < 8; i++) {
            await page.mouse.wheel(0, -180);
            await page.waitForTimeout(40)
        }

        await expect.poll(() => rows.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop), {
            message: 'scrolled well away from the bottom'
        }).toBeGreaterThan(150);

        // Also expand the Plan disclosure while scrolled up and verify step items render cleanly
        const planToggle = pane.locator('.fm-conversation-plan-toggle').first();

        if (await planToggle.count()) {
            await planToggle.scrollIntoViewIfNeeded();
            await expect(planToggle.locator('xpath=ancestor::*[contains(@class,"neo-chat-message-row")][1]')).not.toHaveAttribute('inert', /.*/, {timeout: 5000});
            await planToggle.click({timeout: 5000});
            await expect(pane).toContainText('Run translator unit tests')
        }

        const scrolledUpTop = await rows.evaluate(el => el.scrollTop);

        // Emit brand-new live messages while the reader is scrolled up
        await pushSeatStreamEvent(page, {
            data  : {
                entries  : [
                    {agentId: 'acp-alpha', kind: 'message', role: 'agent', seq: baseSeq + 1, sessionId: 'sess-alpha', text: 'Live streaming reply from Alpha!', ts: '2027-01-01T12:02:00.000Z', turn: 15},
                    {agentId: 'acp-alpha', kind: 'turn_end', seq: baseSeq + 2, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T12:02:01.000Z', turn: 15},
                    {agentId: 'acp-alpha', kind: 'message', role: 'agent', seq: baseSeq + 3, sessionId: 'sess-alpha', text: 'Another live message arriving while scrolled up.', ts: '2027-01-01T12:02:05.000Z', turn: 16},
                    {agentId: 'acp-alpha', kind: 'turn_end', seq: baseSeq + 4, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T12:02:06.000Z', turn: 16}
                ],
                fromSeq  : baseSeq + 1,
                seatId   : 'acp-alpha',
                sessionId: 'sess-alpha',
                toSeq    : baseSeq + 4
            },
            event : 'entries',
            seatId: 'acp-alpha'
        });

        // Wait a beat and assert scroll was NOT yanked back down to the bottom
        await page.waitForTimeout(250);

        const afterLive = await rows.evaluate(el => ({
            distanceFromBottom: el.scrollHeight - el.clientHeight - el.scrollTop,
            scrollTop         : el.scrollTop
        }));

        expect(afterLive.distanceFromBottom, 'reader stays scrolled up and is NOT yanked to bottom').toBeGreaterThan(150);
        expect(Math.abs(afterLive.scrollTop - scrolledUpTop)).toBeLessThan(80);
        await expect(pane.locator('.neo-chat-jump-to-latest')).toBeVisible()
    });

    test('AC-4: switching to another agent shows only that agent\'s words even if the first still streams', async ({page}) => {
        await page.setViewportSize({height: 960, width: 1440});
        const data = buildConversationData();

        await openConversationCockpit(page, data);

        const pane = page.locator('.fm-conversation-pane');

        // Select Alpha first and verify Alpha's messages render
        await page.locator('.fm-agent-card', {hasText: 'Alpha'}).first().click();
        await pane.locator('.fm-conversation-title').click();
        await expect(pane).toContainText('All 96 unit tests passed cleanly.', {timeout: 15000});

        // Now select Beta
        await page.locator('.fm-agent-card', {hasText: 'Beta'}).first().click();
        await pane.locator('.fm-conversation-title').click();
        await expect(pane).toContainText('Beta review queue is completely clear.', {timeout: 15000});

        // Force-push late live frames from Alpha AFTER switching to Beta
        await pushSeatStreamEvent(page, {
            data  : {
                baseSeq  : data.lastAlphaSeq,
                kind     : 'message',
                offset   : 0,
                role     : 'agent',
                seatId   : 'acp-alpha',
                sessionId: 'sess-alpha',
                text     : 'FORBIDDEN ALPHA STREAM LEAK',
                totalLen : 27,
                turn     : 99
            },
            event : 'chunk',
            force : true,
            seatId: 'acp-alpha'
        });

        // Push Beta's own live chunk
        await pushSeatStreamEvent(page, {
            data  : {
                baseSeq  : 3,
                kind     : 'message',
                offset   : 0,
                role     : 'agent',
                seatId   : 'acp-beta',
                sessionId: 'sess-beta',
                text     : 'Beta live reply arrived cleanly.',
                totalLen : 32,
                turn     : 2
            },
            event : 'chunk',
            seatId: 'acp-beta'
        });

        await expect(pane).toContainText('Beta live reply arrived cleanly.', {timeout: 10000});
        await expect(pane.getByText('Beta live reply arrived cleanly.')).toBeVisible();
        await expect(pane).toContainText('Beta review queue is completely clear.');
        await expect(pane).not.toContainText('FORBIDDEN ALPHA STREAM LEAK');
        await expect(pane).not.toContainText('All 96 unit tests passed cleanly.')
    });

    test('AC-6: 360px layout, light & dark themes, keyboard navigation, ARIA roles, and all item-5 states + visual captures', async ({page}) => {
        await page.setViewportSize({height: 960, width: 1280});
        const data = buildConversationData();

        await openConversationCockpit(page, data);

        const
            pane        = page.locator('.fm-conversation-pane'),
            themeButton = page.locator('.agent-theme-button');

        // Helper to dismiss any railed detail overlay WITHOUT clearing the selected agent
        // (clicking inside the conversation pane header ends the railed reveal while keeping selection).
        const focusConversationHeader = async () => {
            await pane.locator('.fm-conversation-title').click();
            await page.waitForTimeout(320)
        };

        // Helper to select a card by clicking its name text (safe even at 360px width where action buttons wrap).
        const clickSeatName = async name => {
            const card = page.locator('.fm-agent-card', {hasText: name}).first();

            await card.scrollIntoViewIfNeeded();
            await card.locator('.fm-card-name').first().click()
        };

        for (const theme of ['dark', 'light']) {
            if (theme === 'light') {
                await themeButton.click();
                await expect(page.locator('.neo-theme-neo-light')).toHaveCount(1, {timeout: 10000})
            } else {
                await expect(page.locator('.neo-theme-neo-dark')).toHaveCount(1, {timeout: 10000})
            }

            // State 1: Agent that doesn't speak the protocol
            await clickSeatName('Ada Desktop');
            await focusConversationHeader();
            await expect(pane.locator('.fm-conversation-state')).toBeVisible({timeout: 10000});
            await expect(pane.locator('.fm-conversation-state')).toHaveAttribute('role', 'region');
            await expect(pane.locator('.fm-conversation-state-headline')).toContainText('does not speak the Agent Client Protocol');
            await expect(pane.locator('.fm-conversation-state-next')).toContainText('Next step:');
            await maybeCapture(pane, `state-unsupported-protocol-${theme}.png`);

            // State 2: Stopped seat
            await clickSeatName('Delta');
            await focusConversationHeader();
            await expect(pane.locator('.fm-conversation-state-headline')).toContainText('Delta is stopped');
            await expect(pane.locator('.fm-conversation-state-next')).toContainText('start Delta');
            await maybeCapture(pane, `state-stopped-${theme}.png`);

            // State 3: Seat without a session yet
            await clickSeatName('Gamma');
            await focusConversationHeader();
            await expect(pane.locator('.fm-conversation-state-headline')).toContainText('Gamma has no session yet');
            await expect(pane.locator('.fm-conversation-state-next')).toContainText('Next step:');
            await maybeCapture(pane, `state-no-session-${theme}.png`);

            // Active rich conversation (thought + plan + tool call + permission Q&A + text + cancelled turn)
            await clickSeatName('Alpha');
            await focusConversationHeader();
            await expect(pane.locator('.neo-chat-message-rows')).toBeVisible({timeout: 15000});
            await expect(pane).toContainText('All 96 unit tests passed cleanly.', {timeout: 15000});
            await pushSeatStreamEvent(page, {
                data  : {after: data.lastAlphaSeq, seatId: 'acp-alpha', sessionId: 'sess-alpha'},
                event : 'ready',
                seatId: 'acp-alpha'
            });
            await expect(pane.locator('.fm-conversation-badge')).toContainText('Live');
            // Maximize the dock pane so Prompt, Alpha, Thought, Plan, ToolCall (no 0ms),
            // Engine Interrupt, long truncated history answer, and the Failed turn with its
            // concrete reason all frame cleanly in one shot.
            const
                dockHeader = page.locator('.neo-dashboard-dock-tabs', {has: page.getByRole('tab', {exact: true, name: 'Conversation'})}),
                maxBtn     = dockHeader.getByRole('button', {name: /maximize/i}).first(),
                restoreBtn = dockHeader.getByRole('button', {name: /restore/i}).first();

            const frameAndCapture = async () => {
                // Stay pinned at the bottom so Turn 12 (Prompt, Alpha, Thought, Plan, ToolCall no 0ms,
                // Engine Interrupt, 20 KB truncated answer) and Turn 13 (Cockpit + Failed turn with
                // concrete HTTP 429 reason) all sit cleanly inside the maximized frame without overlays.
                await pane.locator('.neo-chat-message-rows').evaluate(el => {
                    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
                });
                await page.waitForTimeout(250);
                await maybeCapture(pane, theme === 'dark' ? '01-conversation-dark.png' : '02-conversation-light.png')
            };

            if (await maxBtn.isVisible()) {
                await page.setViewportSize({height: 1120, width: 1280});
                await maxBtn.click();
                await expect(restoreBtn).toBeVisible({timeout: 5000});
                await page.waitForTimeout(320);
                await frameAndCapture();
                await restoreBtn.click();
                await expect(maxBtn).toBeVisible({timeout: 5000});
                await page.setViewportSize({height: 960, width: 1280});
                await page.waitForTimeout(320)
            } else {
                await frameAndCapture()
            }
        }

        // Switch back to dark theme for keyboard, ARIA, reconnect, retry, and 360px verification
        await themeButton.click();
        await expect(page.locator('.neo-theme-neo-dark')).toHaveCount(1, {timeout: 10000});
        await page.waitForTimeout(300);

        // Verify lost connection shows Reconnecting badge, waits backoff, reopens from cursor, and returns to Live
        await pushSeatStreamEvent(page, {
            data  : {reason: 'stream ended'},
            event : 'closed',
            seatId: 'acp-alpha'
        });
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Reconnecting', {timeout: 5000});
        await page.waitForTimeout(200);
        await maybeCapture(pane, '03-reconnecting.png');

        // Wait past reconnectFloorMs (2,000ms) so the reopened stream subscribes before sending ready
        await page.waitForTimeout(2200);
        await pushSeatStreamEvent(page, {
            data  : {after: data.lastAlphaSeq, seatId: 'acp-alpha', sessionId: 'sess-alpha'},
            event : 'ready',
            seatId: 'acp-alpha'
        });
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Live', {timeout: 10000});

        // ARIA & screen reader landmarks check
        const
            logEl       = pane.locator('[role="log"]'),
            badgeEl     = pane.locator('.fm-conversation-badge[role="status"]'),
            announcerEl = pane.locator('.neo-chat-message-list-announcer');

        await expect(logEl).toHaveCount(1);
        expect(await logEl.getAttribute('aria-label')).toBeTruthy();
        await expect(badgeEl).toHaveCount(1);
        await expect(announcerEl).toHaveCount(1);
        await expect(announcerEl).toHaveAttribute('aria-live', 'polite');
        await expect(announcerEl).toHaveAttribute('aria-atomic', 'true');

        // Verify structured turn-origin distinction in the live DOM (cockpit vs wake)
        await expect(pane.locator('[data-origin="cockpit"]').first()).toContainText('Cockpit');
        await expect(pane.locator('[data-origin="wake"]').first()).toContainText('Wake · @neo-opus-ada');

        // Verify keyboard row navigation inside role="log": ArrowUp steps from Turn 13 assistant
        // up through Turn 12 failed turn to Turn 11 assistant (containing the collapsible Plan part).
        const activeRow = pane.locator('.neo-chat-message-row[tabindex="0"]').first();

        await expect(activeRow).toBeVisible();
        await activeRow.focus();
        await expect(activeRow).toBeFocused();
        const firstRowId = await activeRow.getAttribute('id');

        await page.keyboard.press('ArrowUp');
        await expect.poll(() => page.evaluate(prevId => {
            const el = document.activeElement;

            return Boolean(el?.classList?.contains('neo-chat-message-row') && el.id && el.id !== prevId)
        }, firstRowId), {
            message: 'ArrowUp moves keyboard focus to previous message row'
        }).toBe(true);

        // Step up until Turn 11 assistant row (with the plan toggle) is active and non-inert
        const
            planToggle = pane.locator('.fm-conversation-plan-toggle').first(),
            planRow    = planToggle.locator('xpath=ancestor::*[contains(@class,"neo-chat-message-row")][1]');

        for (let step = 0; step < 5; step++) {
            const isInert = await planRow.getAttribute('inert');

            if (isInert === null) break;
            await page.keyboard.press('ArrowUp');
            await page.waitForTimeout(40)
        }

        await expect(planRow).not.toHaveAttribute('inert', /.*/);
        await planToggle.scrollIntoViewIfNeeded();
        await expect(planToggle).toBeVisible();

        const initiallyExpanded = await planToggle.getAttribute('aria-expanded') === 'true';

        await planToggle.focus();
        await expect(planToggle).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(planToggle).toHaveAttribute('aria-expanded', String(!initiallyExpanded));
        await expect(planToggle).toBeFocused();
        await page.keyboard.press('Space');
        await expect(planToggle).toHaveAttribute('aria-expanded', String(initiallyExpanded));

        // 360px narrow width verification — zero horizontal overflow on active conversation & state card
        const jumpBtn = pane.getByRole('button', {name: /jump to latest/i});

        if (await jumpBtn.isVisible()) {
            await jumpBtn.click()
        }

        await page.setViewportSize({height: 800, width: 360});
        await page.waitForTimeout(300);

        const activeOverflow = await pane.evaluate(el => {
            const rows = el.querySelector('.neo-chat-message-rows');

            return {
                paneClient: el.clientWidth,
                paneScroll: el.scrollWidth,
                rowsClient: rows ? rows.clientWidth : 0,
                rowsScroll: rows ? rows.scrollWidth : 0
            }
        });

        expect(activeOverflow.paneScroll).toBeLessThanOrEqual(activeOverflow.paneClient + 1);
        expect(activeOverflow.rowsScroll).toBeLessThanOrEqual(activeOverflow.rowsClient + 1);

        const
            narrowDockHeader = page.locator('.neo-dashboard-dock-tabs', {has: page.getByRole('tab', {exact: true, name: 'Conversation'})}),
            narrowMaxBtn     = narrowDockHeader.getByRole('button', {name: /maximize/i}).first(),
            narrowRestoreBtn = narrowDockHeader.getByRole('button', {name: /restore/i}).first();

        if (await narrowMaxBtn.isVisible()) {
            await narrowMaxBtn.click();
            await expect(narrowRestoreBtn).toBeVisible({timeout: 5000});
            await page.waitForTimeout(320);
            await maybeCapture(pane, 'active-360px-dark.png');
            await narrowRestoreBtn.click();
            await expect(narrowMaxBtn).toBeVisible({timeout: 5000});
            await page.waitForTimeout(320)
        } else {
            await maybeCapture(pane, 'active-360px-dark.png')
        }

        // Check 360px overflow on a non-active state card as well
        await page.setViewportSize({height: 960, width: 1280});
        await clickSeatName('Ada Desktop');
        await focusConversationHeader();
        await expect(pane.locator('.fm-conversation-state')).toBeVisible({timeout: 10000});

        await page.setViewportSize({height: 800, width: 360});
        await page.waitForTimeout(300);

        const stateOverflow = await pane.evaluate(el => ({
            paneClient: el.clientWidth,
            paneScroll: el.scrollWidth
        }));

        expect(stateOverflow.paneScroll).toBeLessThanOrEqual(stateOverflow.paneClient + 1);

        if (await narrowMaxBtn.isVisible()) {
            await narrowMaxBtn.click();
            await expect(narrowRestoreBtn).toBeVisible({timeout: 5000});
            await page.waitForTimeout(320);
            await maybeCapture(pane, 'state-unsupported-360px-dark.png');
            await narrowRestoreBtn.click();
            await expect(narrowMaxBtn).toBeVisible({timeout: 5000})
        } else {
            await maybeCapture(pane, 'state-unsupported-360px-dark.png')
        }
    });

    test('error card Try again button reloads the currently selected seat cleanly', async ({page}) => {
        await page.setViewportSize({height: 960, width: 1280});
        const data = buildConversationData();

        await openConversationCockpit(page, data, {failTranscriptOnce: {'acp-beta': 1}});

        const pane = page.locator('.fm-conversation-pane');

        await page.locator('.fm-agent-card', {hasText: 'Beta'}).first().click();
        await pane.locator('.fm-conversation-title').click();
        await page.waitForTimeout(320);

        await expect(pane.locator('.fm-conversation-state')).toBeVisible({timeout: 15000});
        await expect(pane.locator('.fm-conversation-state-headline')).toContainText('Could not load Beta\'s conversation');
        await expect(pane.locator('.fm-conversation-state-next')).not.toContainText('select the agent again');

        const retryBtn = pane.getByRole('button', {name: 'Try again'});

        await expect(retryBtn).toBeVisible();
        await maybeCapture(pane, '04-error-try-again.png');

        await retryBtn.click();
        await expect(pane.locator('.neo-chat-message-rows')).toBeVisible({timeout: 15000});
        await expect(pane).toContainText('Beta review queue is completely clear.')
    });

    test('#1432 AC-1 & AC-3: stopping a live seat keeps messages in place with the stopped bar, and Start resumes streaming without duplicates', async ({page}) => {
        await page.setViewportSize({height: 960, width: 1280});

        const
            wiredSources = {
                roster : {confidence: 'observed', source: 'fleet:listAgents', state: 'wired'},
                runtime: {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'wired'}
            },
            rosterRows   = [{
                displayName        : 'Alpha',
                engineTag          : 'acp-v1',
                family             : 'claude',
                githubUsername     : 'neo-acp-alpha',
                harnessType        : 'acp',
                id                 : 'acp-alpha',
                laneLine           : 'Running verification checks',
                lastActivityAt     : '2027-01-01T12:00:35.000Z',
                lifecycle          : {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'running'},
                participationStatus: 'active',
                sources            : wiredSources
            }],
            alphaEntries = [
                {agentId: 'acp-alpha', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-alpha', source: 'cockpit', text: 'Inspect the parser edge cases and summarize your findings.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                {agentId: 'acp-alpha', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-alpha', text: 'Parser handles truncated chunks cleanly. Checked all 14 fixtures with zero failures.', ts: '2027-01-01T12:00:10.000Z', turn: 1},
                {agentId: 'acp-alpha', kind: 'turn_end', seq: 3, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T12:00:11.000Z', turn: 1}
            ];

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        await serveSeatConversation(page, {
            entriesBySession: {'sess-alpha': alphaEntries},
            rosterRows,
            sessionsBySeat  : {'acp-alpha': [{end: '2027-01-01T12:00:11.000Z', sessionId: 'sess-alpha', title: 'Parser audit'}]},
            startRefusals   : {'acp-alpha': {count: 1, lifecycleFailure: true, reason: 'initialize: the agent closed its output; it ended with code 4'}}
        });

        await expect(page.locator('.fm-agent-card').first()).toBeVisible({timeout: 30000});
        await page.getByRole('tab', {exact: true, name: 'Conversation'}).click();

        const
            pane        = page.locator('.fm-conversation-pane'),
            stoppedBar  = pane.locator('.fm-conversation-stopped-bar'),
            themeButton = page.locator('.agent-theme-button');

        await expect(pane).toBeVisible({timeout: 15000});

        // Select Alpha and wait for live history + live stream ready
        await page.locator('.fm-agent-card', {hasText: 'Alpha'}).first().locator('.fm-card-name').click();
        await pane.locator('.fm-conversation-title').click();
        await expect(pane).toContainText('Parser handles truncated chunks cleanly.', {timeout: 15000});

        await pushSeatStreamEvent(page, {
            data  : {after: 3, seatId: 'acp-alpha', sessionId: 'sess-alpha'},
            event : 'ready',
            seatId: 'acp-alpha'
        });
        await pushSeatStreamEvent(page, {
            data  : {
                entries  : [
                    {agentId: 'acp-alpha', kind: 'message', role: 'agent', seq: 4, sessionId: 'sess-alpha', text: 'Live note emitted just before stopping.', ts: '2027-01-01T12:02:00.000Z', turn: 2},
                    {agentId: 'acp-alpha', kind: 'turn_end', seq: 5, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T12:02:01.000Z', turn: 2}
                ],
                fromSeq  : 4,
                seatId   : 'acp-alpha',
                sessionId: 'sess-alpha',
                toSeq    : 5
            },
            event : 'entries',
            seatId: 'acp-alpha'
        });

        await expect(pane).toContainText('Live note emitted just before stopping.', {timeout: 10000});
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Live');
        await expect(stoppedBar).toBeHidden();

        // Stream an in-flight answer right before Stop so we prove a cut answer clears "Streaming"
        await pushSeatStreamEvent(page, {
            data  : {
                baseSeq  : 5,
                kind     : 'message',
                offset   : 0,
                role     : 'agent',
                seatId   : 'acp-alpha',
                sessionId: 'sess-alpha',
                text     : 'Halfway through checking the remaining fixtures…',
                totalLen : 48,
                turn     : 3
            },
            event : 'chunk',
            seatId: 'acp-alpha'
        });
        await expect(pane).toContainText('Halfway through checking the remaining fixtures…', {timeout: 10000});
        await expect(pane.locator('.neo-chat-status-streaming')).toHaveCount(1);

        const statsBeforeStop = await readSeatConversationStats(page);

        // AC-1: Stop Alpha from its roster card while its conversation is open
        await page.getByRole('button', {name: 'Stop Alpha'}).click();

        await expect(stoppedBar).toBeVisible({timeout: 15000});
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Stopped');
        await expect(stoppedBar.locator('.fm-conversation-stopped-badge')).toHaveText('Stopped');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).toContainText('Alpha');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).toContainText('off since');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).not.toContainText('12:00');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).not.toContainText('12:02');

        // Cut in-flight answer must NOT remain "Streaming" under the "Stopped" bar
        await expect(pane.locator('.neo-chat-status-streaming')).toHaveCount(0);
        await expect(pane.locator('.neo-chat-status-stopped')).toHaveCount(1);

        // Every message already on screen stays untouched; one post-Stop newest-page read checks for flushed tail entries without clearing or duplicating
        await expect(pane).toContainText('Inspect the parser edge cases and summarize your findings.');
        await expect(pane).toContainText('Parser handles truncated chunks cleanly.');
        await expect(pane).toContainText('Live note emitted just before stopping.');
        await expect(pane).toContainText('Halfway through checking the remaining fixtures…');
        await expect(pane.locator('.fm-conversation-state')).toBeHidden();

        await expect.poll(async () => (await readSeatConversationStats(page)).readTranscriptCalls.length).toBe(statsBeforeStop.readTranscriptCalls.length + 1);

        const statsAfterStop = await readSeatConversationStats(page);

        expect(statsAfterStop.stopCalls).toEqual(['acp-alpha']);
        expect(statsAfterStop.readTranscriptCalls.at(-1)).toMatchObject({agentId: 'acp-alpha', before: null, sessionId: 'sess-alpha'});

        // ARIA & keyboard check on stopped bar
        await expect(stoppedBar).toHaveAttribute('role', 'region');
        await expect(stoppedBar.locator('.fm-conversation-stopped-info')).toHaveAttribute('role', 'status');
        await expect(stoppedBar.locator('.fm-conversation-stopped-info')).toHaveAttribute('aria-live', 'polite');

        const startBtn = stoppedBar.getByRole('button', {name: 'Start Alpha'});

        await expect(startBtn).toBeVisible();
        await expect(startBtn).toHaveText('Start');

        // Helper to switch theme and wait until the new theme stylesheet has painted on the pane
        const setTheme = async target => {
            const cls = `neo-theme-neo-${target}`;

            if (await page.locator(`.${cls}`).count() === 0) {
                const beforeBg = await stoppedBar.evaluate(el => getComputedStyle(el).backgroundColor);

                await themeButton.click();
                await expect(page.locator(`.${cls}`)).toHaveCount(1, {timeout: 10000});
                await expect.poll(() => stoppedBar.evaluate(el => getComputedStyle(el).backgroundColor), {timeout: 10000}).not.toBe(beforeBg);
                await page.evaluate(() => Promise.allSettled(document.getAnimations({subtree: true}).map(anim => anim.finished)));
                await page.waitForTimeout(450)
            }
        };

        const captureMaximized = async (filename, {height, width}) => {
            const
                dockHeader = page.locator('.neo-dashboard-dock-tabs', {has: page.getByRole('tab', {exact: true, name: 'Conversation'})}),
                maxBtn     = dockHeader.getByRole('button', {name: /maximize/i}).first(),
                restoreBtn = dockHeader.getByRole('button', {name: /restore/i}).first();

            await page.setViewportSize({height, width});
            await page.waitForTimeout(200);
            await pane.locator('.fm-conversation-title').click();
            await dockHeader.hover();
            await page.waitForTimeout(150);

            if (await maxBtn.isVisible()) {
                await maxBtn.click();
                await expect(restoreBtn).toBeVisible({timeout: 5000});
                await page.waitForTimeout(280)
            }

            await pane.locator('.neo-chat-message-rows').evaluate(el => {
                el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
            });
            await page.waitForTimeout(150);

            const overflow = await pane.evaluate(el => ({client: el.clientWidth, scroll: el.scrollWidth}));

            expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
            await maybeCapture(pane, filename);

            if (await restoreBtn.isVisible()) {
                await restoreBtn.click();
                await expect(maxBtn).toBeVisible({timeout: 5000});
                await page.waitForTimeout(200)
            }
        };

        // Capture AC-1 screenshots (dark + light, desktop + 360px) with full pane framed
        await setTheme('dark');
        await captureMaximized('ac1-stopped-with-history-desktop-dark.png', {height: 760, width: 1280});
        await setTheme('light');
        await captureMaximized('ac1-stopped-with-history-desktop-light.png', {height: 760, width: 1280});
        await captureMaximized('ac1-stopped-with-history-360px-light.png', {height: 720, width: 360});
        await setTheme('dark');
        await captureMaximized('ac1-stopped-with-history-360px-dark.png', {height: 720, width: 360});

        await page.setViewportSize({height: 960, width: 1280});
        await page.waitForTimeout(250);

        // AC-3: First Start fails after Stop -> stays "Stopped" (never "Ended by itself") and surfaces Start failure alert
        await startBtn.focus();
        await expect(startBtn).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(stoppedBar.locator('.fm-conversation-stopped-error')).toBeVisible({timeout: 10000});
        await expect(stoppedBar.locator('.fm-conversation-stopped-error')).toHaveAttribute('role', 'alert');
        await expect(stoppedBar.locator('.fm-conversation-stopped-error')).toContainText('Start failed: initialize: the agent closed its output; it ended with code 4');
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Stopped');
        await expect(stoppedBar.locator('.fm-conversation-stopped-badge')).toHaveText('Stopped');
        await expect(stoppedBar).not.toHaveClass(/is-ended-by-itself/);
        await expect(stoppedBar).toBeVisible();

        // Second Start via keyboard Enter succeeds -> stopped bar vanishes, focus moves to message list (never document.body)
        await startBtn.focus();
        await page.keyboard.press('Enter');
        await expect(stoppedBar).toBeHidden({timeout: 15000});
        await expect.poll(() => page.evaluate(() => {
            const active = document.activeElement;

            return {
                inMessageList: Boolean(active?.closest?.('.fm-conversation-messages .neo-chat-message-rows')),
                isRowOrList  : Boolean(active?.matches?.('.neo-chat-message-row, .neo-chat-message-rows')),
                tagName      : active?.tagName ?? null
            }
        }), {timeout: 5000}).toMatchObject({inMessageList: true, isRowOrList: true});

        const statsAfterStart = await readSeatConversationStats(page);

        expect(statsAfterStart.startCalls).toEqual(['acp-alpha', 'acp-alpha']);
        expect(statsAfterStart.openStreamCalls.at(-1)).toEqual({
            after    : 5,
            seatId   : 'acp-alpha',
            sessionId: 'sess-alpha'
        });

        // Push ready + committed interrupted turn (seq 6..7) + fresh turn (seq 8..9) -> zero duplicates, new words strictly below old ones
        await pushSeatStreamEvent(page, {
            data  : {after: 5, seatId: 'acp-alpha', sessionId: 'sess-alpha'},
            event : 'ready',
            seatId: 'acp-alpha'
        });
        await pushSeatStreamEvent(page, {
            data  : {
                entries  : [
                    {agentId: 'acp-alpha', kind: 'message', role: 'agent', seq: 4, sessionId: 'sess-alpha', text: 'Live note emitted just before stopping.', ts: '2027-01-01T12:02:00.000Z', turn: 2},
                    {agentId: 'acp-alpha', kind: 'turn_end', seq: 5, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T12:02:01.000Z', turn: 2},
                    {agentId: 'acp-alpha', interrupted: true, kind: 'message', role: 'agent', seq: 6, sessionId: 'sess-alpha', text: 'Halfway through checking the remaining fixtures…', ts: '2027-01-01T12:05:00.000Z', turn: 3},
                    {agentId: 'acp-alpha', interrupted: true, kind: 'turn_end', seq: 7, sessionId: 'sess-alpha', stopReason: 'interrupted', ts: '2027-01-01T12:05:01.000Z', turn: 3},
                    {agentId: 'acp-alpha', kind: 'message', role: 'agent', seq: 8, sessionId: 'sess-alpha', text: 'Resumed live after Start without duplicating history.', ts: '2027-01-01T12:08:00.000Z', turn: 4},
                    {agentId: 'acp-alpha', kind: 'turn_end', seq: 9, sessionId: 'sess-alpha', stopReason: 'end_turn', ts: '2027-01-01T12:08:01.000Z', turn: 4}
                ],
                fromSeq  : 4,
                seatId   : 'acp-alpha',
                sessionId: 'sess-alpha',
                toSeq    : 9
            },
            event : 'entries',
            seatId: 'acp-alpha'
        });

        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Live', {timeout: 10000});
        await expect(pane).toContainText('Resumed live after Start without duplicating history.', {timeout: 10000});

        const messageRows = pane.locator('.neo-chat-message-rows');

        await expect(messageRows.locator('.neo-chat-message-row')).toHaveCount(5);
        await expect(messageRows.getByText('Live note emitted just before stopping.')).toHaveCount(1);
        await expect(messageRows.getByText('Halfway through checking the remaining fixtures…')).toHaveCount(1);
        await expect(messageRows.getByText('Resumed live after Start without duplicating history.')).toHaveCount(1);
        await expect(pane.locator('.neo-chat-status-stopped')).toHaveCount(1);

        // Verify strict ordering: resumed text appears strictly below the pre-stop text
        const textOrder = await pane.locator('.neo-chat-message-rows').evaluate(el => {
            const full = el.textContent || '';

            return {
                oldIdx: full.indexOf('Live note emitted just before stopping.'),
                newIdx: full.indexOf('Resumed live after Start without duplicating history.')
            }
        });

        expect(textOrder.oldIdx).toBeGreaterThan(-1);
        expect(textOrder.newIdx).toBeGreaterThan(textOrder.oldIdx)
    });

    test('#1432 AC-2, AC-4, AC-5 & AC-6: cold-stopped history pages to entry 1 without streaming, ended-by-itself shows reason, no-history keeps card', async ({page}) => {
        await page.setViewportSize({height: 960, width: 1280});

        const
            wiredSources = {
                roster : {confidence: 'observed', source: 'fleet:listAgents', state: 'wired'},
                runtime: {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'wired'}
            },
            coldEntries  = [];

        let seq = 0;

        // 40 turns = 120 entries (> default pageLimit 100) so initial load fetches tail and scroll-up pages back to seq 1
        for (let turn = 1; turn <= 40; turn++) {
            const baseTs = Date.UTC(2027, 0, 1, 8, Math.floor(turn / 2), (turn % 2) * 30);

            coldEntries.push(
                {agentId: 'acp-cold', kind: 'message', role: 'user', seq: ++seq, sessionId: 'sess-cold', text: `Cold history prompt #${turn}`, ts: new Date(baseTs).toISOString(), turn},
                {agentId: 'acp-cold', kind: 'message', role: 'agent', seq: ++seq, sessionId: 'sess-cold', text: `Cold history reply #${turn}`, ts: new Date(baseTs + 5000).toISOString(), turn},
                {agentId: 'acp-cold', kind: 'turn_end', seq: ++seq, sessionId: 'sess-cold', stopReason: 'end_turn', ts: new Date(baseTs + 8000).toISOString(), turn}
            )
        }

        const
            endedEntries = [
                {agentId: 'acp-ended', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-ended', source: 'cockpit', text: 'Run the full integration sweep on the local workspace.', ts: '2027-01-01T14:18:00.000Z', turn: 1},
                {agentId: 'acp-ended', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-ended', text: 'Starting the integration worker pool and loading fixture graphs…', ts: '2027-01-01T14:19:00.000Z', turn: 1},
                {agentId: 'acp-ended', kind: 'message', role: 'agent', seq: 3, sessionId: 'sess-ended', text: 'Heap usage climbing while indexing 40k synthetic nodes.', ts: '2027-01-01T14:21:45.000Z', turn: 1}
            ],
            rosterRows   = [
                {
                    displayName        : 'Echo',
                    engineTag          : 'acp-v1',
                    family             : 'gemini',
                    githubUsername     : 'neo-acp-echo',
                    harnessType        : 'acp',
                    id                 : 'acp-cold',
                    laneLine           : 'Off before cockpit started',
                    lastActivityAt     : '2027-01-01T08:20:08.000Z',
                    lifecycle          : {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'stopped'},
                    participationStatus: 'active',
                    sources            : wiredSources
                },
                {
                    displayName        : 'Nova',
                    engineTag          : 'acp-v1',
                    family             : 'claude',
                    githubUsername     : 'neo-acp-nova',
                    harnessType        : 'acp',
                    id                 : 'acp-ended',
                    laneLine           : 'Exited unexpectedly',
                    lifecycle          : {
                        confidence   : 'observed',
                        failureReason: 'the agent closed its output; it ended with code 3',
                        source       : 'fleet:runtimeStatus',
                        state        : 'failed'
                    },
                    participationStatus: 'active',
                    sources            : wiredSources
                },
                {
                    displayName        : 'Delta',
                    engineTag          : 'acp-v1',
                    family             : 'gpt',
                    githubUsername     : 'neo-acp-delta',
                    harnessType        : 'acp',
                    id                 : 'acp-empty-stopped',
                    laneLine           : 'No recorded history',
                    lifecycle          : {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'stopped'},
                    participationStatus: 'active',
                    sources            : wiredSources
                }
            ];

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        await serveSeatConversation(page, {
            entriesBySession: {
                'sess-cold' : coldEntries,
                'sess-ended': endedEntries
            },
            rosterRows,
            sessionsBySeat  : {
                'acp-cold'         : [{end: '2027-01-01T08:20:08.000Z', sessionId: 'sess-cold', title: 'Overnight verification'}],
                'acp-empty-stopped': [],
                'acp-ended'        : [{end: '2027-01-01T14:21:45.000Z', sessionId: 'sess-ended', title: 'Integration sweep'}]
            }
        });

        await expect(page.locator('.fm-agent-card').first()).toBeVisible({timeout: 30000});
        await page.getByRole('tab', {exact: true, name: 'Conversation'}).click();

        const
            pane        = page.locator('.fm-conversation-pane'),
            stoppedBar  = pane.locator('.fm-conversation-stopped-bar'),
            themeButton = page.locator('.agent-theme-button'),
            clickSeat   = async name => {
                const card = page.locator('.fm-agent-card', {hasText: name}).first();

                await card.scrollIntoViewIfNeeded();
                await card.locator('.fm-card-name').first().click();
                await pane.locator('.fm-conversation-title').click();
                await page.waitForTimeout(200)
            };

        // AC-2: Cold-opened stopped seat loads tail of last session, omits unknown stop time, pages up to entry 1, and NEVER opens a stream
        await clickSeat('Echo');
        await expect(pane).toContainText('Cold history reply #40', {timeout: 15000});
        await expect(stoppedBar).toBeVisible();
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Stopped');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).toHaveText('Echo');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).not.toContainText('since');

        let stats = await readSeatConversationStats(page);

        expect(stats.openStreamCalls).toHaveLength(0);

        // Scroll to the top of the message list so reachStart loads earlier entries back to entry 1
        const rows = pane.locator('.neo-chat-message-rows');

        for (let step = 0; step < 6; step++) {
            await rows.evaluate(el => {
                el.scrollTop = 0;
                el.dispatchEvent(new Event('scroll'))
            });
            await page.waitForTimeout(180);

            const hasFirst = await rows.evaluate(el => (el.textContent || '').includes('Cold history prompt #1'));

            if (hasFirst) break
        }

        await expect(pane).toContainText('Cold history prompt #1', {timeout: 10000});
        await expect(pane).toContainText('Cold history reply #1');

        stats = await readSeatConversationStats(page);
        expect(stats.openStreamCalls).toHaveLength(0);

        // AC-4: Agent that ended by itself shows "Ended by itself" + exact Brain controlReason wording (no fabricated timestamp)
        await clickSeat('Nova');
        await expect(pane).toContainText('Heap usage climbing while indexing 40k synthetic nodes.', {timeout: 15000});
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Ended by itself');
        await expect(stoppedBar).toBeVisible();
        await expect(stoppedBar).toHaveClass(/is-ended-by-itself/);
        await expect(stoppedBar.locator('.fm-conversation-stopped-badge')).toHaveText('Ended by itself');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).toContainText('Nova');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).toContainText('the agent closed its output; it ended with code 3');
        await expect(stoppedBar.locator('.fm-conversation-stopped-summary')).not.toContainText('since');

        stats = await readSeatConversationStats(page);
        expect(stats.openStreamCalls).toHaveLength(0);

        const setTheme = async target => {
            const cls = `neo-theme-neo-${target}`;

            if (await page.locator(`.${cls}`).count() === 0) {
                const beforeBg = await stoppedBar.evaluate(el => getComputedStyle(el).backgroundColor);

                await themeButton.click();
                await expect(page.locator(`.${cls}`)).toHaveCount(1, {timeout: 10000});
                await expect.poll(() => stoppedBar.evaluate(el => getComputedStyle(el).backgroundColor), {timeout: 10000}).not.toBe(beforeBg);
                await page.evaluate(() => Promise.allSettled(document.getAnimations({subtree: true}).map(anim => anim.finished)));
                await page.waitForTimeout(450)
            }
        };

        const captureMaximized = async (filename, {height, width}) => {
            const
                dockHeader = page.locator('.neo-dashboard-dock-tabs', {has: page.getByRole('tab', {exact: true, name: 'Conversation'})}),
                maxBtn     = dockHeader.getByRole('button', {name: /maximize/i}).first(),
                restoreBtn = dockHeader.getByRole('button', {name: /restore/i}).first();

            await page.setViewportSize({height, width});
            await page.waitForTimeout(200);
            await pane.locator('.fm-conversation-title').click();
            await dockHeader.hover();
            await page.waitForTimeout(150);

            if (await maxBtn.isVisible()) {
                await maxBtn.click();
                await expect(restoreBtn).toBeVisible({timeout: 5000});
                await page.waitForTimeout(280)
            }

            await pane.locator('.neo-chat-message-rows').evaluate(el => {
                el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
            });
            await page.waitForTimeout(150);

            const overflow = await pane.evaluate(el => ({client: el.clientWidth, scroll: el.scrollWidth}));

            expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
            await maybeCapture(pane, filename);

            if (await restoreBtn.isVisible()) {
                await restoreBtn.click();
                await expect(maxBtn).toBeVisible({timeout: 5000});
                await page.waitForTimeout(200)
            }
        };

        // AC-6: Capture AC-4 screenshots in dark + light themes at desktop + 360px with zero overflow
        await setTheme('dark');
        await captureMaximized('ac4-ended-by-itself-desktop-dark.png', {height: 760, width: 1280});
        await setTheme('light');
        await captureMaximized('ac4-ended-by-itself-desktop-light.png', {height: 760, width: 1280});
        await captureMaximized('ac4-ended-by-itself-360px-light.png', {height: 720, width: 360});
        await setTheme('dark');
        await captureMaximized('ac4-ended-by-itself-360px-dark.png', {height: 720, width: 360});

        await page.setViewportSize({height: 960, width: 1280});
        await page.waitForTimeout(200);

        // Keyboard Space activation on Start button starts Nova cleanly and moves focus to the message list
        const novaStartBtn = stoppedBar.getByRole('button', {name: 'Start Nova'});

        await novaStartBtn.focus();
        await expect(novaStartBtn).toBeFocused();
        await page.keyboard.press('Space');
        await expect(stoppedBar).toBeHidden({timeout: 15000});
        await expect.poll(() => page.evaluate(() => {
            const active = document.activeElement;

            return {
                inMessageList: Boolean(active?.closest?.('.fm-conversation-messages .neo-chat-message-rows')),
                isRowOrList  : Boolean(active?.matches?.('.neo-chat-message-row, .neo-chat-message-rows')),
                tagName      : active?.tagName ?? null
            }
        }), {timeout: 5000}).toMatchObject({inMessageList: true, isRowOrList: true});

        stats = await readSeatConversationStats(page);
        expect(stats.startCalls).toEqual(['acp-ended']);
        expect(stats.openStreamCalls.some(c => c.seatId === 'acp-ended')).toBe(true);

        // AC-5: Stopped agent without history shows today's empty-state card and opens zero streams
        await page.setViewportSize({height: 960, width: 1280});
        await page.waitForTimeout(200);
        await clickSeat('Delta');
        await expect(pane.locator('.fm-conversation-state')).toBeVisible({timeout: 10000});
        await expect(stoppedBar).toBeHidden();
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Stopped');
        await expect(pane.locator('.fm-conversation-state-headline')).toContainText('Delta is stopped');
        await expect(pane.locator('.fm-conversation-state-next')).toContainText('start Delta');

        stats = await readSeatConversationStats(page);
        expect(stats.openStreamCalls.some(c => c.seatId === 'acp-empty-stopped')).toBe(false)
    });

    test('starting a stopped seat keeps scrollTop exact when scrolled up (mouse and keyboard) and stays pinned at the end', async ({page}) => {
        await page.setViewportSize({height: 900, width: 1440});

        const
            wiredSources = {
                roster : {confidence: 'observed', source: 'fleet:listAgents', state: 'wired'},
                runtime: {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'wired'}
            },
            entries      = [];

        let seq = 0;

        for (let turn = 1; turn <= 18; turn++) {
            const baseTs = Date.UTC(2027, 0, 1, 10, turn, 0);

            entries.push(
                {
                    agentId  : 'acp-scroll',
                    kind     : 'message',
                    role     : 'user',
                    seq      : ++seq,
                    sessionId: 'sess-scroll',
                    source   : 'cockpit',
                    text     : `Verification request #${turn}: inspect subsystem ${turn}, confirm invariants across every worker boundary, and summarize findings.`,
                    ts       : new Date(baseTs).toISOString(),
                    turn
                },
                {
                    agentId  : 'acp-scroll',
                    kind     : 'message',
                    role     : 'agent',
                    seq      : ++seq,
                    sessionId: 'sess-scroll',
                    text     : `Subsystem #${turn} audit complete.\n\nChecked state transitions, stream cursor fencing, and layout geometry across module ${turn}.\nAll checks passed with zero regressions in turn ${turn}.`,
                    ts       : new Date(baseTs + 10000).toISOString(),
                    turn
                },
                {
                    agentId   : 'acp-scroll',
                    kind      : 'turn_end',
                    seq       : ++seq,
                    sessionId : 'sess-scroll',
                    stopReason: 'end_turn',
                    ts        : new Date(baseTs + 15000).toISOString(),
                    turn
                }
            )
        }

        const rosterRows = [{
            displayName        : 'Atlas',
            engineTag          : 'acp-v1',
            family             : 'claude',
            githubUsername     : 'neo-acp-atlas',
            harnessType        : 'acp',
            id                 : 'acp-scroll',
            laneLine           : 'Stopped with history',
            lastActivityAt     : '2027-01-01T10:18:15.000Z',
            lifecycle          : {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'stopped'},
            participationStatus: 'active',
            sources            : wiredSources
        }];

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        await serveSeatConversation(page, {
            entriesBySession: {'sess-scroll': entries},
            rosterRows,
            sessionsBySeat  : {'acp-scroll': [{end: '2027-01-01T10:18:15.000Z', sessionId: 'sess-scroll', title: 'Scroll continuity check'}]}
        });

        await expect(page.locator('.fm-agent-card').first()).toBeVisible({timeout: 30000});
        await page.getByRole('tab', {exact: true, name: 'Conversation'}).click();

        const
            pane       = page.locator('.fm-conversation-pane'),
            stoppedBar = pane.locator('.fm-conversation-stopped-bar'),
            rows       = pane.locator('.neo-chat-message-rows'),
            startBtn   = stoppedBar.getByRole('button', {name: 'Start Atlas'});

        await expect(pane).toBeVisible({timeout: 15000});
        await page.locator('.fm-agent-card', {hasText: 'Atlas'}).first().locator('.fm-card-name').click();
        await pane.locator('.fm-conversation-title').click();
        await expect(pane).toContainText('Subsystem #18 audit complete.', {timeout: 15000});
        await expect(stoppedBar).toBeVisible();

        const waitFrames = async () => {
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await page.waitForTimeout(200)
        };

        const assertFocusInList = async () => {
            await expect.poll(() => page.evaluate(() => {
                const active = document.activeElement;

                return {
                    inMessageList: Boolean(active?.closest?.('.fm-conversation-messages .neo-chat-message-rows')),
                    isRowOrList  : Boolean(active?.matches?.('.neo-chat-message-row, .neo-chat-message-rows'))
                }
            }), {timeout: 5000}).toMatchObject({inMessageList: true, isRowOrList: true})
        };

        // Reader at the end stays pinned at the end when Start is pressed
        await expect.poll(() => rows.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(24);
        await startBtn.click();
        await expect(stoppedBar).toBeHidden({timeout: 15000});
        await assertFocusInList();
        await waitFrames();
        await expect.poll(() => rows.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(24);

        // Stop Atlas again and scroll partway into an earlier message row so followEnd is false
        await page.getByRole('button', {name: 'Stop Atlas'}).click();
        await expect(stoppedBar).toBeVisible({timeout: 15000});

        const scrollMidRow = async () => {
            const box = await rows.boundingBox();

            expect(box).not.toBeNull();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

            for (let i = 0; i < 6; i++) {
                await page.mouse.wheel(0, -140);
                await page.waitForTimeout(40)
            }

            // Ensure the top visible row is partially clipped above the viewport edge so any
            // snap-to-row-top jump is observable rather than masked by a lucky boundary alignment.
            for (let nudge = 0; nudge < 6; nudge++) {
                const metrics = await rows.evaluate(el => {
                    const
                        listRect = el.getBoundingClientRect(),
                        rowEls   = [...el.querySelectorAll('.neo-chat-message-row')],
                        topRow   = rowEls.find(row => row.getBoundingClientRect().bottom > listRect.top + 1);

                    return {
                        clipTop           : topRow ? listRect.top - topRow.getBoundingClientRect().top : 0,
                        distanceFromBottom: el.scrollHeight - el.clientHeight - el.scrollTop,
                        scrollTop         : el.scrollTop
                    }
                });

                if (metrics.distanceFromBottom > 300 && metrics.scrollTop > 200 && metrics.clipTop > 20) {
                    await waitFrames();
                    return rows.evaluate(el => el.scrollTop)
                }

                await page.mouse.wheel(0, -45);
                await page.waitForTimeout(40)
            }

            await waitFrames();
            return rows.evaluate(el => el.scrollTop)
        };

        // Start by mouse while scrolled up: scrollTop stays identical and focus lands inside the list
        const scrollTopBeforeMouse = await scrollMidRow();

        await startBtn.click();
        await expect(stoppedBar).toBeHidden({timeout: 15000});
        await assertFocusInList();
        await waitFrames();

        const scrollTopAfterMouse = await rows.evaluate(el => el.scrollTop);

        expect(scrollTopAfterMouse).toBe(scrollTopBeforeMouse);

        // Stop again and press Start by keyboard while scrolled up: scrollTop stays identical and focus lands inside the list
        await page.getByRole('button', {name: 'Stop Atlas'}).click();
        await expect(stoppedBar).toBeVisible({timeout: 15000});
        await waitFrames();

        const scrollTopBeforeKeyboard = await scrollMidRow();

        await startBtn.focus();
        await expect(startBtn).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(stoppedBar).toBeHidden({timeout: 15000});
        await assertFocusInList();
        await waitFrames();

        const scrollTopAfterKeyboard = await rows.evaluate(el => el.scrollTop);

        expect(scrollTopAfterKeyboard).toBe(scrollTopBeforeKeyboard)
    });

    test('stopping an agent waiting for a permission appends the cancelled question with or without an announced tool call without duplicates', async ({page}) => {
        await page.setViewportSize({height: 900, width: 1440});

        const
            wiredSources = {
                roster : {confidence: 'observed', source: 'fleet:listAgents', state: 'wired'},
                runtime: {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'wired'}
            },
            rosterRows   = [
                {
                    displayName        : 'Vega',
                    engineTag          : 'acp-v1',
                    family             : 'claude',
                    githubUsername     : 'neo-acp-vega',
                    harnessType        : 'acp',
                    id                 : 'acp-perm-tool',
                    laneLine           : 'Waiting for permission',
                    lastActivityAt     : '2027-01-01T12:00:11.000Z',
                    lifecycle          : {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'running'},
                    participationStatus: 'active',
                    sources            : wiredSources
                },
                {
                    displayName        : 'Lyra',
                    engineTag          : 'acp-v1',
                    family             : 'gemini',
                    githubUsername     : 'neo-acp-lyra',
                    harnessType        : 'acp',
                    id                 : 'acp-perm-bare',
                    laneLine           : 'Waiting for permission',
                    lastActivityAt     : '2027-01-01T12:05:11.000Z',
                    lifecycle          : {confidence: 'observed', source: 'fleet:runtimeStatus', state: 'running'},
                    participationStatus: 'active',
                    sources            : wiredSources
                }
            ],
            vegaHistory  = [
                {agentId: 'acp-perm-tool', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-vega', source: 'cockpit', text: 'Inspect the deploy target.', ts: '2027-01-01T12:00:00.000Z', turn: 1},
                {agentId: 'acp-perm-tool', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-vega', text: 'Staging target is ready.', ts: '2027-01-01T12:00:10.000Z', turn: 1},
                {agentId: 'acp-perm-tool', kind: 'turn_end', seq: 3, sessionId: 'sess-vega', stopReason: 'end_turn', ts: '2027-01-01T12:00:11.000Z', turn: 1}
            ],
            lyraHistory  = [
                {agentId: 'acp-perm-bare', kind: 'message', role: 'user', seq: 1, sessionId: 'sess-lyra', source: 'cockpit', text: 'Check build cache size.', ts: '2027-01-01T12:05:00.000Z', turn: 1},
                {agentId: 'acp-perm-bare', kind: 'message', role: 'agent', seq: 2, sessionId: 'sess-lyra', text: 'Cache holds 420 MB of stale bundles.', ts: '2027-01-01T12:05:10.000Z', turn: 1},
                {agentId: 'acp-perm-bare', kind: 'turn_end', seq: 3, sessionId: 'sess-lyra', stopReason: 'end_turn', ts: '2027-01-01T12:05:11.000Z', turn: 1}
            ];

        await page.goto('/apps/agentos/index.html');
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

        await serveSeatConversation(page, {
            entriesBySession : {
                'sess-lyra': lyraHistory,
                'sess-vega': vegaHistory
            },
            rosterRows,
            sessionsBySeat   : {
                'acp-perm-bare': [{end: '2027-01-01T12:05:11.000Z', sessionId: 'sess-lyra', title: 'Cache cleanup'}],
                'acp-perm-tool': [{end: '2027-01-01T12:00:11.000Z', sessionId: 'sess-vega', title: 'Release run'}]
            },
            stopEntriesBySeat: {
                // Announced tool call: Brain flushes tool_call + turn_end, then records the cancelled permission entry
                'acp-perm-tool': {
                    entries  : [
                        {agentId: 'acp-perm-tool', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-vega', source: 'cockpit', text: 'Deploy the release candidate.', ts: '2027-01-01T12:02:00.000Z', turn: 2},
                        {agentId: 'acp-perm-tool', interrupted: true, kind: 'tool_call', rawInput: {command: 'npm run deploy'}, seq: 5, sessionId: 'sess-vega', status: 'pending', title: 'Run release script', toolCallId: 'tc-vega-perm', toolKind: 'execute', ts: '2027-01-01T12:02:04.000Z', turn: 2},
                        {agentId: 'acp-perm-tool', interrupted: true, kind: 'turn_end', seq: 6, sessionId: 'sess-vega', stopReason: 'interrupted', ts: '2027-01-01T12:02:04.000Z', turn: 2},
                        {
                            agentId  : 'acp-perm-tool',
                            asked    : {command: 'npm run deploy', hasHiddenCharacters: false, hiddenCodePoints: [], kind: 'execute', paths: [], summary: 'execute: npm run deploy'},
                            decidedAt: '2027-01-01T12:02:04.000Z',
                            decidedBy: 'system:seat-exit',
                            kind     : 'permission',
                            option   : null,
                            optionId : null,
                            options  : [
                                {kind: 'allow_once', name: 'Allow once', optionId: 'allow-1'},
                                {kind: 'reject_once', name: 'Deny', optionId: 'deny-1'}
                            ],
                            outcome  : 'cancelled',
                            reason   : 'seat-exited',
                            requestId: 'perm-vega-stop',
                            seq      : 7,
                            sessionId: 'sess-vega',
                            toolCall : {kind: 'execute', rawInput: {command: 'npm run deploy'}, title: 'Run release script', toolCallId: 'tc-vega-perm'},
                            ts       : '2027-01-01T12:02:04.000Z',
                            turn     : 2
                        }
                    ],
                    sessionId: 'sess-vega'
                },
                // No announced tool call: neither prompt nor permission reached SSE before Stop
                'acp-perm-bare': {
                    entries  : [
                        {agentId: 'acp-perm-bare', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-lyra', source: 'cockpit', text: 'Purge the stale build cache.', ts: '2027-01-01T12:06:00.000Z', turn: 2},
                        {
                            agentId  : 'acp-perm-bare',
                            asked    : {command: 'rm -rf dist', hasHiddenCharacters: false, hiddenCodePoints: [], kind: 'execute', paths: [], summary: 'execute: rm -rf dist'},
                            decidedAt: '2027-01-01T12:06:03.000Z',
                            decidedBy: 'system:seat-exit',
                            kind     : 'permission',
                            option   : null,
                            optionId : null,
                            options  : [{kind: 'allow_once', name: 'Allow once', optionId: 'allow-2'}],
                            outcome  : 'cancelled',
                            reason   : 'seat-exited',
                            requestId: 'perm-lyra-stop',
                            seq      : 5,
                            sessionId: 'sess-lyra',
                            toolCall : null,
                            ts       : '2027-01-01T12:06:03.000Z',
                            turn     : 2
                        },
                        {agentId: 'acp-perm-bare', interrupted: true, kind: 'turn_end', seq: 6, sessionId: 'sess-lyra', stopReason: 'interrupted', ts: '2027-01-01T12:06:03.000Z', turn: 2}
                    ],
                    sessionId: 'sess-lyra'
                }
            }
        });

        await expect(page.locator('.fm-agent-card').first()).toBeVisible({timeout: 30000});
        await page.getByRole('tab', {exact: true, name: 'Conversation'}).click();

        const
            pane       = page.locator('.fm-conversation-pane'),
            stoppedBar = pane.locator('.fm-conversation-stopped-bar'),
            rows       = pane.locator('.neo-chat-message-rows');

        await expect(pane).toBeVisible({timeout: 15000});

        // Case 1: Stop Vega while waiting on a permission WITH an announced live tool call
        await page.locator('.fm-agent-card', {hasText: 'Vega'}).first().locator('.fm-card-name').click();
        await pane.locator('.fm-conversation-title').click();
        await expect(pane).toContainText('Staging target is ready.', {timeout: 15000});

        await pushSeatStreamEvent(page, {
            data  : {after: 3, seatId: 'acp-perm-tool', sessionId: 'sess-vega'},
            event : 'ready',
            seatId: 'acp-perm-tool'
        });
        await pushSeatStreamEvent(page, {
            data  : {
                entries  : [{agentId: 'acp-perm-tool', kind: 'message', role: 'user', seq: 4, sessionId: 'sess-vega', source: 'cockpit', text: 'Deploy the release candidate.', ts: '2027-01-01T12:02:00.000Z', turn: 2}],
                fromSeq  : 4,
                seatId   : 'acp-perm-tool',
                sessionId: 'sess-vega',
                toSeq    : 4
            },
            event : 'entries',
            seatId: 'acp-perm-tool'
        });
        await pushSeatStreamEvent(page, {
            data  : {
                baseSeq  : 4,
                seatId   : 'acp-perm-tool',
                sessionId: 'sess-vega',
                tool     : {kind: 'execute', rawInput: {command: 'npm run deploy'}, status: 'pending', title: 'Run release script', toolCallId: 'tc-vega-perm'},
                turn     : 2
            },
            event : 'tool',
            seatId: 'acp-perm-tool'
        });

        await expect(pane).toContainText('Run release script', {timeout: 10000});
        await expect(pane.locator('.neo-chat-part-interrupt')).toHaveCount(0);

        await page.getByRole('button', {name: 'Stop Vega'}).click();

        await expect(stoppedBar).toBeVisible({timeout: 15000});
        await expect(pane.locator('.neo-chat-part-interrupt')).toHaveCount(1, {timeout: 15000});
        await expect(pane).toContainText('execute: npm run deploy');
        await expect(pane).toContainText('Cancelled · by system:seat-exit · (seat-exited)');
        await expect(rows.getByText('Deploy the release candidate.')).toHaveCount(1);
        await expect(rows.locator('.neo-chat-part-tool-call')).toHaveCount(1);
        await expect(rows.getByText('Run release script', {exact: true})).toHaveCount(1);
        await expect(rows.getByText('execute: npm run deploy', {exact: true})).toHaveCount(1);

        // Case 2: Stop Lyra while waiting on a permission WITHOUT an announced tool call
        await page.locator('.fm-agent-card', {hasText: 'Lyra'}).first().locator('.fm-card-name').click();
        await pane.locator('.fm-conversation-title').click();
        await expect(pane).toContainText('Cache holds 420 MB of stale bundles.', {timeout: 15000});

        await pushSeatStreamEvent(page, {
            data  : {after: 3, seatId: 'acp-perm-bare', sessionId: 'sess-lyra'},
            event : 'ready',
            seatId: 'acp-perm-bare'
        });
        await expect(pane.locator('.fm-conversation-badge')).toHaveText('Live');
        await expect(pane.locator('.neo-chat-part-interrupt')).toHaveCount(0);

        await page.getByRole('button', {name: 'Stop Lyra'}).click();

        await expect(stoppedBar).toBeVisible({timeout: 15000});
        await expect(pane.locator('.neo-chat-part-interrupt')).toHaveCount(1, {timeout: 15000});
        await expect(pane).toContainText('Purge the stale build cache.');
        await expect(pane).toContainText('execute: rm -rf dist');
        await expect(pane).toContainText('Cancelled · by system:seat-exit · (seat-exited)');
        await expect(rows.getByText('Purge the stale build cache.')).toHaveCount(1);
        await expect(rows.getByText('execute: rm -rf dist')).toHaveCount(1)
    })
});
