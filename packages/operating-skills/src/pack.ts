/**
 * The Operating DorkOS skill pack — the canonical, ordered list of first-party
 * skills that teach an agent how to run DorkOS, plus the pack version stamped
 * into every seeded file.
 *
 * @module pack
 */
import { operatingDorkos } from './skills/operating-dorkos.js';
import { continuingOnAnotherAccount } from './skills/continuing-on-another-account.js';
import { managingAgents } from './skills/managing-agents.js';
import { schedulingTasks } from './skills/scheduling-tasks.js';
import { usingTheMarketplace } from './skills/using-the-marketplace.js';
import { readingActivity } from './skills/reading-activity.js';
import { answeringDorkosQuestions } from './skills/answering-dorkos-questions.js';
import { workingInRoomRepos } from './skills/working-in-room-repos.js';
import { usingTheAgentBrowser } from './skills/using-the-agent-browser.js';
import { workingWithSpinOffChats } from './skills/working-with-spin-off-chats.js';
import { workingOnAHeartbeat } from './skills/working-on-a-heartbeat.js';
import { buildingDorkosApps } from './skills/building-dorkos-apps.js';
import { waitingForABusyComputer } from './skills/waiting-for-a-busy-computer.js';

/** One authored skill in the pack: its kebab-case name, discovery description, and body. */
export interface OperatingSkill {
  /** Kebab-case skill name; also the directory name under `.agents/skills/`. */
  name: string;
  /** Frontmatter `description` — the string that triggers skill activation. */
  description: string;
  /** Markdown body written for models (ACI-style, imperative). */
  body: string;
  /**
   * Files seeded beside `SKILL.md`, by file name, written verbatim. The body
   * links to them by relative path. Covered by the same stamp as the body, so
   * an edited or deleted one is the person's and is never rewritten.
   */
  files?: Readonly<Record<string, string>>;
}

/**
 * The pack content version. Bump this (integer, monotonic) whenever any skill
 * body or description changes so the seeder re-writes unmodified on-disk copies.
 * User-modified copies are never overwritten regardless of version.
 *
 * History:
 * - 1: initial pack (spec `agents-as-operators` §1.5).
 * - 2: capability self-description pointer (spec `capability-registry` §2.2).
 * - 3: permission tiers, the `approval_required` handshake, and `dorkos call`.
 *   Version 2 taught a pre-approval world: it never mentioned tiers, approvals,
 *   or the universal `dorkos call` path, and it told agents to look for
 *   `requires_confirmation` on `marketplace_uninstall`, which now returns the
 *   approval payload instead. Same round corrected the `config_patch` shape (the
 *   required `patch` wrapper) and the `ui.statusBar` example (a `pins` list, not
 *   per-item booleans).
 * - 4: `dorkos uninstall` is gated too (DOR-467). Version 3 told agents the CLI
 *   verb was "the person's ungated path" and to stay off it. That was true when
 *   written and is not any more: the route behind it now answers to the same
 *   approval gate, so the sentence had to stop describing a hole that is closed.
 * - 5: adding and removing a marketplace SOURCE is the person's, not the agent's
 *   (DOR-502). Version 4 taught `dorkos marketplace list|add|remove|refresh|
 *   validate` as five verbs an agent could run. Two of them now answer 403 with
 *   `operator_only` (then `operator_only_marketplace_source`), and no approval unlocks them, so the pack
 *   had to stop teaching a command that cannot work and start teaching what to ask
 *   the person for instead.
 * - 6: the pack stops calling a `destructive` tool ungated (DOR-509). Version 4
 *   told every agent that `tasks_delete` "carries no gate of its own". It has been
 *   `destructive` since DOR-468 and stops for a person, so the pack was teaching
 *   agents not to warn anybody before an irreversible delete, and to read a refusal
 *   as a malfunction rather than an answer. Same round: `operating-dorkos` now says
 *   that hand-registered tools carry tiers too (the catalog not listing one is not
 *   the same as it being ungated), names `marketplace.uninstall` alongside the two
 *   destructive tools, and stops claiming every CLI verb takes `--json`;
 *   `managing-agents` gained the missing `mesh_unregister` section.
 *
 *   This entry is 6 rather than 5 because DOR-502 landed on `main` first and took
 *   5. Both corrections had to reach already-seeded agents, and a version that
 *   merely EQUALS what `main` already ships delivers neither: `seed.ts` upgrades
 *   only on a strictly lower stored stamp, so the second PR to merge must re-bump
 *   rather than resolve the conflict by keeping its own number. That is not
 *   hypothetical, it is what happened here and what review caught.
 * - 7: the pack learns to look things up (DOR-661). Versions 1 to 6 taught an
 *   agent how to ACT through DorkOS and nothing about how to ANSWER for it, so
 *   "how does Relay work?" was answered from whatever the model remembered. Every
 *   agent has always been handed two documentation URLs in its `<dorkos_context>`
 *   block with no procedure attached. The new `answering-dorkos-questions` skill
 *   is that procedure: search `<base>/api/search`, fetch the single page it names
 *   from `<base>/llms.mdx/docs/...`, never the ~875 KB `llms-full.txt` corpus, and
 *   derive every URL from the context block rather than a remembered host (DOR-660
 *   removed exactly that hardcoding one layer down, and a literal URL here would
 *   re-introduce it). It also says what to do when the docs do not answer: say so,
 *   and never vouch for a feature the page does not.
 * - 8: `list_capabilities` is not the CLI's full catalog (DOR-988). Versions 2 to 7
 *   told agents the tool "returns the same thing" as `dorkos capabilities --json`.
 *   That stopped being true at DOR-940, which made the tool answer with a bounded,
 *   compact page. An agent reading the old sentence expects every JSON Schema in
 *   one response, does not learn that `domain`, `query`, `detail` and `cursor`
 *   exist, and reads the compact summaries as the whole contract of a capability
 *   it is about to invoke. The pack now describes what the tool actually returns
 *   and how to ask for more.
 *
 *   A brand-new skill seeds itself without a bump (`seed.ts` writes any absent
 *   file), so the bump is here for the OTHER half of this change: `operating-dorkos`
 *   names the new sibling, and an already-seeded file is only rewritten on a
 *   strictly higher stamp.
 *
 * - 9: the `config_patch` example named a setting that no longer exists. Versions
 *   3 to 8 taught the patch shape with `ui.sidebar.recentsCollapsed`, one of the
 *   seven per-section keys the sidebar redesign folded into `ui.sidebar.sections`
 *   (`specs/sidebar-now-today-library` §D). Zod strips an unknown key rather than
 *   refusing it, so an agent copying that example would send a patch, be told it
 *   succeeded, and change nothing — the worst kind of wrong example. It now names
 *   `ui.theme`, which is the least likely field in the whole schema to move.
 * - 10: every skill now says how a DorkOS tool is actually named where the agent
 *   runs (DOR-1292). Versions 1 to 9 named tools bare — `mesh_list`,
 *   `marketplace_get` — but Claude Code exposes DorkOS's in-session tools as
 *   `mcp__dorkos__<name>` (and defers them, so a lookup by the bare name finds
 *   nothing), while codex and opencode reach the same tools through the external
 *   `/mcp` server under whatever prefix that harness gave it. A model that followed
 *   the prose literally got "no such tool" and gave up. The skills are projected
 *   into every harness, so they cannot spell any one prefix: each now carries one
 *   shared note (`TOOL_NAME_NOTE`) — the names below are the ENDINGS of the real
 *   tool names; find the tool whose name ends in it under your harness's prefix.
 *   `operating-dorkos` lost three restatements to stay under its line cap; the
 *   content they restated is still stated once.
 * - 11: `tasks_create` now REQUIRES a `reason` (DOR-1394), and `scheduling-tasks`
 *   says so, says it is not the description, and shows the sentence to write. The
 *   bump is what makes that reach anybody: an already-seeded file is only
 *   rewritten on a strictly higher stamp (`seed.ts` returns `unchanged` at
 *   `storedVersion >= VERSION`), so an agent seeded at 10 would have kept prose
 *   that omits a now-required argument and had its very next `tasks_create`
 *   refused by the schema parse with no idea why.
 *
 *   Be precise about who a bump reaches, because it is narrower than the History
 *   above makes it sound. Until DOR-671 it was DorkBot and nobody else:
 *   `seedOperatingSkills` ran from `ensureDorkBot` on every boot and from
 *   `agent-creator` at creation, so an agent seeded once at creation kept the pack
 *   version it was born with forever. The server now re-seeds at boot as well
 *   (`services/harness/project-agent-workspace.ts`), so a bump reaches every
 *   REGISTERED agent whose workspace lives under `<dorkHome>/agents/` on their next
 *   boot — the pass walks `meshCore.listWithPaths()`, so living under that path is
 *   necessary but not sufficient; an unregistered directory there is never visited.
 *   It still does NOT reach an agent registered at a path of the person's own — a
 *   boot is not permission to write into somebody's repository, and a user-initiated
 *   repair for those is DOR-664.
 * - 12: `tasks_create` now REQUIRES a `target` and honors `maxRuntime` (DOR-1568),
 *   and `tasks_update` refuses `target`/`agentId` instead of dropping them. Same
 *   reasoning as the bump above, and the same failure without it: the tool used to
 *   write a row with no SKILL.md and no owner, so an agent seeded at 11 would keep
 *   prose that omits a now-required argument, have its next `tasks_create` refused
 *   by the schema parse, and have no idea a task even HAS a home.
 * - 13: a task can name the runtime, model and effort its runs execute on
 *   (DOR-1615, DOR-1347), and `scheduling-tasks` says so. Unlike the two bumps
 *   above, nothing here is newly REQUIRED — the failure this one prevents is the
 *   opposite shape. An agent seeded at 12 does not know the fields exist, so a
 *   user asking for "a nightly task on Codex" gets a task on whatever its agent
 *   runs, silently. It also does not know that a runtime the user has not turned
 *   on FAILS the run rather than falling back, which is the one place guessing a
 *   value is worse than leaving it out.
 * - 14: a room can now own files, and `working-in-room-repos` teaches how to work
 *   on them (spec `project-rooms` §3.7, DOR-1599). The new skill seeds itself
 *   without a bump — `seed.ts` writes any absent file — so the bump is for the
 *   OTHER halves of the change, which rewrite files that already exist:
 *   `operating-dorkos` and `answering-dorkos-questions` both name their siblings,
 *   and a seeded copy of either is only rewritten on a strictly higher stamp. An
 *   agent seeded at 13 would keep a sibling list that omits the one page telling
 *   it what to do with a room's files, and would have no way to learn the page
 *   exists.
 *
 *   It is 14 rather than 13 for the reason the 5-then-6 entry above records, and
 *   this is the second time that has happened: DOR-1615 landed on `main` while
 *   this was being written and took 13. `seed.ts` upgrades on a strictly LOWER
 *   stored stamp, so a version merely EQUAL to what `main` ships delivers
 *   nothing — every install that had booted main's 13 would create the new file
 *   (an absent file is always written) and keep BOTH stale sibling lists. A
 *   silent partial is worse than a visible no-op, which is why the resolution of
 *   this conflict is a re-bump and never a keep-mine.
 * - 15: editing an approved task's prompt or cron sends it back for approval, and
 *   `scheduling-tasks` says so (DOR-1625). The page previously said the approval
 *   gate "covers approving a NEW task only", which was true while `tasks_update`
 *   wrote the row and never the SKILL.md; now that it writes the file, the arm
 *   gate sees new content and parks the task on the next sync. So an agent seeded
 *   at 14 carries a sentence that is now FALSE, which is worse than an omission:
 *   it would read its own page, conclude the schedule is still running, and tell
 *   the user so, minutes before the schedule stopped. The reply carries
 *   `needsReapproval: true` for exactly that moment, and a stale page is an agent
 *   that does not know to look for it.
 * - 16: NOPE.md is no longer an `update_agent` field, and neither is the switch
 *   that decides whether the agent is given it. Both moved to
 *   `update_agent_boundaries` at tier `destructive`, so a boundary change now
 *   waits on a person (DOR-1698), and `managing-agents` says so. Same shape as
 *   the 15 entry: an agent seeded at 15 carries a page listing `nopeContent`
 *   among the fields it may edit, which is now FALSE — that patch is refused
 *   whole, so the agent would lose the rest of its edit too and read its own page
 *   to conclude the tool is broken. The page it needs, naming the capability that
 *   does work, its two fields, and the approval it waits on, only reaches it on a
 *   bump.
 * - 17: teach injected Accounts discovery across all runtimes and verified CLI fallback (DOR-1988).
 * - 18: filing something under a sidebar section has its own two verbs now, and
 *   `operating-dorkos` says to use them (DOR-2055). Versions 1 to 17 taught one
 *   way to change any setting, and for `ui.sidebar.groups` that way is a trap:
 *   arrays replace wholesale, so adding one agent to one section means re-sending
 *   every section, and an agent seeded at 17 will keep doing exactly that. It is
 *   not a wrong sentence, which is why the omission still needs a bump — the
 *   failure is silent and lands on the person, not the agent. A drag they made
 *   while the model was composing its payload is overwritten with no error
 *   anywhere, and one mistyped section in it deletes all the others.
 * - 19: `mesh_register` takes a display name, an emoji and a colour, and its
 *   `name` is an address rather than a label (DOR-2054). `managing-agents` never
 *   taught the tool at all, which is how DorkBot came to call it with
 *   `{ name: "DorkOS Cloud" }` and register an agent whose permanent name was
 *   that string, spaces included, wearing a face nobody chose. The tool now
 *   reads a name with a space in it as a label, slugifies it and keeps the
 *   original as the display name, so the same call is no longer destructive —
 *   but an agent seeded at 18 has no page saying the three identity fields
 *   exist, so it would keep putting a label in the address field and keep
 *   leaving every new agent nameless and faceless in the app.
 *
 *   It is 19 rather than 18 for the reason the 5-then-6 and 13-then-14 entries
 *   above record, and this is the third time: DOR-2055 landed on `main` while
 *   this branch was in review and took 18. `seed.ts` upgrades only on a strictly
 *   LOWER stored stamp, so a version merely EQUAL to what `main` ships delivers
 *   neither page. Re-bump, never keep-mine.
 * - 20: an agent can draft a bug report now, and `answering-dorkos-questions`
 *   says how (DOR-2056). Versions 1 to 19 gave it no way to help with "can you
 *   report this", and the observed behaviour when a model has no tool for a
 *   request is not silence: asked on 2026-09-15, DorkBot invented a rule saying
 *   it was "not allowed to run the dorkos command", then offered to open a
 *   public GitHub issue itself. A bump is what reaches an agent seeded at 19,
 *   which would otherwise keep answering that way with the tool sitting right
 *   there in its list.
 *
 *   20 rather than 19 for the reason the entry above states, and this is the
 *   fourth time: DOR-2054 landed on `main` while this branch was in review and
 *   took 19, exactly as DOR-2055 took 18 before it. Re-bump, never keep-mine.
 * - 21: the app updates on its own, so stop telling people to refresh (DOR-2052).
 *   Versions 1 to 20 left `managing-agents` saying only that agent EDITS show up
 *   live, which was a half-truth: a REGISTRATION did not, because nothing
 *   broadcast one and every window drew its agent list from a 30-second stale
 *   time. So the advice an agent actually reached for was "if they don't show
 *   up, refresh the page" — observed, twice in one conversation, from DorkBot.
 *   The server now broadcasts `agents_changed` on every identity write, so the
 *   sentence is true; the page says so, and says plainly that a reload is never
 *   the answer. An agent seeded at 20 keeps the half-truth and keeps giving that
 *   advice, which is worse than an omission: the person follows it, the reload
 *   works, and they learn that the app needs one.
 *
 *   21 rather than 20 for the reason the 5-then-6, 13-then-14, 18-then-19 and
 *   19-then-20 entries above record, and this is the FIFTH time in one
 *   programme: DOR-2055, DOR-2054 and DOR-2056 each landed on `main` while this
 *   branch was in review, taking 18, 19 and 20 between them. `seed.ts` upgrades
 *   only on a strictly LOWER stored stamp, so a version merely EQUAL to what
 *   `main` ships delivers none of the four pages. Re-bump, never keep-mine.
 * - 22: `using-the-agent-browser` joins the pack (spec `agent-browser-sessions`,
 *   DOR-2155). Agents can now be given a browser that starts signed in to the
 *   sites the operator saved, and the one thing that undoes the design is an
 *   agent that meets a sign-in page and asks for the password in chat. Versions
 *   1 to 21 had no page on it, so the bump is what seeds the new skill into an
 *   agent that already holds the pack.
 * - 23: the help menu lost its "Report on GitHub" sub-menu (DOR-2232). The public
 *   GitHub path is one link, "Open one instead", at the bottom of the Send
 *   feedback form now, and `answering-dorkos-questions` said to look for a menu
 *   entry that no longer exists. An agent seeded at 22 would keep sending people
 *   to it.
 * - 24: permissions (spec `agent-permissions`, phase 2). An `act` call can now wait
 *   for a person (its area set to Ask), any tier can be refused as Blocked, and a
 *   Blocked agent asks with `request_permission` under three limits that answer
 *   `request_pending`, `recently_denied` and `request_limit`. `operating-dorkos`
 *   said `act` always runs and knew none of those reasons, so an agent seeded at
 *   23 would read a refusal it could ask past as final, or ask again into a limit
 *   with no idea why it was held back. Paid for by folding the tier list and
 *   dropping the rule that restated it.
 * - 25: `using-the-marketplace` learns to update packages (DOR-2195). Agents
 *   gained `marketplace_update` and `marketplace_list_installed { checkUpdates }`,
 *   and a page that says nothing about either leaves an agent telling a person to
 *   open the app to update a stale plugin, which is the gap the tools close.
 * - 26: uninstall keeps what the person added (DOR-2245). `using-the-marketplace`
 *   said an uninstall keeps `.dork/data/` and `.dork/secrets.json`; it now keeps
 *   every file the person or their agents added or changed, and uninstalling an
 *   agent package removes the agent from the team, which a reinstall does not
 *   restore. An agent seeded at 25 would tell a person their added files are
 *   deleted, and would not warn them before removing an agent.
 * - 27: `dorkos update --apply` asks first (DOR-2306). From an agent's shell it
 *   now prints what each new version runs and waits on an approval card, then
 *   takes `--approval <token>`. An agent seeded at 26 would run the old command
 *   and read the card as a failure.
 * - 28: the marketplace and scheduling pages catch up with the package
 *   programme (DOR-2305). `using-the-marketplace` teaches `dorkos marketplace
 *   installed|outdated` (and outdated's exit codes), what an update keeps
 *   (`.dork-old` / `.dork-new`, and what `userEditable` may not cover), and
 *   global packages held back until a person approves them, which an agent
 *   cannot do itself. `scheduling-tasks` says the timezone is part of what a
 *   person approves (DOR-2307), that an agent's edit stops an approved schedule
 *   at once (DOR-2313), that a package's schedule takes only on/off and a new
 *   timing, with `resetTiming` to undo it (DOR-2302), and that schedules under a
 *   marketplace agent now work, with Make my own copy for a package's own
 *   (DOR-2272). `using-the-marketplace` also says adding a source fetches its
 *   list at once and a refresh that can't reach it says so (DOR-2304). An agent
 *   seeded at 27 would retime a package schedule believing it stays live, tell
 *   a person a package agent can't have schedules, or try to approve a
 *   held-back package it installed.
 * - 29: older installs point at Check files (DOR-2197). `scheduling-tasks`
 *   said a schedule under a package an older DorkOS installed works after the
 *   package's next update, and that Make my own copy isn't offered for one yet;
 *   `using-the-marketplace` gains `verify` and Check files. An agent
 *   seeded at 28 would tell a person to wait for an update that may never ship.
 * - 30: an agent's runtime, model and effort moved off \`update_agent\` to
 *   \`update_agent_execution\` at tier \`destructive\` (DOR-2328), because every
 *   schedule that follows the agent moves with them. \`managing-agents\` teaches
 *   it. An agent seeded at 29 has no page naming the capability, so a refused
 *   \`update_agent\` or \`NEEDS_APPROVAL\` from the HTTP API would read as broken.
 * - 31: `reading-activity` stops naming the app by a word DorkOS retired
 *   (DOR-1517, caught by DOR-2068). An agent seeded at 30 would repeat it to the person it
 *   works for. The banned-words guard now scans this package, which is how it
 *   was caught.
 * - 32: the tier ceiling is retired (agent permissions, DOR-2278). The refusal
 *   an agent reads is now `permission_blocked` with `approvable: true` (it may
 *   ask with `request_permission`), not `tier_ceiling`. An agent seeded at 31
 *   would stop and give up on a refusal it can now ask past.
 * - 33: the Connections page became one list of apps (DOR-2418). The
 *   `operating-dorkos` page named its two retired regions, Accounts and
 *   Messaging, so an agent seeded at 32 would send a person to a section that
 *   no longer exists.
 * - 34: a room turn runs in the agent's own folder, not in its copy of the
 *   room's files (spec `agent-home-desk`, DOR-2410). `working-in-room-repos`
 *   teaches working on that copy by full path and `git -C`, and the rule that an
 *   agent changes its own code in a private worktree of its own repo, never in
 *   its home checkout. An agent seeded at 33 would edit relative paths believing
 *   it stands in the copy, and write into its own folder instead.
 * - 35: `working-in-room-repos` says a clean copy of a room's files is brought
 *   up to date with main when a room turn starts, and that a copy with work in
 *   progress is left alone with a list of what moved (spec `agent-home-desk` §6,
 *   DOR-2411). An agent seeded at 34 would read a refreshed copy as somebody
 *   else's edit, or not know why its copy was held.
 * - 36: `using-the-marketplace` teaches `marketplace_link` (DOR-2696), a
 *   destructive action that runs a package from a folder, and that install,
 *   update and uninstall refuse a dev-linked package. An agent seeded at 35
 *   would read `package_is_dev_linked` as a fault to retry around.
 * - 37: `operating-dorkos` describes DorkOS as a workspace for people and agents
 *   and the agent as a co-worker trusted with routine work it finishes and
 *   reports (DOR-2736), replacing "the control layer a person uses to run many
 *   AI agents". An agent seeded at 36 would describe itself as a tool a person
 *   runs rather than a member of the team.
 * - 38: `working-with-spin-off-chats` joins the pack (spec `spin-off-chats` §7,
 *   DOR-2790). The relay send, inbox and endpoint tools are gone; agents message
 *   chats with `chat_send`, check on them with `chat_read` and stop them with
 *   `chat_stop`, and a spin-off reports back by itself. The new skill seeds
 *   without a bump, so the bump is for the sibling lists in `operating-dorkos`
 *   and `answering-dorkos-questions`, which would otherwise keep omitting it.
 * - 39: `operating-dorkos` tells agents to record a promise with
 *   `todo_promise_add` once made, mark it kept with `todo_promise_update`, and ask
 *   before promising an outsider anything (spec `heartbeats` §12, DOR-2788). An
 *   agent seeded at 38 would keep its promises only in a chat nobody else reads.
 * - 40: `working-on-a-heartbeat` joins the pack (spec `heartbeats` §10 PR 6,
 *   DOR-2788). Agents now wake on a beat or an event, and a beat's words reach
 *   people only through `end_beat`, so an agent with no page on it writes its
 *   findings into a chat nobody reads. The page teaches the four moves, the
 *   rungs, what urgent means, pace, resolved, the report and
 *   `heartbeat_status`. The new skill seeds without a bump; the bump is for the
 *   sibling lists in `operating-dorkos` and `answering-dorkos-questions`.
 * - 41: `operating-dorkos` tells an agent to get a service's exact name from
 *   `connector_list_toolkits` before `request_connection`, and that a shell CLI
 *   sign-in grants DorkOS nothing (DOR-2236), matching what the refusal, the
 *   tool description and the per-turn Accounts guidance already say (DOR-2231).
 * - 42: agents are trusted by default (ADR 261006-225605, DOR-2739).
 *   `scheduling-tasks` says a task an agent makes in a session is live at once
 *   and the person is told, that it waits only on Careful or when made without
 *   the agent's token, and that an edit re-asks only for a file or package task
 *   or on Careful. An agent seeded at 41 would tell a person a live schedule is
 *   waiting on them.
 * - 43: `continuing-on-another-account` joins the pack (Re-seat P0). A room or
 *   DM seat whose account runs out now moves to another account and answers
 *   the same message again; an agent that does not know wakes in a fresh
 *   session and answers twice. The new skill seeds without a bump; the bump is
 *   for the sibling lists in `operating-dorkos` and `answering-dorkos-questions`.
 * - 44: `reading-activity` teaches `running_chats` (DOR-3460): every chat running
 *   now, per agent, spin-offs included. An agent seeded at 43 would guess at who
 *   is free from `get_session_count`, which counts every chat ever kept on disk.
 * - 45: `working-with-spin-off-chats` says a spin-off started from a room
 *   reports into the starter's chat in that room as a turn only it sees
 *   (DOR-3488). An agent seeded at 44 would not expect the report there, and
 *   might repost it to the whole room.
 * - 46: `using-the-agent-browser` stops telling an agent to send a person to a
 *   terminal (DOR-3157). A missing sign-in or a failed browser tool now gets a
 *   plain sentence and the shared browser. An agent seeded at 45 would keep
 *   handing out a command the desktop app doesn't put on PATH.
 * - 47: a member agent can set up its room's files (DOR-3468).
 *   `working-in-room-repos` names `set_up_room_files` where a merge finds a room
 *   with no files. An agent seeded at 46 would stop there and answer in the room.
 * - 48: `working-with-spin-off-chats` says a report waits up to 15 minutes for
 *   background work, instead of never going for a turn that ended only to wait
 *   (DOR-3720). An agent seeded at 47 would not expect a report from such a turn.
 * - 49: `scheduling-tasks` says an agent may set its own task's `permissionMode`
 *   up to its own level, that approving still asks, and that it never approves
 *   its own work (DOR-3703). An agent seeded at 48 would tell the user both
 *   fields are always refused. Same release: a SKILL file edited outside the
 *   task tools runs capped at Never ask until the agent accepts it, in two
 *   `tasks_update` calls from an ordinary chat (M4, SB3). 49 rather than 48
 *   because DOR-3720 landed on `main` first and took 48. Re-bump, never keep-mine.
 * - 50: `operating-dorkos` and `working-on-a-heartbeat` name the promise tools by
 *   their new names, `todo_promise_add` and `todo_promise_update` (DOR-3933). An
 *   agent seeded at 49 would call `commitment_add`, which no longer exists.
 * - 51: `using-the-agent-browser` teaches the person handoff, rejects sign-in
 *   links from untrusted text, and routes outsider-origin sharing requests to
 *   the operator (DOR-3218). Agents seeded at 50 would miss those rules.
 *   Browser guidance also distinguishes the live Agent browser, the older
 *   signed-in Playwright MCP browser and the private managed engine (DOR-3218).
 *   Existing commands and saved sign-ins remain available. 51 rather than 50
 *   because DOR-3933 landed on `main` first and took 50.
 * - 52: `operating-dorkos` says the Connections page's MCP servers tab holds
 *   servers a person added for every agent, that only a person changes them,
 *   and that the agent gets the ones turned on for it (DOR-3213). An agent seeded
 *   at 51 would not know where an unexplained server came from, or would offer
 *   to add one for every agent itself.
 * - 53: working-with-spin-off-chats names never-started and the five-minute startup
 *   report (DOR-3351). Agents seeded at 52 would treat a failed startup as idle.
 * - 54: `using-the-agent-browser` warns off a saved browser folder without calling
 *   it a profile (DOR-3219; Security's no-named-profiles condition), and says
 *   "the person" where it said "the operator", as the browser tools do. An agent
 *   seeded at 53 could still tell a person it has browser "profiles".
 * - 55: `scheduling-tasks` says `target` is optional: left out or `"global"`, the
 *   schedule is filed under the agent, in its own folder, and below Full one whose
 *   folder is home is refused, and one in the data folder at every level (DOR-4067). An agent seeded at 54
 *   would still believe `target` is required and that `"global"` belongs to no agent.
 * - 56: adds `building-dorkos-apps`, App Builder Pack 1.1.2 vendored byte for byte
 *   (DOR-4061), the first skill with files beside its SKILL.md, and names it in
 *   `answering-dorkos-questions`' sibling list. An agent seeded at 55 has no way to
 *   learn how to build an app for its person without an install.
 * - 57: `managing-agents` teaches `update_agent_config`, the one way to change
 *   another agent's `.claude/` files (DOR-4266). An agent seeded at 56 would hand
 *   a hook or settings change to a person at a terminal instead.
 * - 58: `scheduling-tasks` teaches the one-shot task (`runOnce`, no cron) and its
 *   own exact commands (`allowList` at `dontAsk`, no card), and taking them back
 *   with `allowList: []` after the run (DOR-4315). An agent seeded at 57 would
 *   still believe the tool needs a cron and would ask the person for a card.
 * - 59: `scheduling-tasks` teaches asking for more than an agent may set
 *   (`requestedPermissionMode`, `requestedAllow`, up to 20 rules), which tasks can
 *   wake, and the approval record on each task (DOR-4678). An agent seeded at 58
 *   would not know the request fields exist or what `approvedBy` means.
 * - 60: `scheduling-tasks` teaches moving an agent's own live Bypass task to Don't
 *   ask with its own exact commands, in one call and with no card (DOR-4315 PR 2).
 *   An agent seeded at 59 would leave a narrowable task at Bypass, or ask a person.
 * - 61: `building-dorkos-apps` moves to App Builder Pack 1.1.4 (DOR-4061, DOR-4756;
 *   it replaces 1.1.3, which never shipped). The agent checks a request's source
 *   itself for files and commands, since DorkOS marks only outside messages, web
 *   pages, searches, connected-app reads and other servers' tools; a change to an
 *   app's server code at Full runs without a card only when made with Claude Code's
 *   own file tools in an unmarked turn. It never links app source into DorkOS, never
 *   writes an app's stored data or secrets on disk, keeps private strings out of app
 *   code, gives the reach list while approval waits, and names the app on every ⌘K
 *   label and dialog. An agent seeded at 60 would believe DorkOS refuses a marked turn's
 *   build, and that every server-code change at Full runs at once.
 * - 63: `using-the-agent-browser` teaches that each chat owns its own page (DOR-4273):
 *   chats of one agent share sign-ins, an agent never closes another chat's page,
 *   waits while a sign-in is busy or a person holds the browser, and never recovers
 *   a page from its URL, title or tab order. An agent seeded at 61 would expect one
 *   shared page per install.
 * - 64: `continuing-on-another-account` teaches moving your own seat from another
 *   chat at the usage threshold, once your answer in that room ends (DOR-3833).
 *   An agent seeded at 63 would still believe only a person can move it.
 * - 65: `building-dorkos-apps` moves to App Builder Pack 1.1.5 (DOR-4851). In a marked
 *   or limited turn its own extensions folder is read-only and `create_extension`
 *   creates nothing, so it builds in the personal marketplace: one card a version.
 *   An agent seeded at 64 would hit a bare refusal and hand the person a Terminal copy.
 * - 66: `building-dorkos-apps` moves to App Builder Pack 1.1.6 (DOR-4854): what a held
 *   version looks like, and that app settings are the person's, set in Settings > Add-ons.
 *   An agent seeded at 65 would not know where a person sets an app's data folder.
 * - 67: `using-the-agent-browser` teaches separate signed-out profiles per agent,
 *   person-only sharing and own-window agent pages while retaining per-chat leases.
 *   An agent seeded at 66 would still expect the person’s default browser.
 * - 68: `using-the-agent-browser` teaches the reload-wall handoff, a fresh reading
 *   after hand-back, and waiting on held, busy or closing browsers.
 *   An agent seeded at 67 would not know its page closes before the person's window.
 * - 69: `building-dorkos-apps` moves to App Builder Pack 1.1.8 (DOR-4282): declare
 *   every place in `contributions`, since an undeclared one is refused; when an update
 *   that only adds places keeps running; which names pass for DorkOS; and that DorkOS
 *   draws the app's name on ⌘K rows and dialogs. An agent seeded at 68 would leave
 *   places undeclared and put the app's name in every ⌘K label.
 * - 70: `waiting-for-a-busy-computer` joins the pack (DOR-4209). Heavy shell jobs
 *   wait in the computer's one line, and the agent that waits sees nothing, so an
 *   agent that does not know reads the wait as a hang and works around it: the
 *   background, a script, a suite split into single files, a project's off
 *   switch. The page teaches what is heavy, what a wait looks like, that exit 75
 *   means try later, and what only the person can do. The new skill seeds without
 *   a bump; the bump is for the sibling lists in `operating-dorkos` and
 *   `answering-dorkos-questions`.
 * - 71: `working-with-spin-off-chats` and `working-on-a-heartbeat` teach the project
 *   lead (DOR-4469): long work goes to one lead chat that messages the one agent who
 *   must act, and a room hears only started, blocked on a person, and shipped, plus
 *   an answer or a result somebody there asked for. An agent seeded at 70 would post
 *   every report and status relay into the room.
 * - 72: `scheduling-tasks` says a run whose account is out of usage or signed out
 *   runs on another signed-in account, that `accountPinned` keeps it on its own,
 *   and that changing only `account` keeps an approved task approved (DOR-5097).
 *   An agent seeded at 71 would re-ask the person to approve every account move.
 * - 73: errors are problem documents (DOR-4979). `using-the-marketplace` names the refusal
 *   of `dorkos marketplace add|remove` `operator_only`; 72 named a code that never comes.
 * - 74: `using-the-marketplace` says both list tools page (DOR-4982); 73 read one page as all.
 * - 75: `mesh_list` pages (DOR-5480). `managing-agents`, `answering-dorkos-questions`
 *   and `operating-dorkos` say to follow `nextCursor`; an agent seeded at 74 would
 *   read the first fifty agents as the whole roster.
 * - 76: every built-in tool is in the capability catalog (DOR-5483). `operating-dorkos`
 *   said some sat outside it; an agent seeded at 75 would not look them up by id.
 * - 77: `scheduling-tasks` teaches approved connected-app reads at Never ask (DOR-4832);
 *   an agent seeded at 76 could not tell a person how to let a schedule read Linear.
 * - 78: App Builder Pack 1.1.9 (DOR-4852): an update card shows the app's new reach first,
 *   then its changed files; an agent seeded at 77 would not know what the card asks.
 * - 79: `scheduling-tasks` names a current Claude model; 78's example copied a retired one.
 * - 80: `waiting-for-a-busy-computer` calls `git commit` and `git push` light, as the gate does.
 */
export const OPERATING_SKILLS_VERSION = 80;

/**
 * The canonical pack, umbrella skill first. Every entry is validated against the
 * `@dorkos/skills` SKILL.md schema by this package's tests.
 */
export const OPERATING_SKILLS_PACK: readonly OperatingSkill[] = [
  operatingDorkos,
  managingAgents,
  schedulingTasks,
  usingTheMarketplace,
  readingActivity,
  answeringDorkosQuestions,
  workingInRoomRepos,
  usingTheAgentBrowser,
  workingWithSpinOffChats,
  workingOnAHeartbeat,
  continuingOnAnotherAccount,
  buildingDorkosApps,
  waitingForABusyComputer,
];
