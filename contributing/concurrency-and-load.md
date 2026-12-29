# Concurrency and load: one word per idea

Several limits decide how much runs at once on a DorkOS computer. They have similar names, and two of them guard the same thing with different numbers. This page picks one word for each idea, says where it lives, who may change it, and what it does NOT do. Use these words in code comments, docs, skills, briefs and PRs. When another page disagrees, this page wins; fix the other page.

Read [ci.md](ci.md), "Heavy local runs", for what an agent must do. Read [load-gate.md](load-gate.md) for how the load gate works inside. Every setting below is in [configuration.md](configuration.md).

## The picture

Three different questions, three kinds of limit:

1. **How hard may this computer work?** The load gate, and its fallback lock. They limit **heavy jobs**, not chats.
2. **How many chats may run?** The agent chat limit, the per-agent turn limit, the schedule run limit and the warm process limit. They limit **chats and turns**, not jobs.
3. **What should an agent do next?** The work queue: an agent's settings for its to-do turns. Its next to-do starts when a turn ends, unless a person turned the queue off or stopped every queue.

A chat can pass every chat limit and still wait in the load gate, and the other way round. No limit here stands in for another.

## Machine load

### Heavy job

A shell command that loads the whole computer: a build, a typecheck, a test run of more than one file, a whole-repo lint, an install, Playwright or a Docker build.

- **Where:** the list is `apps/server/src/services/core/load-gate/heavy-classifier.ts`, plus a person's changes in `runtimes.loadGate.heavyCommands`. The app shows them as "Heavy jobs waiting"; user docs may say "big jobs".
- **Who changes it:** the list, by PR; the additions and removals, only a person (`operator-only`).
- **Not:** one test file, one package's `typecheck` or `lint`, `gh`, or any `git` command. `git commit` and `git push` are light, even though their hooks may take a fallback-lock place.

### Load gate

The one line heavy jobs wait in on this computer. It is a product feature: DorkOS holds an agent's heavy command until its turn, and the repo's own heavy scripts join the same line.

- **Where:** `runtimes.loadGate.*` in `~/.dork/config.json`; code in `apps/server/src/services/core/load-gate/`; the shared line is the folder `/tmp/dorkos-load-gate-<uid>`, so every DorkOS process and every checkout shares it.
- **Who changes it:** only a person. Every `loadGate` setting is `operator-only`. A person can also let a waiting job run now, mark it urgent or move it to the front, on the Activity page.
- **Not:** a limit on chats. It never refuses; it only waits, and after `hardCapMinutes` (240) it lets the job run anyway. A job a person approves on a card runs outside the line.
- **Retired words:** "heavy-run queue", "heavy queue". There is one line, and this is it.

### Slot

One place to run inside the load gate. `runtimes.loadGate.slots` is how many there are (ships at 1).

- **What takes one:** one thread of one chat (its main thread, or one helper), not one job. All of a thread's own heavy calls share its slot, so one chat can run several heavy jobs at once on one slot.
- **Past the slots:** when every slot is taken, the first in line may still start while memory and disk have room, up to 3 running in all (`apps/server/src/services/core/load-gate/memory-room.ts`, details in [load-gate.md](load-gate.md)). So `slots` is the floor, not the ceiling.
- **Who changes it:** only a person.
- **Not:** a chat. A slot is never the agent chat limit, a warm process, or a schedule run. Say "slot" only for the load gate. For every other limit say "room", "a free place" or name the limit.

### Load limit

The busy line for the load gate: while the computer's five-minute load average is at or above `runtimes.loadGate.maxLoad` (ships at 16), a heavy job waits even when a slot is free.

- **Who changes it:** only a person.
- **Not:** the fallback lock's load numbers (below), which read a one-minute average.

### Place in line

A heavy job's position while it waits (a "ticket" in the code). The chat shows it every minute (`waiting_for_load`).

### `pnpm heavy`

The repo's way into the load gate from a terminal or a bare `claude` session. It is `scripts/heavy-run-lock.sh --job`: it checks the disk floor, then takes a place in the load gate's line through `scripts/load-gate/turn.ts`, under the installed app's `runtimes.loadGate` settings.

- **Who uses it:** anyone running a heavy command outside a DorkOS chat. Inside a DorkOS chat the server already holds the command, and `pnpm heavy` changes nothing. The root `build`, `test`, `typecheck`, `check verify` and `test:browser` scripts join the gate on their own.
- **Not:** a second queue. Do not call it "the heavy-run queue".

### Fallback lock

`scripts/heavy-run-lock.sh`'s own lock, from before the load gate existed: a `flock` in `/tmp/dorkos-heavy-locks-<uid>`, shared by every checkout of this user on this computer. It still covers only what never joins the load gate:

- the commit hook's `lint`;
- a bare `turbo` `build`, `typecheck`, `test` or `lint` (through `@dorkos/heavy-slot#slot`);
- a job whose load-gate turn could not start (no `tsx` yet in a fresh worktree, an unusable gate folder, or a helper that died or never reached the line).

Its numbers live in `ci/config.yaml` under `local:`: `heavy_run_slots` (3 at once), `heavy_max_load` (24) and `heavy_test_max_load` (16), read as a **one-minute** load. They are not the load gate's numbers, and changing them does not change the load gate.

- **Who changes it:** a PR to `ci/config.yaml` with a ledger entry (`.claude/rules/ci-pipeline.md`).
- **Not:** the load gate. Most heavy jobs never touch it.
- **Retired words:** "host-wide lock", "host-wide cap", "heavy-run lock", "heavy-run slots". The config key `heavy_run_slots` and the `[heavy-run-lock]` log prefix keep their names for now; see "Names kept for now".

### Order line

A coordinator's chosen order for labelled heavy jobs: the file `heavy-order` in `~/.dork/load-gate/`, written only with `scripts/heavy-run-lock.sh --insert`, `--move` and `--remove`. While it has lines, only the top label (and the second, while the computer is healthy) may start. Runs with no label never read it. Details: [load-gate.md](load-gate.md), "A coordinator's order line".

### Disk floor

The least free disk a heavy job needs: 25 GB (`local.heavy_disk_floor_gb`). Under it, a heavy job runs nothing and exits 75. Under 30 GB it warns. A second heavy job beside the first needs 50 GB.

### Exit 75

"Try again later." Nothing ran, so nothing failed. The disk floor, the order line and the fallback lock's load wait use it. The load gate itself never does: it waits.

## Chats and turns

### Agent chat limit

How many chats agents start on their own may have a turn running at once. `runtimes.maxAgentChats` (ships at 8). The app calls it **Agent chats at once**.

- **What counts:** chats nobody typed into: an agent's spin-off chat, a first message into an idle chat, an extension's start, a scheduled run, a heartbeat's beat. Past the limit, a new one waits for one to finish.
- **Who changes it:** anyone may lower it. Only a person raises it, or an agent through the "change how many agent chats run at once" permission, never from a turn that read words DorkOS can't vouch for. 64 at most.
- **Not:** a count of every running chat. Chats a person typed into and room replies do not count, so the "total" in `running_chats` is a bigger number. It does not limit heavy jobs.

### Per-agent turn limit

How many conversations one agent may work in at the same time. `rooms.maxConcurrentTurnsPerAgent` (ships at 3; 1 to 8). The app calls it **Chats at once**, under Settings → Advanced → Room limits. Never more than one turn per room.

- **Who changes it:** only a person.
- **Not:** the agent chat limit. That one counts chats across all agents; this one counts one agent's turns.

### Schedule run limit

How many scheduled runs may be in flight at once. `scheduler.maxConcurrentRuns` (ships at 4; 1 to 10).

- **Who changes it:** only a person.
- **Not:** the only limit a scheduled run meets. Each run is also an agent chat, so it counts toward the agent chat limit too.

### Warm process limit

How many Claude Code processes may stay running between messages. `runtimes.claudeCode.maxWarmProcesses` (ships empty, which sizes it to the computer: one per 2 GB of memory, 12 to 32). The app calls it **Claude agents at once**.

- **What happens past it:** the least recently used idle process is closed. When every one is mid-turn, a new turn waits for one to finish. A message a person typed, or one chat sent another, waits in its queue for up to a day and keeps its place across a restart. Everything else (a room, a schedule, a heartbeat, an outside sender) waits up to 45 minutes before its turn starts.
- **Order:** people first, then whoever has waited longest.
- **Who changes it:** only a person, in the Control Center or Settings → Advanced → Tools. It is read at each use, so no restart.
- **Not:** a chat limit. A process is closed and reopened without losing the chat. Claude Code only.

## Work

### Work queue

An agent's open to-dos that someone else gave it, in the To-dos list's order (ADR `261214-165920`). When a to-do turn's run ends, the agent starts its next to-do. A product feature, per agent; one runner starts them (`apps/server/src/services/todos/todo-turns.ts`), through the turn port.

- **Where:** per-agent settings (on or off, and a target for how many to-do turns run at once, shown in the app as "To-dos at once"), and one install-wide stop; the work-queue API and tools. User docs: `docs/guides/agents.mdx`, "Work queue".
- **Who changes it:** a person, freely. An agent may narrow its own queue or another agent's at once; widening one asks a person. Ships on, one at a time.
- **Its only daily limit:** Security's loop guard on to-dos one agent gives another (10 a day per assigner, chain depth 2). The owner's to-dos never count. There is no per-agent daily cap.
- **Not:** the load gate or a chat limit. Its target counts the agent's own live to-do turns, a turn is live until its run ends, and each turn still meets every limit above.
- **Retired:** the queue's own items, and the tools and routes that added, removed, ordered and requeued them (DOR-5704). Work for an agent is a to-do.

## How the team works

These are words for how agents on the DorkOS team organize work. None is a product feature, so user-facing docs and app copy never use them. Spin-off chat and helper are the product's own words and mean the same here.

### Spin-off chat (product word)

A chat started from another chat. It shows where it came from, a person can open it, and it reports back when its turn ends. Started with the DorkOS `session_start` tool.

### Helper (product word)

A worker inside one chat (a Claude Code subagent). Nobody can open or message it, it reports once to its chat, and it has no DorkOS tools. On Claude Code a helper's heavy jobs wait for a load-gate slot of their own; on OpenCode they share the chat's.

### Coordinator

The chat that starts project leads and worker chats, writes their briefs, and keeps the fix queue. On this team, DorkOS Code.

### Project lead

One spin-off chat that owns a project or epic until it ships: it plans, starts worker chats or helpers, gets the reviews, and talks to the agents it needs directly. Its brief starts from `.temp/coord/briefs/_project-lead.md`.

### Worker chat

A spin-off chat that works one ticket or one PR from a brief in `.temp/coord/briefs/`, started by a coordinator or a project lead.

- **Retired words:** "lane" and "builder", for a chat. Say "worker chat".
- **Why:** "lane" already names two other things here, the CI **quarantine lane** (a flaky test that runs but cannot fail the queue, [ci-steward.md](ci-steward.md)) and the chat's **live lane** (its status line in the app). "Builder" names `electron-builder`, test-data builders and Kai, the developer persona (`meta/personas/the-autonomous-builder.md`). Those keep their names.

### Brief

The written task for a project lead or worker chat: the goal, what done means, what is known, and the reviews it needs. Shared rules live in `.temp/coord/briefs/_shared.md`; repo rules (AGENTS.md, ci.md) win over any brief.

## Names kept for now

Renaming these needs code, tests or a config migration, so they keep their old names. One ticket tracks them (see the PR that added this page):

- `local.heavy_run_slots`, `heavy_max_load` and `heavy_test_max_load` in `ci/config.yaml`: the fallback lock's numbers. The better fix is to retire them, not rename them (below).
- The `[heavy-run-lock]` and `[heavy]` prefixes and the words "heavy-run slots" and "host-wide cap" in `scripts/heavy-run-lock.sh` messages. `scripts/test-heavy-run-lock.sh` and `scripts/test-load-gate-turn.sh` check those lines, so change them together.
- `slot-wait/` and `SESSIONS.WARM_SLOT_WAIT_MS` in the server, which mean a warm process, not a load-gate slot.
- "Every agent chat slot is taken" (`launch-cap.ts`) and "launch slot" (`admission.ts`), which mean the agent chat limit.
- The script name `scripts/heavy-run-lock.sh` and the package `@dorkos/heavy-slot`.

## One set of numbers, not two

Today two places judge the same computer with different numbers:

- the load gate: 1 slot, up to 3 running when memory has room, five-minute load 16 (`runtimes.loadGate`, a person's setting);
- the fallback lock: 3 at once, one-minute load 24, or 16 for tests (`local.heavy_*` in `ci/config.yaml`).

Whatever still uses the fallback lock should join the load gate, so `runtimes.loadGate` is the only place a person sets them, and the `local.heavy_*` load and slot numbers go away. The disk floor and the order line's second-start numbers stay in `ci/config.yaml`; they are not duplicates.
