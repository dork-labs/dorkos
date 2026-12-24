---
title: 'Impact assessment: @opencode-ai/sdk, opencode-ai sidecar and @opencode-ai/plugin 1.19.3 to 1.19.6'
date: 2026-12-23
type: implementation
status: active
tags: [runtime-upgrade, opencode, opencode-sdk, sidecar, upkeep, security]
---

# Impact Assessment: @opencode-ai/sdk 1.19.3 → 1.19.6

**Generated**: 2026-12-23 (read-only, `dorkos-worktrees/upkeep-1a-runtime-sdks` at `24520c7592`, with the lead's uncommitted manifest bumps in place)
**Codebase root**: `apps/server/src/services/runtimes/opencode/`
**Abstraction boundary**: `AgentRuntime` interface; `@opencode-ai/sdk` imports are confined to this directory (Hard Rule 2)
**Related ADRs**: 0255 (per-session runtime binding), 0308 (managed `opencode serve` sidecar), 0310 (runtime-owned sessions)
**Companion**: `changelog.md` in this directory (sources and URLs for every upstream claim below)

## Summary

| Category                              | Count | Action Required                                                     |
| ------------------------------------- | ----- | ------------------------------------------------------------------- |
| Breaking changes (SDK / plugin types) | 0     | None: both tarballs differ only in `package.json` version fields    |
| Deprecations                          | 0     | —                                                                   |
| Changed abort/cancel/failure strings  | 0     | None: every file the subagent mapper cites is byte-identical        |
| Server behavior changes reaching us   | 3     | Informational; no code change (auth hardening, image cap, overflow) |
| Security-relevant sidecar changes     | 2     | Adopt by bumping (Bun 1.4.4, #58258 auth route check)               |
| Features (any relevance)              | 1     | None (desktop's OpenCode 2 offer)                                   |
| New models / providers                | 0     | —                                                                   |
| **Pin sites the bump must move**      | **5** | Mechanical, listed below; two are not yet moved in the worktree     |

**Overall upgrade risk**: **Low.** No client type changed, no error text changed, no approval or permission route changed. The value of the bump is the sidecar's bundled Bun security release and the auth-path hardening.

**Estimated effort**: about 30 minutes, mostly the test fixtures and binary hashes below.

## Breaking Changes — Detailed Impact

None. Packed-tarball diff, 1.19.3 against 1.19.6:

- `@opencode-ai/sdk`: one file differs, `package.json`, `version` only. So every symbol in the `sdk_surface_map` (`createOpencodeClient`, `OpencodeClient`, `Event`, `GlobalEvent`, `AssistantMessage`, `SessionStatus`, `Todo`, `ToolPart`, `FilePart`, `Session`, `Message`, `Part`, `SessionMessagesResponse`, `ProviderListResponse`, `McpStatus`, `McpLocalConfig`, `McpRemoteConfig`) is unchanged, and so is `/v2`.
- `@opencode-ai/plugin`: one file differs, `package.json`: `version` and `dependencies["@opencode-ai/sdk"]` only.

No typecheck or event-mapper change can follow from this bump.

## Error-string check (the `upgrade_notes` tripwire)

`events/subagent-mapper.ts` decides stopped-vs-failed from upstream text: `SUBAGENT_ERROR_ENVELOPES` (`Tool execution failed:`, `Subagent failed (task_id: …):`), `SUBAGENT_STOPPED_PATTERN` (`Task cancelled`, `Cancelled`, `Tool execution aborted`, `Tool execution interrupted`) and `SUBAGENT_CHILD_ABORTED_PATTERN` (`Aborted` inside the child envelope). Every upstream file those comments cite (`tool/task.ts`, `session/prompt.ts`, `session/processor.ts`, `core/src/session/runner/llm.ts`, `effect/runner.ts`, `core/src/v1/session.ts`) has the same blob SHA at `v1.19.3` and `v1.19.6`. `session/message-v2.ts` changed only by the new image cap; its `AbortedError` paths are untouched. **No change to the mapper is needed.** The mapper's comments cite line numbers "at tag `v1.18.30`", which stay accurate for these files.

## Server-side behavior changes (no compiler sees these)

### Auth carve-out now uses the router's matched route (#58258, first in 1.19.5) — security-relevant

- **What changed**: the sidecar skips Basic-auth for exactly one case, a ticketed PTY connect. That decision used a regex on the raw request path; it now uses `HttpRouter.RouteContext` (`route.route.path === PTY_CONNECT_PATH`) so "authorization and dispatch cannot disagree about the request path". Changed in `ptyConnectAuthorizationLayer` and `packages/server`'s `authorizationLayer`.
- **DorkOS usage**: `server-manager.ts` starts `opencode serve` on `SIDECAR_HOSTNAME = '127.0.0.1'` (line 55) with a per-boot `OPENCODE_SERVER_PASSWORD` (lines 127, 139). That password is the sidecar's only lock, so a tighter auth check protects us directly. DorkOS never calls PTY routes (the only `pty` mention in the adapter is the ignored-namespace comment in `events/event-mapper.ts:174,264`).
- **Action**: none beyond the bump. No DorkOS request takes the carve-out, so nothing can newly fail.

### Bundled Bun 1.4.4 (1.19.4) — security-relevant

- **What changed**: Bun security fixes for Brotli, TLS, HTTP/1.1-3, WebSocket and `fetch`, plus NSS 3.131.1 root certificates.
- **DorkOS usage**: the sidecar's HTTP server (what `server-manager.ts` talks to) and its outbound `fetch` to model providers both run on this Bun.
- **Action**: none beyond the bump.

### Image cap in model requests (#62270, 1.19.6)

- **What changed**: past 25 MiB of inline images in history, the oldest are swapped for a fixed placeholder sentence in the request sent to the model. Stored message parts are not rewritten.
- **DorkOS usage**: `events/media-capture.ts` and `events/part-event-mapper.ts` read `file` parts from events and history, which this does not touch. `sessions/session-mapper.ts` history is likewise unaffected.
- **Effect for people**: an agent in a long, image-heavy OpenCode chat can stop seeing its oldest images instead of the turn failing. The app still shows them.
- **Action**: none.

### "Request body too large" now compacts and retries (#62270, 1.19.6)

- **What changed**: `/request body too large/i` and `/multimodal data size is too large/i` join the overflow patterns in `packages/llm/src/provider-error.ts`. Before, these ended the turn with a `session.error`; now the sidecar compacts and retries.
- **DorkOS usage**: no adapter code matches either string (grep of `events/session-event-mapper.ts`, `events/history-error-part.ts`, `sessions/session-mapper.ts`). A mid-turn auto-compaction already arrives as `session.compacted`, which `events/event-mapper.ts` handles (lines 189, 328) the same way it does for the 413 and `context_length_exceeded` cases upstream already compacted on.
- **Action**: none.

### TUI worker RPC replies on error (#54936, 1.19.5)

- TUI-only per its PR (`opencode --port`). DorkOS runs `serve`. No action.

## Permission and approval surface

Unchanged. `packages/opencode/src/permission/index.ts` is byte-identical, and no server route other than PTY connect changed (the compare touches only `server/routes/instance/httpapi/groups/pty.ts`, `.../middleware/authorization.ts`, `server/shared/pty-ticket.ts`, `server/shared/ui.ts` (an unused export removed) and `packages/protocol/src/groups/pty.ts`). The hand-written routes in `messaging/approvals.ts` and `messaging/keep-asks.ts` and the rules in `messaging/session-rules.ts` therefore see the same server.

## New models and providers

None. No file under `packages/opencode/src/provider/` changed. Only `gitlab-ai-provider` moved (6.19.0 → 6.23.1, inside the binary). `providers/models.ts` and `model-discovery.ts` need nothing.

## Supported sidecar binary range

- **Provisioned (what DorkOS installs)**: exactly `OPENCODE_PACKAGE_VERSION`, to become **1.19.6**. `providers/provision.ts` re-provisions in place when the installed version drifts from the pin.
- **Verified range for the 1.19.6 client: 1.19.3 ≤ v ≤ 1.19.6.** The client is byte-identical across that range, and the task tool, processor, runner, permission and compaction sources are identical, so a sidecar anywhere in that range behaves the same on everything DorkOS calls. The earlier reports showed the same client surface back to 1.17.13. Older sidecars miss behavior the adapter now relies on (for example the `Subagent failed (task_id: …)` envelope is 1.18.20+, and `NOTES.md` records several facts as "live on 1.19.3"), so below 1.19.3 is unverified.
- **2.x is unsupported.** 1.19.6's desktop app now offers OpenCode 2, and its own note says "Plugins made for OpenCode 1 need an update." A person's own `opencode` (configured `runtimes.opencode.binaryPath`, or `PATH` when nothing is provisioned) gets only a warning from `warnIfVersionDrifted()` in `providers/check-dependencies.ts:157` and keeps running. That gap predates this bump; this release makes 2.x on a person's computer more likely. It is a candidate follow-up issue, not part of this bump.

## Pin sites the bump must move

The lead's uncommitted edits already move `apps/server`, `packages/cli`, `apps/desktop` (`^1.19.6`), the `packages/test-utils` platform packages (`1.19.6`) and the fixture `plugin-dependencies/package.json` (`@opencode-ai/plugin` `1.19.6`). Still at 1.19.3 in the worktree:

1. **`providers/provision.ts:36`** `OPENCODE_PACKAGE_VERSION = '1.19.3'` → `'1.19.6'`. `scripts/__tests__/dependabot-lockstep-families.test.ts` ("holds the opencode sidecar pin at the version the manifests declare for its SDK") fails until it moves. `providers/config-deps.ts:151` installs `@opencode-ai/plugin@${OPENCODE_PACKAGE_VERSION}`, so the plugin follows automatically.
2. **`__tests__/pinned-opencode.ts:34-52`** `OPENCODE_PIN.sha256` and `windowsLayout`. The real-binary tests refuse to run a binary whose hash is not recorded. Hashes of `package/bin/opencode[.exe]` from `npm pack opencode-<platform>@1.19.6` (method checked: the same steps on 1.19.3 reproduce the current `darwin-arm64` and `windows-x64` values):

   | Key                    | 1.19.6 SHA-256                                                     |
   | ---------------------- | ------------------------------------------------------------------ |
   | `darwin-arm64`         | `caf965f08f58574a79a9b5b579856d1cf443e8ed55d310e3529ddd5ae8cf5698` |
   | `linux-x64`            | `aab0a58cd7fc5a1f17495b76c08e79989d331653d8b63156aca2f6e9e36d1173` |
   | `windows-arm64`        | `81acea1a5118eb32812e822a16b44d186e26ca443e722b3105e45726f0a08399` |
   | `windows-x64`          | `9a735720499bfaed8fc62db6f45123aebff929f33af885038068e8068da51cf5` |
   | `windows-x64-baseline` | `520970e4fb362a1be91b52b79960aa5fb24031ceb33f4c47e38a751a6b8a24b9` |

3. **`__tests__/project-plugin-settlement/plugin-dependencies/package-lock.json`** still locks `@opencode-ai/plugin` and `@opencode-ai/sdk` at 1.19.3 (lines 11, 104-106, 111, 133-135) while its `package.json` now says 1.19.6. Only those two entries change (the plugin's other dependencies did not move). npm integrity: plugin 1.19.6 `sha512-eq1+T75FdIwPTiB8WQLV3Kii0TDAqHsC0baQtbpPS5bzgSc2UhGouy10FxedwKXbC/Prm2FgDhoARwwKDd3yhw==`, sdk 1.19.6 `sha512-jYV7s+Tlc5jDILOyWFIgISkPlfk7z3ByqeC8/T9aESZBgSZosQR784U2UoM3ZrJ8S0LJ2cB+IA9xZN7Jj8tnhQ==`.
4. **`__tests__/project-plugin-settlement/prepare-plugin-dependencies.ts:41`** `validatePluginLock` throws unless the locked plugin is the literal `'1.19.3'`. Move it to `'1.19.6'` with the lock. Its test (`prepare-plugin-dependencies.test.ts:15-16`) uses `1.19.3` as the genuine pin and `1.19.4` as a substituted one; the genuine entry has to move too, and the substitute stays valid.
5. **`pnpm-lock.yaml`**, regenerated by the install.

Version literals that are test data, not pins, and need no change for green: `__tests__/config-deps.test.ts:40`, `__tests__/cold-session-list.test.ts:47,353`, the comment in `__tests__/check-dependencies.test.ts:117`. Prose citing "pinned 1.19.3" (`messaging/approvals.ts:354`, `messaging/keep-asks.ts:65`, `messaging/load-gate-hold.ts:46`, `messaging/project-plugin-guard.ts:5`, `messaging/session-rules.ts:10,87`, `providers/config-deps.ts:5`, `NOTES.md`, `apps/e2e/README.md:40`) records where a fact was measured; prior bumps left such records alone.

**Separate pin family, out of scope**: `apps/server/src/services/computers/backend/artifact-pins.ts:19` and `opencode-plugin-archive.json` pin cloud agent computers to OpenCode **1.19.0** (linux-arm64). They already differ from the 1.19.3 pin, and the lockstep test does not cover them. The Bun 1.4.4 security release is a reason to file a follow-up to move them.

## Recommended Feature Adoptions

None.

## Bug Fixes Resolving Known Issues

None that remove a DorkOS workaround (no `TODO`/`FIXME`/`HACK` in the adapter names an upstream fix in this range).

## Post-install checks

1. `pnpm vitest run apps/server/src/services/runtimes/opencode`: includes the runtime conformance suite, `provision`, `check-dependencies`, `config-deps` and `project-plugin-settlement` tests.
2. `pnpm vitest run scripts/__tests__/dependabot-lockstep-families.test.ts`: the pin-family tripwire.
3. The real-binary tests that use `pinned-opencode.ts` on this Mac (`darwin-arm64`): they prove the new hash and run 1.19.6 offline.
4. One live smoke turn per the bump checklist (`contributing/adding-a-runtime.md`, "Bumping a pinned SDK"): `DORKOS_OPENCODE_LIVE=1` with a free local model (see the header of `__tests__/conformance.test.ts`). Include a subagent stop to see the mapper still read "stopped". Never use the `_PAID` variant without the lead's explicit opt-in (`contributing/paid-paths.md`).
5. Confirm the provisioned sidecar re-provisions to 1.19.6 on first use and `opencode --version` reports `1.19.6`.
