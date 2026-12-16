---
id: 261209-113717
title: 'A repo-wide suite refuses agent docs that send agents to the shared composio CLI login'
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck]
prs: []
ratchet-release: []
field-changes: []
---

DOR-5645, part C. Agents once reached Linear through one shared `composio` command-line login, which skipped DorkOS's guard and left no audit row. Linear now goes through the DorkOS Linear connection. `scripts/no-composio-cli/check-no-composio-cli.ts` refuses an agent-facing doc (any AGENTS.md or CLAUDE.md, `.claude/`, `.agents/`, `.codex/`, `.dork/`, `contributing/`, `meta/`) that grants a `Bash(composio…)` tool, tells an agent to run a `composio` subcommand, or picks a shared `--account dorkos|personal`; and a Composio login folder (or a link to one) or key in the repo's `.dork/`. The suite runs both halves over the repo. With `--agents <dir>` it also walks a real agents folder, which only a Mac with one can do.

It rides the existing `scripts-repo` project in the required `typecheck` job (listed in `scripts/repo-wide-suites.ts`); no workflow changes.

The price: one `git ls-files` and a read of a few thousand small doc files, under a second warm.

Revert or rework if it flags a doc that does not tell an agent to use the CLI more than once a month (tighten the patterns), or if the step's time in `typecheck` grows past 5 s.
