---
id: 261213-003832
title: Repo entry points are hyphen-named skills, not commands
status: accepted
created: 2026-12-13
spec: null
superseded-by: null
amends: null
---

# 261213-003832. Repo entry points are hyphen-named skills, not commands

## Status

Accepted (DOR-2146). The name scheme was picked by the PM on 2026-12-12, option (a) of the ticket.

## Context

Claude Code merged custom commands into skills: a file in `.claude/commands/` is the older format, and its docs say to prefer a skill for new work. A command reaches Claude Code only, because Harness Sync has nothing to project it to, while a skill in `.agents/skills/` is read by Codex and OpenCode too (ADR-0220). Our 53 hand-written commands used `namespace/name.md`, invoked `/namespace:name`. A project skill can't keep that name: a skill name is lowercase letters, digits and hyphens only, and a colon appears only as the namespace Claude Code puts in front of a plugin skill (`/flow:*`).

## Decision

We will write every repo entry point a person or agent invokes by name as a skill, and move the existing commands over in batches by namespace (DOR-2146). A command `ns/name.md` becomes the skill `ns-name` (`/adr:create` → `/adr-create`; `cc/notify/on` → `cc-notify-on`), and a top-level command keeps its name (`browsertest`). A skill lives canonically in `.agents/skills/<name>/` with a symlink in `.claude/skills/`, unless it depends on Claude Code itself; then it is a Claude-only directory listed in `.agents/harness.manifest.json` `claudeOnlySkills`. A workflow only a person should start gets `disable-model-invocation: true`; one that a hook, schedule, script or other skill asks an agent to run stays model-invocable. Plugin commands keep their plugin namespace.

## Consequences

### Positive

- Codex and OpenCode see the same entry points Claude Code does.
- A hyphen name can never equal an `ns:name` command, and a top-level skill that does share its command's name replaces it in the same commit, so nothing is shadowed or orphaned mid-migration; each batch is one commit that adds the skills, deletes the commands and rewrites their callers.
- One component kind for entry points: the harness conventions teach skills only.

### Negative

- Every old `/ns:name` stops working when its batch merges; callers outside git (agent homes, scheduled prompts, briefs) have to be found and told.
- Names like `adr-create` break the "gerund preferred" skill-naming habit; entry-point skills are named after their old command instead.
- History (specs, research, changelogs, older ADRs) keeps the old names.
