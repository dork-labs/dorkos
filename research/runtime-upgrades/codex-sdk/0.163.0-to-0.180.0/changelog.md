---
title: '@openai/codex-sdk + @openai/codex 0.163.0 to 0.180.0: changelog'
date: 2026-12-23
type: implementation
status: active
tags: [codex, codex-sdk, app-server, runtime-upgrade, protocol, sandbox]
feature_slug: codex-sdk-upgrade-0.180.0
---

# `@openai/codex-sdk` + `@openai/codex` 0.163.0 → 0.180.0: changelog

- **Generated**: 2026-12-23, read-only, in worktree `upkeep-1a-runtime-sdks` at `24520c7592` (its manifests already name 0.180.0; `provision.ts` and `methods.ts` still say 0.163.0).
- **Sources**:
  - npm registry `time` and `dist-tags` for both packages (`https://registry.npmjs.org/@openai/codex-sdk`, `https://registry.npmjs.org/@openai/codex`).
  - GitHub releases `rust-v0.164.0` … `rust-v0.180.0` (`https://github.com/openai/codex/releases/tag/rust-v<version>`), 24 stable tags.
  - The packed SDK tarballs 0.163.0 and 0.180.0 (`dist/index.d.ts` diff).
  - **A predicted protocol snapshot.** The repo's `snapshot.ts` builder, ported line for line to Python, run over the experimental schema export that openai/codex commits at each tag (`codex-rs/app-server-protocol/schema/precomputed/app-server-exports-experimental.json.zst`). Run on the 0.163.0 export, it reproduces the committed `schema-snapshot.json` **byte for byte**, so its 0.180.0 output is what `pnpm codex:protocol-snapshot` should write (local scratch, not committed: `/tmp/codex-180-schema/0.180.0/snap.json`, full diff `/tmp/codex-180-schema/diff.txt`, 235 lines).
  - Source trees of both tags (codeload tarballs) for error strings, the model catalog, the sandbox scan and config behavior.
  - The vendored `@openai/codex@<v>-darwin-arm64` file lists.
- **Versions covered**: 24 stable releases: 0.164.0, 0.165.0, 0.166.0, 0.167.0, 0.167.1, 0.167.2, 0.168.0, 0.169.0, 0.169.1, 0.170.0, 0.171.0, 0.172.0, 0.173.0, 0.174.0, 0.175.0, 0.176.0, 0.176.1, 0.177.0, 0.177.1, 0.177.3, 0.177.4, 0.178.0, 0.179.0, **0.180.0** (npm publish 2026-12-23T01:54Z). 0.167.1, 0.169.1, 0.176.1, 0.177.1 and 0.177.4 have no release notes.
- **dist-tags**: `latest` = **0.180.0** for `@openai/codex-sdk`; `alpha` = 0.181.0-alpha.9. Ignored per the config's rule.
- **Desktop aliases exist**: `@openai/codex@0.180.0-darwin-arm64` (388.5 MB unpacked, 43 files) and `@openai/codex@0.180.0-win32-x64` (515.1 MB, 47 files). The darwin-arm64 file list matches 0.163.0's exactly; only sizes change (`bin/codex` is 302.9 MB).

## Headline findings

1. **`pnpm codex:protocol-snapshot` will throw before it writes anything** unless `methods.ts` is edited first: 0.180.0 no longer has the `currentTime/read` server request, and `buildProtocolSnapshot` throws `The binary has no server request currentTime/read` for every method listed in `SERVER_REQUEST_METHODS`.
2. **App-server unions**: 3 new server notifications, inserted with the existing order kept: `thread/section/changed` (index 11), `thread/sample/textDelta` (23), `thread/search/partial` (39). 1 server request removed (`currentTime/read`). `ThreadItem` types: 19, unchanged. Client requests: 172 → 197 (25 added, none removed; DorkOS sends none of the new ones).
3. **`ThreadItem` gained top-level `properties`** (`startedAtMs`, `completedAtMs`) beside its `oneOf`. The `propertiesOf` helper in `protocol-schemas.test.ts` returns top-level `properties` first, so the test "every field DorkOS reads on item/started / item/completed exists" will report `item.type` and `item.id` missing. That is a false failure in the test helper, not a protocol break. Reproduced on the predicted snapshot: present at 0.163.0, missing at 0.180.0.
4. **The SDK's `ThreadItem` union gained 5 members** (`tool_call`, `collab_tool_call`, `function_call_output`, `hook_prompt`, `sub_agent_activity`), so the `never` tripwire in `event-mapper.ts` `mapThreadItem` fails to compile. That is intended.
5. **On Linux, Codex no longer runs `rg` to expand deny globs.** It walks them in-process with the `ignore` crate (#59711, 0.168.0). The fatal refusal for an unreadable folder survives, but its text changed from `ripgrep unreadable glob scan failed for …` to `failed to enumerate unreadable glob paths under …`. Two things DorkOS has are written against the old `rg` scan: `app-server.binary.test.ts` "refuses rg-unreadable…" and `policy/hidden-folder-scans.ts`.
6. **New default model**: GPT-6.3 Astra (0.177.3 #67276 bundled catalog; 0.178.0 #67276/#67370/#67380 for eligible accounts with no model set). No model was removed from the bundled catalog.

---

## 🔴 Breaking

### App-server: `currentTime/read` server request removed (between 0.163.0 and 0.180.0)

- **Evidence**: absent from `ServerRequest.json` in the 0.180.0 experimental export; `CurrentTimeReadParams` is gone from the definitions.
- **Affected**: `app-server/protocol/methods.ts` `SERVER_REQUEST_METHODS`, and through it `snapshot.ts` `buildProtocolSnapshot` (it throws), `protocol-schemas.test.ts` (union `toEqual`, and the `refusalFor === null` allow-list that names it), `server-requests.test.ts` (its refusal table names it).
- **Migration**: delete it from `SERVER_REQUEST_METHODS` **before** regenerating the snapshot. `refusalFor` has no case for it, so production code does not change. `json-rpc-client.test.ts` uses it only as an example of an unhandled method and keeps working.

### App-server: three new server notifications (compile-visible by design)

| Method                    | Inserted after              | What it is                                                                                      | DorkOS                                        |
| ------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `thread/section/changed`  | `thread/name/updated`       | "Broadcast after a successful move into, within, or out of a section" (`sectionId`, `threadId`) | not used by DorkOS: `ignored`                 |
| `thread/sample/textDelta` | `thread/tokenUsage/updated` | streamed text for the new `thread/sample` request (`delta`, `requestId`)                        | DorkOS never sends `thread/sample`: `ignored` |
| `thread/search/partial`   | `process/outputDelta`       | partial results for the new `thread/search/stream` request                                      | DorkOS never sends it: `ignored`              |

- **Affected**: `methods.ts` `SERVER_NOTIFICATION_METHODS` (order-sensitive `toEqual` in `protocol-schemas.test.ts`), `notification-disposition.ts` `NOTIFICATION_DISPOSITION` (a `Record` over the union: a compile error until the 3 entries exist).

### App-server: `item/tool/call` result reshaped

`DynamicToolCallResponse` (one object with `contentItems` + `success`) became `DynamicToolCallResult`: an `anyOf` of content items, `{ structuredContent, success }` or `{ errorMessage, success: false }`. DorkOS's refusal `{ contentItems: [], success: false }` still matches the first branch (checked against the predicted snapshot with the logic of `json-schema-check.ts`). **No change needed**, but the snapshot diff shows it.

### SDK: `ThreadItem` union widened (0.176.0 #65606/#66223, 0.178.0 #66906)

New members: `ToolCallItem` (`tool_call`), `CollabToolCallItem` (`collab_tool_call`), `FunctionCallOutputItem` (`function_call_output`), `{ type: 'hook_prompt' }`, `{ type: 'sub_agent_activity', kind }`. Source: `dist/index.d.ts` diff, and the release notes "codex exec --json now reports message phases and subagent creation events" (https://github.com/openai/codex/releases/tag/rust-v0.176.0) and "reports previously missing tool calls, hook prompts, and subagent activity" (https://github.com/openai/codex/releases/tag/rust-v0.178.0).

- **Affected**: `event-mapper.ts` `mapThreadItem`, whose `const unhandled: never = item` stops compiling.
- **Migration**: one case per new type. The SDK no longer runs production turns (upgrade note, DOR-3595), so returning `[]` for each is honest.

### Linux sandbox: deny-glob expansion moved in-process (0.168.0 #59711; fail-closed root check 0.166.0 #57186)

- 0.163.0 ran `rg --no-config --files --hidden --no-ignore --null --glob <g> -- <root>`, with unanchored gitignore-style globs where a leading `!` negated (https://github.com/openai/codex/blob/rust-v0.163.0/codex-rs/linux-sandbox/src/bwrap.rs, `ripgrep_files`).
- 0.180.0 builds an `ignore::overrides::OverrideBuilder` with each glob **anchored** as `/{glob}`, so a leading `#` or `!` is now literal. It walks with `standard_filters(false)` and `follow_links(false)`, and returns regular files only (https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/linux-sandbox/src/bwrap.rs, `expand_unreadable_globs`, `glob_files`).
- Any walk error is still fatal: `failed to enumerate unreadable glob paths under {root}: {err}`. The refusal is kept; its wording is not.
- New fail-closed case (#57186): a search root whose metadata read fails with anything but NotFound or NotADirectory is now fatal (`failed to inspect unreadable glob search root …`). 0.163.0 skipped it silently.

---

## 🟡 Deprecated

- **`-c` / `--config` restricted to legacy configuration keys** (0.175.0 #65357, https://github.com/openai/codex/releases/tag/rust-v0.175.0). The app-server spawn (`process-pool.ts` `APP_SERVER_ARGS`, `model-catalog.ts`) passes no `-c`. Only the SDK's exec path, which is now test-only, flattens `CodexOptions.config` into `--config`.
- `code_mode_host_grpc` setting deprecated (0.172.0 #62476). Unused.
- `codex cloud` / `codex apply` removed (0.175.0 #65173). Unused.
- `ApprovalsReviewer` value `guardian_subagent` is now documented as legacy, accepted for compatibility. DorkOS sends `user`.

---

## 🟢 Features

### App-server protocol (reachable from DorkOS's transport)

- **Required human approval** (experimental): `InitializeCapabilities.requiredHumanApproval` and a new `CommandExecutionApprovalKind` value `humanCommand`: "A managed checkpoint requiring a fresh human decision. Only `accept`, `decline`, and `cancel` are valid." DorkOS does not opt in.
- **Sandbox-retry approvals**: "A sandbox retry keeps the same `itemId` and gets its own opaque `approvalId`" (`CommandExecutionRequestApprovalParams.approvalId` doc; behavior 0.179.0 #67933 "Require separate approval when retrying a sandboxed command without sandbox restrictions").
- **Item timing**: every `ThreadItem` may carry `startedAtMs` / `completedAtMs`.
- `ItemCompletedNotification.contentTokenCount`; `Turn.clientTurnId`; `Thread.attachedToThreadId`; attached thread forks (`ThreadForkParams.attachToSource`, 0.165.0 #56351).
- `agentMessage.moderation` (`AgentMessageModeration`, wellbeing helpline annotations) and `agentMessage.fileEnvironment`.
- `functionCallOutput.isSteer` and `kind` (`toolResult | delegation | automation`); `TurnToolOutput.kind`.
- `imageGeneration` items: `result` is no longer required (an item can carry `fileId` instead), plus `generationId`, `imageMetadata` and `inputImages`.
- `turn/start` / `turn/steer` `responsesapiClientMetadataPatch`; `thread/start` `isolatedDynamicTools`, `useSearchMcp`; `config/read` `excludeOrigins`; `model/list` `modelProvider`; `account/rateLimits/read` `threadId`.
- `SpendControlLimitSnapshot.unit` (`credit | usd`), `limit` may be `"unlimited"` (0.178.0 #66752/#66772/#66783).
- `CodexErrorInfo` gains `apiKeySpendLimitExceeded`, `projectSpendLimitExceeded`, `organizationSpendLimitExceeded`, `gatewaySpendLimitExceeded`, `modelNotFound`, `policyCapacityUnavailable`, `bioPolicy`, `inferenceHookDenied`. No value was removed.
- `PlanType` gains `hc_consumption`, `law`, `finserv`, `sci`, `sci_plus`.
- `ModelAccessPrograms.daybreakAvailability`.
- 25 new client requests, including `modelProvider/list|default/set|config/write`, `thread/search/stream`, `thread/sample`, `thread/guardianReview`, `thread/memory/read`, `thread/images/read`, `thread/environment/attach`, `accountSession/*`.
- Long-running MCP task progress (0.180.0 #68372, #68972). The `item/mcpToolCall/progress` shape is unchanged.

### SDK

- `AgentMessageItem.phase` (`commentary | partial_answer | final_answer`), `McpToolCallItem.progress`, `WebSearchItem.call_id`, `ErrorItem.severity?: 'warning'`, `WebSearchMode` + `indexed`.
- `McpToolCallItem.result.content` is now the SDK's own `McpContentBlock`; the SDK no longer imports `@modelcontextprotocol/sdk` types (0.176.0 #66263).
- `Codex` and `Thread` are exported as declared classes. `ModelReasoningEffort`, `SandboxMode`, `ApprovalMode` and `CodexOptions` are unchanged.

### Models (bundled catalog, `codex-rs/models-manager/models.json`)

| Release     | Change                                                                                                     | Source                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 0.165/0.166 | `gpt-6.1-terra` added (#57337, #57293)                                                                     | https://github.com/openai/codex/releases/tag/rust-v0.165.0 |
| 0.171.0     | `gpt-6.2-sol` and `gpt-6.2-astra` added; Sol is the default catalog selection (#62106)                     | https://github.com/openai/codex/releases/tag/rust-v0.171.0 |
| 0.177.3     | `gpt-6.3-astra` becomes the bundled default (#67276)                                                       | https://github.com/openai/codex/releases/tag/rust-v0.177.3 |
| 0.178.0     | new chats default to GPT-6.3 Astra for eligible accounts with no model configured (#67276, #67370, #67380) | https://github.com/openai/codex/releases/tag/rust-v0.178.0 |

At 0.180.0 the catalog lists 15 models, with these priorities: `gpt-6.3-astra` 1, `gpt-6.2-sol` 2, `gpt-6.2-astra` 3, `gpt-6.1-terra` 4, `gpt-6.1-sol` 5, `gpt-6-astra` 6, `gpt-6-sol` 7, `gpt-6-luna` 8, then `gpt-5.6-*`, `gpt-5.5`, and hidden `gpt-daybreak-*` and `codex-auto-review`. All 11 models of 0.163.0 remain.

- `gpt-6.3-astra` advertises a new reasoning effort, **`persistent`** (0.178.0 `/persistent`, #67312–#67315).
- `gpt-6.1-sol`, `gpt-6.1-terra` and `gpt-6.2-sol` report `context_window` 500000 (`gpt-6.1-sol` was 272000).

### CLI and TUI (no DorkOS surface)

`/presets`, the transcript and workspace panes, Cloud chats, `/goal` and `/persistent`, Vertex AI and Bedrock setup, custom gateways, `/status` spending, `codex exec --effort/--remote/--cloud`, Vim counts, and similar.

---

## 🔵 Behavioral (no compiler catches these)

- **Approvals reviewer default.** 0.176.0 #66480: "Approval requests now go directly to you by default." 0.180.0 #68884: "Eligible `workspace-write` sessions now default to automatic approval review, while respecting explicit reviewer choices." The default applies only when no reviewer is requested (`core/src/config/mod.rs`, `requested_approvals_reviewer` … `else { use_guardian … }`, rust-v0.180.0).
- **Provider change refused on resume (new).** `config_manager.rs` `load_for_resume` now returns ``Cannot change this thread's model provider from `{saved}` to `{requested}` on resume.`` when a resume names a provider other than the thread's saved one. Absent at rust-v0.163.0.
- **Account check on resume (new, not for DorkOS).** `This thread was created with a different ChatGPT account or workspace…` applies only to clients named `codex-tui` or `codex_exec` (`request_processors/thread_resume_account.rs`). DorkOS's `clientInfo.name` is `dorkos` (`handshake.ts`).
- **Resume and fork keep saved settings.** 0.164.0 #54008/#55923, 0.166.0 #57227, 0.174.0 #64829 (read-only chats keep their restrictions across resumes), 0.178.0 #67507–#67519.
- **Interrupt and approval races fixed**: interrupted turns close cleanly, and a delayed abort no longer interrupts a later turn (0.169.0 #59910, #60700). Late completion events no longer cancel a newer turn's approvals (0.171.0 #61801). Steers during compaction reach the next request (0.177.0 #66531). Steers during the final transcript save reach the running turn (0.168.0 #58877, #58998).
- **MCP connection sharing on by default** (0.173.0 #62552, feature `mcp_connection_sharing`). In source it selects a protocol-discovery handshake for local stdio servers without runtime or enterprise auth (`codex-mcp/src/server.rs` `can_discover_local_stdio`). It does not apply to `streamable_http` servers.
- **Local stdio MCP children are stopped on shutdown** (0.178.0 #66779). Lazy start for optional stdio servers with cached tools (0.172.0 #62366).
- **Project instruction loading may take up to 5 minutes** (0.177.0 #66604).
- **Packaged ripgrep 16.0.0** (0.174.0 #63811); a static Linux ARM64 `rg` (0.179.0 #68001). DorkOS's macOS `policy/deep-glob-rg.ts` runs this vendored `rg` itself.
- **`osPid` is still `null`** for background terminals (`thread_processor.rs` `os_pid: None` at rust-v0.180.0), so the DOR-3844 assumption in `transport/command-tree.ts` holds.
- **The implicit trust write is unchanged for DorkOS**: the block in `thread_processor.rs` gained only an `explicit_instructions.is_none()` guard, used by `isolatedDynamicTools`.
- The `models_cache.json` format and its 300 s TTL are unchanged. New per-originator cache files (`models_cache.<originator>.json`) exist only for `codex_work_*`, `chatgpt_cca` and `orbit_*` originators (`models-manager/src/originator.rs`).

---

## 🔧 Fixes (security-relevant first)

- 0.164.0: hardened sandbox checks for case-variant metadata paths on macOS and for replaceable symlinks used to find executables (#54273, #55384).
- 0.165.0: marketplace URL check gap that let Git connect to a different host (#56263).
- 0.169.0: `codex exec` keeps project config and MCP servers off in untrusted directories (#60041).
- 0.170.0: permission updates and child threads no longer lose sandbox restrictions (#60936, #61134).
- 0.171.0: permission profiles survive a working-directory change (#61195).
- 0.174.0: Linux and Windows sandboxes enforce filesystem restrictions through symlinks and junctions (#64415, #64416). Remote plugin archives are signature-checked (#63487, #63489).
- 0.177.0: hook-controlled shell and patch arguments no longer leak into model metadata (#66517). Workspace-metadata protections survive worker resume (#66576).
- 0.178.0: protected workspace metadata stays read-only when writable folders overlap (#66733, #67048, #67096).
- 0.179.0: separate approval for an unsandboxed retry (#67933). Read-only restrictions hold through symlinks (#68036). MCP tools come back after a temporary HTTP startup failure (#67948).
- 0.180.0: Linux sandbox enforcement across symlinks and bind mounts, and concurrent sandbox runs no longer remove mount points still in use (#68890, #68907).
- 0.165.0: a provider's "model not found" error is no longer retried and keeps its message (#56445).
- 0.172.0: provider errors are reported as soon as they arrive, naming which spend limit was hit (#62329, #62356).

## ⚡ Performance

SQLite 3.54 (0.169.0 #60432), smaller npm packages (0.173.0 #62643), concurrent plugin loading (0.176.0 #66256, #66483), HTTP connection reuse across model requests (0.179.0 #68026–#68028), cheaper project-config discovery (0.180.0 #68969, #68970).

## ⚪ Internal

Bazel and V8 build changes, Rust 1.99.1 (#61205), Node 24.22.1 (#57168), release tooling.
