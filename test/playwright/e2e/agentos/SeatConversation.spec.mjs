import fs   from 'node:fs';
import path from 'node:path';
import {
    expect,
    landFleetRoster,
    pushSeatStreamEvent,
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

    // Earlier filler turns (turns 1..12) so the message list overflows vertically and supports
    // real scroll-up verification (AC-3) without pulling the reader back down.
    for (let turn = 1; turn <= 12; turn++) {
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

    // Rich turn 13: thought + plan + permission question & answer + tool call & result + assistant text
    alphaEntries.push(
        {
            agentId  : 'acp-alpha',
            kind     : 'session_info',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            title    : 'Cockpit verification run',
            ts       : '2027-01-01T11:59:59.000Z',
            turn     : 13
        },
        {
            agentId  : 'acp-alpha',
            kind     : 'message',
            role     : 'user',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            source   : 'cockpit',
            text     : 'Run the test suite and verify the conversation pane.',
            ts       : '2027-01-01T12:00:00.000Z',
            turn     : 13
        },
        {
            agentId  : 'acp-alpha',
            kind     : 'thought',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            text     : 'I will outline the verification steps, request approval to run tests, and report the outcome.',
            ts       : '2027-01-01T12:00:02.000Z',
            turn     : 13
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
            turn     : 13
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
            turn     : 13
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
            turn      : 13
        },
        {
            agentId  : 'acp-alpha',
            kind     : 'message',
            role     : 'agent',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            text     : 'All 96 unit tests passed cleanly.',
            ts       : '2027-01-01T12:00:10.000Z',
            turn     : 13
        },
        {
            agentId   : 'acp-alpha',
            kind      : 'turn_end',
            seq       : ++seq,
            sessionId : 'sess-alpha',
            stopReason: 'end_turn',
            ts        : '2027-01-01T12:00:11.000Z',
            turn      : 13
        },
        // Turn 14: wake-triggered turn that was cancelled
        {
            agentId  : 'acp-alpha',
            author   : '@neo-opus-ada',
            kind     : 'message',
            role     : 'user',
            seq      : ++seq,
            sessionId: 'sess-alpha',
            source   : 'wake',
            text     : 'Start the long fuzz suite.',
            ts       : '2027-01-01T12:01:00.000Z',
            turn     : 14
        },
        {
            agentId    : 'acp-alpha',
            interrupted: true,
            kind       : 'message',
            role       : 'agent',
            seq        : ++seq,
            sessionId  : 'sess-alpha',
            text       : 'Launching the fuzz harness…',
            ts         : '2027-01-01T12:01:02.000Z',
            turn       : 14
        },
        {
            agentId    : 'acp-alpha',
            interrupted: true,
            kind       : 'turn_end',
            seq        : ++seq,
            sessionId  : 'sess-alpha',
            stopReason : 'cancelled',
            ts         : '2027-01-01T12:01:03.000Z',
            turn       : 14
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
async function openConversationCockpit(page, data) {
    await page.goto('/apps/agentos/index.html');
    await expect(page.locator('.fm-fleet-cockpit')).toBeVisible({timeout: 60000});

    await serveSeatConversation(page, {
        entriesBySession: data.entriesBySession,
        sessionsBySeat  : data.sessionsBySeat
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
        await expect(pane).toContainText('1/3 done');
        await expect(pane).toContainText('execute: npm run test-unit');
        await expect(pane).toContainText('Allow once');
        await expect(pane).toContainText('Launching the fuzz harness…');
        await expect(pane.locator('.neo-chat-status-stopped')).toBeVisible();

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

        if (await planToggle.isVisible()) {
            await planToggle.click();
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
            const planBtn = pane.locator('.fm-conversation-plan-toggle').first();
            if (await planBtn.getAttribute('aria-expanded') !== 'true') {
                await planBtn.click();
                await expect(planBtn).toHaveAttribute('aria-expanded', 'true')
            }
            // Maximize the dock pane briefly so the screenshot shows the entire rich conversation turn at once
            const
                dockHeader = page.locator('.neo-dashboard-dock-tabs', {has: page.getByRole('tab', {exact: true, name: 'Conversation'})}),
                maxBtn     = dockHeader.getByRole('button', {name: /maximize/i}).first(),
                restoreBtn = dockHeader.getByRole('button', {name: /restore/i}).first();

            if (await maxBtn.isVisible()) {
                await maxBtn.click();
                await expect(restoreBtn).toBeVisible({timeout: 5000});
                await page.waitForTimeout(320);
                await maybeCapture(pane, `active-${theme}.png`);
                await restoreBtn.click();
                await expect(maxBtn).toBeVisible({timeout: 5000});
                await page.waitForTimeout(320)
            } else {
                await maybeCapture(pane, `active-${theme}.png`)
            }
        }

        // Switch back to dark theme for keyboard, ARIA, and 360px verification
        await themeButton.click();
        await expect(page.locator('.neo-theme-neo-dark')).toHaveCount(1, {timeout: 10000});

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

        // Verify keyboard row navigation inside role="log": ArrowUp steps from Turn 14 assistant
        // -> Turn 14 wake prompt -> Turn 13 assistant (containing the collapsible Plan part).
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

        // Step one more row up onto Turn 13 assistant so MessageRows makes the plan row active
        const secondRowId = await page.evaluate(() => document.activeElement?.id ?? null);

        await page.keyboard.press('ArrowUp');
        await expect.poll(() => page.evaluate(prevId => {
            const el = document.activeElement;

            return Boolean(el?.classList?.contains('neo-chat-message-row') && el.id && el.id !== prevId)
        }, secondRowId), {
            message: 'Second ArrowUp moves keyboard focus onto Turn 13 assistant row'
        }).toBe(true);

        // Keyboard navigation: toggle collapsible Plan disclosure strictly via keyboard (Enter + Space).
        const
            planToggle = pane.locator('.fm-conversation-plan-toggle').first(),
            planRow    = planToggle.locator('xpath=ancestor::*[contains(@class,"neo-chat-message-row")][1]');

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
    })
});
