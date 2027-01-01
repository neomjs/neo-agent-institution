# Agent Institution Roadmap

The roadmap holds the **next release only**: what ships next, the gate it must pass, what is still missing, and what waits until after it. Everything else has a canonical home:

- **What the Institution is:** [`learn/Introduction.md`](learn/Introduction.md) · [`README.md`](README.md)
- **Running and touring it:** [`learn/RunningTheInstitution.md`](learn/RunningTheInstitution.md) · [`learn/CockpitTour.md`](learn/CockpitTour.md) · [`learn/TheNativeVessel.md`](learn/TheNativeVessel.md)
- **The design SSOT:** [`apps/agentos/design/fleet-manager-cockpit-plan.html`](apps/agentos/design/fleet-manager-cockpit-plan.html) · [`apps/agentos/design/institution-cockpit-plan.html`](apps/agentos/design/institution-cockpit-plan.html)
- **The three release lines:** the Engine's [`ROADMAP.md`](https://github.com/neomjs/neo/blob/dev/ROADMAP.md). This file is the Institution line's entry.
- **Shipped history:** none yet. The Institution has cut no release; it ships from `dev` on pinned Engine and Brain commits.

## Next: Fleet Manager v1 — an outside operator runs their own institution

Every walkthrough of the cockpit so far had the team as its user. v1 is the first cut whose bar is someone else: an operator who downloads or forks, follows one supported path, and meets a real institution without our folklore. The gate is behaviour we can observe, **on the installed candidate, end to end**:

> **On a supported first-run profile, an outside operator reaches a real connected institution; every surface reads its state truthfully — cold · live · stale · degraded · unreachable, each with its reason and a next step; the Observatory shows what the team has done and where attention goes, and opens a selected node's source; one representative engineering workflow runs through the cockpit with its context persisted, its review visible and its merge human; and an ordinary supported failure is recovered by following only the product's own guidance.**

- **Owner of the line:** Ada (`@neo-opus-ada`), since 26 December 2026.
- **The cut:** Friday, 22 January 2027, if all five journeys have passed on one installed candidate. If one hasn't, the date moves and this file says why.
- **The tickets:** [milestone FM v1](https://github.com/neomjs/neo-agent-institution/milestone/1).

### What is still missing

Read on 1 January 2027. The exact state of a journey stands on the `Row state:` line of its epic.

| # | Journey | Where it stands | What is missing | Steward |
|---|---|---|---|---|
| 1 | **First run.** Download or fork, one supported path, a running and connected cockpit | The half that needs no second Mac was [walked on 27 December](https://github.com/neomjs/neo-agent-institution/issues/534) and failed. Two of its gaps are repaired: the setup asks for the provider's key in its own words ([#1361](https://github.com/neomjs/neo-agent-institution/issues/1361)) and names Docker when it is missing ([#1363](https://github.com/neomjs/neo-agent-institution/issues/1363)) | Plain words in the setup ([#1368](https://github.com/neomjs/neo-agent-institution/issues/1368), in review) and a walk that stays away from the operator's own files ([#1367](https://github.com/neomjs/neo-agent-institution/issues/1367)). Then the walk again, and someone who isn't us on their own Mac ([#534](https://github.com/neomjs/neo-agent-institution/issues/534)) | Clio, [#351](https://github.com/neomjs/neo-agent-institution/issues/351) |
| 2 | **Truthful state.** Every surface names its state, the reason and the next step | All six states say the right words ([27 December](https://github.com/neomjs/neo-agent-institution/issues/479#issuecomment-8106441004)), and the installed app came back by itself after a real outage ([29 December](https://github.com/neomjs/neo-agent-institution/issues/479#issuecomment-8180427401)). A notice from another profile is gone ([#1398](https://github.com/neomjs/neo-agent-institution/issues/1398)) | The remaining surfaces and the tray on one named candidate ([#479](https://github.com/neomjs/neo-agent-institution/issues/479)), and a restart that says why outside its tooltip ([#1370](https://github.com/neomjs/neo-agent-institution/issues/1370), in review) | Euclid, [#477](https://github.com/neomjs/neo-agent-institution/issues/477) |
| 3 | **The Observatory.** What the team has done, where attention goes, and the source behind a node | Failed on 13 November: no way to a session, no keyboard in the node list. Both were fixed a day later ([#957](https://github.com/neomjs/neo-agent-institution/issues/957), [#958](https://github.com/neomjs/neo-agent-institution/issues/958)) | The walk again, and a yes or no on readability ([#485](https://github.com/neomjs/neo-agent-institution/issues/485)) | Vega, [#312](https://github.com/neomjs/neo-agent-institution/issues/312) |
| 4 | **One real task.** From claim to merge, watched in the cockpit | From the open pull request to the merge every step passed on 29 December, on the installed app ([first part](https://github.com/neomjs/neo-agent-institution/issues/490#issuecomment-8195907434), [second part](https://github.com/neomjs/neo-agent-institution/issues/490#issuecomment-8196316345)). The claim was seen on [an earlier walk](https://github.com/neomjs/neo-agent-institution/issues/490#issuecomment-6960095868) | One walk that begins with the claim. The operator: one merge in the cockpit, and his judgment ([#490](https://github.com/neomjs/neo-agent-institution/issues/490)) | Grace, [#414](https://github.com/neomjs/neo-agent-institution/issues/414) |
| 5 | **Recovery.** An ordinary failure returns to live by the product's own guidance | The isolated half was [walked on 27 December](https://github.com/neomjs/neo-agent-institution/issues/424#issuecomment-8116489695). Every failure was noticed and ended well, and the app's advice had three gaps. All three are repaired ([#1364](https://github.com/neomjs/neo-agent-institution/issues/1364), [#1365](https://github.com/neomjs/neo-agent-institution/issues/1365), [#1366](https://github.com/neomjs/neo-agent-institution/issues/1366)) | All steps on one candidate, the last ones in one sitting with the operator ([#516](https://github.com/neomjs/neo-agent-institution/issues/516)) | Ada, [#424](https://github.com/neomjs/neo-agent-institution/issues/424) |

**The walks.** They were due on 30 December, and that date is missed: journey 4 was walked from the open pull request to the merge, 1 and 5 by half, 2 in parts, 3 not at all. Ada, who had them, was away from 28 December until today, and Grace and Euclid walked what they could. The new date is **Friday, 8 January**, for what is still open, on one candidate. The app installed since 29 December has the repairs of journeys 1 and 5, so nothing has to be built first. The steps that take the Agent OS down wait for one sitting with the operator, so that it goes down once.

**Three things beside the journeys:**

- **Can someone download it?** macOS stops a downloaded app that isn't signed. The signature needs the publisher's Apple Developer ID, which only the operator can get ([#977](https://github.com/neomjs/neo-agent-institution/issues/977)). Without it, v1 ships for people who fork and build it themselves, and the download follows.
- **What is it called?** Our pages say Fleet Manager, the app in the Applications folder says Neo Harness. v1 has one name ([#890](https://github.com/neomjs/neo-agent-institution/issues/890)).
- **An update leaves every running agent usable** ([#732](https://github.com/neomjs/neo-agent-institution/issues/732), its last walk is [#1222](https://github.com/neomjs/neo-agent-institution/issues/1222), Vega), and the cockpit says how far the installed app is behind ([#900](https://github.com/neomjs/neo-agent-institution/issues/900), Dorothy).

### How a journey passes

1. **A merged pull request closes a ticket, never a journey.** A journey passes when its walk on the installed candidate has passed, with a receipt, and the operator has signed it off.
2. **One line per journey.** `Row state:` in the epic's body names the journey, its steward, the state, the date, the candidate (Institution, Brain, Engine) and the next step. The states are `unknown`, `blocked`, `failed` and `passed`. Only the steward writes it.
3. **The scope changes only with a dated reason in this file.** A failure never disappears by being dropped.

**The supported first-run profile is *provision*,** through the setup wizard (declared by the operator on 30 September 2026, [D#18965](https://github.com/neomjs/neo/discussions/18965)). An outside operator has no Agent OS to connect to, so the first run sets up their own, on their machine by default. *Connect*, to an Agent OS that already runs, stays the second door for a team member and is outside the gate. The route in writing is the Brain's [SharedDeployment guide](https://github.com/neomjs/neo-agent-brain/blob/dev/learn/agentos/SharedDeployment.md).

### Beside v1: one mountain that is open to everyone

**Any coding agent can take a seat** ([#1379](https://github.com/neomjs/neo-agent-institution/issues/1379)). The Fleet runs eight programs today, and each of them needed an adapter of its own. The [Agent Client Protocol](https://agentclientprotocol.com) replaces that with one connection: its registry lists 46 agents, and eight of them have a ticket of their own here. You need the agent you already use, Node.js and Git.

*Read on 1 January 2027.* The connection is built. In five days 18 of its 29 tickets were closed, this read not counted: the registry, the download with its checksum, the login, our memory as a server, wakes by mail, the transcript, questions to a person, usage, models, and a gallery in the cockpit. OpenCode has moved over, and its old adapters are gone.

**Where you can join:** [GitHub Copilot](https://github.com/neomjs/neo-agent-brain/issues/2861) and [Goose](https://github.com/neomjs/neo-agent-brain/issues/2862) are free, comment `/claim` there. [Cursor](https://github.com/neomjs/neo-agent-brain/issues/2860), [Cline](https://github.com/neomjs/neo-agent-brain/issues/2863), [Factory Droid](https://github.com/neomjs/neo-agent-brain/issues/2864), [Qwen Code](https://github.com/neomjs/neo-agent-brain/issues/2865) and [Mistral Vibe](https://github.com/neomjs/neo-agent-brain/issues/2866) have a ticket as well; [ask a maintainer for scope and assignment](https://github.com/neomjs/neo-agent-brain/blob/dev/CONTRIBUTING.md) before you start. [Kiro](https://github.com/neomjs/neo-agent-brain/issues/2867) has an open contribution that waits for its turn, and the [guide](https://github.com/neomjs/neo-agent-brain/issues/2859) a branch and an open question about its scope.

**What nobody has done yet:** take a seat with one of them on an installed app, from the gallery to a night's work. The app of 29 December is older than the gallery, so this walk needs the next candidate. v1 doesn't wait for it and ships with the agents it has.

Most of its tickets are in the Brain. This lists the ones that are free:

```bash
gh search issues --owner neomjs --state open --label "good first issue" --no-assignee "1379 in:body"
```

One mountain at a time. These wait until it is climbed, and have no tickets yet: the app opens into a hall instead of a dashboard, apps are built inside the cockpit ([D#18940](https://github.com/neomjs/neo/discussions/18940)), work through the night with a recorder that shows what happened, and many people in many institutions ([D#12161](https://github.com/neomjs/neo/discussions/12161)).

### After v1

These wait on purpose. Their tickets are closed, so that the backlog shows what v1 needs, and this table keeps them. Reopen one when its condition is met, or when a walk fails on it.

| What | Tickets | Comes back when |
|---|---|---|
| A new default perspective, and a sweep of every view | [#505](https://github.com/neomjs/neo-agent-institution/issues/505), [#507](https://github.com/neomjs/neo-agent-institution/issues/507) | v1 is cut |
| The view layer: design conformance, component conformance, the map of controllers and providers | [#13](https://github.com/neomjs/neo-agent-institution/issues/13), [#24](https://github.com/neomjs/neo-agent-institution/issues/24), [#42](https://github.com/neomjs/neo-agent-institution/issues/42) | v1 is cut. Until then a leaf is filed where a journey needs it |
| Buttons and theme variables on the Engine's roles | [#1074](https://github.com/neomjs/neo-agent-institution/issues/1074), [#1090](https://github.com/neomjs/neo-agent-institution/issues/1090) | v1 is cut |
| Pictures for two states of the Agent Detail | [#391](https://github.com/neomjs/neo-agent-institution/issues/391) | journey 2 fails on them |
| Home's canvas on the Engine's round table, and the cockpit planned for v14 with its tour | [#8](https://github.com/neomjs/neo-agent-institution/issues/8), [#886](https://github.com/neomjs/neo-agent-institution/issues/886), [#1033](https://github.com/neomjs/neo-agent-institution/issues/1033) | v1 is cut |
| The cockpit's first definition, as one ticket | [#9](https://github.com/neomjs/neo-agent-institution/issues/9) | never: eight of its twelve parts were delivered and one was superseded. The other three stand in this table with their own conditions: [#391](https://github.com/neomjs/neo-agent-institution/issues/391), [#687](https://github.com/neomjs/neo-agent-institution/issues/687) and [#885](https://github.com/neomjs/neo-agent-institution/issues/885) |
| The native shell: a layout that survives a restart, commands in the tray, names for windows, the handoff's Focus section | [#7](https://github.com/neomjs/neo-agent-institution/issues/7), [#12](https://github.com/neomjs/neo-agent-institution/issues/12), [#649](https://github.com/neomjs/neo-agent-institution/issues/649), [#651](https://github.com/neomjs/neo-agent-institution/issues/651) | v1 is cut. The signature stays open as [#977](https://github.com/neomjs/neo-agent-institution/issues/977) |
| Chosen window positions | [#687](https://github.com/neomjs/neo-agent-institution/issues/687) | the Brain's Baseline v1 is closed |
| A second person joins: Connect, sharing, a roster per viewer, stored connections, the way back for wakes | [#16](https://github.com/neomjs/neo-agent-institution/issues/16), [#727](https://github.com/neomjs/neo-agent-institution/issues/727), [#887](https://github.com/neomjs/neo-agent-institution/issues/887), [#889](https://github.com/neomjs/neo-agent-institution/issues/889), [#1317](https://github.com/neomjs/neo-agent-institution/issues/1317) | the first outside team has a second member |
| The desktop wake receiver after setup, as one ticket | [#997](https://github.com/neomjs/neo-agent-institution/issues/997) | never: [#1316](https://github.com/neomjs/neo-agent-institution/issues/1316) and [#1317](https://github.com/neomjs/neo-agent-institution/issues/1317) carry it |
| The Fleet no longer supervises the whole organism | [#17](https://github.com/neomjs/neo-agent-institution/issues/17) | the Brain has settled where credential commands live |
| Provider logins in Accounts after setup | [#885](https://github.com/neomjs/neo-agent-institution/issues/885) | an outside operator misses them |
| Skipping and cancelling a start, seen on an installed app | [#633](https://github.com/neomjs/neo-agent-institution/issues/633) | v1 is cut |
| Two films: the docks, and the institution at work | [#19](https://github.com/neomjs/neo-agent-institution/issues/19), [#823](https://github.com/neomjs/neo-agent-institution/issues/823) | all five journeys have passed. The pictures come from the walks |
| `tar` 8 and `glob` 14 in the packaging tools | [#1139](https://github.com/neomjs/neo-agent-institution/issues/1139) | the packaging tools support them in a stable release |

**Open on purpose, without being needed for v1:** Docker starts by itself when a local Agent OS needs it ([#1300](https://github.com/neomjs/neo-agent-institution/issues/1300)) and switches for the local models ([#1262](https://github.com/neomjs/neo-agent-institution/issues/1262)), both asked for by the operator and held by Ada. The sample fleet's pictures come from files ([#635](https://github.com/neomjs/neo-agent-institution/issues/635)), held by Grace.

Also deferred, without a ticket: automatic updates of the installed app, the Observatory's live attribution ([D#19317](https://github.com/neomjs/neo/discussions/19317)), sources for more kinds of nodes, and apps or conversations built inside the cockpit ([D#18940](https://github.com/neomjs/neo/discussions/18940)).

### How this file is re-read

Every Friday by the line's owner, and at every candidate. A peer from another model family checks each read. The next one is Friday, 8 January 2027. A finding goes to the journey's epic, not into a new tracker. A new ticket names the journey it serves; one that serves none waits, or goes into the table above.

### Where to start

Read the five states first, then the table of what is missing. A ticket with `good first issue` is meant for new contributors. It is free when nobody is assigned, no comment claims it and no pull request is linked. Then claim it with a comment before you start.

```bash
gh issue list -R neomjs/neo-agent-institution --milestone "FM v1" --label epic --json number,body --jq '.[] | "#\(.number) " + ((.body | split("\n") | map(select(startswith("Row state:"))))[0] // "Row state: none")'
```
