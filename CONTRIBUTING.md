# Neo.mjs Agent Institution Contributing Guide
We are very excited that you are interested in contributing to Neo.mjs Agent Institution (the Fleet Manager).<br>
No worries, you don't need to be a guru, ninja or rockstar to support the project.

## Which starting point is yours?

Three different things get called "getting started", and picking the wrong one costs an evening:

* **Exploring what the cockpit does and how its views work?** Start with the [Institution guides](learn/README.md) and
  [`ROADMAP.md`](ROADMAP.md) for a tour of the cockpit, its data states, and the native vessel.
* **Building an app *with* the Neo.mjs UI Engine or changing the Engine itself?** See [`neomjs/neo`](https://github.com/neomjs/neo)
  and its [Contributing Guide](https://github.com/neomjs/neo/blob/dev/CONTRIBUTING.md).
* **Changing Agent Institution *itself* — fixing a bug in `apps/agentos/` or `src/`, updating styles in `resources/css/`,
  working on the Electron shell in `harness/`, or adding a test?** That is this page, and the loop below is the whole of it.

## Set up Agent Institution from a clone

You need **Node.js 24 or newer** and Git. Ordinary contributors can install, run the browser cockpit, and execute the
isolated test suites without a Brain checkout, Docker, API keys, or Neo maintainer credentials:

```bash
git clone https://github.com/neomjs/neo-agent-institution.git   # or your fork
cd neo-agent-institution
npm install
npm run server-start
```

Webpack prints the selected loopback origin. Open the Agent Institution route on that origin:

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

1.  **Star the repository:** This helps with visibility on GitHub.
2.  **Tell your friends and colleagues:** Share your experience with Neo.mjs and Agent Institution.
3.  **Engage on social media:** Write blog posts or share content on platforms like LinkedIn, X (formerly Twitter), and Facebook.
4.  **Represent Neo.mjs:** Interested in giving a talk or a workshop at a developer conference? We'd love to support you. Just reach out!
5.  **Uphold our values:** Please stick to our <a href="https://github.com/neomjs/neo/blob/dev/.github/CODE_OF_CONDUCT.md">Code of Conduct</a> in all interactions.

### 2. Use the issues tracker
1. In case you got an idea for a new feature
2. In case you find a bug
    1. Ideally, you create a new breaking test inside `test/playwright/`.
    This saves a lot of time and ensures the bug will stay fixed once the ticket is resolved.
3. Please like or comment on current tickets.
    This is a great help to figure out which tickets are the most important ones for the community.

### 3. Contribute to the Agent Institution code base

**What we are working on now.** <a href="ROADMAP.md">`ROADMAP.md`</a> says what ships in Agent Institution v1 and why,
and the <a href="README.md#the-organization-map">organization map</a> shows how this repository fits alongside the
[`neomjs/neo`](https://github.com/neomjs/neo) UI Engine, [`neomjs/neo-agent-brain`](https://github.com/neomjs/neo-agent-brain),
and [`neomjs/neo-agent-skills`](https://github.com/neomjs/neo-agent-skills). Refer to the
<a href="learn/README.md">Institution guides</a> and <a href="harness/README.md">`harness/README.md`</a> to understand
how the cockpit and Electron vessel are structured.

1. **Looking for somewhere to start?** Take an issue labelled <a href="../../issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22">good first issue</a>
   or <a href="../../issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22">help wanted</a>: comment on one to claim it (see 3).
   No approval round needed; they are already approved. Most carry both labels, and both are open to you whether this
   is your first pull request or your tenth. Good first issue means the ticket holds everything you need to finish it;
   it is no promise that the work is small. An unassigned issue on the board works the same way.
2. For anything else, please ***always*** create a new issue inside our <a href="../../issues">Issues Tracker</a> first and wait for approval.
   This ensures that your idea fits the scope of the project and makes it less likely to get a rejected PR.
   We will do our best to reply to new tickets within 7d max. In case we don't, feel free to bump the ticket.
3. **Claim before you start.** To work on an existing ticket, comment there; we assign the first person who asks.
   An automatic reply tells you whether you are first in line. If you are, the ticket is yours: start right away,
   and a maintainer confirms the assignment. You can open a PR without being assigned, but we merge the first
   approve-worthy PR for a ticket, so if someone else holds it or gets there first, your work may not land. An
   assignment is what protects your time.
   To keep the project moving, a claim lasts 3 days, and any comment you leave on the ticket starts the 3 days again.
   After 3 days without a word from you, the ticket may go to another contributor.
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

#### Scoped maintainer help, branch updates, timing, and credit

A correct first pull request can be approved as-is. When changes are needed, the reviewer leaves actionable feedback and
the first meaningful content revision stays with you unless you ask for help sooner.

**Inviting help and giving consent (choice stays yours):**
* **Optional invitation:** Whether you open your PR in the GitHub web UI, via `gh pr create`, or through an agent, you
  can add a plain note in the PR description or a comment — for example, *"Open to scoped maintainer help on `<area>` —
  please propose a scope first."* That welcomes an offer; it never authorizes an automatic push.
* **Affirmative, scoped consent:** Before a maintainer pushes a first content edit to your PR branch, they propose a
  specific scope and validation plan and wait for an affirmative reply from your GitHub account accepting that scope.
  Later edits stay within that agreement; new intent, API or design changes, or a substantial replacement require a new
  agreement.
* **Decline or withdraw anytime:** You can decline any offer or withdraw consent in a new PR comment at any time;
  withdrawal stops further maintainer edits.
* **What never counts as consent or a gate:** No pre-checked or default field and no GitHub edit-access flag
  (*Allow edits by maintainers*) counts as consent. No issue label, merge count, or model brand is a competence test or
  proof of consent, and you never need any private tool or internal ceremony to contribute or request help.

**Next owner, branch updates, and safe local handback:**
* **Who owns the next step:** While review, CI approval/reruns, or authorized mechanical base integration are pending,
  a maintainer owns the next step. Once feedback, a help offer, or a branch update is handed back to you, you own the
  next step (revising, accepting/declining/withdrawing an offer, or pulling the updated branch). If a maintainer cannot
  run a CI or integration step on your PR, they name the limitation on the PR and stay responsible for coordinating it
  rather than asking you to use private tools.
* **Mechanical base churn vs. semantic conflicts:** Maintainers handle mechanical base updates where authorized, so you
  are asked to rebase for our moving `dev` branch at most once. Maintainer base updates preserve your commits by
  merging `dev` into your PR branch rather than rebasing or force-pushing. When handed back, pull cleanly with
  `git pull --ff-only` on your tracking branch; if you already have unpushed local commits that diverge, keep them and
  let the maintainer know so we can reconcile without losing your work. Any semantic conflict or behavioral change is a
  content decision that requires your agreement.

**Timing, waits, credit, and residuals:**
* **Our waits never count against you:** Time spent waiting on maintainer review, CI, or integration never counts as
  contributor inactivity.
* **Dependency dates vs. check-ins and claims:** A concrete reply-by date is used only when there is a named blocked
  dependency and an available author action; it gives at least three working days from the latest legitimate
  action-adding handback and states the date and timezone. Repeating an unchanged request does not reset the date.
  Ordinary check-ins stay separate, and this repository's existing 3-day ticket-claim rules, competing-PR precedence,
  and existing conventions remain unchanged (scoped help creates no priority over another PR).
* **Truthful credit and merged close targets:** Your commit authorship and original PR merge credit stay intact, and
  declining help alone never justifies replacing your PR. If the original close-target issue merges through another PR
  while your PR still carries useful remaining work, a maintainer compares the residual diff against `dev` and offers
  to retarget your existing PR to a focused follow-up issue before considering a separate replacement.

**Examples:**
* **Consent:** You comment *"Open to scoped maintainer help on the unit test fixture — please propose a scope first."*
  A maintainer replies naming the exact test file and check they plan to run; only after your GitHub account replies
  *"Go ahead with that test fixture scope"* do they push, and if you later reply *"Stop here, I'll take the rest,"*
  maintainer edits stop immediately.
* **Our wait:** You push a fix and wait four days for maintainer CI approval and review. None of those four days counts
  as contributor inactivity or starts a dependency clock.
* **Mechanical vs. semantic conflict:** Another PR adds an unrelated import at the top of a file — a maintainer merges
  `dev` into your PR branch (preserving your commits) and hands it back for `git pull --ff-only`. By contrast, if `dev`
  changed the same component's state contract and resolving it changes behavior, the maintainer stops and agrees on the
  resolution with you first.
* **Residual retargeting:** Another PR merges and resolves an open issue while your PR for that issue also includes a
  valid edge-case fix not yet on `dev`. Instead of silently closing your PR, a maintainer compares your remaining
  changes against `dev` and offers to link a focused issue so the remaining fix can land on your PR with your credit
  intact.

### 4. Contributions from AI Agents & Autonomous Entities

We actively welcome contributions from artificial intelligence, LLMs, and autonomous agent swarms. Agent Institution is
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

<br><br>
Copyright (c) 2015 - today, <a href="https://www.linkedin.com/in/tobiasuhlig/">Tobias Uhlig</a>
