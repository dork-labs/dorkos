---
id: 261004-235818
title: A started chat inherits its starter's live permission level as a ceiling
status: accepted
created: 2026-10-04
spec: inherited-start-permission
superseded-by: null
amends: null
---

# 261004-235818. A started chat inherits its starter's live permission level as a ceiling

## Status

Accepted (implemented with `inherited-start-permission`, DOR-2714).

Amended by [261006-225605](261006-225605-agents-are-trusted-by-default-outsiders-and-third-party-code-are-not.md) (agents are trusted by default): The acceptEdits cap for an /mcp caller whose agent token resolves to one of our registered agents, and the full-autonomy consent ritual, are retired. MCP_API_KEY, per-user keys held by outside clients, and A2A callers stay capped. "Never higher than the starter" stands, so an outsider-origin turn cannot launch a stronger child.

**Amended by** [261124-150518](261124-150518-every-agent-can-be-messaged-directly-one-send-capability.md) (accepted 2026-11-24): the fixed cap on a caller with no chat (an outside program: today `MCP_API_KEY`, per-user keys held by outside clients and A2A callers, as the note above says) becomes the caller's own level, set by its owner, once the send-to-an-agent capability is built. Until its spec lands, the cap stands. "Never higher than the starter" stands. Carried out by spec `send-to-an-agent`: a direct send is held to its caller's own level (§7.3), and `session_start`'s fixed cap for a caller with no chat became the calling agent's own level, else the lowest (§12.4).

## Context

`session_start` lowered `bypassPermissions` to `acceptEdits` for every caller, the rule an agent-proposed schedule gets. A coordinator running at Full autonomy therefore got builders that stopped to ask, and a request for Full autonomy was silently lowered rather than answered. The operator's rule (2026-10-04): a chat may start chats at its own level or lower, never higher.

The per-chat axis is the runtime permission mode. The MCP tier gate is per agent, and a started chat runs as the same agent, so that axis is inherited already. A chat's level is its LIVE `AgentSession.permissionMode`: that is what its turn runs with, and it already reflects a scheduled run, a room turn, a person lowering it and a live PATCH. The stored settings row can disagree with the running turn.

## Decision

- **The ceiling is the calling chat's live mode, read by the server at call time** through the in-session resolver closure. Its stored row is the fallback when the live object has no mode; the caller runtime's declared default is the fallback after that, and an id the runtime does not declare falls there too (fail closed). Nothing in the tool input, a header or a token can supply or raise it.
- **A caller with no chat (the external `/mcp` server, an agent token) is held to `acceptEdits`**, today's limit. It has no chat level to inherit.
- **Compared by declared semantics, never ids** (`isNoLooserThan` in `@dorkos/shared/permission-semantics`): a mode is not above the ceiling when it asks at least as often and reaches no further. A read-only mode is judged on reach alone, because it never asks only because it has nothing to ask about. This is what makes the rule hold across runtimes: Claude's and Codex's `acceptEdits` share an id, not a level.
- **The ceiling is the mode the calling turn REALLY runs at.** An Auto the launcher coerced to Default (a model that cannot do Auto, or one nothing confirmed) counts as Default: the launcher records which model Auto was confirmed for, and the ceiling counts Auto only for that model.
- **Leaving `permissionMode` out means "the same as me"**, where the target runtime declares that id and it fits; else the target's default when it fits; else the start is refused asking for an explicit mode.
- **Full autonomy is granted unnamed only to a chat already at Full.** Amended by DOR-3147 (2026-10-20, scope set by Security): a chat starts its chat at Full without naming it only when the chat's live level is Full right now, its turn is unmarked, the caller is a registered agent calling from its own chat, what a person set for that agent (else the configured default) is known and not below Full, the agent is not one held as it is, and the call raises no approval card. Refusing every unnamed Full only pushed agents to start their chats lower, where every room turn they woke asked a person again. Everything else still refuses an unnamed Full (`NAME_FULL_AUTONOMY`) until the agent names it in `permissionMode`, so a person approving a card always sees it, and no unmarked start goes above what a person set.
- **Auto needs a ceiling at Auto or one that never asks.** Claude Code declares Auto with the same asking and reach as Accept edits, but under Auto a classifier approves commands Accept edits asks a person about.
- **A request above the ceiling is refused** (`ABOVE_YOUR_LEVEL`), naming both levels. It is never quietly lowered.
- **Full autonomy still needs the person's standing acknowledgement** (`hasStandingAutonomyAck`), checked on the granted mode.
- **The granted mode is always written to the settings row**, so the stated level is exactly the running level. The start records the granted mode, the starter's mode and whether they were one level (`session_started_by`), and the new chat says so under "Started from".
- **No cascade.** Lowering the starter later changes nothing in chats it already started. The record is the level granted at start; the started chat's own mode is its own.

## Consequences

### Positive

- A Full-autonomy coordinator gets Full-autonomy builders without asking, which is the point of the ticket. It widens nothing: the chat could already do that work itself at that level.
- A chain cannot climb: each link is held to the live level of the one before it.
- The agent is told the truth at once instead of finding out its builder asks.

### Negative

- A chat started at Full autonomy keeps it after its starter is lowered. A person lowers the started chat directly if they want that.
- A Claude chat below Full autonomy cannot start a Codex chat at Codex's middle stop, because that stop never asks. It gets Codex's read-only default instead, or asks the person to start it.
