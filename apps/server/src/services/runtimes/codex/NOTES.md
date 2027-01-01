# Codex SDK Verification Notes — task 2.2 (additional-agent-runtimes)

Verification of the permission/sandbox/approval mapping against `@openai/codex-sdk@0.142.5`
(pinned; bundles CLI `@openai/codex@0.142.5`). Consumed by tasks 2.4 (event mapper) and
2.5 (facade). Written 2026-07-02.

## Current file protections

Both transport settings now run the app-server. File-change approvals use the shared
protected list and the current turn's roots. DorkOS declines edits it cannot check.
Native reads depend on the sandbox profile, including at Full access. Its protected
paths cover the folders DorkOS names. Files elsewhere may still be readable (DOR-3790).
The SDK findings below describe the older exec transport.

## Evidence basis

No system `codex` install exists on this machine, but the SDK vendors the exact pinned CLI
binary via optional deps, so most findings are **live-verified against the real pinned
binary**, not just types:

- SDK types: `apps/server/node_modules/@openai/codex-sdk/dist/index.d.ts`
- SDK implementation: `apps/server/node_modules/@openai/codex-sdk/dist/index.js` (readable tsup output)
- Vendored CLI binary (live probes, isolated `CODEX_HOME` in the session scratchpad — no real
  `~/.codex` state touched, no authenticated turns run):
  `node_modules/.pnpm/@openai+codex@0.142.5-darwin-arm64/node_modules/@openai/codex/vendor/aarch64-apple-darwin/bin/codex`
  (`codex --version` → `codex-cli 0.142.5`)
- Docs: developers.openai.com/codex (`/noninteractive`, `/agent-approvals-security`, `/config-reference`)
- GitHub: openai/codex issues #24135, #28224, #29463, #17320

Items that still need a **live re-verification with an authenticated login** are flagged
`LIVE-VERIFY` below. Everything else was directly observed.

---

## Verdict 1: Tool approvals — `supportsToolApproval: false` (exec transport only)

The SDK provides **no interactive approval channel**. Declare `supportsToolApproval: false`
and model Codex permission posture as upfront mode selection (sandbox level), not
interactive gating. This is the honest, spec-aligned outcome — capability flags gate the
approval UI off.

Evidence (each independently sufficient):

1. **No approval event type.** The stream union is exactly 8 events
   (`thread.started`, `turn.started`, `turn.completed`, `turn.failed`,
   `item.started/updated/completed`, `error`) — `dist/index.d.ts:106-165`. Nothing carries
   an approval request, and no SDK method answers one.
2. **stdin is closed after the prompt.** `dist/index.js` (`CodexExec.run`):
   `child.stdin.write(args.input); child.stdin.end();` — there is physically no channel to
   deliver an approval response to the subprocess mid-turn.
3. **`codex exec` has no approval flag.** Live `codex exec --help` at 0.142.5 offers only
   `--sandbox` and `--dangerously-bypass-approvals-and-sandbox`; approval policy is only
   reachable as a `-c approval_policy=...` config override (which is exactly how the SDK
   passes `ThreadOptions.approvalPolicy`).
4. **Approval-requiring calls are auto-cancelled in exec mode.** openai/codex#24135:
   MCP tool calls needing approval in `codex exec` fail with "user cancelled MCP tool call"
   (stdin EOF read as rejection); even `approval_policy = "never"` did not convert them to
   auto-approvals. The only bypass is `--dangerously-bypass-approvals-and-sandbox`.
5. **Official docs.** The auto-review doc states approval handling applies "when approvals
   are interactive"; `codex exec` is the non-interactive surface, and the SDK wraps
   `codex exec` exclusively.

Consequences for the facade (2.5): `approveTool()` returns `false` (no pending approvals can
exist); the event mapper (2.4) never emits `approval_required`.

## Verdict 2: `permissionModes` descriptor array

### Decision

Three modes, one per sandbox level, all with `approvalPolicy: 'never'` passed **explicitly**
(ADR-0309: no implicit defaults post-0.132.0). Rationale for `never` everywhere: with no
approval channel, `on-request` produces auto-cancelled escalation attempts and noisy failed
items (#24135); `never` tells the model upfront to work within the sandbox, which is Codex's
own documented posture for automation. The **sandbox is the enforcement boundary**.

Default is `default` → `read-only`, matching `codex exec`'s own default ("By default,
`codex exec` runs in a read-only sandbox", developers.openai.com/codex/noninteractive) and
the spec's conservative-default requirement (§Security).

```ts
permissionModes: {
  supported: true,
  default: 'default',
  values: [
    {
      id: 'default',
      label: 'Read only',
      description:
        'Sandboxed reads — Codex can read files and answer questions, but not edit files, run mutating commands, or access the network.',
    },
    {
      id: 'acceptEdits',
      label: 'Workspace write',
      description:
        'Codex can read, edit, and run commands inside the workspace. Network access stays off.',
    },
    {
      id: 'bypassPermissions',
      label: 'Full access',
      description:
        'No sandbox — full file and network access. Use only in trusted or externally-sandboxed environments.',
    },
  ],
},
```

### Mode → ThreadOptions projection (for 2.5's `ensureSession`/`sendMessage`)

| DorkOS mode id      | `sandboxMode`        | `approvalPolicy` | Codex analog                        |
| ------------------- | -------------------- | ---------------- | ----------------------------------- |
| `default`           | `read-only`          | `never`          | `codex exec` default / "Read Only"  |
| `acceptEdits`       | `workspace-write`    | `never`          | "Auto" preset (headless projection) |
| `bypassPermissions` | `danger-full-access` | `never`          | "Full Access"                       |

Both fields must be passed explicitly on every `startThread`/`resumeThread` (ADR-0309).

`networkAccessEnabled` (→ `-c sandbox_workspace_write.network_access=...`) is an orthogonal
knob on `workspace-write`, defaulting to off (matches Codex's posture). It is deliberately
NOT a fourth mode — keep the mode set at three (less, but better); the facade can expose it
later via `runtimes.codex` config or `features` if a real need appears.

### Enum decision: NO change to `PermissionModeSchema`

All three ids (`default`, `acceptEdits`, `bypassPermissions`) are existing members of
`PermissionModeSchema` (`packages/shared/src/schemas.ts:21-23`). No additive members needed.

Why enum membership matters here (verified): `PATCH /api/sessions/:id` parses the body with
`UpdateSessionRequestSchema` (`apps/server/src/routes/sessions.ts:200`), which types
`permissionMode` as the shared enum — a non-enum mode id would 400 before reaching
`session_metadata` persistence (the DB column itself is unconstrained text,
`packages/db/src/schema/sessions.ts:22`). The test-mode pattern (capability-declared,
non-enum ids) works for display/selection but not for persistence through that route, so
reusing enum ids is strictly better than inventing `codex-*` ids.

Semantic fit is also good, not just convenient:

- `acceptEdits` ↔ workspace-write: "auto-accept file edits" is exactly what the sandbox grants.
- `bypassPermissions` ↔ danger-full-access: same danger semantics; the client's existing
  presentation metadata transfers correctly for free — `ShieldOff` icon + red warn treatment
  (`MODE_ICONS`/`MODE_WARN` in
  `apps/client/src/layers/features/status/ui/PermissionModeItem.tsx`), and
  the live lane special-cases `bypassPermissions` for its warning glyph
  (`features/conversation/ui/LaneContent.tsx`).
- `default` ↔ the runtime's own default posture (read-only for headless Codex).

### `ApprovalMode` value drift (informational)

Live probe of the pinned binary: `-c approval_policy="bogus"` errors with
``expected one of `untrusted`, `on-failure`, `on-request`, `granular`, `never` `` — all four
SDK `ApprovalMode` values parse fine at 0.142.5 (plus `granular`, absent from the SDK type).
The **latest** docs config-reference omits `on-failure`, suggesting deprecation upstream.
We only ever pass `never`, so this is drift to watch on re-pin, not a problem.

## Verdict 3: Interrupt surface (for 2.5 `interruptQuery`) (exec transport only)

- The only interrupt primitive is **`TurnOptions.signal?: AbortSignal`**
  (`dist/index.d.ts:167-172`), passed straight to
  `spawn(this.executablePath, commandArgs, { env, signal })` (`dist/index.js`, `CodexExec.run`).
- Semantics: **per-turn subprocess kill, not a graceful in-turn stop.** Each
  `runStreamed()` call spawns a fresh `codex exec --experimental-json` process
  (subsequent turns use `codex exec ... resume <threadId>`); aborting the signal kills that
  process (Node sends SIGTERM). There is no thread-level kill because no long-lived thread
  process exists — a Thread is just an id plus rollout files under `$CODEX_HOME/sessions/`
  (live-observed: `sessions/2026/...` created per run).
- **The events generator THROWS on abort.** After the readline loop ends, `CodexExec.run`
  throws the spawn `error` (AbortError) or `Codex Exec exited with signal SIGTERM: ...`.
  The facade must wrap iteration, treat abort-caused throws as expected cancellation, and
  emit a graceful turn end rather than an error event.
- Implementation shape for 2.5: keep an `AbortController` per in-flight turn (adjacent to
  the 2.3 thread map); `interruptQuery(sessionId)` aborts it and returns `true` if a turn
  was in flight.
- `LIVE-VERIFY`: that a thread killed mid-turn resumes cleanly via `resumeThread(id)` on the
  next message (rollout-file consistency after SIGTERM). Types/docs say sessions persist
  incrementally; not provable without an authenticated turn.

## Verdict 4: `logs_2.sqlite` unbounded-write defect at the pin

**Partially patched at 0.142.5.** openai/codex#28224 (closed) was fixed across three PRs:

- #29432 "Stop logging every Responses WebSocket event" — shipped **0.142.0** ✓ in our pin
- #29457 "Filter noisy targets from persistent logs" — shipped **0.142.0** ✓ in our pin
- #29599 "Stop persisting bridged log events" — ships **0.143.0** ✗ NOT in our pin

Live probe: a fresh `CODEX_HOME` after ~7 trivial unauthenticated runs already holds a
49 KB `logs_2.sqlite` — the sink is active at the pin, just far less noisy than pre-0.142.0.

**No config mitigation exists.** The sqlite feedback sink ignores `RUST_LOG` (#29463,
#17320), and none of the config-reference logging keys (`log_dir`, `history.*`,
`analytics.enabled`, `otel.*`) govern it. Community workarounds (a SQLite trigger dropping
inserts; symlinking `logs_2.sqlite` to tmpfs) are user-level hacks DorkOS should not apply
to a user's `$CODEX_HOME`.

**Recommendation:** acceptable at 0.142.5 (the two worst offenders are fixed); bump the pin
to ≥ 0.143.0 during P2 stabilization to pick up #29599, and note the residual write churn in
the runtime's docs until then.

**2026-08-07 update:** the pin moved to `~0.147.0` (DOR-1012), well past the ≥0.143.0
threshold above. `#29599` ("Stop persisting bridged log events") is included, so the
`logs_2.sqlite` unbounded-write defect is fully patched at the current pin — the residual
write churn described above no longer applies. Not re-verified live (no re-probe of
`logs_2.sqlite` growth at 0.147.0); recorded from the changelog per
`research/runtime-upgrades/codex-sdk/0.144.1-to-0.147.0/impact-assessment.md`.

**2026-09-08 update:** the SDK and bundled CLI now move together at `0.153.4`.
The account-aware `app-server` probe on that version returned the current six-model
catalog and marked `gpt-6-astra` as the default. The same probe on `0.147.0` logged a
model-cache schema error and omitted Astra, which is why the two packages must remain
on the same current version.

**2026-12-23 update:** the pin moved to `0.180.0` across the whole family. The SDK's
`ThreadItem` union gained `tool_call`, `collab_tool_call`, `function_call_output`,
`hook_prompt` and `sub_agent_activity`; the exec mapper shows none of them. The app-server
protocol dropped the `currentTime/read` server request and added three notifications
(`thread/section/changed`, `thread/sample/textDelta`, `thread/search/partial`), all
`ignored`. `ThreadItem` now carries shared `startedAtMs`/`completedAtMs` beside its
`oneOf`. On Linux, 0.168.0 replaced the `rg` deny-glob scan with an in-process walk that
reads a leading `!` literally, so `policy/hidden-folder-scans.ts` no longer writes skip
keys. See `research/runtime-upgrades/codex-sdk/0.163.0-to-0.180.0/`.

**2026-10-20 update:** the pin moved to `0.163.0` across the whole family (SDK, bundled
CLI, desktop per-platform aliases, `CODEX_PACKAGE_VERSION`, `PINNED_CODEX_APP_SERVER_VERSION`).
The SDK's `index.d.ts` gained only `CyberAccessProgram` and an optional
`TurnOptions.cyberAccessProgram`; the `ThreadEvent` and `ThreadItem` unions are unchanged.
The app-server protocol added four server notifications (`thread/readState/changed`,
`thread/attachment/updated`, `thread/prediction/updated`, `account/gatewayOAuth/changed`),
all disposed as `ignored`, and the snapshot was regenerated from the 0.163.0 binary. See
`research/runtime-upgrades/codex-sdk/0.154.0-to-0.163.0/`.

**2026-09-11 update:** the pin moved to `0.154.0` across the whole family (SDK, bundled
CLI, desktop per-platform aliases, `CODEX_PACKAGE_VERSION`). The npm package is
byte-identical to `0.153.4` — `dist/index.d.ts` hashes to sha256 `954d28be…` at both
versions — so every SDK-surface verdict below carries forward without re-probing the
types. The CLI underneath did move; see
`research/runtime-upgrades/codex-sdk/0.153.4-to-0.154.0/`.

Because the CLI moved and the SDK did not, the bump's verification was the two
checklist steps a `.d.ts` diff cannot answer
(`contributing/adding-a-runtime.md` §"Bumping a pinned SDK", steps 5 and 6).
Both were run against the SDK-vendored `0.154.0` binary on 2026-09-11 and both
passed:

**Step 5 — model picker.** `queryCodexModels()` driven straight at the vendored
binary returned six models, all parsing through `AppServerModelSchema`, with
`gpt-6-astra` still flagged default — the same catalog and the same default the
2026-09-08 probe saw at `0.153.4`, so the release's move of model defaults to
server-side resolution changed nothing observable for this account. Context
windows came back enriched (258400 for the five current models, 121600 for
`gpt-5.3-codex-spark`), which also settles the cache question below.

**The `client_version` cache re-keys itself.** `model-context-windows.ts`
rejects Codex's own `~/.codex/models_cache.json` whenever its `client_version`
differs from the running binary, so a CLI bump necessarily blanks context-window
enrichment until the CLI rewrites the cache. Observed end to end: after the
probe, `models_cache.json` read `client_version: "0.154.0"`, and enrichment was
already working in that same run. Self-healing within the 300-second freshness
window, not a regression.

**Step 6 — live smoke.**

```
DORKOS_CODEX_LIVE=1 pnpm vitest run \
  src/services/runtimes/codex/__tests__/conformance.test.ts
```

44 passed, 9 skipped, ~75s of real turns through the full adapter. The suite's
working directory is a fresh `mkdtemp` the CLI has never been told to trust, so
this is also the workspace-trust check the release's hardening (#42324, #42716)
called for: **no refusal and no prompt** in an untrusted cwd under DorkOS's
headless invocation.

One caveat on step 6 for whoever runs it next: before this bump the live arm
could not run at all. Restoring the real `check-dependencies` under the flag
also restores its `configManager.get('runtimes')` read, and `configManager` is
`undefined` until `initConfigManager()` runs — which no test file gets for free,
so every binary-resolving assertion failed. The suite now boots it against a
throwaway temp dir, which also keeps a configured `binaryPath` from redirecting
the smoke at a binary other than the pinned one.

## Additional live-verified facts for 2.4 / 2.5

- **JSONL events are stdout-only; tracing lines are stderr-only** (verified with separate
  capture files). The SDK's readline-over-stdout parse is safe from log pollution.
- **Stream-level `error` events are NOT always fatal**, despite the type docstring
  ("unrecoverable"). Live sequence during auth failure: five
  `{"type":"error","message":"Reconnecting... N/5 ..."}` events, an
  `item.completed` carrying an `error` item ("Falling back from WebSockets to HTTPS..."),
  more `error` events, then a terminal `turn.failed`. The 2.4 mapper must NOT end the turn
  on `error`; only `turn.failed` / `turn.completed` (or generator throw) terminate. Real
  fatal shape: `{"type":"turn.failed","error":{"message":"..."}}` where the message
  duplicates the final `error` event's message (dedupe opportunity).
- `--experimental-json` (the flag the SDK passes) is accepted at 0.142.5 and emits the same
  stream as the help-documented `--json`.
- `CodexOptions.env` gotcha: when set, the subprocess does **not** inherit `process.env`
  (dist source). Omitting it inherits everything (and the SDK then injects
  `CODEX_INTERNAL_ORIGINATOR_OVERRIDE=codex_sdk_ts`).
  The adapter now sets a complete projected environment on every launch, including
  the shared client with no registered agent or MCP servers (DOR-1904). OS/login
  paths and the approved model profile survive; unknown parent variables require
  owner exact-name opt-in. A registered-agent turn layers its fresh identity and
  exact MCP header environment on top. The SDK still runs `prependPathDirs` and
  adds its own originator marker. The shared client is created lazily on the first
  turn and rebuilt when its binary or owner inheritance-name policy changes.
  Synthetic installed-SDK spawn tests cover both explicit projection and the
  omitted-env regression without invoking the Codex CLI or a model.
- `CodexOptions.codexPathOverride` is where the binary DorkOS resolved wires in. The adapter
  now always sets it (`resolveCodexBinaryPath`: config `binaryPath` → vendored → provisioned
  → PATH), so the SDK's own discovery never runs; when unset the SDK resolves its **own
  vendored binary** from `@openai/codex` optional deps — it does not search PATH, and it
  THROWS rather than reporting when it finds nothing. So execution does not strictly require a system `codex`
  install; auth state (`codex login` under `$CODEX_HOME`) does. `check-dependencies.ts`
  (2.1) probing for a system binary is still the right UX for the login flow.
- `codex exec --ephemeral` exists ("without persisting session files") — must NOT be used;
  resume depends on persisted rollouts.

## Open items flagged for live re-verification (authenticated)

1. Resume-after-interrupt: thread killed mid-turn via AbortSignal resumes cleanly.
2. Confirm no approval-shaped `item.*` payload appears at runtime for sandbox-escalation
   attempts under `approvalPolicy: 'never'` (expected: the command simply fails in-sandbox
   as a `command_execution` item with non-zero `exit_code`).
3. Behavior of `web_search` / `mcp_tool_call` items under `read-only` sandbox.
4. Re-check `on-failure` acceptance on the next SDK re-pin (latest docs dropped it).

---

## Verdict: `supportsSteer: false`, `supportsContextStaging: false` — task 4.4 (persistent-session-runtime)

Originally probed 2026-08-15 against `@openai/codex-sdk@0.147.0` and the system
`codex-cli 0.145.0`
(`~/.local/bin/codex`). Both capability flags stay `false`: the SDK
exposes **no primitive to hand a message to a running turn**, so there is nothing to steer
into or stage onto mid-turn. AC6 asks for a probe rather than a declaration; here is what
was run. Rechecked 2026-09-08 against the then-current SDK and bundled CLI `0.153.4`; the
SDK surface still exposes only turn start/resume operations and no mid-turn input.
Rechecked again 2026-09-11 at `0.154.0`, where the SDK's `dist/index.d.ts` is
byte-identical to the `0.153.4` one, so the finding carries forward unchanged.

### (a) Static probe — the SDK surface (definitive for "does a primitive exist")

`node_modules/.pnpm/@openai+codex-sdk@0.154.0/node_modules/@openai/codex-sdk/dist/index.d.ts`
(278 lines). The `Thread` class (the SDK's whole turn API) declares exactly:

```ts
declare class Thread {
  runStreamed(input: Input, turnOptions?: TurnOptions): Promise<StreamedTurn>;
  run(input: Input, turnOptions?: TurnOptions): Promise<Turn>;
  // id getter; private runStreamedInternal
}
type TurnOptions = { model?: ...; signal?: AbortSignal };   // the ONLY interrupt primitive
```

Both `run` and `runStreamed` START a turn — "a turn encompasses all events that happen while
the agent is processing the prompt" and "completes when the turn ends" (dist docstrings).
There is no `steer`, `inject`, `append`, `input`, or mid-turn `send`. The sole way to affect
an in-flight turn is `TurnOptions.signal` — an `AbortSignal` that CANCELS it. Cancelling is
not steering, and there is no non-turn-opening append, so `supportsContextStaging` is false
for the same reason: every `run`/`runStreamed` opens a turn.

### (b) Live probe — the real installed objects (no model turn, no spend)

Codex is authenticated on this machine (`~/.codex/auth.json` present), but a live model turn
cannot reveal a primitive that does not exist in the API — there is no method to call — and
would spend credits, so the live probe instantiated the REAL SDK objects and enumerated
their methods instead of driving a turn. Run from `apps/server` so module resolution matches
the adapter's:

```
Thread.prototype methods: ["id","runStreamed","runStreamedInternal","run"]
Codex.prototype  methods: ["startThread","resumeThread"]
mid-turn/steer methods  : []          # filtered for steer|inject|append|send|push|feed|interrupt|cancel|abort
```

Corroborated at the CLI: `codex exec --help` (system `codex-cli 0.145.0`) lists no
steer/inject/mid-turn-input flag; stdin is appended as a `<stdin>` block at turn START, and
`resume` starts a NEW turn on a persisted thread — neither reaches a running turn.

### Consequence for the dispatcher (task 4.4)

The codex adapter therefore does NOT implement `deliverIntoTurn` (it omits the optional
method). With both flags `false`, the degradation ladder never asks it to: a `steer` degrades
to `queue` with `degradedBecause: 'unsupported'`, and a `stage` folds into the next dispatch
as an `additionalContext` entry. Nothing a person typed is lost, and the runtime is never
described as able to do something it cannot.

**If a future SDK adds a mid-turn primitive, that is a FOLLOW-UP (declare + implement +
conformance), not a scope expansion here — the result remains `false` at 0.154.0.**

## Current-context usage — verified 2026-09-08 at Codex 0.153.4, re-verified 2026-09-11 at 0.154.0

The SDK’s `turn.completed.usage.input_tokens` accumulates requests across the thread. It is not the current context size, and subtracting the previous turn’s total is also wrong when a turn makes multiple inference requests. Codex’s own rollout record supplies the measurement: `token_count.info.last_token_usage.total_tokens` and `model_context_window`. The [pinned Codex source](https://github.com/openai/codex/blob/rust-v0.154.0/codex-rs/tui/src/token_usage.rs) defines these semantics. DorkOS retains its standard tokens/window percentage; Codex TUI applies an additional display baseline.

The runtime reads only the exact UUIDv7 thread’s bounded rollout tail, with directory-entry, byte and time limits and current-turn freshness checks. Live files take precedence over the archive. Missing or unfamiliar metadata leaves the last valid context reading alone; cumulative SDK input never fills the gap. Output and cache totals retain their SDK meanings. The measurement is persisted through the ordinary status event, so it survives reload without another filesystem read. Model catalog enrichment is separate: it uses fresh, same-version Codex-owned effective limits and can never invent an available model.

## App-server transport — spike verdicts, 2026-10-05 at codex-cli 0.154.0 (DOR-2719, ADR 261005-113107)

Verdicts 1 and 3 above describe the **exec** transport only. Behind `runtimes.codex.transport`
DorkOS can now run Codex on one long-lived `codex app-server` per Codex home
(`transport/app-server-transport.ts`). The spikes that decided its design are in
`research/20261005_codex-app-server-spikes.md`; the verdicts DorkOS builds on:

| Question                                               | Verdict                                                                                                                  | Where DorkOS relies on it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a loaded thread's config change?                   | **No, silently.** `thread/resume` on a loaded thread succeeds and ignores the new `config`; only a cold load applies it. | `app-server/thread-loader.ts` fingerprints each load and marks the process stale instead of resending.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Does `turn/start` take `config`?                       | **No.** Unknown params are dropped, never rejected.                                                                      | Strict outbound zod schemas + `protocol-schemas.test.ts` against the committed snapshot.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Per-thread MCP server with a literal header?           | Yes; merges with `config.toml`'s servers.                                                                                | The `dorkos` and connector servers carry a **thread key**, resolved by the listener to the open turn's binding only.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Per-thread provider with a literal bearer?             | Yes, fixed for the loaded life.                                                                                          | Credits threads point at the loopback relay with a per-process relay key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Per-thread environment for the agent's commands?       | Yes (`shell_environment_policy.set`).                                                                                    | The identity token rides it. **Recorded** (`app-server.binary.test.ts`): a stdio MCP server Codex launches does NOT see it — on exec it inherited the process environment. Spec `agent-trust` §3.1 only promises it to the agent's own `dorkos` commands.                                                                                                                                                                                                                                                                                           |
| Does a writable thread write trust into `config.toml`? | **Yes, on both transports**, and then loads the project's `.codex/config.toml`.                                          | An in-memory `projects.<realpath cwd>.trust_level` in every load stops the write. Person's home: their own verdict, else `trusted` at Full only (with an Activity line when the folder has its own `.codex/config.toml`) and `untrusted` at workspace write, so a cloned repo's MCP servers never start below Full (DOR-4408), and an `untrusted` load of a folder that has its own `.codex/config.toml` tells the model so on its first turn (DOR-4447); credits home: always `untrusted`. A legacy exec setting builds this same app-server load. |
| One process, many threads?                             | Yes; MCP servers start per thread.                                                                                       | One process per (binary, `CODEX_HOME`, env fingerprint): in practice the person's home and the credits home.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `initialize` with `experimentalApi`?                   | Works.                                                                                                                   | Always opted in; the snapshot pins that surface.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `turn/start` on a busy thread?                         | **Steers into it** and answers the existing turn id.                                                                     | The transport keeps its own open-turn map and refuses a second turn locally.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

**Trust written before Oct 5 2026 (DOR-4410).** Before the app-server, a writable exec chat let
Codex write `trust_level = "trusted"` into the person's `config.toml`, and a recorded verdict
wins over the DOR-4408 rule, so those folders still load their own settings below Full. DorkOS
cannot tell them from the person's own entries and never edits the file: once per install it
names every folder `config.toml` marks trusted, in one Activity line
(`app-server/trusted-folders-notice.ts`), so the person can review them in Codex. The Full
Activity line checks `.codex/config.toml` in every folder from the repo top down to the chat's.

P1 posture (spec phase P1): `approvalPolicy: 'never'` with exec's sandbox mapping, every server
request refused (nothing is ever accepted), `supportsPersistentSession: true` the only added
capability, and `auto` still resolves to exec. Stop on app-server answers `acked` when Codex
winds the turn down within 3 s and `unconfirmed` when it does not — never a killed process,
which would end every other Codex chat in that home. P2 (below) replaced the approval posture.

**A stop Codex never confirms.** When DorkOS gives up waiting (`unconfirmed`), Codex's turn
is still running: it runs to its own end, and on a credits thread it keeps billing until it
does. DorkOS asks it to stop again before the next turn on that thread, again before reloading
the thread for fresh credentials, and once more when it forks away from a thread whose turn
will not stop. None of those can force it; only the process ending does, and that would end
every other chat in the home.

### P2 — approvals, questions, elicitations and steer (2026-10-05, codex-cli 0.154.0)

On the app-server transport only (exec is unchanged and keeps Verdict 1):

| id                  | sandbox              | `approvalPolicy` | `asks`       | `reach`      | label           |
| ------------------- | -------------------- | ---------------- | ------------ | ------------ | --------------- |
| `default`           | `read-only`          | `on-request`     | `always`     | `edit`       | Ask first       |
| `acceptEdits`       | `workspace-write`    | `on-request`     | `when-risky` | `workspace`  | Workspace write |
| `bypassPermissions` | `danger-full-access` | `never`          | `never`      | `everything` | Full access     |

Any mode id the table does not know asks `on-request`, never `never`. `permissionModes.denyReason`
is `false` (Codex's decisions carry no reason text). Server requests become cards
(`app-server/server-requests.ts`); unanswered ones park like the other runtimes' and are declined at
the park ceiling; a stop cancels them before `turn/interrupt`.

Verified on the vendored binary with a scripted local provider (`app-server.binary.test.ts`,
free):

- A command the model runs with `sandbox_permissions: "require_escalated"` arrives as
  `item/commandExecution/requestApproval` AFTER its `item/started`, with the item's id. Approved, it
  runs; `decline` leaves it `declined` and it never runs.
- `availableDecisions` on 0.154 lists `accept`, `acceptWithExecpolicyAmendment` and `cancel` — not
  `acceptForSession` and not `decline`. `decline` is still accepted. DorkOS offers "for this
  session" only when Codex lists it.
- The first server request's JSON-RPC id is `0`.
- `turn/steer` with `expectedTurnId` lands in the running turn: a `userMessage` item carrying the
  `clientUserMessageId`, the next model request carries the words, and no `turn/started` fires. A
  stale id answers "expected active turn id …"; no turn answers "no active turn to steer".
- `thread/fork` of a thread that never ran a turn answers "no rollout found"; the loader starts it
  again instead.

MCP tools under Ask first (fake MCP server on 127.0.0.1, review item 4): a tool with no
annotations arrives as `mcpServer/elicitation/request`, `mode: "form"`, an EMPTY `requestedSchema`
(`{type: object, properties: {}}`), `_meta: {codex_approval_kind: "mcp_tool_call", persist:
["session","always"], tool_description, tool_params, tool_params_display}`, and the tool named
only in the message (`run tool "delete_repo"`), after the call's `item/started`. It runs only once
accepted. A tool its own server marks `readOnlyHint: true` runs WITHOUT asking, even in a read-only
sandbox, so Ask first's promise says read-only "commands and tools"; the hint is the server's own
claim. DorkOS trusts the approval label only when the request asks for nothing and the turn has a
running call of that server and tool; one match gets that call's card, several get a card of their
own.

A question with an `isSecret` field is not drawn until the client has masked input (DOR-2726):
Codex gets no answer and the turn gets a status line saying why.

**Starting a Codex chat from another chat (DOR-2714's ceiling).** Ask first declares exactly
what Claude Code's `default` declares (`asks: 'always'`, `reach: 'edit'`, decided 2026-10-05 in
P3): both ask before any change, and an approved step can go further. So a Claude chat in
Default, Accept edits or Auto may start a Codex chat in Ask first; only Full access may start
Workspace write or Full access; Plan (reach `read`) starts none on app-server. Never a climb.
Pinned by `__tests__/start-permission-ceiling.test.ts`.

### P3 — work that outlives the turn, reconciliation, and the default (2026-10-05, codex-cli 0.154.0)

`runtimes.codex.transport: auto` resolves to **app-server** from P3 (`resolveCodexTransport`
only; no migration; an explicit `exec` is honoured). ADR 261005-113107 is accepted; ADR-0309 is
superseded. Verdicts 1 and 3 above now describe the `exec` fallback only.

Verified on the vendored binary with a throwaway `CODEX_HOME` and a scripted local provider
(`app-server/__tests__/app-server.binary.test.ts`, free; the probes behind them are recorded
here):

- **A background command.** `exec_command` with a short `yield_time_ms` leaves the command
  running: its `commandExecution` item (`source: unifiedExecStartup`, with a `processId`) is
  still `inProgress` at `turn/completed`, and `thread/backgroundTerminals/list` names it. When it
  ends, `item/commandExecution/outputDelta` and `item/completed` (with `exitCode` and
  `aggregatedOutput`) arrive under the OLD turn id. **Codex starts no turn of its own**: the
  provider sees no further request. DorkOS wakes the chat itself (`app-server/background-work.ts`).
- **`thread/backgroundTerminals/terminate`** answers `{terminated: true}` and the terminal then
  reports a late `item/completed`; an unknown process id answers `{terminated: false}`.
- **A killed `codex app-server` leaves its background commands running** (SIGKILL; the shell and
  its `sleep` survived as orphans). So a crash is reported as "DorkOS lost track of it", never
  "stopped", and DorkOS shutdown terminates tracked commands before it stops the process.
- **Wake rules** (DOR-2065's lesson): a wake follows a completion and nothing else; completions
  within 1.5 s coalesce into one; a model turn starts only after the work's own turn
  `completed` and nobody stopped the task; the four-hour ceiling terminates once and never wakes
  the model. A never-ending command (`sleep 600` in the binary test) never wakes the chat.
- **Thread reconciliation** (`thread/read`, metadata only, before a cold resume): a stored thread
  reads fine even unloaded; a deleted one (`thread/delete`) reads `thread not loaded: <id>` and
  resumes as `no rollout found …` — the same words a never-run thread gets, so `thread/read` is
  what tells them apart. A bound thread always ran a turn, so either answer starts it fresh with
  the notice. An archived one (`thread/archive`) reads fine and refuses resume with
  `session <id> is archived. Run codex unarchive …` (inner backticks dropped); it starts fresh with its own notice and
  stays archived. The loader's old `^thread not found` resume branch never fired at 0.154.
- `thread/backgroundTerminals/list|terminate` and `turn/start` on an unknown thread answer
  `thread not found: <id>`; `thread/read` says `thread not loaded: <id>`. Both classify as
  `thread-not-found`.

### DOR-2519 — helper lifecycle on Codex 0.163.0 (2026-11-20)

The November 20 macOS app-server witness used an isolated Codex home and scripted loopback
responses. The parent thread's `subAgentActivity` produced one `background_task_started` and
one `background_task_done` with `completed` status and the same helper thread ID. The parent
returned its own reply and one `done` event. On Linux ARM64 the same helper card survived
completion and reload in a browser with the pinned Codex and scripted loopback responses.

Live chat folds `subagent_update` by task ID. Runtime conformance covers starts and finishes.
Imported chats show one card per recorded helper, with untracked when its outcome is missing.

The app-server client logs one fingerprint per unknown thread item type, with a fixed cap
per connection.

**T21 on Codex 0.180.0.** With scripted loopback responses on macOS, the parent connection
also received the helper thread's own items. A helper that finished normally after the parent
turn produced a final parent `subAgentActivity`. Stop and Stop All each read the helper's running
turn with `thread/read {includeTurns: true}` and interrupted that exact turn. Only the helper's
`turn/completed` reported the interruption. Either thread can now finish the tracked task once.
The regression in `app-server/__tests__/helper-stop.test.ts` checks that a stopped helper
releases its process and never wakes the model. Live inference remains unverified, so
`RT-LIFE-03` stays `partial` for Codex.

**Configured roles.** The pinned upstream loader discovers role files, validates their metadata
and merges definitions in layer order. The app-server's `config/read` can expose raw role
declarations. An effective role catalog is unavailable through the pinned protocol, and DorkOS's
Codex `getSupportedSubagents()` currently returns an empty list.
[Native role loader](https://github.com/openai/codex/blob/83086188ae0614bd882818ff1aa23f3194962012/codex-rs/agent-roles/src/loader.rs#L23-L116) ·
[Config read implementation](https://github.com/openai/codex/blob/83086188ae0614bd882818ff1aa23f3194962012/codex-rs/app-server/src/config_manager_service.rs#L119-L176)
