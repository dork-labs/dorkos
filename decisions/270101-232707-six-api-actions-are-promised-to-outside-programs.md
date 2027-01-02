---
id: 270101-232707
title: Six API actions are promised to outside programs; breaking one needs the owner's yes
status: accepted
created: 2027-01-01
spec: null
superseded-by: null
amends: [261123-170832]
---

# 270101-232707. Six API actions are promised to outside programs; breaking one needs the owner's yes

## Status

Accepted (the owner, 2027-01-01). Amends [261123-170832](261123-170832-api-stability-without-deprecation-periods.md) for the actions listed here only; the rest of that record stands.

## Context

ADR [261123-170832](261123-170832-api-stability-without-deprecation-periods.md) lets any API operation change at once, with every caller in the repo fixed and a changelog line. Programs outside the repo now use DorkOS, and nobody can fix those callers in the same change. Between 0.166.0 and 0.169.2, 28 of 116 stable operations got a new `operationId`. Today's check (`scripts/api-lint/lost-stable.ts`) covers a lost label and a renamed id. It doesn't judge an operation that is deleted or moved, or one whose shape changed.

## Decision

**We promise these six actions, from the day the check below lands. Nobody removes one or changes it in a breaking way without the owner's yes, except for the urgent exception below.**

| Action            | Web API operation                                                   | Path                           | Outside MCP tool |
| ----------------- | ------------------------------------------------------------------- | ------------------------------ | ---------------- |
| Send to an agent  | `agent.send`                                                        | `POST /api/messages`           | `agent_send`     |
| Read a run        | `runs.get`                                                          | `GET /api/runs/{runId}`        | `runs_get`       |
| Follow a run live | `runs.stream_events` (today `runs.getEvents`; a rename comes first) | `GET /api/runs/{runId}/events` | none, by design  |
| Stop a run        | `runs.halt`                                                         | `POST /api/runs/{runId}/halt`  | `runs_halt`      |
| Find agents       | `mesh.list_agents`                                                  | `GET /api/mesh/agents`         | `mesh_list`      |
| Get one agent     | `mesh.get_agent`                                                    | `GET /api/mesh/agents/{id}`    | `mesh_inspect`   |

- `mesh.list_agents` is `preview` today. The change that starts the promise makes it `stable`.
- The MCP match for "get one agent" is `mesh_inspect`, which reads the agent from the directory by its id. `get_agent` returns the agent's setup file, so it isn't promised.
- **For the two agent reads, only these fields are promised:** `id`, `name`, `displayName`, `description`, `runtime`, `capabilities`, `namespace`, `nextCursor`, and the health fields where they exist today. Other fields are not promised.
- The web API and MCP answer in different shapes, so the promised list holds one shape for each.
- "What may I do" joins as the seventh when it ships, under the name it ships with. The owner has already agreed to that one.
- Adding or removing any other action needs the owner's yes, and an amendment to this record.

**What counts as breaking:** removing the action; changing its method, path, `operationId` or MCP tool name; removing or renaming an input or a promised answer field; making an optional input required; narrowing what an input accepts; changing a field's type or meaning; changing what a status code means, except for refusals.

**What doesn't:** adding an optional input or an answer field; adding a value to a list documented as open, such as wait reasons; clearer wording; a tighter rate limit (how often, never how much one request may hold); refusing a caller who should never have been let in; ending access sooner, or closing a live connection when a key is revoked or its reach is cut; returning fewer items, or a 404, to a caller who may not see something; which refusal code or message a refused caller gets; cleaning or marking other people's words, and removing detail from error messages; the inner format of ids and cursors, which callers treat as opaque.

**Removing a promised field that should never have been sent** is a break, and goes through the urgent exception below. An author can't decide it alone.

**The urgent exception.** Security may allow an urgent fix to break a promised action at once. The owner is told the same day, privately, with the reason. The public changelog says what changed, not why.

**Everything else keeps the rule in `261123-170832`.** This record gives no caller new permissions. It doesn't publish a client library.

### How it is checked

Not built yet. **The promise starts when this check lands**, and the user docs say nothing about it before then.

1. A file in the repo holds the promised list and each action's shape, for the web API and for MCP.
2. A check compares the change with the base commit. It fails on any breaking change to a promised action.
3. **The override is one entry in a file, in the same pull request.** It names the action and the change, and nothing else. Every entry, whoever allowed it, needs Security's own signature on that exact commit, which `pr-gates` checks. Who allowed it, and why, is kept privately.
4. The two checks do one job each. The shape check passes when this change adds an entry that matches the break, and never looks for a signature. `pr-gates` asks for the signature on any pull request that touches the entries file.
5. The shape check reads the promised list from the base commit, so dropping an action from the list is itself a break. It counts only entries this change adds, and ties each one to the old and new shape. A revert that restores exactly the earlier shape passes it.

## Consequences

- Outside programs can rely on six actions across releases. An action we want to reshape must grow by adding, or wait for a yes.
- A promised action can't follow a wider rename sweep. Sweeps skip this list.
- Today's shapes become hard to change, so the remaining machine-made ids are renamed before the check is built.
