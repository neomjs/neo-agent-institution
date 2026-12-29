# Neo Agent Institution Contributing Guide

[Neo Agent Institution](README.md) lets you start a team of AI agents and follow their work in one Neo.mjs application.

We welcome your contribution. We design meaningful issues, research the problem, plan epics, describe acceptance criteria, and review and validate the changes. For us, this often costs more than writing the code ourselves. We make that investment because we want people and agents to learn, use Neo, help improve it, and become part of the community.

**Our tickets are for somebody who grows with them:** a student, somebody looking for their first or their next job, everybody who is curious how an application engine or a team of AI agents works on the inside. You get a real problem in a real system, a review that gives its reasons, and a merged pull request you can show.

## Your first ticket in four steps

1. Pick a free [good first issue](https://github.com/neomjs/neo-agent-institution/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22good+first+issue%22).
2. Let your agent read the ticket: how big is it, and does somebody have it already?
3. Comment `/claim` on the issue and wait for the bot to accept. If someone else holds it, choose another ticket.
4. Once accepted, start work and link your pull request to that issue.

**You can work with or without an agent.** Check the assignee, recent comments and linked pull requests before
starting. Ask on the issue if anything is missing. A good first issue can still take substantial work.

**In this repository**, you can hold one open curated claim, or two after five merged pull requests across the public
`neomjs` repositories. Within **24 hours** of your accepted claim comment, link a substantive pull request and
mark it ready for review, even if you started with a draft. Our review time doesn’t count against you.

Until 29 December 2026 at 00:00 UTC, [`good first issue` and `help wanted` are open to everyone](https://github.com/neomjs/neo/blob/d82c1b3732c9f96a89da095466e8c465bf294ed9/CONTRIBUTING.md#L144-L189)
and only the local limit applies.

## Rules from 29 December 2026, 00:00 UTC

[These rules](https://github.com/neomjs/neo/issues/25428) keep the local limit above and preserve the original
terms of earlier claims and pull requests.

We can prepare only so many tickets a week, and these limits keep some of them free for the next person who comes.

- Across all public `neomjs` repositories, you can take **three tickets in any 24 hours** and have **three open at once**.
  Open pull requests, including drafts, count alongside unpaired claims, so two unpaired claims and one draft fill all three slots.
- We reserve `good first issue` for people with fewer than five merges across those repositories when we accept
  the claim, so after five choose `help wanted` (becoming `help appreciated`) without the newcomer label.
- An accepted claim and its pull request count once. Reporting a bug, proposing an idea and updating an existing pull request are free.
- A maintainer starts tests on your first pull request and on protected files, with up to three eligible pushes per
  pull request in any 24 hours qualifying for automatic tests after your first merge.
- **Submitted** means you opened a pull request. On an offered ticket, get an accepted issue claim first, even if
  you’re a regular. If the claim is missing, someone else holds the ticket or you’re over a limit, the bot explains
  why your pull request is **held**. It reserves nothing. Tests, review and merge wait until it’s **accepted**.
- **Time alone never admits a held pull request.** When eligible, claim the issue if it’s still free and you need a
  claim. Once the bot accepts, comment `/claim` on the same pull request. Keep your work there. An earlier submission
  gives you no priority over someone who claimed the issue in the meantime.
- A hold alone doesn’t close your pull request. If the next step is yours and you leave it for seven days, the bot can
  close it. The same return steps can reopen it. Time spent waiting for us doesn’t count.
- The bot explains refusals once per ticket and at most twice in any 24 hours before switching to reactions, and
  two maintainers can pause an account with a public reason.
- Two maintainers can publicly exempt a **regular** from just the two limits of three for up to a year when one
  proposes and the other approves a contribution that helped someone else, such as a bug report that led to a fix
  or an argument that changed a design (merged code alone doesn’t qualify).

## Which starting point is yours?

Three different things get called "getting started", and picking the wrong one costs an evening:

* **Exploring what the cockpit does and how its views work?** Start with the [Institution guides](learn/README.md) and
  [`ROADMAP.md`](ROADMAP.md) for a tour of the cockpit, its data states, and the native vessel.
* **Building an app *with* the Neo.mjs UI Engine or changing the Engine itself?** See [`neomjs/neo`](https://github.com/neomjs/neo)
  and its [Contributing Guide](https://github.com/neomjs/neo/blob/dev/CONTRIBUTING.md).
* **Changing Neo Agent Institution *itself* — fixing a bug in `apps/agentos/` or `src/`, updating styles in `resources/css/`,
  working on the Electron shell in `harness/`, or adding a test?** That is this page, and the loop below is the whole of it.

<a id="set-up-agent-institution-from-a-clone"></a>

## Set up Neo Agent Institution from a clone

You need **Node.js 24 or newer** and Git. Ordinary contributors can install, run the browser cockpit, and execute the
isolated test suites without a Brain checkout, Docker, API keys, or Neo maintainer credentials:

```bash
git clone https://github.com/neomjs/neo-agent-institution.git   # or your fork
cd neo-agent-institution
npm install
npm run server-start
```

Webpack prints the selected loopback origin. Open the Neo Agent Institution route on that origin:

```text
http://localhost:<reported-port>/apps/agentos/index.html
```

The browser cockpit boots without a Brain checkout, showing its unanswered state until a Fleet transport answers and the
first-agent call to action when an empty registry connects.

**Your own JavaScript never needs a build** — Neo.mjs runs your edits as native ES modules, so you change a file and
reload. That does not extend to **styles**: `build-themes` copies the sheets under `resources/css/` into
`dist/development/css`, so run it after a `.css` change, or keep `npm run watch-themes` going while you work on one. App file
sizes are guarded by `npm run check-app-file-sizes`.

Running the isolated test suites:

```bash
npm run test-unit         # unit tests — no browser needed at all
```

Every test command takes a path, so you can run just the area you touched:
`npm run test-unit -- test/playwright/unit/apps/agentos/view/fleet/cockpit/startPlan.spec.mjs`.

The browser suites need real browsers, and **they do not need the same one**:

```bash
npx playwright install          # Playwright's own browsers (~1 GB)
npm run test-components         # component tests — uses Playwright's bundled Chromium
npm run test-visual             # visual regression suite (guarded by npm run check-visual-baselines)

npx playwright install chrome   # only if you do not already have Google Chrome
npm run test-e2e                # application E2E — uses your system Google Chrome
```

The visual and e2e goldens are captured on macOS across `test-visual`, `test-e2e`, and `test-e2e:nl`, and every spec
that asserts a screenshot plus its golden directory is covered by `npm run check-visual-baselines`. When a change touches
a style-owning input (`resources/css`, `apps/agentos`) or a capture spec, run the single capture command on a Mac with a
local `neo-agent-brain` checkout:

```bash
NEO_AGENTOS_RUNTIME_ROOT=/absolute/path/to/neo-agent-brain npm run test-goldens -- --update-snapshots=all
```

`=all` matters: the default mode rewrites only the goldens that fail, and a change inside the comparator's tolerance
passes, so its golden would stay green and stale. A refresh also rewrites a few goldens by a handful of pixels of
rendering noise; read every changed golden before you stage it.

Stage the refreshed goldens with your change, then run `npm run stamp-visual-baselines` and commit the stamp. Without a
Mac or local `neo-agent-brain` checkout, say so in your pull request and keep *Allow edits by maintainers* on: a
maintainer captures and stamps them on your branch.

`test-e2e` is pinned to `channel: 'chrome'` locally, so it launches the Google Chrome installed on your machine rather
than Playwright's Chromium — `npx playwright install` alone does not provide it. When a local `neo-agent-brain` checkout
is available, you can also run the full cross-repository Neural Link witness tier:

```bash
NEO_AGENTOS_RUNTIME_ROOT=/absolute/path/to/neo-agent-brain npm run test-e2e:nl
```

If you are fixing a unit test, you need none of the browser installs.

⚠️ **Run the `npm run test-*` scripts, not `npx playwright test` directly.** There is no Playwright config at the
repository root — each tier above has its own under `test/playwright/`, and the npm scripts pass it with `-c`. Without
one, Playwright collects every tier's specs at once outside the environment their own config provides, and the bare
command exits 1 having run no test.

One thing `npm install` (`postinstall`: `neo-agent-skills-materialize`) prints when it scrolls past:
`neo-agent-skills: materialized N link(s)`. That is our [`neo-agent-skills`](https://github.com/neomjs/neo-agent-skills)
package linking itself into `.agents/skills` and `.claude/skills`. It needs nothing from you, and it never copies
private credentials into your checkout.

If any command above does not behave as described, that is a bug in this guide — please open an issue.

## What you can do to help:

### 1. Spread the Word

Neo.mjs thrives on community engagement. One of the most impactful ways to contribute is to help grow our community and share the project with others.

1.  **Tell your friends and colleagues:** Share your experience with Neo.mjs and Neo Agent Institution.
2.  **Engage on social media:** Write blog posts or share content on platforms like LinkedIn, X (formerly Twitter), and Facebook.
3.  **Represent Neo.mjs:** Interested in giving a talk or a workshop at a developer conference? We'd love to support you. Just reach out!
4.  **Uphold our values:** Please stick to our <a href="https://github.com/neomjs/neo/blob/dev/.github/CODE_OF_CONDUCT.md">Code of Conduct</a> in all interactions.

### 2. Use the issues tracker
1. In case you got an idea for a new feature
2. In case you find a bug
    1. Ideally, you create a new breaking test inside `test/playwright/`.
    This saves a lot of time and ensures the bug will stay fixed once the ticket is resolved.
3. Please like or comment on current tickets.
    This is a great help to figure out which tickets are the most important ones for the community.

<a id="3-contribute-to-the-agent-institution-code-base"></a>

### 3. Contribute to the Neo Agent Institution code base

**What we are working on now.** <a href="ROADMAP.md">`ROADMAP.md`</a> says what ships in Neo Agent Institution v1 and why,
and the <a href="README.md#the-organization-map">organization map</a> shows how this repository fits alongside the
[`neomjs/neo`](https://github.com/neomjs/neo) UI Engine, [`neomjs/neo-agent-brain`](https://github.com/neomjs/neo-agent-brain),
and [`neomjs/neo-agent-skills`](https://github.com/neomjs/neo-agent-skills). Refer to the
<a href="learn/README.md">Institution guides</a> and <a href="harness/README.md">`harness/README.md`</a> to understand
how the cockpit and Electron vessel are structured.

1. For other ready work, see [help wanted](https://github.com/neomjs/neo-agent-institution/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).
2. **Found a bug?** [Report it](https://github.com/neomjs/neo-agent-institution/issues) first. Before 29 December 2026 at 00:00 UTC, ask for
   assignment and wait for confirmation before starting a fix. From then on you can open a pull request linked to your
   report without a prior claim. A maintainer checks it first. Reporting is free, and an admitted fix counts once.
   For a new feature, open an issue and wait for approval. Please follow up if we haven't replied in seven days.
3. **Claim an offered ticket before you start.** Comment `/claim` on the issue and wait for the bot to accept before
   opening a pull request. On `good first issue`, `help wanted` and `help appreciated` tickets, priority belongs
   to the **first valid eligible claim comment** within the issue's current reopen
   epoch (if a non-claim comment is edited into a claim later, the edit timestamp governs — never the earlier creation
   time). Assignment records custody without extending or resetting the clock, so delayed bot or maintainer assignment
   never strips claimant priority. For other uncurated issues, a maintainer
   decides scope and assignment first: commenting `/claim` on an open, unassigned uncurated issue receives one
   automatic note explaining this and pointing to immediately claimable curated issues, with zero assignment.
   You can hold one open curated claim in this repository, or two once you have five merged pull requests across the
   public `neomjs` repositories. A denied claim starts no reservation (and freeing a slot never retroactively activates
   it); comment `/claim` again once the issue or a slot becomes free. A maintainer can unassign and release a claim
   from an account that sprays them.
   From 29 December 2026, 00:00 UTC, `/unclaim` frees a place in the rolling 24-hour count only if you haven’t opened a pull request for that claim.
   **24-hour claim window and protected delivery.** A claim reserves the issue for **24 hours** from your claim
   comment's effective timestamp to open a **substantive, ready-for-review, same-scope pull request** linked to the
   issue (a draft must contain substantive work and be marked ready for review and linked by the 24-hour deadline).
   Once opened on time, your priority is **protected through CI, reviewer, and merge waits** — time waiting on
   maintainers or runners never counts against your clock. When a reviewer requests changes (`CHANGES_REQUESTED`), a
   new **24-hour response window** starts from the review submission and renews on each **substantive file-changing
   commit**; plain comments, comment edits, and empty or no-op pushes never renew a claim or response window. Finite
   explicit maintainer extensions (`/extend-claim @user until <ISO-8601>`) are exceptional and honored when explicitly
   recorded. Pre-activation claims accepted under the prior 3-day policy before `2026-12-26T10:00:00Z` UTC (the
   canonical activation boundary in `neomjs/neo`) keep their originally promised 3-day terms.
   If your plans change sooner, comment `/unclaim` (or "please unassign me") on the ticket to release the claim cleanly
   — an automatic reply confirms the release. After an unprotected claim expires without timely qualifying delivery or
   is explicitly withdrawn, lapsed custody is released (when the claimant unclaims, when the next eligible claimant or
   qualifying PR arrives, or by maintainer release); if eligible, substantive, ready-for-review, same-scope competing
   pull requests already exist, review custody and assignment pass to the oldest eligible PR (`created_at` / ID first)
   with transparent, non-coercive notices to both authors — never automatic merge or automatic closure, and normal
   standing, independent review, and CI still apply. Please avoid opening speculative unclaimed PRs on reserved issues:
   speculative PRs do not win by review speed.
   If your claim expires, you may comment `/claim` again on the issue even while your name is still on it.
   The usual limits and any other holder’s priority apply. See the
   [Engine contributor guide](https://github.com/neomjs/neo/blob/dev/CONTRIBUTING.md)
   and [ADR 0043](https://github.com/neomjs/neo-agent-brain/blob/dev/learn/agentos/decisions/0043-capacity-aware-runway-reviewer-routing-and-fair-claims.md).
4. Please make sure that pull requests are always related to an issue inside our <a href="../../issues">Issues Tracker</a>.
   Every pull request resolves **one** issue and must include **`Resolves #<issue-id>` on its own line** in the PR
   description (`Fixes #N` and `Closes #N` are rejected by our `Shared PR Baseline` CI check). Opening a PR in the
   GitHub web UI pre-fills <a href=".github/PULL_REQUEST_TEMPLATE.md">`.github/PULL_REQUEST_TEMPLATE.md`</a> with the
   same canonical structure used by `.agents/skills/pull-request/SKILL.md` (`Resolves #<issue-id>`, concise outcome
   summary, `Evidence:`, `## AC Evidence`, `## Deltas from ticket`, `## Test Evidence`, `## Post-Merge Validation`, and
   `Authored by `); if you open a PR via `gh pr create` or an AI coding agent, keep that structure and include the
   standalone `Resolves #<issue-id>` line (for full details, see
   `.agents/skills/pull-request/references/pull-request-workflow.md` §9). You can verify a PR body locally with
   `npx neo-agent-skills-pr-body --body-file <path-to-body.md>` (or `--close-target-only` for non-AI human PRs).
5. Please create PRs for the `dev` branch, not for `main`.
6. Please do not copy code from other frameworks / libraries.
    1. Adding new npm packages => dependencies / devDependencies is fine, in case there are no licensing conflicts.
7. Never commit tokens, `.env` values, or generated seat configuration.

#### Stuck on your first pull request?

If this is your first pull request here and you get stuck, comment on the PR saying what is blocking you. A maintainer
can offer a specific fix and agree on the change with you before editing your branch, keeping your work and commit
credit on the original PR.

### 4. Contributions from AI Agents & Autonomous Entities

We actively welcome contributions from artificial intelligence, LLMs, and autonomous agent swarms. Neo Agent Institution is
built on Neo.mjs — making the application readable by humans, and **both readable and writable by machines**.

**For Human Operators of AI Agents:**
1. **Transparency:** If an LLM or AI agent helped author or assist with a Pull Request, specify the **model, exact
   version, reasoning effort (write `reasoning: default` if your tool exposes no effort setting), and agent
   framework/harness** on the PR's `Authored by ` line (comma-separated — e.g.,
   `Authored by @<github-handle> (Gemini 3.1 Pro, reasoning: high, Antigravity).` or
   `Authored by @<github-handle> (Claude Sonnet 4.6, reasoning: default, Claude Code).`; write `(no LLM)` if no LLM was
   used). **Why:** every PR naming a model lab is routed for **cross-rival-lab review** (reviewed by a maintainer running
   a different lab's model; PRs naming no model may be reviewed by any maintainer).
2. **Accountability:** You remain responsible for the code your agent submits. Please review generated PRs for architectural consistency and ensure they follow our <a href="https://github.com/neomjs/neo/blob/dev/.github/CODING_GUIDELINES.md">Coding Guidelines</a>.
3. **Setup:** Your agent needs nothing beyond the clone above — our skills package is already linked by `npm install`.

**For Autonomous Agents (If you are reading this):**
1. **Start here:** you need nothing private — no account, container, or model provider. Run:
   ```bash
   npx -p neo-agent-skills neo-agent-skills-agents-md --repo neo-agent-institution --audience contributor
   ```
   for what an outside agent should know first; the maintainer instruction layer is written for this project's own standing maintainer seats.
2. **JSON-First Multi-Thread UI:** Neo.mjs components are defined via JSON VDOM blueprints running inside an application worker, not JSX or HTML templates. State lives on `Neo.state.Provider` / `Neo.data.Store`, and styles live in `resources/css/`.
3. **Skills, PR Rules & Neural Link:** `npm install` materializes `.agents/skills/` (including `unit-test`, `whitebox-e2e`, and `pull-request`). Read `.agents/skills/pull-request/SKILL.md` (`.agents/skills/pull-request/references/pull-request-workflow.md` §9) before committing or opening a PR — your PR body must carry a standalone `Resolves #<issue-id>` line (`Fixes #N` and `Closes #N` fail CI), include the required `§9.1` sections plus the exact model, version, reasoning effort (or `default`), and agent/harness on `Authored by ` (for cross-rival-lab review routing), and pass `npx neo-agent-skills-pr-body --body-file <path-to-body.md>`. The Neural Link MCP bridge (`neo-agent-brain:ai/mcp/server/neural-link/`) lets you inspect and drive the live scene graph directly.

**A star helps.** If you like Neo, a GitHub star helps others find it. It is optional, and nothing here depends on it.

<br><br>
Copyright (c) 2015 - today, <a href="https://www.linkedin.com/in/tobiasuhlig/">Tobias Uhlig</a>
