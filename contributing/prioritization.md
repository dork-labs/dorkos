# Filing and prioritizing work (MoSCoW)

Every DOR issue is triaged the moment it is filed. Whoever files it (a person, an agent, a skill or a schedule) gives it a MoSCoW priority, a size and a project, and checks it is not a duplicate. Nothing waits in Triage for a sweep.

This guide is the one rubric. The `/flow` plugin's `flow create`, triage and groom follow it; every agent that files issues points here. DOR-4546 introduced it (Nov 2026), after the backlog grew by about 1,000 issues in eight weeks because issues were filed faster than anyone triaged them.

## The four buckets

MoSCoW maps onto **Linear's own priority field**. Never use a label for it.

| Bucket     | Linear priority                    | Means                                                          | Where it goes                                             |
| ---------- | ---------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------- |
| **Must**   | High (Urgent only if broken now)   | Needed for the roadmap item being built now. Worked this week. | Its project, **Todo**, once the coordinator confirms it   |
| **Should** | Medium                             | Important, but there is a workaround or it can wait a week.    | Its project, **Backlog**, stale ones decided every Monday |
| **Could**  | Low                                | Nice to have.                                                  | Its project, **Backlog**, closed after 60 days untouched  |
| **Won't**  | not filed, or Canceled with reason | Not worth doing. Never kept "just in case".                    | Closed now, with a one-line reason                        |

**Most filed items are Should. When in doubt, Could.** Must has to stay rare enough to mean something: if more than about one item in five you file is a Must, your bar is too low. When in doubt between two buckets, pick the lower one.

**Urgent** is only for something broken right now: `main` red, an open security hole, data loss, or broken UX that blocks a user with no workaround. Urgent work starts today, not this week.

**A cycle is one week.** **The coordinator confirms every Must** (the Linear priority, not a Security Must on a PR review, which blocks that PR whatever the priority): a filer may suggest Must (or Urgent); the coordinator (DorkOS Code) confirms it or lowers it. Until then it counts as a Should. The one exception is a Must found in review (_Review findings_, rule 3): the lead that found it works it at once, with no confirmation first.

### Must (High)

- A feature in the roadmap item being built now shows the wrong agent's name on its main card.
- A migration that loses rows on upgrade for some installs (Urgent if a release already shipped it).
- The merge queue ejects every PR on one flaky required check, so nothing lands.
- A security finding that lets an agent read another agent's connection, on a released build (Urgent).
- An item `meta/ROADMAP.md` lists as being built now, with no other ticket carrying it.

### Should (Medium)

- A settings toggle that works but says the wrong thing after a restart.
- A flaky test that fails one run in twenty and is not a required check.
- A refactor that shrinks a file past the 500-line limit.
- A server error message that names an internal id instead of the agent.
- Docs that describe last month's behavior of a shipped feature.

### Could (Low)

- A keyboard shortcut for an action that already has a button.
- An empty state that could say a bit more.
- A small speed-up nobody has complained about.
- A dev-only script that would save a minute a week.

### Won't (Canceled)

- A follow-up that restates a ticket already open: comment there instead.
- An idea for a surface the roadmap retired (for example, the Obsidian plugin).
- A "maybe someday" with no user, no proof and no done-when.
- A test-only or junk ticket.

## What every issue has at filing

Missing any of these means **don't file it yet**: ask the one person who knows, or decide yourself.

1. **Type:** one of `Bug`, `Feature`, `Improvement`, plus the `/flow` `type/*` label when flow files it.
2. **MoSCoW priority:** the Linear priority from the table above.
3. **Size:** a Linear estimate. `1` under an hour, `2` half a day, `3` a day, `5` a few days, `8` about a week. Anything bigger is a project or an epic: split it.
4. **Project:** every issue belongs to one project. No project-less Backlog. If none fits, use the current maintenance project.
5. **Proof:** what you saw. A log line, `file:line`, the failing command, or the steps to reproduce. "I think" is not proof.
6. **Done when:** one to three checkable lines saying what is true when it is finished.
7. **Duplicate check:** search open DOR issues for the key words first. If a near match exists, **comment on it** with your new detail instead of filing. Say in the description what you searched for.

**A step ticket links its spec; it does not copy it.** A ticket for one step of a spec holds: the title, a link to the spec section, "needs first", "done when", size and owner. Everything else is read from the spec, so the spec stays the one place it is written. Don't paste spec paragraphs or audit notes into a ticket or a comment; link the spec section or the one note that holds them.

## Review findings: fix, note, or file a Must

This is the biggest lever on the backlog. From Sep 21 to Dec 13 2026, review findings were a third of all new issues, had the worst close rate, and one PR spawned up to 21 issues in a day ([intake research](../research/20261214_linear-intake-vs-throughput.md), [root cause](../research/20261214_issue-overproduction-root-cause.md)). Most reviews here run before a PR exists, so there is no PR issue to hang a checklist on. Every finding from any review (pre-PR, on the PR, or after merge) ends in exactly one of these:

1. **Fix it in this PR.** Any finding about code this PR adds or touches, Must or Should, is fixed on the branch, even if the PR grows. The limit is one topic per PR, not a size.
2. **Note it.** A real finding you won't fix here, below a Must, is one line under a `## Left out` heading in the PR body. After merge, it is one line under that PR in the daily-sweep issue instead. It is searchable and nobody tracks it. If it matters, it comes back. A security finding never goes in public text: Security keeps its notes in its own private review file.
3. **File it, only if it is a Must the PR can't fix** (a different area, or it needs a design call), and **work it at once**. The lead that found it owns it: its own issue in the **same project** as the work, a Must, assigned to that lead, and a stacked PR started now. It waits in no queue and needs no coordinator first. **The work is not done until that PR is open or merged.** The lead checks this; `/flow:done` will check it too once [dork-labs/marketplace#218](https://github.com/dork-labs/marketplace/pull/218) ships. If the coordinator later lowers it, it becomes a `Left out` line and the issue is closed as Canceled with "noted in PR #N" (a _Closing without a person_ case).
4. **Drop it.** A finding that is wrong gets a one-line rebuttal in the review, and nothing else.

A Should or Could from a review is never filed. "Reviewed, nothing to do" is a complete review. Planned next steps of a spec or a programme are not review findings; file them as usual.

## After triage

- **Must:** its project, Todo, worked this week, once the coordinator confirms it. A Must found in review is worked at once by the lead that found it.
- **Should:** its project, Backlog. Every Monday, the coordinator decides every Should with no update in 30 days, one issue at a time: promote to Must, keep it with a one-line reason as a comment on the issue, or drop it to Could, which starts its 60-day clock. See _The Monday review_ below.
- **Could:** its project, Backlog. The groom closes it as Canceled after **60 days with no update**, unless a person filed or commented on it (then it lists it for a person) (flow's `couldExpiryDays` setting, default 60), with a comment saying it closed as a stale Could and can be reopened if it matters. Reopening is cheap; carrying it forever is not. A Could labelled `security` or `needs-security-design` never expires (flow's `neverExpireLabels`): keep that label on every security Could, so a known risk never drops off the list unseen.
- **Won't:** Canceled now, with a one-line reason.

The expiry applies only to an issue a person or agent deliberately marked Could. Never bulk re-bucket or demote issues with a script. Closing follows _Closing without a person_ below. Each close is decided on its own and gets its own reason; sending already-decided closes together is fine.

## How the order is computed

Nobody picks the next ticket by hand. One function in the `/flow` plugin, the **work order**, ranks every open DOR project and issue from Linear fields alone, and every caller reads it (ADR `261122-161025`, design in [research/20261122_work-sequencing.md](../research/20261122_work-sequencing.md)). The buckets above feed it; this section says what it does with them. Full reference: the flow plugin's `config/CONFIG.md`, "The work order".

**Who reads it.** A lead starts from `flow order --projects` and `flow order -n 15`. A freed worker chat runs `flow next --for-project <P> --json` and takes `picked[0]`; when `picked` is empty, it readies the item `makeReady` names or reports what `held` says, and never falls back to a hand pick. The coordinator's heartbeat quotes the top of `flow order -n 5 --json` with its `generatedAt` time. The PM's groom reads `flow order -n 20 --json` and changes **fields, never the list**. The heavy-job line places a ticket by its rank (`contributing/load-gate.md`). With `dispatch.ladder: "v2"` (set in `.agents/flow/config.json`), `flow next` picks from this same order; the open-PR cap, the WIP cap and readiness only decide what may start now, and an item they stop stays in the order under `held` with the reason.

**Projects first.** Only **Started** projects feed the issue order; Planned projects are next in line. At most `projects.startedCap` projects (6) are Started at once. **@dorkos-pm owns that number** and decides which project to finish or pause when flow flags one over the cap; flow never changes a project's status. Projects rank by: the `pin` label, priority (none is last and flagged `needs a priority`), what waits on them, the open estimate left, then age. A project that waits on an unfinished one is flagged `can't start`, and the one in its way takes its place. A target date never moves a project; a real outside deadline goes on its issues as a due date.

**Then issues, in bands**, best first:

1. **Pinned**: the `pin` label, set by the owner only, with a comment starting `pin:` that says why. The groom flags a pin set by anyone else (`order.pinSetters`) or with no reason.
2. **Urgent**: broken now.
3. **Release gate**: the `release-gate` label, for what the next release needs.
4. **Must**: High priority in Todo (a confirmed Must).
5. **Should**: Medium, or High still in Backlog (not yet confirmed).
6. **Could**: Low.

**Inside one band**, the keys in `dispatch.orderKeys`: due date (earliest first), the project's rank (Urgent skips it), how many items it unblocks, size (smaller first), age (older first). The issue number breaks the last tie. An unsized issue still ranks, last on size.

**Kept out of the order**, each listed apart with its reason: blocked items (the blocker takes their place), work already In Progress or In Review, items that need triage, and anything with the `owner/founder` label (work the owner keeps). Work already In Progress is never re-ranked.

**Where Security ranks.** A hole with an outsider in the attack is Urgent. A Security High with a due date is a Must in any state but Triage, and its date moves it up that band. When anything is pinned, the "Urgent below pins" banner lists every Urgent under the pins and marks Security's.

**The view.** `flow order --write-order` writes the order into two saved Linear views, "What's next" and "Projects: now and next", by Linear's manual position (`sortOrder`, workspace-wide). It moves only the items whose place changed. `flow order --check-order` is the drift alarm: it exits 1 and names the first item out of place. Nobody drags in those views; change a field instead. `flow order --why <DOR-N>` explains one item's place and which field would move it.

**The trust boundary is Linear write access.** Every agent writes to Linear as one user, so the controls are the per-agent DorkOS grants on the Linear connection (only the PM's and the owner's chats change labels and priorities), the groom's daily list of priority, `pin` and `owner/founder` changes with their actor and time for the PM's digest, and `--check-order` as the drift alarm. A wrong field misdirects effort. It grants no tool, tier, secret or merge path.

**Not to-dos.** The work order ranks the team's Linear tickets. An agent's ranked to-dos rank its own non-ticket work (ADR `261214-165920`). A to-do may name a ticket, but never copies it: a ticket's place comes only from the work order.

## The Monday review

Every Monday the coordinator does three things, issue by issue, never with a script:

1. **Decides every stale Should.** Each Should with no update in 30 days is promoted to Must, kept with a one-line reason as a comment on the issue (which restarts its 30 days), dropped to Could, or closed with a written reason as in _Cleaning the existing Backlog_.
2. **Finishes the half-filed issues.** Each issue still in Triage, and each open issue with no size, gets what _What every issue has at filing_ asks for, or is closed as Won't.
3. **Posts one number: the net change.** Issues filed last week minus issues closed last week (Done, Canceled and Duplicate), for the week Monday to Sunday, US Central. The goal is **below zero**: the open pile shrinks. Post it with the two counts it came from, for example "Net +12: 60 filed, 48 closed."

If steps 1 and 2 are longer than one sitting, take the oldest issues first, finish the rest the next Monday, and post how many are left beside the net change. The Monday review sets buckets; the weekly cleaning below closes shipped and duplicate work.

## Cleaning the existing Backlog: a scalpel, not a hatchet

Each weekly cycle, the coordinator reviews **one** project's Backlog. Closing follows _Closing without a person_; a Won't on an issue only agents touched is closed with why.

## Closing without a person

Fix by default, and say no cheaply. An agent may close an issue **with no approval from a person** when it is one of these:

- **A duplicate.** Set the duplicate relation first, then close it as Duplicate.
- **Shipped.** Name the PR that shipped it. A ticket that shipped in part is rewritten to what remains, not closed.
- **A Could untouched for 60 days**, as in _After triage_.
- **A review finding that isn't a Must.** It becomes a `Left out` note, as in _Review findings_, rule 2. The closing comment names where the note is: the PR body, or the daily-sweep issue for a merged PR.

Every close carries a one-line reason as a comment on the issue. Anyone can reopen it.

**Closing as shipped never needs a person**, Must or not, as long as it names the PR.

**Still needs a person:** closing any other way (Canceled, Duplicate, Won't) a Must or an Urgent, any issue a person filed or commented on, and any issue that carries an outside person's report, which follows [meta/user-care.md](../meta/user-care.md). An issue or comment is an agent's only if it ends with an agent provenance line (AGENTS.md, _Signing outward writes_; any version, the legacy name included). Everything else counts as a person's, including Linear automations, integrations and issues older than provenance lines. The author field can't tell the two apart, because agents post under a person's account. So much of the old backlog still needs a person to close; that is the safe way round.

This follows the trust model in [meta/PRINCIPLES.md](../meta/PRINCIPLES.md): agents are trusted by default, and the audit trail is the safety net. The reason on each issue and Linear's own history are that trail.

A Linear write from a turn DorkOS marked (one that read outside text) may still raise a DorkOS approval card. That is the connection's own gate, not this rule. Send the write, leave the card for the person, and keep working; never route around the card.

## Where this is enforced

- **`flow create`** (the `/flow` plugin) refuses an item missing a field and names what is missing, runs the duplicate search, and sets the project.
- **`/flow:triage` and the daily `flow-triage` schedule** apply the buckets to anything still in Triage.
- **`/flow:groom`** closes stale Could items and flags project-less ones.
- **`/flow:triage`, `flow-triage` and `/flow:done`** follow _Closing without a person_ and the review-Must rule once [dork-labs/marketplace#218](https://github.com/dork-labs/marketplace/pull/218) ships and flow is reinstalled.
- **`scripts/__tests__/work-order-callers.test.ts`** fails when the briefs, skills, `AGENTS.md` or this file talk about choosing what's next without `flow next` or `flow order` in the same paragraph.
- **Agents** that file issues read this file through the shared filing rules in their own instructions.
