---
title: '@anthropic-ai/claude-agent-sdk changelog, 0.3.304 to 0.3.357, categorized'
date: 2026-12-23
type: implementation
status: active
tags: [claude-agent-sdk, runtime-upgrade, claude-code, changelog, model-aliases, permissions, mcp]
sources_count: 6
---

# @anthropic-ai/claude-agent-sdk Changelog: 0.3.304 → 0.3.357

**Generated**: 2026-12-23
**From**: 0.3.304 (published 2026-10-19), the pin on `origin/main` (`24520c7592`)
**To**: 0.3.357 (`latest`, published 2026-12-23T02:55Z; `next` points at the same version, so there is no pre-release channel ahead of it)
**Versions in range**: 47 published releases. Upstream `CHANGELOG.md` also carries parity-only blocks for 0.3.313, 0.3.320, 0.3.338, 0.3.342, 0.3.343 and 0.3.344, which were never published to npm. 0.3.315 and 0.3.324 are on npm with no GitHub release (both parity-only in `CHANGELOG.md`). Every GitHub release body matches its `CHANGELOG.md` block bullet for bullet.
**Companion**: [`impact-assessment.md`](./impact-assessment.md)

**Sources**

1. npm registry packument, `time` and `dist-tags`: https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk
2. GitHub releases API: https://api.github.com/repos/anthropics/claude-agent-sdk-typescript/releases
3. Upstream `CHANGELOG.md`: https://raw.githubusercontent.com/anthropics/claude-agent-sdk-typescript/main/CHANGELOG.md
4. Claude Code `CHANGELOG.md` for the parity releases 2.1.305 to 2.1.357 (model and binary changes live here, not in the SDK notes): https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md
5. Diff of `sdk.d.ts`, `sdk-tools.d.ts` and `package.json` in the two tarballs (`claude-agent-sdk-0.3.304.tgz`, `claude-agent-sdk-0.3.357.tgz` from the registry), plus `sdk.d.ts` / `sdk.mjs` bisects at 0.3.305 to 0.3.352 for the two silent changes below
6. Upstream issue #454: https://github.com/anthropics/claude-agent-sdk-typescript/issues/454

Not read: the platform binary (`claude-agent-sdk-darwin-arm64/claude`). The model alias table, per-model capabilities and the CLI-side couplings live there; the checks to run are listed in the impact assessment.

## Release timeline

| Version     | Published (UTC)  | Notes                                                                                           |
| ----------- | ---------------- | ----------------------------------------------------------------------------------------------- |
| 0.3.305     | 2026-10-20 19:29 | 4 items (`setMcpServers` same-name fix)                                                         |
| 0.3.306-310 | 10-21 to 10-23   | 0.3.307: 2 items; 0.3.309: 3 items (`extractFromBunfs` temp dir); rest parity only              |
| 0.3.311     | 2026-10-26 19:49 | `ModelUsage` cache split by lifetime; Node floor 18.14                                          |
| 0.3.312     | 2026-10-27 18:37 | auto mode settings typed; AskUserQuestion `unanswered`                                          |
| 0.3.314-316 | 10-30 to 10-31   | settings types, `prewarm()` on `/core`                                                          |
| 0.3.317     | 2026-11-03 00:02 | **hook `onFailure`**, `session_writes_lost`, `file_unchanged` removed from `FileReadOutput`     |
| 0.3.318     | 2026-11-03 21:55 | `credential_expires_at` on results                                                              |
| 0.3.319     | 2026-11-06 00:59 | MCP tasks (opt-in)                                                                              |
| 0.3.321     | 2026-11-09 19:03 | PreToolUse hook ordering fixes; **CLI 2.1.321 adds Fable 5.2 and retargets `fable`**            |
| 0.3.322     | 2026-11-10 01:57 | parity only                                                                                     |
| 0.3.323     | 2026-11-12 20:33 | permission check error now goes to `canUseTool`                                                 |
| 0.3.324     | 2026-11-13 18:47 | parity only                                                                                     |
| 0.3.325     | 2026-11-13 20:05 | deny rules now remove in-process MCP tools; sandbox auto-approve off; `hook_no_verdict`         |
| 0.3.326     | 2026-11-16 18:44 | `mcpServersDelivery: 'initialize'` added; argv delivery deprecated; **modelUsage scope widens** |
| 0.3.327     | 2026-11-17 20:35 | **Breaking**: unserializable options and non-array hooks refused                                |
| 0.3.328-331 | 11-18 to 11-23   | `onFailure` for `mcp_tool` hooks, idle-memory release, `settings` string must parse             |
| 0.3.332     | 2026-11-24 22:09 | **`setPermissionMode()` resolves `{ mode }`** (type break); auto mode mid-turn messages         |
| 0.3.333     | 2026-11-30 19:07 | **Breaking**: `mcpServersDelivery` default becomes `'initialize'`                               |
| 0.3.334-337 | 12-01 to 12-04   | auto-compact near 400K on 1M models; `Interrupt` hook; auto mode unchecked actions now error    |
| 0.3.339     | 2026-12-07 19:44 | `askWhenAutoModeCannotCheck`; **Linux transcript folder cut at 143 (silent, see Internal)**     |
| 0.3.340     | 2026-12-08 20:09 | **MCP SDK v1 peer deprecated**; `acceptEdits` no longer covers `mv`                             |
| 0.3.341     | 2026-12-09 18:21 | `customHeadersHelper`; one bad agent no longer drops all                                        |
| 0.3.345     | 2026-12-10 19:03 | `settingsDelivery`; `/testing` entry; hook input `model`                                        |
| 0.3.346-349 | 12-11 to 12-16   | **Breaking**: Bash routing to `canUseTool` (0.3.347); options copied at `query()` (0.3.349)     |
| 0.3.350-351 | 2026-12-16       | parity only                                                                                     |
| 0.3.352     | 2026-12-17 15:29 | `SESSION_NOT_FOUND`; `result` holds the whole final reply                                       |
| 0.3.353     | 2026-12-18 17:39 | `result` on fallback, `PreToolUse` deferral fixes                                               |
| 0.3.354     | 2026-12-21 18:19 | **CLI 2.1.354 adds Opus 5.6 and Sonnet 5.6 and retargets `opus`, `sonnet` and the default**     |
| 0.3.355-357 | 12-22 to 12-23   | parity only ("Bug fixes and reliability improvements" in Claude Code 2.1.355 to 2.1.357)        |

## Breaking Changes 🔴

### 0.3.333: `mcpServersDelivery` defaults to `'initialize'`

- "Changed the `mcpServersDelivery` default to `'initialize'`: apps that start their own Claude Code older than 2.1.326 with stdio, HTTP or SSE `mcpServers` must update it or set `'argv'`" (source 3).
  - **Affected API**: `Options.mcpServers`, `Options.pathToClaudeCodeExecutable`
  - **Migration**: none when the spawned binary is the version-matched one. Set `'argv'` only for an older binary.
- Related, 0.3.326: added the option, and "Deprecated sending `mcpServers` on Claude Code's command line (today's default, `'argv'`)". 0.3.349: "Changed a session that the SDK refuses, as when Claude Code is too old, to stop its process at once on macOS and Linux, and to abort `SpawnOptions.signal`" (source 3).

### 0.3.332: `Query.setPermissionMode()` resolves `{ mode }`

- "Changed `Query.setPermissionMode()` to resolve with `{ mode }`, the mode now in effect, or `undefined`; code that holds its promise as `Promise<void>` no longer compiles" (source 3).
  - **Affected API**: `Query.setPermissionMode` now returns `Promise<SDKControlSetPermissionModeResponse | undefined>`; new export `SDKControlSetPermissionModeResponse = { mode?: PermissionMode }`. The docblock adds: "Resolves with the permission mode now in effect, which is not always the mode asked for: record `mode`, not the argument" (source 5).
  - **Migration**: a fake or wrapper that implements the method as `Promise<void>` must return `{ mode }` or `undefined`.

### 0.3.327: options and hooks are validated

- "Breaking: Changed `query()`, `startup()` and `prewarm()` to refuse options that can't be sent to Claude Code, such as an agent with a circular or BigInt field. Fix the named option."
- "Breaking: Changed hook options to require arrays: a hook event's value and a matcher's `hooks`. A Set, generator, plain object, `true` or number is now refused." (source 3)
  - **Affected API**: `Options`, `Options.hooks`, `HookCallbackMatcher.hooks`
  - **Migration**: pass plain arrays and serializable values.

### 0.3.347: shell commands with shell syntax go to `canUseTool`

- "Changed (breaking) read-only or `acceptEdits` Bash commands with `$`, brackets, comments, assignments, newlines or non-ASCII letters to go to `canUseTool`; `dontAsk` or no callback denies them" (source 3).
  - **Affected API**: `canUseTool`, `permissionMode: 'acceptEdits' | 'dontAsk'`
  - **Migration**: behavioral. More approval prompts under `acceptEdits`; more refusals under `dontAsk`.
- Same release: "Changed the SDK to ignore a last line of Claude Code's output that has no newline; a custom `spawnClaudeCodeProcess` must end every line with one" (source 3).
- Same release: "Removed the `SendFeedbackInput` and `SendFeedbackOutput` types" from `sdk-tools.d.ts`.

### 0.3.346: prompt streams refuse control messages

- "Changed prompt streams and `Query.streamInput()` to refuse control messages with a `TypeError`, which ends a `query()`; `update_environment_variables` items are skipped with a process warning" (source 3).

### 0.3.349: options are copied at `query()`

- "Changed `query()`, `startup()` and `prewarm()` to copy the options a session is sent, such as `mcpServers`, `agents`, settings and tool lists: later changes to those objects are not sent" (source 3).
- "Changed `query()` to start no Claude Code process when `options.abortController` is already aborted; the query fails with the usual `AbortError`."
- "Changed sessions with `CLAUDE_CONFIG_DIR` set and `settingSources` without `'user'` to refuse messages from another config directory's sessions, unless `settings` has `crossSessionInbound: 'accept'`."

### Type removals in `sdk-tools.d.ts`

- 0.3.317: "Removed the `file_unchanged` variant of `FileReadOutput`; a repeated Read now returns the file content."
- 0.3.339: "Removed the unused `ClaudeDesignInput` and `ClaudeDesignOutput` types."
- 0.3.347: `SendFeedbackInput` / `SendFeedbackOutput` removed (above).
- `sdk.d.ts` removed no export; it added 30 (source 5).

### Model alias retargets (Claude Code parity releases, source 4)

These change which model and price a session gets with no code change. Exact per-provider targets must be read from the binary.

- **2.1.321 / SDK 0.3.321**: "Added Claude Fable 5.2 (`claude-fable-5-2`), now the default Fable model — 1M context, $8/$40 per Mtok with $0.20/Mtok cache reads". `fable` moves from `claude-fable-5-1`. "Changed saved Fable 5.1 model picks to move to `fable`".
- **2.1.354 / SDK 0.3.354**:
  - "Added Claude Opus 5.6 (`claude-opus-5-6`), now the default Opus model on most plans and providers — 1M context, $4/$20 per Mtok"
  - "Added Claude Sonnet 5.6 (`claude-sonnet-5-6`), now the default Sonnet model on most plans and providers — 1M context, $2/$10 per Mtok"
  - "Changed Opus 5.5 and Sonnet 5.5 picks saved to your account to move to 5.6 ... model IDs in settings stay."
  - "Changed effort to start at medium on Opus 5.6 and Sonnet 5.6: a level or auto-compact window you saved for Opus 5.5 or Sonnet 5.5 doesn't carry over."
  - "On Enterprise plans, Opus 5.6 and Sonnet 5.6 are off at first ... the default stays on Opus 5.5 for now."
  - "Changed the default Opus to one that requires data retention, unless your organization is confirmed for zero data retention with it; to stay on Opus 5.5, set `ANTHROPIC_DEFAULT_OPUS_MODEL`."
  - "Changed (breaking) `sonnet`: Sonnet 5.6 gives an error if `CLAUDE_CODE_EXTRA_BODY` sets thinking to `disabled` or `between_tools`."
  - SDK 0.3.354 itself: "Changed sessions on Google Cloud's Agent Platform that pass `fastMode` in `settings` to run fast on Opus 5.6, the new default, and bill at the fast mode price."
- `haiku`: no retarget named in range (still `claude-haiku-5-5` per the 0.3.304 notes).

## Deprecations 🟡

### 0.3.340: MCP SDK v1 peer

- "Deprecated the peer dependency `@modelcontextprotocol/sdk` (MCP SDK v1): a 0.3.x release, 7 days or more after this one, replaces it with `@modelcontextprotocol/server` `^2.3.0` (MCP SDK v2)"
- "Deprecated imports from `@modelcontextprotocol/sdk` in an app that does not declare it"
- "Deprecated the MCP SDK v1 server in `createSdkMcpServer().instance`: the release with the v2 peer makes it v2, with a new type. `createSdkMcpServer({ name, tools })` and `tool()` keep their arguments" (source 3)
  - **Current usage**: `createSdkMcpServer().instance` (v1 `McpServer`)
  - **Replacement**: the v2 server type, in a later 0.3.x
  - **Removal timeline**: not yet. 0.3.357 still declares `"@modelcontextprotocol/sdk": "^1.29.0"` as a peer (source 1).

### 0.3.326 and 0.3.345: argv delivery

- `mcpServers` on argv deprecated at 0.3.326; the default flipped at 0.3.333 (above).
- 0.3.345: "Deprecated leaving `settingsDelivery` unset: a future release defaults to `'initialize'`; apps on an older Claude Code must update or set `'argv'`." Covers inline `settings` and `sandbox` only.

### 0.3.345: non-user messages in a prompt stream

- "Deprecated passing `assistant` or `compact_boundary` messages to a `query()` prompt stream or `streamInput()`: they now warn, and a later release will refuse them. Use `resume` to continue a chat."

### 0.3.327: SDK servers inside an agent's `mcpServers`

- "Deprecated `createSdkMcpServer()` servers in an agent's `mcpServers`: ignored with a warning ... Move them to top-level `mcpServers`."

## New Features 🟢

Grouped by the area they touch. Version in brackets.

**Permissions and auto mode**

- `askWhenAutoModeCannotCheck` option: "where auto mode's safety check isn't available, actions go to `canUseTool` instead of being refused. Set it only if a person answers" [0.3.339].
- `auto_mode_unchecked` on `permission_denials` entries; `CanUseTool` options gain `autoModeUnchecked?: true` [0.3.337, source 5].
- `origin: { kind: 'human' }` on a user message: auto mode reads it "together with the question from Claude that it answers; set it only on text that a person typed" [0.3.337].
- `config` added to `PermissionDecisionClassification` [0.3.336].
- `autoMode`, `skipAutoPermissionPrompt`, `useAutoModeDuringPlan`, `permissions.disableAutoMode` typed in `Settings` [0.3.312].
- `permissions.blockWritesOutsideWorkingDirectories` [0.3.314], `blockReadsExemptPaths` [0.3.316], `workingDirectoriesExclude` [0.3.329], `webFetchAllowRulesSkipAsk` [0.3.345], `sandbox.allowNewRepositories` [0.3.346], `lockedEffortLevel` [0.3.340] in `Settings`.

**Hooks**

- `onFailure: 'continue' | 'block'` on `HookCallbackMatcher`: "With `"block"`, a hook that throws or returns invalid output blocks the action" (default `'continue'`), plus "a warning message in the stream when a hook callback fails" [0.3.317]; also on `mcp_tool` hooks in `Settings` [0.3.328].
- `system/informational` warning `hook_no_verdict` "when a `PreToolUse` hook can't run or answer, or times out, without refusing its tool call" [0.3.325]; `managed_hooks_not_loaded` [0.3.329]; `settings_not_in_effect` [0.3.330]; `managed_mcp_arrived` [0.3.326].
- New hook events `PreSkillShellCommand` [0.3.332] and `Interrupt` [0.3.335]; `HookEvent` and `HookInput` unions grew by two (source 5).
- `model` and `context_window` on `BaseHookInput` [0.3.345]; `attachments` on `UserPromptSubmitHookInput` [0.3.348].
- `tool_progress` heartbeat while a turn waits on long hooks (`tool_use_id` begins `hook-`) [0.3.323].

**MCP**

- `mcpServersDelivery: 'initialize'` [0.3.326]; `settingsDelivery: 'initialize'` [0.3.345].
- `McpServerProvenance.built_in?: true` on tool hook inputs, set when Claude Desktop or the VS Code extension says a server is its own (source 5).
- MCP tasks (`task_type: "mcp_task"`) behind `CLAUDE_AUTO_BACKGROUND_TASKS=1` [0.3.319, 0.3.347].

**Results, usage and accounts**

- `ModelUsage.cacheCreationEphemeral5mInputTokens` and `cacheCreationEphemeral1hInputTokens` [0.3.311].
- `credential_expires_at` on result messages ("when the stored claude.ai sign-in in use ends") [0.3.318], widened to Enterprise Admin Console sign-ins [0.3.347].
- `utilization_precise` on `get_usage` windows [0.3.335]; `recommendations` and `fix` on behavior windows [0.3.305].
- `usage_limit` (`rate_limit_type`, `resets_at`) on `SDKAPIRetryMessage` [0.3.348].
- `readUsageStats()` and `UsageStats*` types (exports, no changelog bullet; source 5).

**Sessions and messages**

- New `SDKMessage` member `SDKSessionWritesLostMessage` (`system/session_writes_lost`, `error_code: 'ENOSPC' | 'EDQUOT'`), "sent after the last result when a full disk or disk quota kept the CLI from saving the session transcript" [0.3.317]; sent only on exit 0 since 0.3.319.
- `archiveSession()`, `unarchiveSession()`, `archived` on `listSessions()` / `getSessionInfo()` [0.3.325].
- `code: 'SESSION_NOT_FOUND'` on errors from `renameSession()`, `tagSession()`, `deleteSession()` [0.3.352].
- `reason: "unfinished_at_resume"`, `task_type` [0.3.337] and `duration_ms` [0.3.334] on `task_notification`.
- `startup_failure_reason` values: `config_file_invalid` [0.3.318], `initialize_not_first` [0.3.317], `sandbox_required_unavailable` [0.3.314], `sideload_flags_disabled` [0.3.331], `resume_target_not_found`, `consumer_terms_*` [0.3.334].
- `refuseIfBusy` on `Query.reloadPlugins()` [0.3.325]; `managed_lock` on `plugin_errors` entries [0.3.325].
- `copyTranscriptForFork`, `copySubagentsForFork`, `SessionsWatch*`, `matchDeniedModels()` (alpha) [0.3.323], `loadRemoteControlHost` (exports; source 5).
- `@anthropic-ai/claude-agent-sdk/testing` (alpha) with `runSessionStoreConformance` [0.3.345].
- `customHeadersHelper` setting [0.3.341].
- `CLAUDE_CODE_ENABLE_BG_SHELL_PRESSURE_REAP` [0.3.340]; `CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME` [0.3.328]; `CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES` [0.3.323].
- Tool result additions: Grep/Glob `stoppedByMessage` [0.3.354], Read `notText` and notebook `part` [0.3.346], TaskUpdate `openBlockers` [0.3.353], Bash `gitOperation.pr.changed` and `tool_progress.description` [0.3.333].

## Bug Fixes 🔧

Only the fixes that touch surfaces DorkOS drives are listed; the rest are in source 3.

- 0.3.305: "Fixed servers set with `setMcpServers` being replaced later in the session by a same-named server from the user's own settings."
- 0.3.321: "Fixed `canUseTool` getting the app's own PreToolUse hook reason in `decisionReason` when another hook also asked"; "Fixed a PreToolUse hook's `ask` being lost when another hook's `defer` finished first"; "Fixed every hook being dropped when one event in the `hooks` option is set to `undefined`"; "Fixed `setMcpServers` closing a folder's `.mcp.json` or local-scope MCP server when passed an in-process server of the same name" (prewarm only).
- 0.3.323: "Changed what happens when a tool's permission check fails with an error after a `PreToolUse` hook allowed the call: it now goes to `canUseTool`, or is refused when there is no callback"; "Fixed `canUseTool` suggestions including a Bash allow rule for commands that write to sensitive paths such as `.git` or `.claude`".
- 0.3.325: "Fixed deny rules (`disallowedTools`, `permissions.deny`, `always_deny`) that name an in-process SDK MCP tool or its server ... leaving it in Claude's tool list and `system/init`"; "Fixed `supportedEffortLevels` in model info listing effort levels above the organization's effort cap".
- 0.3.326: "Fixed a tool call in a running turn reconnecting to an MCP server just removed with `setMcpServers()`, or reporting that it needs authentication; the call is now refused"; "Improved how secrets are masked in the `description` passed to `canUseTool`"; "Fixed a hook request that arrives while the SDK is still starting up being refused instead of answered".
- 0.3.326 then 0.3.327: SDK MCP JSON-RPC `id` went number → string → number again; 0.3.330 fixed the lost or swapped result over a reconnect (ids can reach 1,048,576+).
- 0.3.327: "Changed background retries for most MCP servers on other machines ... to go on for about a day after a drop, up from at most about 27 minutes."
- 0.3.329: "Changed the error when the macOS Keychain can't save a refreshed login: `error` is now `invalid_request`, not `authentication_failed`, and `api_error_status` is `null`, not 401."
- 0.3.331: "Fixed the Edit and Write tool results not reporting that `canUseTool` changed the text through `updatedInput`"; "Fixed `listSessions()` without a limit opening every transcript at once".
- 0.3.339: "Fixed a reply's partly streamed text being lost when the connection broke off ... the text is now kept as an assistant message marked `aborted: true`."
- 0.3.347: "Fixed `renameSession()` and `tagSession()` on a running session being undone when a large message or tool result followed"; "Fixed a firewall's or proxy's 403 starting with 'Failed to authenticate'; `error` is still `authentication_failed`".
- 0.3.349: `setMcpServers()` no longer ends the session for a bad `command` / `args` / `url`; a stdio server with no `args` starts; `forkSession()` keeps earlier messages after a very long one.
- 0.3.352: "Fixed `result` holding only the last text block of Claude's final reply, or nothing when the reply ended in thinking"; "Fixed resumed sessions losing their earlier conversation"; "Changed `setMcpServers()` to refuse an MCP server whose `type` is empty or null".
- 0.3.353: "Fixed `result` being empty when a reply switched to a fallback model partway through"; "Fixed `setMcpServers()` leaving an SDK MCP server's old tools after it was removed and added again while servers were still connecting"; "Fixed Claude being told that the user refused its tool calls when a `PreToolUse` callback couldn't run because the app had closed Claude Code's input"; "Fixed `interrupt()` not ending a running Bash command after a message had interrupted the turn".
- 0.3.354: "Fixed `query()` ending before a background subagent that had just been woken could report"; "Fixed `forkSession` dropping skill instructions and the active `/goal`"; "Fixed prompt cache misses caused by a chart hint in the system prompt"; "Reverted letting `SubagentStop` hooks block structured output (added in 0.3.353)".

Behavior changes listed as `Changed` upstream, not breaking but visible:

- 0.3.325: "sandboxed Bash commands are no longer auto-approved unless `autoAllowBashIfSandboxed: true`"; "read-only git commands in a repository that isn't the working directory's ... go through the permission flow".
- 0.3.332: "Fixed auto mode missing mid-turn user messages where feature flags aren't fetched ... They count as the user's: mark other text `isSynthetic: true`."
- 0.3.334: "Changed auto-compact's per-model default to near 400K on most current 1M models (rolling out ...); to keep 1M, set a model's `autoCompactWindow` under `modelSettings`."
- 0.3.337: "Changed a run with an action that auto mode could not check to end with `is_error: true` and throw; `CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR=1` opts out."
- 0.3.340: "Changed the `acceptEdits` permission mode to no longer cover `mv`."
- 0.3.341: "Changed `plugin_errors` in the init message to also list managed plugins that are missing ... so a check on it can newly fail."
- 0.3.345: tool calls written after `AskUserQuestion` in the same reply get a skipped result once it is answered.
- 0.3.346: `supportedCommands()` and `slash_commands` order: most used built-ins first.
- 0.3.349: "Changed `promptSuggestions` to send fewer suggestions after 8 turns in a row with no action by the user."
- 0.3.354: "Changed `persistSession: false` to remove a background task's `output_file` when the Claude Code process exits normally."

## Performance ⚡

- 0.3.311: background start-up work waits for the first model request (about 10 s at most) when the first message arrives during start-up.
- 0.3.321: "Improved `resume` and `continue` on the bundled Claude Code binary: `initialize` is read during boot."
- 0.3.326: the first turn after `SpareProcess.claim()` no longer waits up to 500 ms for deferred stdio MCP servers.
- 0.3.329: "Improved memory use of idle SDK sessions: after 30 seconds idle, large tool result data that no model request reads is released"; memory growth fix with `--replay-user-messages`.
- 0.3.354: prompt cache misses after restart fixed (above).

## Internal ⚪

- 0.3.309: `extractFromBunfs()` extracts to a per-user temp directory and reuses a file only when its bytes match.
- 0.3.311: Node.js floor 18.0.0 → 18.14.0 (`engines.node` is `>=18.14.0` at 0.3.357; source 1).
- 0.3.339 (silent in the SDK notes; Claude Code 2.1.339 says "Fixed conversations not being saved on encrypted Linux home folders when the project path is long"): the transcript folder name gains a second, Linux-only cut. `sdk.mjs` at 0.3.357 wraps the old slug in a function that, when the platform is `linux`, the run is not `--session-mirror`, and creating a 144-character name in the projects folder fails with `ENAMETOOLONG`, cuts a slug over 143 characters to 143 with `-` plus the first 16 hex characters of a SHA-256 of the original path. The 200-character cut, the `(t<<5)-t+e.charCodeAt(n)|0` hash and `.replace(/[^a-zA-Z0-9]/g,"-")` are unchanged. Absent at 0.3.337, present at 0.3.339 (source 5). The `CLAUDE_CODE_PROJECT_DIR_NAME` override (used when `CLAUDE_CONFIG_DIR` is set) already existed at 0.3.304.
- Claude Code 2.1.339: "Changed the binaries for every platform to be compiled ahead of time ... on Linux and macOS need a stack limit of at least 540 KB"; "Linux: ... it may fail to start with `vm.overcommit_memory=2`, at some `ulimit -d` values under 7 GB, or as x64 under Rosetta with its cache on" (source 4).
- 0.3.326 (silent): the `modelUsage` and `total_cost_usd` docblocks widen their scope. `modelUsage` now says "Auto mode's permission classifier calls are included where they are billed (not on Pro, Max or Team plans ...), and so is a call stopped or cut mid-response, with its output tokens estimated from what had streamed". The lifecycle sentences (running totals across warm turns, carried across resume or fork, reset by `/clear`) are word for word the same. Absent at 0.3.325, present at 0.3.326 (source 5).
- Bundled zod in `sdk.mjs` is still `4.6.2` at 0.3.357, as at 0.3.304; `CLAUDE_SDK_MCP_TOOL_SCHEMA_UNCONVERTIBLE` still present. Issue #454 is still OPEN, last updated 2026-09-23, no new comments (source 6). No changelog entry mentions tool schema conversion.
- `optionalDependencies` still list the same eight platform packages (no `-android`); `peerDependencies` unchanged (`zod ^4.0.0`, `@anthropic-ai/sdk >=0.93.0`, `@modelcontextprotocol/sdk ^1.29.0`) (source 1).
- The bundle splits `core.mjs` into many `core-*.mjs` chunks at 0.3.357 (source 5). Cite strings, not chunk names.
- 0.3.355 to 0.3.357 and 18 other releases: "Updated to parity with Claude Code" only.
