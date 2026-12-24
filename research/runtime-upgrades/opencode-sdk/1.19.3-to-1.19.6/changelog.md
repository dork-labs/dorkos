---
title: '@opencode-ai/sdk, opencode-ai sidecar and @opencode-ai/plugin changelog: 1.19.3 to 1.19.6'
date: 2026-12-23
type: implementation
status: active
tags: [runtime-upgrade, opencode, opencode-sdk, sidecar, upkeep]
---

# @opencode-ai/sdk Changelog: 1.19.3 → 1.19.6

**Generated**: 2026-12-23 (read-only analysis in `dorkos-worktrees/upkeep-1a-runtime-sdks` at `24520c7592`)
**Sources**:

- npm registry `time` and `dist-tags` for `@opencode-ai/sdk`, `opencode-ai` and `@opencode-ai/plugin` (`npm view <pkg> time --json`)
- GitHub Releases, `anomalyco/opencode` (the repo `sst/opencode` now redirects there; `gh api repos/sst/opencode` reports `full_name: anomalyco/opencode`): [v1.19.4](https://github.com/anomalyco/opencode/releases/tag/v1.19.4), [v1.19.5](https://github.com/anomalyco/opencode/releases/tag/v1.19.5), [v1.19.6](https://github.com/anomalyco/opencode/releases/tag/v1.19.6)
- Tag compare [v1.19.3...v1.19.6](https://github.com/anomalyco/opencode/compare/v1.19.3...v1.19.6) (24 commits, 259 files), read file by file for the server, session and tool code
- PR bodies [#58258](https://github.com/anomalyco/opencode/pull/58258), [#62270](https://github.com/anomalyco/opencode/pull/62270), [#54936](https://github.com/anomalyco/opencode/pull/54936)
- Byte diff of the packed npm tarballs `@opencode-ai/sdk` and `@opencode-ai/plugin`, 1.19.3 against 1.19.6
- SHA-256 of the native executables in `opencode-<platform>@1.19.6` (from `npm pack`)

**Releases covered**: 3 (1.19.4, 1.19.5, 1.19.6). The repo ships no `CHANGELOG.md`.

| Version | `@opencode-ai/sdk` published | `opencode-ai` published | `@opencode-ai/plugin` published |
| ------- | ---------------------------- | ----------------------- | ------------------------------- |
| 1.19.4  | 2026-10-22T13:03:16Z         | 2026-10-22T13:03:43Z    | 2026-10-22T13:04:33Z            |
| 1.19.5  | 2026-10-28T06:18:05Z         | 2026-10-28T06:17:11Z    | 2026-10-28T06:18:15Z            |
| 1.19.6  | 2026-11-17T07:22:10Z         | 2026-11-17T07:22:20Z    | 2026-11-17T07:22:37Z            |

`latest` is **1.19.6** for all three packages on 2026-12-23. Every other dist-tag is a snapshot or pre-release channel and is ignored, per `runtime-deps.json`.

All three releases were cut from upstream's `v1` maintenance branch (each PR's `base` is `v1`); OpenCode 2 is a separate line.

## Breaking Changes 🔴

**None on DorkOS's surface.**

- `@opencode-ai/sdk` 1.19.3 → 1.19.6: the only file that differs in the packed tarball is `package.json`, and only its `version` field. Every `.d.ts` and `.js` file is byte-identical, including the `/v2` subpath.
- `@opencode-ai/plugin` 1.19.3 → 1.19.6: the only file that differs is `package.json`: `version` and its `@opencode-ai/sdk` dependency (`1.19.3` → `1.19.6`). No other dependency moved (`@ai-sdk/provider 3.0.8`, `effect 4.0.0-beta.83`, `zod 4.1.8` unchanged).
- `opencode-ai` 1.19.6: same set of 12 platform `optionalDependencies` as 1.19.3, and the same `bin`.

## Deprecations 🟡

None.

## New Features 🟢

### v1.19.6 — Desktop offers the OpenCode 2 upgrade

- "OpenCode 1 now offers the upgrade to OpenCode 2.0. OpenCode 2 downloads in the background and installs only when you choose... Plugins made for OpenCode 1 need an update." ([release](https://github.com/anomalyco/opencode/releases/tag/v1.19.6), PR #64153, files under `packages/desktop/` and `packages/app/` only.)
  - **API**: none. Desktop app updater only; no change under `packages/opencode/src/` or `packages/sdk/`.
  - **Use case for DorkOS**: none. It matters only as a source of 2.x binaries on a person's computer (see the impact assessment, supported range).

## Bug Fixes 🔧

- **v1.19.5 / #58258** "fix(server): align connect route checks" ([PR](https://github.com/anomalyco/opencode/pull/58258), merged 2026-10-23; not in any release note: its commit `b782d9d7f6` lands after `sync release versions for v1.19.4` and before `v1.19.5`, so 1.19.5 is the first release with it). The one place the server skips credential checks (a PTY connect that carries a `?ticket=`) used to be decided by a regex on the raw URL path (`hasPtyConnectTicketURL`, removed from `packages/opencode/src/server/shared/pty-ticket.ts` and `packages/protocol/src/groups/pty.ts`). It is now decided from the route the HTTP router actually selected (`route.route.path === PTY_CONNECT_PATH`), in both `packages/opencode/src/server/routes/instance/httpapi/middleware/authorization.ts` (`ptyConnectAuthorizationLayer`) and `packages/server/src/middleware/authorization.ts` (`authorizationLayer`). The new code comment: "so authorization and dispatch cannot disagree about the request path". Upstream files it as a bug fix; it is auth-path hardening. **Security-relevant**: DorkOS runs the sidecar with `OPENCODE_SERVER_PASSWORD`.
- **v1.19.5 / #54936** "Failed TUI worker requests now return an error instead of leaving the caller hanging" ([release](https://github.com/anomalyco/opencode/releases/tag/v1.19.5), [PR](https://github.com/anomalyco/opencode/pull/54936)). `packages/opencode/src/util/rpc.ts`: the TUI's worker RPC now replies with the error when a handler throws. The PR scopes it to the TUI (`opencode --port <taken>` hung on a blank screen). DorkOS runs `opencode serve`, not the TUI.
- **v1.19.6 / #62270** "Sessions with many images no longer send oversized requests. When the images in a session's history pass 25 MiB, the oldest are replaced with a placeholder." ([release](https://github.com/anomalyco/opencode/releases/tag/v1.19.6), [PR](https://github.com/anomalyco/opencode/pull/62270)). New `boundImages()` in `packages/opencode/src/session/message-v2.ts`, applied at the end of `toModelMessagesEffect`: once inline images pass 25 MiB, the oldest become the text `[This image was removed to reduce the request size and is no longer visible. ...]` until 15 MiB remain. It rewrites only the model request built from history, not the stored parts.
- **v1.19.6 / #62270** "A provider error for a request body that is too large now starts compaction and a retry instead of failing the turn." `packages/llm/src/provider-error.ts` adds `/request body too large/i` and `/multimodal data size is too large/i` to the context-overflow patterns, so those provider errors now compact and retry, the same way HTTP 413 and `context_length_exceeded` already did.

## Performance ⚡

- None noted.

## Security (sidecar runtime) 🔒

- **v1.19.4** "Upgraded the bundled Bun runtime to 1.4.4, which includes [security fixes](https://bun.com/blog/bun-v1.4.4#security) for Brotli, TLS, HTTP/1.1, HTTP/2, HTTP/3, WebSocket, and `fetch`, and updates root certificates to NSS 3.131.1." ([release](https://github.com/anomalyco/opencode/releases/tag/v1.19.4), commit `baec69bae8`, #58088). The sidecar is a Bun single-file binary, so this changes the HTTP server DorkOS talks to and the `fetch` the sidecar uses to reach model providers. The Bun advisories themselves were not read for this report.
- **#58258** above.

## Internal ⚪

- Release and CI plumbing for the `v1` branch: new `.github/release/*` scripts, signing, AWS-secrets and runner changes, many workflows removed (#58899, #59665, #59782, #59808, #59832, #62957, #63458, #64349, #64356).
- `remove unused exports and imports` (#59673) and `remove unused files` (#59669): deletes `session/prompt/copilot-gpt-5.txt`, `session/prompt/plan-reminder-anthropic.txt`, `tool/plan-enter.txt`, `util/defer.ts`, `util/signal.ts`, `storage/schema.ts`, `sync/schema.ts`, `effect/bootstrap-runtime.ts`, and unused exports such as `Installation.getReleaseType`, `Installation.isPreview`, `ConfigMarkdown.fallbackSanitization`, `DEFAULT_CSP`. Import-only edits in `session/llm.ts`, `session/llm/request.ts`, `session/overflow.ts`, `session/instruction.ts`, `config/config.ts`, `account/account.ts`, `control-plane/workspace.ts`, `skill/discovery.ts`, `lsp/client.ts`.
- Dependency bumps inside the binary: Bun 1.4.4, `gitlab-ai-provider` 6.19.0 → 6.23.1 (#58998), `@ff-labs/fff-bun` 0.9.4 → 0.10.5; musl native packages for cross builds (#58107).
- No new models or providers: no file under `packages/opencode/src/provider/` changed (`provider.ts` blob is identical at both tags).

## Error strings on abort, interrupt, cancel and failure (upgrade_notes check)

Blob SHAs at `v1.19.3` and `v1.19.6` (GitHub contents API), every file the subagent mapper cites:

| Upstream file                                 | Blob SHA (both tags) | Changed?                      |
| --------------------------------------------- | -------------------- | ----------------------------- |
| `packages/opencode/src/tool/task.ts`          | `d8ca640cfb`         | no                            |
| `packages/opencode/src/session/prompt.ts`     | `0f85d44f20`         | no                            |
| `packages/opencode/src/session/processor.ts`  | `9f8530929c`         | no                            |
| `packages/core/src/session/runner/llm.ts`     | `b509f3cb74`         | no                            |
| `packages/opencode/src/effect/runner.ts`      | `f21a61c97e`         | no                            |
| `packages/core/src/v1/session.ts`             | `b4ce31e5f0`         | no                            |
| `packages/opencode/src/session/run-state.ts`  | `5cefdd04a3`         | no                            |
| `packages/opencode/src/background/job.ts`     | `261f5ad02b`         | no                            |
| `packages/opencode/src/session/compaction.ts` | `75d6374bfa`         | no                            |
| `packages/opencode/src/session/retry.ts`      | `284c0f0ade`         | no                            |
| `packages/opencode/src/permission/index.ts`   | `2e27ff2424`         | no                            |
| `packages/opencode/src/session/message-v2.ts` | differs              | yes, `boundImages` added only |

`message-v2.ts` changed only by the image cap: the `AbortedError` construction the mapper's trace goes through is untouched (its three hunks are the size constants and placeholder text near line 49, the `boundImages(...)` wrap of `toModelMessagesEffect`'s return near line 424, and the new `boundImages`/`replaceImages`/`inlineBytes` functions from line 445; `AbortedError` is still built at lines 687 and 718 of the 1.19.6 file). `task.ts` at `v1.19.6` still emits exactly `Subagent failed (task_id: ${id}): ${message}` (lines 218, 222), `Task failed` (339) and `Task cancelled` (340). **No abort, interrupt, cancel or failure string changed in this range.**

## Companion

See `impact-assessment.md` in this directory.
