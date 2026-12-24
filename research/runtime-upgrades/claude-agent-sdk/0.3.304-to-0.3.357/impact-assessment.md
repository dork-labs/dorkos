---
title: 'Impact assessment: @anthropic-ai/claude-agent-sdk 0.3.304 to 0.3.357'
date: 2026-12-23
type: implementation
status: active
tags: [claude-agent-sdk, runtime-upgrade, impact-assessment, permissions, mcp, model-aliases, hooks]
sources_count: 6
---

# Impact Assessment: @anthropic-ai/claude-agent-sdk 0.3.304 → 0.3.357

**Generated**: 2026-12-23 (read-only analysis of the `upkeep-1a-runtime-sdks` worktree, base `origin/main` `24520c7592`; the seven pin sites already read `0.3.357` there, uncommitted)
**Codebase root**: `apps/server/src/services/runtimes/claude-code/` (paths below are relative to it unless they start with `apps/`, `packages/` or `scripts/`)
**Abstraction boundary**: `AgentRuntime` interface
**Related ADRs**: 0089, 0143, 0239, 0240, 0261
**Companion**: [`changelog.md`](./changelog.md) (sources are numbered there; "source 3" is upstream `CHANGELOG.md`, "source 4" the Claude Code `CHANGELOG.md`, "source 5" the tarball diff)

Not done here: anything that needs the installed platform binary, a build, a typecheck or a test run. Those checks are listed at the end.

## Summary

| Category                         | Count | Action required                                                                                                     |
| -------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------- |
| Breaking, compile                | 1     | `setPermissionMode` return type: one test fake expected to fail typecheck                                           |
| Breaking, behavioral, act        | 3     | Model alias retargets (name in PR); Bash routing to `canUseTool`; transcript-folder slug drift on Linux (follow-up) |
| Breaking, behavioral, no action  | 6     | `mcpServersDelivery` default, option and hook validation, options copied, prompt stream refusal, type removals      |
| Deprecations                     | 1     | MCP SDK v1 `createSdkMcpServer().instance`: plan a follow-up, nothing to do at 0.3.357                              |
| Security-relevant (read-through) | 5     | Hook `onFailure`, auto mode message origin, unchecked actions, provenance doc widening, revocation fixes            |
| Features (high)                  | 2     | Recommend adopt (follow-ups)                                                                                        |
| Features (medium)                | 6     | Consider                                                                                                            |
| Bug fixes (relevant)             | 8     | Auto-resolved                                                                                                       |

**Overall upgrade risk: MEDIUM.** No export DorkOS imports was removed, `Options` gained only optional fields, and the `SDKMessage` union gained one member that the system mapper's catch-all already absorbs. The medium part is silent behavior: `opus`, `sonnet`, `fable` and the default model now name different models at different prices, auto mode errors where it used to refuse, and shell commands DorkOS let through under `acceptEdits` now ask.

**Estimated effort**: the bump is the 7-site pin edit (already in the worktree) plus lockfile, plus a one-method fix to a test fake: under 30 minutes. The binary re-observations and a live smoke turn: 1 to 2 hours.

## Files that must change

| #   | File                                                                       | Change                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1-7 | the seven pin sites named in `runtime-deps.json` `upgrade_notes`           | `0.3.304` → `0.3.357` (all seven already read `0.3.357` in the worktree)                                                                                                                                                         |
| 8   | `pnpm-lock.yaml`                                                           | regenerate                                                                                                                                                                                                                       |
| 9   | `sessions/__tests__/fake-pump-query.ts` (`FakeQuery implements PumpQuery`) | `setPermissionMode(mode: string): Promise<void>` no longer satisfies `Pick<Query, 'setPermissionMode'>` (now `Promise<SDKControlSetPermissionModeResponse \| undefined>`). Resolve `{ mode }`. Expected, confirm with typecheck. |
| 10  | `.claude/config/runtime-deps.json`                                         | refresh `upgrade_notes` (alias table, #454 still open, `onFailure`, slug drift) and `non_import_couplings` stamps                                                                                                                |

`sessions/__tests__/fake-persistent-cli.ts` (`FakeCliProcess.setPermissionMode(): Promise<void>`) and `apps/server/src/services/core/runtime-seam/__tests__/prepared-settings-write.test.ts` (`warmOwner`) also return `Promise<void>`, but both reach a `Query` slot through `vi.fn()` or `as unknown as`, so they should still compile. The typecheck decides.

## Breaking Changes: Detailed Impact

### 1. `Query.setPermissionMode()` resolves `{ mode }` (0.3.332)

- **What changed**: return type `Promise<void>` → `Promise<SDKControlSetPermissionModeResponse | undefined>`. The docblock: "Resolves with the permission mode now in effect, which is not always the mode asked for: record `mode`, not the argument."
- **Production callers**: `sessions/settings/live-permission-update.ts` (`query.setPermissionMode(liveMode …)` inside `awaitControlAck`) and `sessions/launch-live-settings.ts` (`case 'permissionMode'`). Both pass the promise to `awaitControlAck(request: () => Promise<unknown>, …)` in `sessions/bounded-control.ts`, so they compile. `sessions/session-pump-contract.ts` `PumpControlQuery` picks the method by name and follows the new type.
- **Test fake**: `sessions/__tests__/fake-pump-query.ts` `FakeQuery` (see table, row 9).
- **Effort**: trivial.
- **ADR conflicts**: none. ADR-0261 (best-effort live permission updates) is unaffected; see adoption A2 for the honesty gap this exposes.

### 2. `mcpServersDelivery` default `'initialize'` (0.3.333)

- **What changed**: stdio, HTTP or SSE servers in `Options.mcpServers` now go in the initialize request, and a Claude Code older than 2.1.326 is refused at start (0.3.349 stops it at once).
- **DorkOS**: `sdk/launch-query.ts` `launchQuery` already passes only in-process `sdk` servers in `options.mcpServers` (`commandLineServers`) and hands every external server over stdin with `live.setMcpServers(handover)`. So no stdio, HTTP or SSE server rides the option, and the flip does not reach DorkOS through `mcpServers`.
- **Where an old binary could still be spawned**: `sdk/sdk-utils.ts` `resolveClaudeCliPath` falls back to a `claude` on PATH (`findClaudeOnPath`) after the env path, the bundled binary and the provisioned one. DorkOS already sends `pluginDelivery: 'initialize'` (`messaging/launch-resolver.ts`), so that fallback already needs a recent Claude Code. No new exposure.
- **Effort**: none. Keep the handover: it is also what makes revocation work, since 0.3.357's `setMcpServers` doc says a stdio/sse/http server passed in `mcpServers` "does not disconnect" when a later call leaves it out, "unless an earlier call to this method named that server".

### 3. Option and hook validation (0.3.327)

- **DorkOS**: every hook matcher DorkOS builds passes `hooks: [ … ]` arrays (`audit-tool-hooks.ts`, `mcp-tools/helper-calls.ts`, the `tool-gate/*` and `shell-guard/*` matchers). DorkOS passes no `agents` option. No circular or BigInt option found. **No action.**

### 4. Shell commands with shell syntax go to `canUseTool` (0.3.347), `mv` leaves `acceptEdits` (0.3.340), read-only git in other repos asks (0.3.325)

- **DorkOS**: `turn-permission.ts` maps DorkOS modes onto `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions` and `dontAsk`; `messaging/interactive-handlers.ts` is the `canUseTool` that raises approval cards.
- **Effect**: under `acceptEdits`, commands such as `ls $HOME`, `cat a[1].txt`, `grep x # note` or a multi-line command now raise a card where the CLI used to allow them; under `dontAsk` they are refused. `account-probe.ts` and `one-shot/one-shot-completion.ts` run tool-less probes and are not affected.
- **Effort**: none in code. Name it in the PR and the release note ("more approval prompts in Accept edits"). Watch the auto-allow stats for a jump.

### 5. Options copied at `query()` (0.3.349), prompt streams refuse control messages (0.3.346)

- **DorkOS**: options are built and mutated before launch (`folder-settings/launch-folder-config.ts` `leaveOutFolderSettings`, `messaging/launch-resolver.ts`), and live changes go through `setModel` / `setPermissionMode` / `setMcpServers` / `reloadPlugins` / `applyFlagSettings`. No code found that relies on mutating an `Options` object after `query()`. The held prompt stream (`sdk/sdk-utils.ts` `userMessage`, `HeldPromptMessage`) yields only `type: 'user'` messages; no `assistant`, `compact_boundary` or control item is pushed (also clears the 0.3.345 deprecation). **No action.**

### 6. Custom spawn must end lines with a newline (0.3.347)

- **DorkOS**: `sessions/tracked-spawn.ts` `createTrackedSpawn` wraps `child_process.spawn` and hands the child's own stdout through. **No action.**

### 7. Type removals in `sdk-tools.d.ts`

- `FileReadOutput` `file_unchanged`, `ClaudeDesignInput/Output`, `SendFeedbackInput/Output`: no reference anywhere in the repo. **No action.**

### 8. Model alias retargets (Claude Code 2.1.321 and 2.1.354; source 4)

| Alias     | 0.3.304 (from the last run) | 0.3.357 (from the Claude Code notes; confirm in the binary)             | List price per Mtok (notes) |
| --------- | --------------------------- | ----------------------------------------------------------------------- | --------------------------- |
| `opus`    | `claude-opus-5-5`           | **`claude-opus-5-6`** ("most plans and providers")                      | $4 / $20                    |
| `sonnet`  | `claude-sonnet-5-5`         | **`claude-sonnet-5-6`**                                                 | $2 / $10                    |
| `fable`   | `claude-fable-5-1`          | **`claude-fable-5-2`** (0.3.321)                                        | $8 / $40, cache read $0.20  |
| `haiku`   | `claude-haiku-5-5`          | no retarget named                                                       | —                           |
| `default` | per account tier            | "Opus 5.6, the new default" (SDK 0.3.354); Enterprise stays on Opus 5.5 | —                           |

- **What else moves with it**: "effort to start at medium on Opus 5.6 and Sonnet 5.6"; "a level or auto-compact window you saved for Opus 5.5 or Sonnet 5.5 doesn't carry over"; the default Opus "requires data retention, unless your organization is confirmed for zero data retention with it".
- **DorkOS**: models are listed by alias (`messaging/runtime-cache.ts` `supportedModels()`; family heuristic `includes('opus')` → `flagship`, `includes('sonnet')` → `balanced`), so every chat or agent on `opus`, `sonnet`, `fable` or the default changes model on its first launch after the bump. Moving `CLAUDE_SDK_VERSION` (`tooling/provision.ts`) is what drops the on-disk model cache.
- **Thinking off**: `messaging/thinking-config.ts` `resolveThinkingOptions` sends `thinking: { type: 'disabled' }` for "None" on adaptive models. Claude Code 2.1.354: "Changed (breaking) `sonnet`: Sonnet 5.6 gives an error if `CLAUDE_CODE_EXTRA_BODY` sets thinking to `disabled` or `between_tools`". DorkOS does not set `CLAUDE_CODE_EXTRA_BODY`, and the 0.3.304 run found the CLI turns `disabled` into adaptive thinking on models that carry `rejects_disabled_thinking`. Whether both 5.6 models carry it, and whether `Options.thinking` disabled errors or degrades, needs the binary (check B2) and one live "None" turn on `sonnet`.
- **Outside the adapter, low**: `scripts/agent-hours/prices.ts` `MODEL_PRICES` prices by longest prefix, so `claude-opus-5-6` would take the `claude-opus-5` row ($5/$25, listed $4/$20) and `claude-fable-5-2` the `claude-fable-5` row ($10/$50, listed $8/$40). `packages/shared/src/telemetry-model-id.ts` shapes match `-5-6` already.
- **Effort**: none in the adapter. Name every retarget in the PR body. Optional: add `claude-opus-5-6` and `claude-fable-5-2` rows to `scripts/agent-hours/prices.ts`.

### 9. Transcript folder slug drift on Linux (0.3.339, silent)

- **What changed**: see the changelog's Internal section. On Linux, when the projects folder refuses a 144-character name (`ENAMETOOLONG`, as on encrypted home folders), a slug over 143 characters is cut to 143 with a SHA-256 suffix.
- **DorkOS**: `sessions/project-slug.ts` mirrors only the 200-character cut (`PROJECT_SLUG_MAX_LENGTH = 200`). On such a Linux folder with a long project path, DorkOS looks in a folder that does not exist and a saved chat cold-starts (the DOR-782 failure). macOS, Windows and normal Linux filesystems are unchanged.
- **Effort**: small (mirror the probe and the cut, plus a test). Recommend a follow-up ticket, not a bump blocker. Update the module's re-check stamp either way.

## Deprecation Migrations

### MCP SDK v1 server in `createSdkMcpServer().instance` (0.3.340)

- **Current usage**: `mcp-tools/index.ts` passes `server.instance` to `registerInSessionTools(...)` and `tools.registerResources(server.instance)`; `mcp-tools/types.ts` and `mcp-tools/index.ts` import `McpServer`, `CallToolResult` and `ToolAnnotations` from `@modelcontextprotocol/sdk`; `sessions/launch-fingerprint.ts` reads `config.instance` to digest the tool surface. 19 test files import from `@modelcontextprotocol/sdk`.
- **Already satisfied**: `apps/server/package.json` declares `@modelcontextprotocol/sdk` `1.32.0` itself (the second 0.3.340 deprecation).
- **Replacement**: `@modelcontextprotocol/server` `^2.3.0`, in a later 0.3.x. 0.3.357 still peers on v1, so nothing breaks now.
- **Effort**: moderate to significant, at the release that switches the peer. Recommend a separate spec now, so the bump that carries the v2 peer is not also the one that discovers it.

## Security-relevant changes (for Security's read)

### S1. Hooks fail open by default; `onFailure: 'block'` closes them (0.3.317)

- Upstream: a hook that throws or returns invalid output is "reported in a warning message and the action goes ahead" unless the matcher sets `onFailure: 'block'`. With `'block'`, "the query fails at startup on a Claude Code that does not support the option".
- **DorkOS**: none of its matchers set `onFailure`. The deny-type guards are `shell-guard/shell-guard-launch.ts`, `tool-gate/browser-tool-deny.ts`, `tool-gate/managed-server-deny.ts`, `tool-gate/protected-file-hook.ts`, `tool-gate/dev-link-hook.ts`, `tool-gate/own-extensions-hook.ts`, `tool-gate/outside-text-hook.ts`, `tool-gate/held-turn-hook.ts`, `tool-gate/never-ask-hook.ts`. Some catch internally and deny; a throw outside those catches lets the call run. `canUseTool` remains the main gate and is not covered by `onFailure`.
- **Recommendation**: adopt `onFailure: 'block'` on the deny-type guards (adoption A1). The related `hook_no_verdict` informational (0.3.325) is not handled anywhere (`sdk/event-mappers/system-event-mapper.ts` logs it as unhandled).

### S2. Auto mode now counts unmarked user messages as the person's (0.3.332, 0.3.337)

- Upstream: auto mode's mid-turn user messages "count as the user's: mark other text `isSynthetic: true`"; a message "sent with `origin: { kind: 'human' }`" is read with the question it answers, "set it only on text that a person typed". 0.3.347 adds to the `classifierContext` docblock: "The API's server-side check doesn't receive it. To pass on what a person typed, send it as a user message with origin {kind:'human'}."
- **DorkOS**: the only production `SDKUserMessage` builder, `sdk/sdk-utils.ts` `userMessage`, sets neither `origin` nor `isSynthetic`. `sessions/transcript-parser.ts` notes that relay messages "and room posts by other agents all arrive as `type: 'user'`". So in `auto` mode a room post, a relayed channel message or another agent's message reaches the classifier as the person's words, and can meet a consent bar a person's turn would meet. `messaging/classifier-context.ts` (PostToolUse `classifierContext`) has no effect where the API-side check runs.
- **Note**: AGENTS.md's trust model says agents run at the owner's level "whatever the message's origin", so this may be intended. It is Security's call. The fix, if wanted, is to stamp `origin` (`human`, `channel` or `peer`) or `isSynthetic` in `userMessage` from the origin DorkOS already computes (`sessions/classify-origin.ts`).

### S3. Auto mode unchecked actions now end the run (0.3.337) and can be routed to a person (0.3.339)

- "Changed a run with an action that auto mode could not check to end with `is_error: true` and throw; `CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR=1` opts out." `askWhenAutoModeCannotCheck: true` sends such actions to `canUseTool` instead, "only if a person answers".
- **DorkOS**: `messaging/permission-mode-guard.ts` sends `auto` only on models that report support. When the safety check is unavailable (outage, a provider without it), an `auto` turn that used to have an action refused now fails. Nothing in the adapter reads `auto_mode_unchecked` or `autoModeUnchecked`. See adoption B1.

### S4. MCP provenance: `source: 'sdk'` is no longer host-only in every case

- 0.3.357 `McpServerStatus.source` doc: "sdk (an in-process server the SDK host registered — only the host can register one, but for the `apps` or `client-apps-…` server of a Remote Control client)". New `McpServerProvenance.built_in?: true` (Desktop or VS Code says the server is its own).
- **DorkOS**: `mcp-tools/tool-exposure.ts` `isHostServedOrUnattributed` trusts `source === 'sdk'` alone. Its callers (`tool-gate/auto-allow.ts`, `messaging/interactive-handlers.ts`, `messaging/classifier-context.ts`) also require a DorkOS tool name (`mcp__dorkos__…` in `DORKOS_AGENT_TOOLS` or the read-only set), and a Remote Control client's `apps` server carries other names. No Remote Control use was found in the adapter. **No exposure found**, but the docblock's "`source: 'sdk'` cannot be forged" is now incomplete. Optional hardening: also check `provenance.name === DORKOS_MCP_SERVER_NAME`.

### S5. Revocation and permission fixes that help DorkOS (auto-resolved)

- 0.3.326: a call in a running turn no longer reconnects to a server just removed with `setMcpServers()`; it is refused. This tightens `services/mesh/mcp-revocation.ts` (outside the adapter), whose timing must be re-observed on every bump anyway.
- 0.3.305: `setMcpServers` servers are no longer replaced later by a same-named server from the user's own settings.
- 0.3.323: a permission check that errors after a `PreToolUse` allow now goes to `canUseTool` or is refused.
- 0.3.325: deny rules naming an in-process SDK MCP tool now remove it from the tool list.
- 0.3.326: better secret masking in the `description` passed to `canUseTool`.
- 0.3.327 (watch): remote MCP servers are retried for about a day after a drop, up from about 27 minutes. A revoked server DorkOS has removed with `setMcpServers` is not retried; one it has not removed is.

## modelUsage / total_cost_usd lifecycle

- **Lifecycle unchanged**: running totals across warm turns, carried across resume or fork, reset by `/clear`. The sentences are word for word the same at 0.3.357.
- **Scope widened at 0.3.326 (silent)**: `modelUsage` and `total_cost_usd` now include auto mode classifier calls "where they are billed" and calls "stopped or cut mid-response, with its output tokens estimated". Per-turn figures from `sdk/turn-usage.ts` (`readModelUsageTotals`, the per-session ledger) can rise in `auto` mode on per-token billing, and after an interrupt. No code change; worth one line in the PR.
- **New fields not read**: `cacheCreationEphemeral5mInputTokens` / `cacheCreationEphemeral1hInputTokens` (0.3.311). `readModelUsageTotals` copies a fixed field list, so they are dropped. See adoption B2.

## Zod / tool schema issue #454

- Upstream issue #454 is still OPEN, last updated 2026-09-23, with no comments since (source 6). No changelog entry in range touches tool schema conversion.
- The zod bundled in `sdk.mjs` is still `4.6.2` at 0.3.357 (same as 0.3.304); `CLAUDE_SDK_MCP_TOOL_SCHEMA_UNCONVERTIBLE` is still there. The app's zod is `^4.6.6` (`apps/server/package.json`).
- **Recommendation**: keep the `z.object({}).catchall(...)` swap in `mcp-tools/tool-exposure.ts`. The revert condition in the upgrade notes (one live `tools/list` through a real turn, plus a check that the API accepts the `$ref` form) is unchanged; nothing in this range makes it easier or harder.

## Recommended Feature Adoptions

### A1. `onFailure: 'block'` on DorkOS's deny-type hook matchers (Relevance: High)

- **Value**: a guard that throws stops the call instead of letting it run (S1).
- **Effort**: trivial per matcher (one field), plus one test per guard that a throwing hook blocks. Judge each guard; an audit or note hook (`audit-tool-hooks.ts`, `tool-gate/extension-write-note.ts`, `tool-gate/load-gate-hook.ts`) should stay `'continue'`.
- **Dependency**: the spawned Claude Code must support it, or the query fails at start. True for the bundled and provisioned binaries; a stale `claude` on PATH would fail.

### A2. Record the mode `setPermissionMode` reports (Relevance: High)

- **Value**: DOR-1435 already insists the UI must not report a mode as in force when it is not. The CLI now says which mode it actually applied. `sessions/settings/live-permission-update.ts` and `sessions/launch-live-settings.ts` could compare `ack.mode` with `liveMode` and treat a mismatch like a non-ack.
- **Effort**: trivial to moderate (`awaitControlAck` returns `'acked'` and drops the value today).

### Medium relevance

- **B1. `askWhenAutoModeCannotCheck`** for interactive chats only (never scheduled or unattended runs), so an unchecked action becomes a card instead of a failed turn (S3). Trivial passthrough in `messaging/launch-resolver.ts`; the "who answers" choice is the work.
- **B2. Cache-write split by lifetime** in `sdk/turn-usage.ts` `ModelUsageTotals`: 1-hour writes bill at 2× input, 5-minute at 1.25×, so collapsing them understates cost. Trivial.
- **B3. `credential_expires_at`** on results (0.3.318) to warn before a Claude sign-in ends. Moderate (accounts UI).
- **B4. `session_writes_lost`** (0.3.317): tell the person a chat was not saved because the disk is full. Trivial mapper entry plus copy.
- **B5. Surface `system/informational` tags** `hook_no_verdict`, `settings_not_in_effect`, `managed_hooks_not_loaded` in the audit trail. Trivial to moderate.
- **B6. `SESSION_NOT_FOUND`** (0.3.352) on `renameSession()` errors in `claude-code-runtime.ts` `renameSession`, to answer 404 instead of a generic error. Trivial.

Low or none: `archiveSession()`, `Interrupt` / `PreSkillShellCommand` hooks, `/testing` entry (`sessionStore` option not used), MCP tasks, `customHeadersHelper`, `settingsDelivery` (DorkOS passes no inline `settings` or `sandbox`), browser SDK changes.

## Bug Fixes Resolving Known Issues

- 0.3.352 and 0.3.353: `result` holds the whole final reply and is no longer empty after a fallback switch. `one-shot/one-shot-completion.ts` reads `message.result`; it gets the full text now.
- 0.3.339: a broken stream keeps its partial text as an `aborted: true` assistant message. DorkOS does not read `aborted` yet; a truncated reply now shows instead of vanishing.
- 0.3.347: `renameSession()` on a running session is no longer undone by a large message.
- 0.3.349: `setMcpServers()` no longer ends the session for one bad server, and starts a stdio server with no `args` (`mcp-server-config.ts` `toSdkMcpServerConfig` passes `args` as given).
- 0.3.353: `setMcpServers()` no longer leaves an SDK server's old tools after remove and re-add while connecting (the live `mcpServers` pin in `sessions/launch-live-settings.ts`).
- 0.3.329: Keychain save failure is `invalid_request`, not `authentication_failed`. `sdk/sdk-error-mapping.ts` then shows its `invalid_request` copy instead of the sign-in sentence. Acceptable.
- 0.3.325: `supportedEffortLevels` respects the organization's cap (`messaging/runtime-cache.ts` model rows).
- 0.3.354: prompt cache misses after restart fixed (cost).

## Other behavior to name in the PR

- Auto-compact near 400K on most 1M models (0.3.334, rolling out). The context meter fills toward compaction sooner.
- `promptSuggestions` (set in `messaging/launch-resolver.ts`) sends fewer after 8 idle turns (0.3.349).
- `plugin_errors` can list managed plugins not yet installed (0.3.341). DorkOS only comments on it (`messaging/launch-resolver.ts`).
- Claude Code 2.1.339 binaries: stack of at least 540 KB, and on Linux may fail with `vm.overcommit_memory=2`, some `ulimit -d` under 7 GB, or x64 under Rosetta. Matters for Linux containers and CI's test-binary job.

## Non-import couplings, re-checked statically

| Coupling                                                    | Result at 0.3.357                                                                                         |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `sessions/project-slug.ts` slug mirror                      | sanitizer, hash body and 200 cut unchanged; **new Linux 143 cut not mirrored** (breaking 9)               |
| `messaging/plugin-activation.ts` vs `SdkPluginConfig`       | `SdkPluginConfig` unchanged (whitespace only in the diff)                                                 |
| `sdk/sdk-utils.ts` platform package names                   | same eight `optionalDependencies`                                                                         |
| `services/mesh/mcp-revocation.ts`                           | `McpServerStatus.status` union unchanged; 0.3.326 refusal fix and 0.3.327 day-long retry (S5); re-observe |
| `sdk/sdk-error-mapping.ts` abort predicate                  | binary only (check B4)                                                                                    |
| `packages/skills/src/shell-commands.ts` regex literals      | binary only (check B5)                                                                                    |
| `packages/shared/src/untrusted-text.ts` `@` and `/` parsing | binary only; safe by construction                                                                         |

## Checks that need the installed binary

Run from the worktree once `node_modules` is in. `BIN` is the darwin-arm64 binary: `BIN=$(dirname $(node -p "require.resolve('@anthropic-ai/claude-agent-sdk-darwin-arm64/package.json', {paths:['apps/server']}"))/claude`.

- **B1. Alias table**: `strings -n 8 "$BIN" | grep -o '"aliases":{.\{0,2000\}' | head -1`. Confirm `opus` → `claude-opus-5-6`, `sonnet` → `claude-sonnet-5-6`, `fable` → `claude-fable-5-2`, `haiku` → `claude-haiku-5-5`, and record the per-provider targets.
- **B2. 5.6 model rows**: `strings -n 8 "$BIN" | grep -o '"claude-\(opus\|sonnet\)-5-6":{.\{0,800\}' | head -4`. Record context, default output, `default_effort`, price key, and whether `rejects_disabled_thinking` is present. Then one live turn with effort "None" on `sonnet`.
- **B3. #454**: the in-process `tools/list` repro from the 0.3.304 run with app zod 4.6.6, to confirm `z.record` / `z.json` tools still list. Keep the catchall swap regardless until the live-turn condition is met.
- **B4. Abort predicate**: the recipe in `research/20260903_claude-cli-aborted-refusal-shapes.md` against `$BIN`; compare the suppression set with the four members recorded at 0.3.280.
- **B5. Skill shell-command patterns**: re-read the ` ```! ` and inline `` !` `` regex literals from `strings "$BIN"` against `packages/skills/src/shell-commands.ts`.
- **B6. `setPermissionMode` answer**: one live `setPermissionMode('acceptEdits')` on a warm query; confirm it resolves `{ mode: 'acceptEdits' }`.
- **B7. Background shells**: `sessions/__tests__/background-shell-end.binary.test.ts` runs in CI's test-binary job on the bump PR; it must stay green unloosened.
- **B8. Typecheck**: `pnpm --filter @dorkos/server typecheck` to confirm row 9 is the only break.
- **B9. Live smoke turn** per `contributing/adding-a-runtime.md` ("Bumping a pinned SDK"), plus the conformance suite (`pnpm vitest run apps/server/src/services/runtimes/claude-code`).
