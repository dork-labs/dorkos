# Turn context blocks

Every turn DorkOS starts sends the agent its words with a stack of context blocks in front of them: `<git_status>`, `<room_context>`, `<accounts_access>` and so on. The order of that stack is a **contract**. Hooks, shell guards and tools outside this repo read a turn's first message by its blocks, so a quiet change breaks them. In November, Marketing's posting guard expected `<accounts_access>` first, found `<git_status>` ahead of it, and refused every scheduled run for two weeks (DOR-5656).

Change the order only with this file, its test, and a line in the change log at the bottom.

## The order

Blocks appear in this order. Any block can be missing; the ones present never swap.

| #   | Block                | Present when                                                                                                                   | Added by                                                   |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| 1   | `<git_status>`       | the working folder is a git repo                                                                                               | `assembleAdditionalContext`                                |
| 2   | `<ui_state>`         | a person's window sent its state                                                                                               | `assembleAdditionalContext`                                |
| 3   | `<queue_note>`       | the message was written while the agent was still answering the last one                                                       | `assembleAdditionalContext`                                |
| 4   | `<room_context>`     | a room started the turn                                                                                                        | `assembleAdditionalContext`                                |
| 5   | `<seed_context>`     | the caller attached background                                                                                                 | `assembleAdditionalContext`                                |
| 6   | `<approval_verdict>` | a late answer to an approval is being delivered                                                                                | `assembleAdditionalContext`                                |
| 7   | `<direct_notes>`     | the chat is an agent's Direct chat and messages reached it between turns                                                       | `assembleAdditionalContext`                                |
| 8   | `<staged_context>`   | context was staged for this turn                                                                                               | `triggerTurn` (spliced in after 1-7)                       |
| 9   | the session's notes  | owed, in this order: `<context_warning>`, `<turn_cutoff>`, `<timers_stopped>` / `<background_stopped>`, `<new_since_last_run>` | `dispatchContext.takeNotes`                                |
| 10  | `<doc_events>`       | a page's events started a protected turn                                                                                       | `protectedLaunch.carryOf`                                  |
| 11  | `<accounts_access>`  | the turn has connected-app tools and an agent (on Claude Code, also: the words don't start with `/`)                           | each runtime, appended last (Claude Code, Codex, OpenCode) |
| 12  | `<relay_context>`    | a relay message started the turn                                                                                               | `@dorkos/relay`, inside the words themselves               |
|     | the words            | always                                                                                                                         |                                                            |

Rows 1-7 are `ASSEMBLED_CONTEXT_ORDER` in `apps/server/src/services/session/context-assembler.ts`; the assembler sorts by it. `<env>` and the agent's identity go in the system prompt, not this stack.

**A scheduled run** usually gets `<git_status>` (if its folder is a repo), any owed notes, then `<accounts_access>`, then the task's prompt. A guard that reads it must accept `<git_status>` first: a run in a repo always has one.

**Codex** puts its system-prompt text ahead of the stack, since it has no separate system prompt. **OpenCode** puts a package command's attachment note ahead of the stack (`opencode/tool-turn/prompt.ts`). The stack's own order is the same in every runtime.

## A folder that isn't a git repo

It gets no `<git_status>` block at all. Before DOR-5656 it got `<git_status>Is git repo: false</git_status>`, which told the agent nothing and put a block ahead of `<accounts_access>` that guards didn't expect.

## The test

The "first message block order" tests in `apps/server/src/services/session/__tests__/context-assembler.test.ts` pin rows 1-7, the no-repo rule, and `<accounts_access>` coming after them. They fail if the order changes.

## Change log

Newest first. Anyone who reads first messages from outside DorkOS should watch this list.

- **2026-12-05 (DOR-5656):** the order above is now pinned by a test. A folder that isn't a git repo no longer gets a `<git_status>` block.
