---
id: 261214-165920
title: An agent's work queue is its ranked to-dos, and "commitment" retires
status: proposed
created: 2026-12-14
spec: null
superseded-by: null
amends: null
---

# 261214-165920. An agent's work queue is its ranked to-dos, and "commitment" retires

## Status

Proposed (2026-12-14) by DorkOS Code, at Dorian's request, after a research pass and an adversarial review. Dorian accepts it. Tickets: DOR-5700 (the merge) and DOR-5699 (the rename). Relates to ADR `261122-161025` (one work order), ADR `261124-131941` (the work link store) and ADR `261123-170832` (an HTTP endpoint changes in one step). Security reads this before the runner change starts, because it touches the to-do turn caps Security set. Amended the same day, still proposed: Dorian turned down a daily cap on an agent's to-dos, so the per-agent daily start cap retires instead of carrying over.

## Context

Three things decide what an agent does next, and none of them knows about the others.

- **To-dos** (`todos`) are what is owed, to whom and by when. A promise is a to-do an agent holds; an agent's own promise never starts a turn and is worked through its heartbeat's due wakes.
- **To-do turns** (`todo_turns`, `services/todos/todo-turns.ts`) start a chat at once when someone else assigns an agent a to-do, with Security's caps: ten a day per assigner (the owner is never counted), a chain depth of two, and a held turn for a paused agent.
- **The work queue** (`agent_work_items`, DOR-3462) is a per-agent list of prompts with a folder, an account and a run state. When a slot frees and the queue is on (it is off by default), it starts the next one.

So two runners start chats for an agent, with two sets of limits, two pause rules and two lists a person must read. Work given to an agent is typed into one or the other. The old name "commitment" also survives in code after DOR-3933 renamed it for people: audit actions and target types, an in-process event, heartbeat wake signals and wake types, change-reference kinds, and heartbeat change keys (`commitment:` and `stalled:commitment:`).

## Decision

We will run every to-do turn through one runner, governed by the agent's queue settings, and retire the separate work queue.

- An agent's queue is its open to-dos that someone else assigned it, in the same order the To-dos list shows (`todos.rank` first), so what a person sees on top is what starts next. Its own promises stay with its heartbeat and never start a turn.
- Assigning a to-do to an agent is how work is queued. It starts at once when a slot is free, and otherwise waits its turn.
- The per-agent settings (on or off, and how many at once, one by default) and the install-wide stop govern every to-do turn. A to-do waits its turn and is never dropped. There is no per-agent daily start cap: the queue's daily cap setting and its raise rule retire with the queue. The only limits left are Security's guard against agent loops on to-dos one agent gives another: ten a day per assigner, and a chain depth of two, as today. The owner's to-dos never count toward it.
- Turns start one way: through the turn port as a saved wake, as to-do turns do today (ADR `261124-150517`). A turn is live until its run ends, so a person's to-do in their Direct chat counts by its run, not by the chat.
- The runner skips a to-do whose last run is still live, and never reruns a to-do whose run has ended unless a person asks to run it again. The ledger (`todo_turns`) is the link between a to-do and its chat. The work graph records only the chat a to-do was made in (DOR-5266); a "ran in" link is later work.
- To-do turns keep the permission ceiling model Security set. The queue's own permission hold retires.
- When a run ends with its to-do still open, whoever gave it is asked: mark it kept, run it again, or drop it. An outsider's or a missing assigner's ask goes to the owner.
- A to-do gains an optional folder. `agent_work_items`, its API and tools retire in one change, with a migration that turns each waiting item into a ranked to-do and keeps its order, prompt and folder. An agent's old "off" setting carries over only when it had waiting items. The install-wide stop starts cleared, and its copy names to-dos.

One work order still holds (ADR `261122-161025`): `flow next` decides which Linear ticket comes next for the team, and nothing copies Linear into to-dos. A to-do's rank orders an agent's own non-ticket work, and a to-do that names a ticket holds a reference, not a copy.

Separately, "commitment" retires from code. New audit rows say `todo.*` with target type `todo`, the due event says `todo.due`, and heartbeat signals, wake types, reference kinds and change keys say `todo`. Stored audit rows never change, so every reader accepts the old names forever, and heartbeat state maps old keys to new on read, so nothing is raised a second time.

## Alternatives considered

- **Keep both, and link them** with a "Queue it" action on a to-do. Rejected: still two lists, two orders and two runners.
- **Make a to-do a kind of queue item.** Rejected: to-dos carry the assigner, due dates, authority with its marks and a kept or missed score, and Security's caps already live on to-do turns. A queue item adds only a prompt, a folder and a run state, which the to-do, its turn ledger and its chat can hold.
- **Mirror flow's Linear order into to-dos.** Rejected: two copies of one fact drift.
- **Keep `commitment:` as a hidden key prefix.** Rejected: the word goes from code, and a read-side map (the same pattern as the `commitments` gatherer rename) costs little.

## Consequences

### Positive

- One list per agent, one order and one place a person looks.
- One runner and one set of limits. The install-wide stop now also holds to-do turns.
- Work given to an agent still starts at once when it has room.
- The code says the same word people see.

### Negative

- Work can wait where it ran at once before. By default an agent runs one to-do at a time, so a second one waits for the first run to end. A person can raise how many run at once.
- Security's to-do turn rules change: the install stop and a retry on resume now apply to held turns, and the queue's permission hold goes. Security reads this before the runner change.
- A migration and an API removal. A waiting item's account choice is dropped, and the usual account choice decides instead.
- An agent whose old queue was off with work waiting keeps its setting, so those to-dos wait until a person turns it on.
- Old names live on in stored audit rows, so readers carry an alias for good.
