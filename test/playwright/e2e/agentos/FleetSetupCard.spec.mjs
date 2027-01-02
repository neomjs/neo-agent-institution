import {readFileSync, rmSync, writeFileSync}                             from 'node:fs';
import path                                                              from 'node:path';
import {expect, readSetupRun, test}                                      from '../../fixtures.mjs';
import {MACHINES, TRUSTED, hostChanges, installPinnedSetupShell, pinnedSetupHost} from '../../fixture/pinnedSetupHost.mjs';
import {RECIPE_STEPS}                                                    from '../../../../node_modules/neo-agent-brain/ai/services/fleet/firstRunRecipe.mjs';

// the rows are the recipe's own: how many there are and where one stands is the Brain's to state
const
    TOTAL  = RECIPE_STEPS.length,
    before = id => RECIPE_STEPS.findIndex(step => step.id === id),
    // what one press of Start runs and the chrome counts: everything after the questions except the closing row
    STEPS  = TOTAL - before('write-secrets') - 1;

/**
 * @summary The shell spec's first-run witness on the served cockpit: before the app boots, the page
 * carries a packaged, unconfigured `window.neoShell` whose setup channels reach the real setup broker
 * over the pinned Brain on a scripted host (`pinnedSetupHost`) — the seam the vessel's preload
 * exposes, so the cockpit runs its real mount path and every row is the recipe's own answer. The
 * setup card is the primary content, inline above the shell, on the Create door; dismissing it before
 * any step ran leaves the frame operable: the switcher stays live, the Connect door is reachable from
 * Home, and the cockpit's panes read their honest cold states. The chrome carries the setup's own line.
 */
test.describe('AgentOS first run — the setup card projects the recipe inline, never as a gate', () => {
    test.setTimeout(120000);

    // what the plane broker answers when the finished setup connects this app, and what it was handed
    let connectReply, connects, run;

    test.beforeEach(async ({page}) => {
        connectReply = {ok: true, reason: null, relaunching: false};
        connects     = [];

        // a 32 GiB laptop under other use: the hosted preset is recommended, the two local ones are refused
        run = await pinnedSetupHost({connectPlane: async request => { connects.push(request); return connectReply }, machine: MACHINES.laptop});
        await installPinnedSetupShell(page, run)
    });

    test('the card is primary content on the Create door; dismissed before any step ran, the frame stays operable and Connect is reachable', async ({page}) => {
        await page.goto('/apps/agentos/index.html');

        const card = page.locator('.agent-plane-setup');

        await expect(page.locator('.agent-shell')).toBeVisible({timeout: 60000});
        await expect(card).toBeVisible({timeout: 60000});

        // inline above the shell, never a modal: the card and the shell are siblings in the viewport
        expect(await page.evaluate(() => {
            const card = document.querySelector('.agent-plane-setup'), shell = document.querySelector('.agent-shell');

            return card.parentElement === shell.parentElement && card.compareDocumentPosition(shell) === Node.DOCUMENT_POSITION_FOLLOWING
        })).toBe(true);

        // the Create door is open: three question blocks, the token open first; the recipe's twelve rows
        // under Details, the status in two channels, the reason verbatim
        await expect(card.locator('.fm-setup-create')).toBeVisible();
        await expect(card.locator('.fm-setup-ask')).toHaveCount(3);
        await expect(card.locator('.fm-setup-ask-token')).toHaveClass(/is-open/, {timeout: 30000});
        await expect(card.locator('.fm-setup-steps')).toHaveCount(0);
        await card.locator('.fm-setup-details-toggle').click();
        await expect(card.locator('.fm-setup-steps .neo-list-item')).toHaveCount(TOTAL, {timeout: 30000});
        await expect(card.locator('.fm-setup-steps .neo-list-item').first()).toHaveClass(/is-ok/);
        // the served-plane row by its place in the recipe, for both its words: a positional index would
        // read the neighbouring row once the recipe grows, and two `unknown` rows would hide the swap
        const servedPlane = card.locator('.fm-setup-steps .neo-list-item').nth(before('served-plane'));

        await expect(servedPlane.locator('.fm-setup-step-reason')).toHaveText('connect ECONNREFUSED 127.0.0.1:3102');
        await expect(servedPlane.locator('.fm-setup-step-status')).toHaveText('unknown');

        // where it runs reads the placement and the table before anything is answered: the recommendation
        // in the recipe's words, the budgets as its help, the choices folded until the block opens
        await expect(card.locator('.fm-setup-ask-where .fm-setup-ask-line')).toContainText('fits with 13.0 GiB host margin');
        await expect(card.locator('.fm-setup-budget')).toHaveText('host 32.0 GiB total · 15.5 GiB available · pressure ok · VM 16.0 GiB cap · 13.5 GiB available');
        await expect(card.locator('.fm-setup-preset')).toHaveCount(0);

        // the chrome says nothing of the setup before a step is done or needs somebody
        await expect(page.locator('.agent-setup-progress')).toBeHidden();

        // dismiss before any step ran
        await card.locator('.agent-plane-setup-dismiss').click();
        await expect(card).toBeHidden();

        // the frame stays operable: the switcher is live, the cockpit's panes read their cold states
        await expect(page.locator('.agent-top-toolbar .fm-instance-switcher, .agent-top-toolbar .neo-button').first()).toBeVisible();
        await expect(page.locator('.fm-fleet-cockpit')).toBeVisible();

        // Connect is reachable from Home: the card returns on its Connect door
        await page.locator('.agent-shell').getByText('Home', {exact: true}).click();
        await expect(page.locator('.fm-home-connect')).toBeVisible({timeout: 30000});
        await page.locator('.fm-home-connect').click();
        await expect(card).toBeVisible();
        await card.locator('.fm-setup-door-button', {hasText: 'Connect'}).click();
        await expect(card.locator('.fm-setup-connect')).toBeVisible();
        await expect(card.locator('.fm-setup-create')).toBeHidden();

        // no step ran: the fixture shell saw reads only
        const calls = await page.evaluate(() => window.__neoShellCalls.map(([name]) => name));

        expect(calls.filter(name => ['setupAnswer', 'setupEffect', 'setupCredential', 'attachPlane'].includes(name))).toEqual([])
    });

    test('one press leads from the last answer to the running institution on the real broker: the blocks in order, one consent per choice, the credentials kept as paths, each effect once in the recipe\'s order, one command and one witness row', async ({page}) => {
        await page.goto('/apps/agentos/index.html');

        const
            card     = page.locator('.agent-plane-setup'),
            token    = card.locator('.fm-setup-ask-token'),
            where    = card.locator('.fm-setup-ask-where'),
            start    = card.locator('.fm-setup-ask-start'),
            rows     = card.locator('.fm-setup-steps .neo-list-item'),
            row      = id => rows.filter({has: page.locator(`.fm-setup-step-id:text-is("${id}")`)}),
            progress = page.locator('.agent-setup-progress');

        // the token first: the block opens the vessel's window and collapses to the verified login (neither path nor time)
        await expect(token).toHaveClass(/is-open/, {timeout: 60000});
        await expect(where).toHaveClass(/is-next/);
        await card.locator('.fm-setup-credential-button').click();
        await expect(token.locator('.fm-setup-ask-line')).toHaveText('Signed in as @fixture-owner');
        await expect(token.locator('.fm-setup-ask-line')).not.toContainText(run.setupRoot);
        await expect(token.locator('.fm-setup-change')).toBeVisible();
        await expect(token).toHaveClass(/is-answered/);

        // where it runs: the recipe's recommendation is the one primary action; the hosted preset then
        // needs a provider key and a desktop-wake consent before it reads answered
        await expect(where).toHaveClass(/is-open/);
        await expect(where.locator('.fm-setup-ask-line')).toContainText('fits with 13.0 GiB host margin');
        await card.locator('.fm-setup-use-button').click();
        await expect(where.locator('.fm-setup-ask-line')).toContainText('· needs a provider key');
        await expect(where).toHaveClass(/is-open/);
        await card.locator('.fm-setup-key-button').click();
        await expect(where.locator('.fm-setup-ask-line')).toContainText('· provider key checked');
        await expect(where.locator('.fm-setup-ask-line')).toContainText('· needs a desktop wake choice');
        await expect(where).toHaveClass(/is-open/);
        await card.locator('.fm-setup-wake-enable').click();
        await expect(where, 'desktop wakes consented').toHaveClass(/is-answered/);

        // the ledger under Details agrees, row for row, and holds the credential file paths
        await card.locator('.fm-setup-details-toggle').click();
        await expect(row('preset')).toHaveClass(/is-ok/);
        await expect(row('plane-credential')).toHaveClass(/is-ok/);
        await expect(row('plane-credential').locator('.fm-setup-step-reason')).toHaveText(`consented · ${path.join(run.setupRoot, 'credentials', 'plane-credential')}`);
        await expect(row('provider-key')).toHaveClass(/is-ok/);
        await expect(row('provider-key').locator('.fm-setup-step-reason')).toHaveText(`consented · ${path.join(run.setupRoot, 'credentials', 'provider-key')}`);
        await expect(row('desktop-wake')).toHaveClass(/is-ok/);

        // start: what will happen stands there before the press, and the chrome says nothing yet
        await expect(start).toHaveClass(/is-open/);
        await expect(start.locator('.fm-setup-run .neo-list-item')).toHaveCount(STEPS);
        await expect(start.locator('.fm-setup-run .neo-list-item.is-open')).toHaveCount(STEPS);
        await expect(card.locator('.fm-setup-start-button')).toHaveText('Start');
        await expect(progress).toBeHidden();
        expect(hostChanges(run.world.commands), 'nothing that changes the host was asked yet').toEqual([]);

        // one press with the keyboard: every step runs, one after the other, and the focus goes with it. The third step
        // is held, so the running state can be read
        let release;

        run.world.recallLands = true;
        run.world.composeHold = new Promise(resolve => release = resolve);
        await card.locator('.fm-setup-start-button').press('Enter');

        await expect(start.locator('.fm-setup-ask-line')).toHaveText(`Step 3 of ${STEPS}: Build your institution and start it in Docker`);
        await expect(start.locator('.fm-setup-run .is-running')).toHaveAttribute('aria-current', 'step');
        await expect(start.locator('.fm-setup-run .is-done')).toHaveCount(2);
        await expect(progress).toHaveText(`Setup · Step 3 of ${STEPS}`);
        await expect(card.locator('.fm-setup-stop-button')).toBeFocused();
        await expect(row('write-secrets').locator('.fm-setup-step-reason'), 'the ledger agrees').toHaveText('observed; matches the accepted receipt');
        release();

        // the end stays until the person leaves it. Its one button connects this app, with the token the sentence names, and
        // opens the cockpit's Add Agent pane
        await expect(start.locator('.fm-setup-ask-title')).toHaveText('Your institution is running');
        await expect(start.locator('.fm-setup-run .is-done')).toHaveCount(STEPS);
        await expect(progress).toHaveText(`Setup · ${STEPS} of ${STEPS} steps done`);
        await expect(card.locator('.fm-setup-start-button')).toBeFocused();
        await expect(row('served-plane'), 'the plane that came up is the run\'s own').toHaveClass(/is-ok/);
        expect(await page.evaluate(() => /ghp_|glpat-|fixture-key/.test(document.body.innerHTML)), 'no credential string in the DOM').toBe(false);

        await expect(start.locator('.fm-setup-ask-line')).toContainText('It uses the GitHub token you gave the setup');
        expect(connects, 'nothing connects by itself').toEqual([]);
        await card.locator('.fm-setup-start-button').press('Enter');
        await expect(card).toBeHidden();
        await expect(page.locator('.fm-add-agent-form, .agent-add-agent-form').first()).toBeVisible();
        expect(connects.map(({planeBase, route}) => ({planeBase, route}))).toEqual([{planeBase: run.profile.endpoint, route: '/fleet/add-agent'}]);

        const calls = await page.evaluate(() => window.__neoShellCalls);

        expect(calls.filter(([name]) => name === 'setupAnswer')).toEqual([['setupAnswer', {stepId: 'preset', answer: 'hosted'}], ['setupAnswer', {stepId: 'desktop-wake', answer: 'enabled'}]]);
        expect(calls.filter(([name]) => name === 'setupCredential')).toEqual([['setupCredential', {stepId: 'plane-credential'}], ['setupCredential', {stepId: 'provider-key'}]]);
        expect(calls.filter(([name]) => name === 'setupEffect').map(([, request]) => request.effectId), 'one consent per effect, in the recipe\'s order').toEqual(['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver', 'verify']);
        expect(calls.filter(([name]) => name === 'setupEvaluate').every(([, request]) => !request?.target), 'the card never names a target').toBe(true);
        expect(hostChanges(run.world.commands), 'compose-up and wake-receiver bootstrap reached the runner').toHaveLength(2);
        expect(run.world.rows, 'one witness row').toHaveLength(1);

        // the completed run's density on the mounted provider: four non-optional answered questions and six consented effects
        expect(await readSetupRun(page)).toMatchObject({decisions: 4 + RECIPE_STEPS.filter(step => step.kind === 'effect').length, manualActions: 0, preset: 'hosted', planeId: run.profile.planeId, dataRoot: run.profile.dataRoot})
    });

    test('a finished setup that can\'t connect this app says why, keeps the keyboard, and its next press leads to Connect', async ({page}) => {
        connectReply = {ok: false, reason: 'unreachable', relaunching: false};
        run.world.recallLands = true;

        await run.broker.credential(TRUSTED, {stepId: 'plane-credential'});
        await run.broker.answer(TRUSTED, {stepId: 'preset', answer: 'hosted'});
        await run.broker.credential(TRUSTED, {stepId: 'provider-key'});
        await run.broker.answer(TRUSTED, {stepId: 'desktop-wake', answer: 'enabled'});
        await page.goto('/apps/agentos/index.html');

        const card = page.locator('.agent-plane-setup'), button = card.locator('.fm-setup-start-button');

        await button.press('Enter', {timeout: 60000});
        await expect(button).toHaveText('Connect and add your first agent', {timeout: 30000});
        await button.press('Enter');
        await expect(card.locator('.fm-setup-ask-start .fm-setup-ask-line')).toHaveText('This app is not connected to it yet. It did not answer.');
        await expect(button).toBeFocused();
        await button.press('Enter');
        await expect(card.locator('.fm-setup-connect')).toBeVisible();
        expect(connects, 'one press, one try').toHaveLength(1)
    });

    test('a shell that started again after it connected opens on the cockpit\'s Add Agent pane', async ({page}) => {
        await page.goto('/apps/agentos/index.html#/fleet/add-agent');
        await expect(page.locator('.fm-add-agent-form, .agent-add-agent-form').first()).toBeVisible({timeout: 60000});
        await expect(page.locator('.agent-shell a[href="#/fleet"]')).toHaveAttribute('aria-selected', 'true')
    });

    test('a witness that does not land has a way out through the card: a waiting row says what it waits for, re-check searches and writes nothing, write again asks once where a second row is possible, and the run reaches done over one row', async ({page}) => {
        await page.goto('/apps/agentos/index.html');

        const
            card     = page.locator('.agent-plane-setup'),
            rows     = card.locator('.fm-setup-steps .neo-list-item'),
            row      = id => rows.filter({has: page.locator(`.fm-setup-step-id:text-is("${id}")`)}),
            chip     = (id, verb) => row(id).locator('.fm-setup-step-action', {hasText: verb}),
            progress = page.locator('.agent-setup-progress');

        // the token, then the choice through the fold's own card, then the key through the ledger's chip:
        // every route is one of the recipe's requests
        await expect(card.locator('.fm-setup-ask-token')).toHaveClass(/is-open/, {timeout: 60000});
        await card.locator('.fm-setup-credential-button').click();
        await expect(card.locator('.fm-setup-ask-where')).toHaveClass(/is-open/);
        await card.locator('.fm-setup-other-choices-toggle').click();
        await expect(card.locator('.fm-setup-preset')).toHaveCount(3);
        // a refused preset stays visible, disabled, with its shortfall
        await expect(card.locator('.fm-setup-preset').nth(1)).toHaveClass(/is-refused/);
        await expect(card.locator('.fm-setup-preset').nth(1).locator('.fm-setup-preset-verdict')).toHaveText('refused — the host budget falls 2.2 GiB short');
        await expect(card.locator('.fm-setup-preset').nth(1).locator('.fm-setup-preset-choose')).toBeDisabled();
        await card.locator('.fm-setup-preset').first().locator('.fm-setup-preset-choose').click();
        await card.locator('.fm-setup-details-toggle').click();
        await expect(row('preset')).toHaveClass(/is-ok/);
        await expect(row('plane-credential')).toHaveClass(/is-ok/);
        await chip('provider-key', 'open window').click();
        await expect(row('provider-key')).toHaveClass(/is-ok/);
        await chip('desktop-wake', 'enable').click();
        await expect(row('desktop-wake')).toHaveClass(/is-ok/);

        // every effect behind the next one waits, and says for which step, in place of a chip
        await expect(row('write-env').locator('.fm-setup-step-wait')).toHaveText('waits for write-secrets');
        await expect(row('verify').locator('.fm-setup-step-wait')).toHaveText('waits for write-secrets');
        await expect(row('verify').locator('.fm-setup-step-action')).toHaveCount(0);

        for (const id of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver']) {
            await chip(id, 'run').click();
            await expect(row(id), `${id} re-reads ok`).toHaveClass(/is-ok/)
        }

        // the witness is dispatched and its acknowledgement never arrives; no row lands
        run.world.dropWrite = true;
        await chip('verify', 'run').click();
        await expect(row('verify')).toHaveClass(/is-reconcile-required/);
        await expect(row('verify').locator('.fm-setup-step-action')).toHaveText(['re-check']);

        // re-check searches the plane for the attempt and writes nothing; the Brain then names the new attempt
        await chip('verify', 're-check').click();
        await expect(row('verify').locator('.fm-setup-step-action')).toHaveText(['re-check', 'write again']);
        await expect(chip('verify', 'write again')).toHaveClass(/is-quiet/);
        await expect(row('verify').locator('.fm-setup-step-reason')).toContainText('consent to a new attempt writes a second row');
        expect(run.world.rows, 'nothing was written').toEqual([]);

        // the first press says what the write can cost; the second sends it — to a plane that refuses it
        run.world.dropWrite   = false;
        run.world.refuseWrite = true;
        await chip('verify', 'write again').click();
        await expect(row('verify').locator('.fm-setup-step-confirm')).toContainText('a second row on the plane is possible');
        expect((await page.evaluate(() => window.__neoShellCalls)).filter(([name, request]) => name === 'setupEffect' && request.newAttempt), 'not sent yet').toEqual([]);

        await chip('verify', 'write again').click();
        await expect(row('verify')).toHaveClass(/is-failed/);
        await expect(row('verify').locator('.fm-setup-step-confirm')).toHaveCount(0);
        await expect(row('verify').locator('.fm-setup-step-action'), 'a refused write minted no row: one exit').toHaveText(['write again']);

        // the plane admits the write again: one press, no confirmation, and the run completes
        run.world.refuseWrite = false;
        run.world.recallLands = true;
        await chip('verify', 'write again').click();
        await expect(card.locator('.fm-setup-ask-start .fm-setup-ask-title')).toHaveText('Your institution is running');
        await expect(progress).toHaveText(`Setup · ${STEPS} of ${STEPS} steps done`);

        const verifyRequests = (await page.evaluate(() => window.__neoShellCalls)).filter(([name, request]) => name === 'setupEffect' && request.effectId === 'verify').map(([, {fingerprint, ...request}]) => request);

        expect(verifyRequests, 'run, the re-check, and the two consented new attempts').toEqual([{effectId: 'verify'}, {effectId: 'verify'}, {effectId: 'verify', newAttempt: true}, {effectId: 'verify', newAttempt: true}]);
        expect(run.world.rows, 'one witness row on the plane').toHaveLength(1)
    });

    test('a host-file effect that cannot settle has a way out through the card: re-check keeps the row reconcile-required, the card then offers a fresh run beside it, said once in the row before it is sent; the broker binds a new run, the retired record stays on disk as it was, and the run reaches done', async ({page}) => {
        await page.goto('/apps/agentos/index.html');

        const
            card     = page.locator('.agent-plane-setup'),
            rows     = card.locator('.fm-setup-steps .neo-list-item'),
            row      = id => rows.filter({has: page.locator(`.fm-setup-step-id:text-is("${id}")`)}),
            chip     = (id, verb) => row(id).locator('.fm-setup-step-action', {hasText: verb}),
            progress = page.locator('.agent-setup-progress');

        await expect(card.locator('.fm-setup-ask-token')).toHaveClass(/is-open/, {timeout: 60000});
        await card.locator('.fm-setup-credential-button').click();
        await expect(card.locator('.fm-setup-ask-where')).toHaveClass(/is-open/);
        await card.locator('.fm-setup-use-button').click();
        await card.locator('.fm-setup-key-button').click();
        await card.locator('.fm-setup-wake-enable').click();
        await expect(card.locator('.fm-setup-ask-where')).toHaveClass(/is-answered/);
        await card.locator('.fm-setup-details-toggle').click();
        await chip('write-secrets', 'run').click();
        await expect(row('write-secrets')).toHaveClass(/is-ok/);

        // the acknowledgement is lost after the handler ran — the record on disk holds a pending receipt, as the
        // broker leaves it — and the host no longer shows the secret files: no fresh observation can settle it
        const
            {runId, recordPath} = await readSetupRun(page).then(async current => ({runId: current.runId, recordPath: path.join(run.setupRoot, `${current.runId}.json`)})),
            record              = JSON.parse(readFileSync(recordPath, 'utf8'));

        record.receipts = record.receipts.map(receipt => receipt.effectId === 'write-secrets' ? {...receipt, outcome: 'pending'} : receipt);
        writeFileSync(recordPath, JSON.stringify(record));
        rmSync(path.join(run.stateRoot, 'secrets'), {recursive: true, force: true});

        // a re-read finds the row reconcile-required with re-check alone; the rows behind it wait for it
        await chip('placement', 're-read').click();
        await expect(row('write-secrets')).toHaveClass(/is-reconcile-required/);
        await expect(row('write-secrets').locator('.fm-setup-step-action')).toHaveText(['re-check']);
        await expect(row('write-env').locator('.fm-setup-step-wait')).toHaveText('waits for write-secrets');
        await expect(progress).toHaveText(`Setup · Step 1 of ${STEPS} needs you`);

        const retired = readFileSync(recordPath, 'utf8');

        // the operator's re-check here does not settle it: the card offers its own exit beside the row's, quiet
        await chip('write-secrets', 're-check').click();
        await expect(row('write-secrets').locator('.fm-setup-step-action')).toHaveText(['re-check', 'start a fresh run']);
        await expect(chip('write-secrets', 'start a fresh run')).toHaveClass(/is-quiet/);
        await expect(row('verify').locator('.fm-setup-step-action'), 'the witness row keeps the Brain\'s exits only').toHaveCount(0);

        // the first press says what a fresh run leaves behind; nothing is sent
        await chip('write-secrets', 'start a fresh run').click();
        await expect(row('write-secrets').locator('.fm-setup-step-confirm')).toContainText('nothing is deleted');
        expect((await page.evaluate(() => window.__neoShellCalls)).filter(([name, request]) => name === 'setupEvaluate' && request?.fresh), 'not sent yet').toEqual([]);

        // the second press is the consent: a new run, every step asked again, the lede naming both runs
        await chip('write-secrets', 'start a fresh run').click();
        await expect(card.locator('.agent-plane-setup-lede')).toContainText(`the run ${runId} stays on disk as history`);
        await expect(row('write-secrets')).toHaveClass(/is-pending/);
        await expect(row('preset')).toHaveClass(/is-pending/);
        await expect(row('write-secrets').locator('.fm-setup-step-wait'), 'the fresh run asks its questions first').toContainText('waits for');
        await expect(card.locator('.fm-setup-ask-token')).toHaveClass(/is-open/);

        const fresh = await readSetupRun(page);

        expect(fresh.runId).not.toBe(runId);
        expect(readFileSync(recordPath, 'utf8'), 'the retired record is not rewritten').toBe(retired);
        // the addon forwards the flag as given beside the target the card never names
        expect((await page.evaluate(() => window.__neoShellCalls)).filter(([name, request]) => name === 'setupEvaluate' && request?.fresh)).toEqual([['setupEvaluate', {target: null, fresh: true}]]);

        // the fresh run goes to done through the same card: the three blocks in order, then the rows
        await card.locator('.fm-setup-credential-button').click();
        await expect(card.locator('.fm-setup-ask-where')).toHaveClass(/is-open/);
        await card.locator('.fm-setup-use-button').click();
        await card.locator('.fm-setup-key-button').click();
        await card.locator('.fm-setup-wake-enable').click();
        await expect(card.locator('.fm-setup-ask-start')).toHaveClass(/is-open/);

        for (const id of ['write-secrets', 'write-env', 'compose-up', 'register-forge', 'start-wake-receiver']) {
            await chip(id, 'run').click();
            await expect(row(id), `${id} re-reads ok`).toHaveClass(/is-ok/)
        }

        run.world.recallLands = true;
        await chip('verify', 'run').click();
        await expect(card.locator('.fm-setup-ask-start .fm-setup-ask-title')).toHaveText('Your institution is running');
        await expect(progress).toHaveText(`Setup · ${STEPS} of ${STEPS} steps done`);
        expect(readFileSync(recordPath, 'utf8'), 'and the retired record is still history').toBe(retired)
    })
});

test.describe('AgentOS first run — machine-first Docker gate in the real setup card', () => {
    test.setTimeout(120000);

    test('renders in dark and light skins, keeps Open-Docker errors across ticks, pauses polling after Not now, stays gated across unreadable startup errors, and lifts automatically when Docker answers', async ({page}) => {
        const run = await pinnedSetupHost({
            machine    : MACHINES.laptop,
            dockerError: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'
        });

        run.world.openDockerResult = {ok: false, reason: 'Open Docker manually on this host'};
        await installPinnedSetupShell(page, run);
        await page.goto('/apps/agentos/index.html');

        const
            card       = page.locator('.agent-plane-setup'),
            gate       = card.locator('.fm-setup-docker-gate'),
            statusLine = card.locator('.agent-plane-setup-status'),
            probeCount = () => page.evaluate(() => window.__neoShellCalls.filter(([name]) => name === 'setupProbe').length),
            evalCount  = () => page.evaluate(() => window.__neoShellCalls.filter(([name]) => name === 'setupEvaluate').length);

        await expect(gate).toBeVisible({timeout: 60000});
        await expect(card.locator('.fm-setup-docker-title')).toHaveText("Docker isn't running");
        await expect(card.locator('.fm-setup-docker-button')).toHaveText('Open Docker');
        await expect(card.locator('.fm-setup-questions')).toHaveCount(0);
        await expect(card.locator('.fm-setup-details-toggle')).toHaveCount(0);

        // Verify the Docker gate stays cleanly visible across dark and light skins.
        await expect(page.locator('body.neo-theme-neo-dark')).toBeVisible();
        await page.locator('.agent-theme-button').click();
        await expect(page.locator('.agent-os-viewport.neo-theme-neo-light')).toBeVisible();
        await expect(gate).toBeVisible();

        // Click "Open Docker" with a failing host handler; error must survive subsequent probe ticks.
        const probesBeforeError = await probeCount();

        await card.locator('.fm-setup-docker-button').click();
        await expect(statusLine).toHaveText('Could not open Docker Desktop: Open Docker manually on this host');
        await expect.poll(probeCount, {timeout: 10000}).toBeGreaterThan(probesBeforeError);
        await expect(statusLine).toHaveText('Could not open Docker Desktop: Open Docker manually on this host');
        expect(await evalCount(), 'polling uses setupProbe alone while gated').toBe(1);

        // Dismiss via "Not now": CreateContainer unmounts and issues zero further setupProbe calls while hidden.
        await card.locator('.agent-plane-setup-dismiss').click();
        await expect(card).toBeHidden();
        await page.waitForTimeout(300);

        const probesWhileHidden = await probeCount();

        await page.waitForTimeout(3600);
        expect(await probeCount(), 'unmounted setup card stops polling Docker').toBe(probesWhileHidden);

        // Reopen the setup card from Home, switch to Create door, and simulate Docker starting with transient 500 (unreadable).
        run.world.dockerError = 'request returned 500 Internal Server Error for API route and version';
        await page.locator('.agent-shell').getByText('Home', {exact: true}).click();
        await expect(page.locator('.fm-home-connect')).toBeVisible({timeout: 30000});
        await page.locator('.fm-home-connect').click();
        await expect(card).toBeVisible();
        await card.locator('.fm-setup-door-button', {hasText: 'Create'}).click();

        await expect(card.locator('.fm-setup-docker-title')).toHaveText('Waiting for Docker', {timeout: 10000});
        await expect(card.locator('.fm-setup-questions')).toHaveCount(0);
        expect(await evalCount(), 'unreadable startup error never lifts the gate early').toBe(1);

        // Docker finally answers: gate lifts automatically, re-evaluates once, and shows the question blocks.
        run.world.dockerError = null;

        await expect(card.locator('.fm-setup-ask-token')).toHaveClass(/is-open/, {timeout: 10000});
        await expect(gate).toHaveCount(0);
        await expect(card.locator('.fm-setup-ask-where .fm-setup-ask-line')).toContainText('fits with 13.0 GiB host margin');
        await expect(statusLine).toHaveText('');
        expect(await evalCount(), 'exactly one re-evaluation runs when the gate lifts').toBe(2)
    })
});
