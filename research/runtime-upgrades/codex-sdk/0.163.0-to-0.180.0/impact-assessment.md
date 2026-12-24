---
title: '@openai/codex-sdk + @openai/codex 0.163.0 to 0.180.0: impact assessment'
date: 2026-12-23
type: implementation
status: active
tags: [codex, codex-sdk, app-server, runtime-upgrade, protocol, sandbox, security]
feature_slug: codex-sdk-upgrade-0.180.0
---

# Impact assessment: `@openai/codex-sdk` + `@openai/codex` 0.163.0 → 0.180.0

**Generated**: 2026-12-23, read-only. The worktree `upkeep-1a-runtime-sdks` is at `24520c7592`; its manifests already name 0.180.0.
**Codebase root**: `apps/server/src/services/runtimes/codex/` (paths below are relative to it unless they start at the repo root).
**Abstraction boundary**: `CodexTransport` (`transport/codex-transport.ts`, app-server, the only production transport) behind `AgentRuntime`. The SDK supplies types and test fixtures only (DOR-3595).
**Related ADRs**: 0255, 0309 (superseded), 0310, 261005-113107.

See `changelog.md` for sources. Protocol evidence (local scratch, not committed):

- `/tmp/codex-180-schema/0.180.0/snap.json` is the snapshot `pnpm codex:protocol-snapshot` should write once `currentTime/read` is removed. A Python port of `snapshot.ts` makes it from openai/codex's committed experimental schema export; the same port reproduces the committed 0.163.0 snapshot byte for byte.
- `/tmp/codex-180-schema/diff.txt` is the full field diff.

## Summary

| Category                                             | Count     | Action                                                                                                   |
| ---------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| Protocol unions (compile- and test-visible)          | 4         | Must fix: −1 server request, +3 notifications                                                            |
| Test-helper false failure from a schema shape change | 1         | Must fix: `protocol-schemas.test.ts` `propertiesOf`                                                      |
| SDK `ThreadItem` members (exec `never` tripwire)     | 5         | Must fix: 5 cases in `event-mapper.ts` `mapThreadItem`                                                   |
| Upstream behavior DorkOS mirrors by hand (no import) | 2         | Must re-derive: Linux deny-glob scan (`policy/hidden-folder-scans.ts`), its refusal text in a binary row |
| Version pins and dated prose                         | ~30       | Bump commit                                                                                              |
| Behavioral, verify live                              | 7         | See "Behavioral changes"                                                                                 |
| Features worth adopting                              | 4         | Medium; separate small specs                                                                             |
| New `ThreadItem` types on app-server                 | 0         | —                                                                                                        |
| Error-classification phrases (`protocol/errors.ts`)  | 0 changed | All still present in rust-v0.180.0 source with the same anchors                                          |

**Overall risk: Medium.** The protocol work is mechanical and guarded by tests. The medium comes from the Linux sandbox: 0.168.0 replaced the `rg` scan that `hidden-folder-scans.ts` is designed around (DOR-3949).
**Effort**: 2-3 h for the bump commit. Add 2-4 h if the Linux hidden-folder skip must be redesigned, plus the live checks.

## Protocol: what breaks `methods.ts` and `notification-mapper.ts`

### 1. `currentTime/read` removed: **regenerating fails first**

- `app-server/protocol/snapshot.ts` `buildProtocolSnapshot` loops over `SERVER_REQUEST_METHODS` and throws `The binary has no server request currentTime/read`. So `pnpm codex:protocol-snapshot` (`scripts/codex-protocol-snapshot.ts`) writes nothing until the method is gone.
- **Fix** in `app-server/protocol/methods.ts` `SERVER_REQUEST_METHODS`: delete `'currentTime/read'`. The 0.180.0 order is `item/commandExecution/requestApproval, item/fileChange/requestApproval, item/tool/requestUserInput, mcpServer/elicitation/request, item/permissions/requestApproval, item/tool/call, account/chatgptAuthTokens/refresh, attestation/generate, applyPatchApproval, execCommandApproval`.
- `refusalFor` has no case for it, so no production change.
- Tests naming it:
  - `app-server/__tests__/protocol-schemas.test.ts`: the `refusal === null` allow-list in "the reply DorkOS sends to %s conforms…". Drop the entry.
  - `app-server/__tests__/server-requests.test.ts`: the refusal table. Drop the row.
  - `app-server/__tests__/json-rpc-client.test.ts` uses it as a sample unhandled method. Still valid, optionally rename.

### 2. Three new notifications

In `SERVER_NOTIFICATION_METHODS` (order-sensitive: `protocol-schemas.test.ts` "the method and item unions in methods.ts equal the binary's"):

- `'thread/section/changed'` after `'thread/name/updated'`, before `'thread/attachment/updated'` (index 11);
- `'thread/sample/textDelta'` after `'thread/tokenUsage/updated'`, before `'turn/started'` (index 23);
- `'thread/search/partial'` after `'process/outputDelta'`, before `'process/exited'` (index 39).

In `app-server/notification-disposition.ts` `NOTIFICATION_DISPOSITION` (a `Record` over the union, so a compile error until added): all three are `'ignored'`. Section moves are UI, and the other two answer `thread/sample` and `thread/search/stream`, which DorkOS never sends. `json-rpc-client.ts` (`KNOWN_NOTIFICATIONS`) needs nothing. Until then, an unknown method is counted and dropped at debug level, so a binary that runs ahead of `methods.ts` is safe at runtime.

`THREAD_ITEM_TYPES` and the `notification-mapper.ts` `ITEM_HANDLERS` table are **unchanged** (19 types).

### 3. `ThreadItem` gained top-level `properties`: false failure in a test helper

The 0.180.0 `ThreadItem` definition is `{ type: 'object', properties: { startedAtMs, completedAtMs }, oneOf: [...] }`.

- `protocol-schemas.test.ts` `propertiesOf` returns `s.properties` before it looks inside `oneOf`. So `snapshotProperty(params, 'item.type')` and `'item.id'` come back `undefined`.
- "every field DorkOS reads on item/started exists" and the same row for `item/completed` will fail with `['item.type', 'item.id']`. Simulated on the predicted snapshot: found at 0.163.0, missing at 0.180.0. Every other inbound key in `schemas.ts` `NOTIFICATION_SCHEMAS` is still found.
- **Fix**: make `propertiesOf` merge top-level `properties` with the first branch that has the key (or search branches when a key is missing). Do not loosen the assertion.
- Runtime is unaffected: `schemas.ts` `ThreadItemSchema` is `z.looseObject({ type, id? })`.

### 4. `item/tool/call` result reshaped: no change needed

`DynamicToolCallResult` is now `anyOf [contentItems | structuredContent | errorMessage]` with a `oneOf` of required-only branches. `refusalFor('item/tool/call')` (`{ contentItems: [], success: false }`) matches the first branch. `__tests__/json-schema-check.ts` `schemaErrors` treats `oneOf` as "some branch". The required-only branches carry no `properties`, so they pass, and `structuredContent: true` is a boolean schema it already accepts.

### 5. Field-level diff DorkOS reads or sends

| Change                                                                                                                                                                                                                                                                                                   | Where in DorkOS                                                                                                                                          | Impact                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CommandExecutionApprovalKind` + `humanCommand` (`enum` → `oneOf`)                                                                                                                                                                                                                                       | `app-server/server-requests.ts` `withApprovalScope`, `commandApproval`                                                                                   | Codex sends it only to connections that set `requiredHumanApproval` at `initialize`; `handshake.ts` sends only `experimentalApi`. If it ever arrived, `withApprovalScope` marks any non-`command` kind as widened.                                                               |
| `approvalId` doc: a sandbox retry keeps `itemId` and gets its own `approvalId` (0.179.0 #67933)                                                                                                                                                                                                          | `server-requests.ts` `interactionIdOf` (`approvalId ?? itemId`)                                                                                          | Keys stay distinct, so the retry is its own card. Expect one extra card when a sandboxed command is retried unsandboxed.                                                                                                                                                         |
| `ApprovalsReviewer` doc: "Eligible OpenAI sessions default to `auto_review`"                                                                                                                                                                                                                             | `methods.ts` `ThreadLoadOverrides.approvalsReviewer: 'user'`, `schemas.ts` `threadLoadShape`                                                             | DorkOS always sends `user` on `thread/start`, `thread/resume` and `thread/fork`, which is an explicit choice, so the new default does not apply (`core/src/config/mod.rs`, rust-v0.180.0). Managed `auto_review_required_models` can still force review (unchanged since 0.163). |
| `CodexErrorInfo` + 8 variants (`modelNotFound`, 4× `…SpendLimitExceeded`, `policyCapacityUnavailable`, `bioPolicy`, `inferenceHookDenied`)                                                                                                                                                               | `notification-mapper.ts` (`info === 'usageLimitExceeded'`), `protocol/errors.ts` `hasActiveTurnNotSteerable`, `schemas.ts` `codexErrorInfo: z.unknown()` | Read loosely; none breaks. Spend limits and `modelNotFound` now render as generic failures (adoption below).                                                                                                                                                                     |
| `PlanType` + 5 values                                                                                                                                                                                                                                                                                    | `app-server/rate-limits.ts` (`plan_type: s.planType ?? null`)                                                                                            | Passed through.                                                                                                                                                                                                                                                                  |
| `ThreadStartParams` + `isolatedDynamicTools`, `useSearchMcp`, `daybreakProgramPropagationEnrolled`; `ThreadResume/ForkParams` + `useSearchMcp`, `attachToSource`, `experimentalDisablePredictionMcp`; `TurnStart/SteerParams` + `responsesapiClientMetadataPatch`; `additionalContext` replace semantics | `schemas.ts` strict outbound schemas                                                                                                                     | Additive and optional; DorkOS sends none. No outbound key DorkOS sends was removed or renamed.                                                                                                                                                                                   |
| `InitializeCapabilities` + `requiredHumanApproval`                                                                                                                                                                                                                                                       | `schemas.ts` `InitializeParamsSchema` (strict)                                                                                                           | None.                                                                                                                                                                                                                                                                            |
| `ConfigReadParams` + `excludeOrigins`; `ModelListParams` + `modelProvider`; `GetAccountRateLimitsParams` + `threadId`                                                                                                                                                                                    | `app-server/thread-loader.ts`, `model-catalog.ts`, `transport/app-server-transport.ts`                                                                   | None.                                                                                                                                                                                                                                                                            |
| `ModelAccessPrograms.daybreakAvailability`                                                                                                                                                                                                                                                               | `model-catalog.ts` `AppServerModelSchema` (`z.object`, strips)                                                                                           | None.                                                                                                                                                                                                                                                                            |
| `agentMessage` + `moderation`, `fileEnvironment`; `functionCallOutput` + `isSteer`, `kind`; `mcpToolCall` + `environmentId`; `imageGeneration.result` no longer required                                                                                                                                 | `notification-mapper.ts` `agentMessage`, `mcpToolCall`; `functionCallOutput`/`imageGeneration` map to `none`                                             | None today.                                                                                                                                                                                                                                                                      |
| `Turn.clientTurnId`, `ItemCompletedNotification.contentTokenCount`, `thread/resume` result `itemsRevision`                                                                                                                                                                                               | `schemas.ts` `TurnSchema` (loose)                                                                                                                        | None.                                                                                                                                                                                                                                                                            |
| `SpendControlLimitSnapshot.unit`, `"unlimited"` limit                                                                                                                                                                                                                                                    | not read                                                                                                                                                 | None.                                                                                                                                                                                                                                                                            |
| `ThreadBackgroundTerminal.osPid`                                                                                                                                                                                                                                                                         | `transport/command-tree.ts`, `app-server/background-work.ts`                                                                                             | Still `None` in `thread_processor.rs` at rust-v0.180.0: the DOR-3844 walk's assumption holds.                                                                                                                                                                                    |
| `UserInput.image` `url`/`fileId` → `anyOf`                                                                                                                                                                                                                                                               | `schemas.ts` `TextUserInputSchema`                                                                                                                       | DorkOS sends text only.                                                                                                                                                                                                                                                          |

The experimental surface DorkOS uses (`thread/backgroundTerminals/list|terminate`, `thread/fork`, `thread/compact/start`) shows **no diff**.

## Error classification (`app-server/protocol/errors.ts` `MESSAGE_PATTERNS`)

Every phrase is still emitted at rust-v0.180.0 with the same leading text the anchors need:

- `Not initialized`, `Already initialized`;
- `thread not found: {id}`, `thread not loaded: {id}`;
- `no rollout found for thread id {id}`;
- ``session {id} is archived. Run `codex unarchive …` ``;
- `no active turn to steer|interrupt`;
- `expected active turn id …`;
- `{reason} requires experimentalApi capability`;
- `Server overloaded`.

The vendored bubblewrap still emits all four bwrap refusal strings (`codex-rs/vendor/bubblewrap`), and `crosses writable symlink` is still present. `ActiveTurnNotSteerable` is unchanged.

New app-server rejections that would classify as `'other'`:

- ``Cannot change this thread's model provider from `{saved}` to `{requested}` on resume.`` (`app-server/src/config_manager.rs` `load_for_resume`; absent at 0.163.0). DorkOS sends `model_provider` only in the credits home (`credits-launch.ts` `codexCreditsThreadConfig`, a separate `CODEX_HOME` via `creditsCodexHome()`), so a credits thread is always resumed as credits. A provider mismatch would need a thread to move between homes. Worth one live check: switch a Codex chat between sign-in and credits, then resume.
- `This thread was created with a different ChatGPT account or workspace…` applies only to clients named `codex-tui` and `codex_exec` (`request_processors/thread_resume_account.rs`); DorkOS is `dorkos`.
- `provider requirements changed during turn/start, please retry`, `Turn admission is unavailable`: transient; `'other'` is acceptable.

Usage-limit text (`account-usage.ts` `USAGE_LIMIT_PATTERNS`): `hit your usage limit` is still in source (1 file at each tag).

## Upstream behavior DorkOS mirrors by hand (no import, no `.d.ts` can see it)

### A. Linux deny-glob scan: `policy/hidden-folder-scans.ts` (security path, DOR-3949)

- **0.163.0**: Codex ran `rg --files --hidden --no-ignore --glob <g>`, so a glob starting with `!` was an rg **negation** (https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/linux-sandbox/src/bwrap.rs `ripgrep_files`).
- **0.168.0 #59711** ("Expand Linux sandbox deny globs in process"): Codex walks with `ignore::overrides::OverrideBuilder` and adds each glob as `/{glob}`. Its own comment says this "keeps leading `#` and `!` literal" (https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/linux-sandbox/src/bwrap.rs `glob_files`).
- `hiddenFolderExclusions(root, dir)` writes `deny` keys `${root}/![/]…` and `${root}/![x]…`. The module doc says they rely on rg reading `!` as an exclusion. At 0.180.0, by the source, they match only paths whose name starts with a literal `!`, so they no longer exclude anything.
- **Predicted effect (fail-closed, not a leak)**: masks for matches inside a folder hidden whole, such as `.claude/backups/.claude.json.backup.*`, come back. A Linux start at Ask may then be refused again, as DOR-3949 was. This is predicted from source and not yet run.
- **What decides it**: `app-server/__tests__/app-server.binary.test.ts` "starts at Ask with Claude Code sign-in backups on disk", Linux only, in `test.yml` job `codex-sandbox`.
- `__tests__/hidden-folder-scans-rg.test.ts` drives the vendored `rg`, not Codex's walker. It keeps passing, but it no longer proves parity with Codex.
- **Also changed**: matching is now anchored to the scan root, so a slashless glob no longer matches at every depth (it masks less, correctly). A search root whose metadata read fails is now fatal (0.166.0 #57186). Only regular files are returned.
- `codexScanRoot` still matches upstream `split_glob_pattern`: same split on `*?[]`, same "/" refusal.
- **Action**: re-derive the skip against the in-process walker. The upgrade notes should record that the `!` trick depended on `rg`.

### B. The rg-unreadable refusal row, plus checklist step 8

- `app-server.binary.test.ts` "refuses rg-unreadable rather than skipping protected content at Ask" expects the text `'ripgrep unreadable glob scan failed'`. That string no longer exists.
- 0.180.0 emits `failed to enumerate unreadable glob paths under {search_root}: {err}` from `glob_files`' walk-error branch (`linux-sandbox/src/bwrap.rs`, line 1493 at rust-v0.180.0), still wrapped by `error building bubblewrap command:` (`linux_run_main.rs`).
- The refusal itself is kept: any walk error is fatal, so an unreadable folder still refuses rather than reading as an empty protected set.
- **Action**: update the expected strings after one Linux run shows the real `{err}` text. Do not loosen the row.
- Update `contributing/adding-a-runtime.md` step 8: "0.163.0: lines 1101–1108" now points at deleted code. The equivalent is `glob_files`' `Err(err) => Err(CodexErr::Fatal("failed to enumerate unreadable glob paths …"))`.

### C. Unchanged couplings (checked)

- `model-context-windows.ts`: the `models_cache.json` format, `client_version` check and 300 s TTL are unchanged (`models-manager/src/cache.rs`, `manager.rs` `DEFAULT_MODEL_CACHE_TTL`). Per-originator partitions exist only for `codex_work_*`, `chatgpt_cca` and `orbit_*`. The usual ≤300 s blank enrichment after a bump applies.
- `policy/expand-deep-globs.ts` (macOS): the Seatbelt `(deny file-write-unlink (require-all (vnode-type DIRECTORY) (regex …)))` rule is still rendered (`sandboxing/src/seatbelt.rs`), so the DOR-4358 workaround is still needed. `seatbelt.rs` changed in 891 lines, so re-run the macOS rows (`codex-binary-macos`).
- `policy/deep-glob-rg.ts` runs Codex's vendored `rg`, which is now ripgrep **16.0.0** (0.174.0 #63811). Covered by the same macOS rows.
- Implicit trust write (`thread_processor.rs`): only an `explicit_instructions.is_none()` guard was added, for `isolatedDynamicTools`. `projects.<cwd>.trust_level` still stops it. `app-server.binary.test.ts` covers this.
- The credits provider keys (`name`, `base_url`, `wire_api: 'responses'`, `requires_openai_auth`, `experimental_bearer_token`) all still exist in `model-provider-info/src/lib.rs`. `features.prevent_idle_sleep` is still experimental and off by default.
- `-c`/`--config` restriction (0.175.0 #65357): the app-server spawn args (`app-server/process-pool.ts` `APP_SERVER_ARGS`, `model-catalog.ts` `['app-server', '--stdio']`) carry no `-c`, and `--stdio` still exists (`cli/src/main.rs`).

## SDK (`@openai/codex-sdk`): exec tripwire

- `event-mapper.ts` `mapThreadItem`: add cases for `tool_call`, `collab_tool_call`, `function_call_output`, `hook_prompt` and `sub_agent_activity`, each returning `[]` (the SDK runs no production turns). `const unhandled: never = item` fails to compile until then.
- `ThreadEvent` is unchanged. `ModelReasoningEffort` (already includes `persistent`), `SandboxMode` (`turn-input.ts`) and `CodexOptions` (`mcp-server-config.ts`, `policy/protected-profile.ts`) are unchanged.
- `extractMcpResultText`'s type guard against the new `McpContentBlock` should still compile, since the predicate type is assignable to the intersection. Typecheck confirms.
- Surface map: the non-test imports are exactly `event-mapper.ts`, `mcp-server-config.ts`, `policy/protected-profile.ts` and `turn-input.ts`, matching `runtime-deps.json`. No drift.

## Models

- **New ids**: `gpt-6.3-astra` (bundled default since 0.177.3), `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`. None removed.
- `thread-loader.ts` omits `model` when the agent has none, so such chats now resolve to **GPT-6.3 Astra** for eligible accounts (0.178.0 #67370, #67380), or to the account's server default.
- `model-catalog.ts` `isEffortLevel` filters to `EFFORT_LEVELS` (`packages/shared/src/constants.ts`), so `gpt-6.3-astra`'s new `persistent` effort, like `ultra` before it, is silently not offered. That is a product choice, not a break.
- Context windows of 500000 for `gpt-6.1-sol`, `gpt-6.1-terra` and `gpt-6.2-sol` arrive through `models_cache.json`.
- No app code hard-codes a Codex model id. `__tests__/live-model.ts` documents `gpt-6.1-sol` as observed and needs no change.

## Behavioral changes (verify live)

| Item                                                                                                          | Where it bites                                      | Check                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auto-review default for eligible workspace-write sessions (0.180.0 #68884)                                    | Ask and Workspace-write approval cards              | One Workspace-write turn that needs approval still raises a DorkOS card, with no `item/autoApprovalReview/*` decision.                                               |
| Separate approval for an unsandboxed retry (0.179.0 #67933)                                                   | `server-requests.ts` card flow                      | Approving one card does not silently cover the retry; two cards read sensibly.                                                                                       |
| Provider-change refusal on resume (new)                                                                       | `thread-loader.ts` resume path, credits             | Resume a credits chat and a sign-in chat after a restart.                                                                                                            |
| Default model GPT-6.3 Astra                                                                                   | agents with no model                                | A no-model turn reports the resolved model; the picker lists the four new ids.                                                                                       |
| Instruction load may take 5 min (0.177.0 #66604) vs DorkOS `thread/start` timeout 60 s (`json-rpc-client.ts`) | slow mounts only                                    | Note only.                                                                                                                                                           |
| MCP connection sharing on (0.173.0 #62552)                                                                    | `mcp-server-config.ts` per-agent `env_http_headers` | Source shows it changes only the handshake for local stdio servers without runtime auth. Confirm two concurrent agents still each see only their own `dorkos` tools. |
| Interrupt and approval race fixes (0.169.0, 0.171.0, 0.177.0)                                                 | Stop and steer                                      | `app-server-live.test.ts` approval, steer and stop legs.                                                                                                             |

## Security-relevant summary

1. **Fail-closed regression risk (Linux):** the hidden-folder exclusion keys are inert under the in-process walker (A above). Expect refused starts, not exposure. Must be re-derived.
2. **Refusal text moved (Linux):** fix row B; the refusal itself is kept.
3. **Approvals:** the explicit `approvalsReviewer: 'user'` keeps humans in the loop despite the new auto-review default. `humanCommand` is never offered to DorkOS. Codex's own `outgoing_message.rs` sends it only to eligible connections and otherwise returns with the reply channel dropped, which by reading fails closed.
4. **Upstream hardening inherited for free**: symlink, junction and bind-mount enforcement (0.174.0, 0.179.0, 0.180.0); child threads keep sandbox restrictions (0.170.0); protected metadata stays read-only (0.177.0, 0.178.0); signed plugin archives (0.174.0); marketplace host check (0.165.0).

## Recommended feature adoptions (separate small specs)

- **`modelNotFound` and spend-limit `codexErrorInfo` → honest copy** (Medium, trivial). Classify on the enum instead of text in `transport/app-server-turn-failures.ts` and `notification-mapper.ts`.
- **Item timings** (`startedAtMs` / `completedAtMs`) for tool rows (Low-Medium, trivial).
- **`persistent` effort for GPT-6.3 Astra** (Medium, moderate). This is a product decision about `EFFORT_LEVELS`.
- **`requiredHumanApproval`** (Low for now). Only matters if someone runs managed `prompt-user` rules through DorkOS.

## The bump commit: pins and references

- **Already at 0.180.0 in the worktree**: `apps/server/package.json`, `packages/cli/package.json`, `apps/desktop/package.json` (deps and the two npm-alias optionalDependencies).
- **Still 0.163.0**:
  - `provision.ts` `CODEX_PACKAGE_VERSION`;
  - `__tests__/provision.test.ts` (the `toBe('0.163.0')` pair, which fails today against the bumped manifests);
  - `app-server/protocol/methods.ts` header and `PINNED_CODEX_APP_SERVER_VERSION`;
  - `schema-snapshot.json` (regenerate).
- **Dated prose to refresh or leave as dated records**: `NOTES.md` (add a 2026-12 bump paragraph), `runtime-constants.ts`, `context-gate.ts`, `media-capture.ts`, `policy/hidden-folder-scans.ts` and `__tests__/hidden-folder-scans-rg.test.ts` (both name `expand_unreadable_globs_with_ripgrep`, which no longer exists), `__tests__/protected-profile.test.ts` (`split_pattern_for_ripgrep`, now `split_glob_pattern`), `packages/evals/src/types.ts`, `packages/evals/src/runner/isolation/__tests__/child-process-launcher.test.ts` (cites `dist/index.js` by line), `.claude/config/runtime-deps.json` upgrade notes (DOR-3844 "Measured at 0.163.0" stays dated; add the deny-glob note).
- The vendored darwin-arm64 file list is unchanged (43 files), so the desktop signing set does not move.

## Verification plan (in order)

1. Edit `methods.ts` (remove `currentTime/read`, add the 3 notifications, `PINNED_CODEX_APP_SERVER_VERSION = '0.180.0'`) and `notification-disposition.ts` (3 × `'ignored'`).
2. `pnpm codex:protocol-snapshot`, then `cmp apps/server/src/services/runtimes/codex/app-server/protocol/schema-snapshot.json /tmp/codex-180-schema/0.180.0/snap.json`. Identical means the prediction above holds; any difference is new information, so read it. Read `git diff` of `unions`, `serverRequests`, and `definitions.{ThreadItem,CommandExecutionApprovalKind,ApprovalsReviewer,CodexErrorInfo,ThreadStartParams,ThreadResumeParams,ThreadForkParams,TurnStartParams}`.
3. Fix `protocol-schemas.test.ts` `propertiesOf` and the two `currentTime/read` test rows. Add the 5 SDK cases in `event-mapper.ts`. Bump `provision.ts` and `provision.test.ts`.
4. `pnpm --filter @dorkos/server typecheck`.
5. `pnpm vitest run apps/server/src/services/runtimes/codex`.
6. CI, which runs on the bump PR:
   - `test.yml` `codex-sandbox` (Linux): read rows A and B first.
   - `codex-binary-macos`: Seatbelt, deep-glob, `background-endings.binary.test.ts`, `credits-provider.binary.test.ts`.
7. Live (from `apps/server`): `DORKOS_CODEX_LIVE=1 pnpm vitest run src/services/runtimes/codex/__tests__/conformance.test.ts src/services/runtimes/codex/__tests__/app-server-live.test.ts`. Then check the model picker, a no-model turn, a Workspace-write approval card, and a credits resume.
