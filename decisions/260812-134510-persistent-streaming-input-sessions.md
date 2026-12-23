---
id: 260812-134510
title: Persistent streaming-input sessions for claude-code, with resume as the recovery path
status: accepted
created: 2026-08-12
spec: persistent-session-runtime
supersedes: null
amends: null
superseded-by: null
---

# 260812-134510. Persistent streaming-input sessions for claude-code, with resume as the recovery path

## Status

Accepted — implemented by spec `persistent-session-runtime` phase P3 (PRs #975, #976, #979, #980, #981, #982, #983, #993).

**Amended by** [261124-174221](261124-174221-one-memory-aware-budget-for-agent-work-on-a-computer.md) (accepted 2026-11-25, not built yet: DOR-5192): the warm process count becomes one input to one memory-aware budget for the computer, and a host with nothing reclaimable waits instead of being refused. Until that is built, the code does what this record says.

**Amended by** [261223-012246](261223-012246-capacity-limits-wait-name-their-setting-and-guard-only-real-resources.md) (accepted 2026-12-23, DOR-5754): session records are no longer a refusal ceiling. `MAX_SESSIONS` is gone; idle records are cleared past a soft size that follows the warm ceiling, and a busy record is never refused. The warm ceiling below stands.

**Amended by** [260915-202228](260915-202228-a-warm-process-ends-only-when-it-is-quiet.md) (A warm process ends only when it is quiet, and everything it says is projected). That ADR was accepted, so these retirements are in effect.

**Exactly these passages are retired:**

- In "The two-timer model": "**Eviction implies a reap; a reap never implies eviction.** When a session record is evicted, its process is reaped first." A session whose process is holding background work (a live helper agent, Monitor or unknown task, an owed notification, or an open runtime turn) is no longer evicted until that work ends or a 4-hour ceiling passes. Eviction still implies a reap once it happens.
- In "The two-timer model": "a reap costs nothing observable" and "the only visible consequence is that the next turn pays a resume it would otherwise have skipped". These now hold only for a **quiet** process. A reap or relaunch that would end live background work waits instead.
- In "The relaunch pin list": "**relaunch** (a change forces reap-and-relaunch)", read as "at the next dispatch, whatever the process is doing". A relaunch pin change now waits for the process to be quiet, holding the message as a gated queue row, unless the operator chooses Switch now. A change to the session's own account credentials stops the process when the configuration changes.
- In "The warm ceiling": "a host is only refused when nothing is reclaimable — every process either mid-turn or parked on a person". A process holding background work is also not reclaimable.
- The Positive bullet "A reap is invisible, so the 5-minute idle window is aggressive without being risky, and the warm ceiling can bound subprocess count without ever refusing a session." A busy process can now hold a warm slot for up to the ceiling, so the warm ceiling can refuse a new session.

**Everything else here stands and is still the governing decision:** one persistent `query()` per active session; `WARM` as a real state; resume as the recovery path; the per-session opt-in; the two timers and their owners; separate warm and session ceilings; the exhaustive pin list and each pin's relaunch-or-live disposition; the account pin as a security control, compared first and unconditionally; the DOR-1309 amendment and the DOR-1291 note. **That is why this ADR stays `accepted` rather than `superseded`.**

**Amended by** [261124-150517](261124-150517-turns-survive-restarts-run-record-outbox-capped-recovery.md) (accepted 2026-11-24): "**The persistent process does not survive a DorkOS restart.** This is deliberate and inherited" is retired as a design choice. Resume as the path taken after a crash, a restart or a cold start stands, and that record relies on it.

This is the process-model half of the persistent-session work. Its companion is [ADR 260811-184735](260811-184735-server-owned-durable-message-queue.md) (the server-owned durable message queue, "ADR-c"), which owns the queue that survives the reap this ADR introduces. Read together: the queue makes a message durable, and this ADR makes the process that consumes it warm. Neither is safe without the other — a warm process that dropped queued work on a reap, or a durable queue feeding a cold subprocess every turn, would each miss the point.

## Context

The claude-code runtime ran **resume-per-message plus held-stream-within-turn**. Every turn built a fresh SDK `query()`, resumed the prior SDK session, held stdin open only long enough to answer control requests inside that one turn, and closed the process on the first `result`. The subprocess, its MCP connections, and its prompt cache therefore lived and died inside a single turn. Turn two of a conversation paid for a fresh subprocess, a fresh MCP handshake, and a cold prompt cache all over again.

That shape did not just cost latency and cache; it bred a family of fragilities that only existed because resume ran on the hot path of every message:

- **Anchor hacking.** The CLI's resume classifier will inject a synthetic "continue" turn if it decides a resumed session was mid-thought. DorkOS had to plant an anchor to stop it — a workaround whose only job was to talk the CLI out of a turn nobody asked for.
- **Substring-matched resume-failure retries.** A resume that failed was detected by matching against error-message substrings, and the recovery was to restart the session **as new**. A brittle string match sat between a person's conversation and its own history.
- **The canonical-id rebind.** When a new session gained its real id, the rebind had to move every consumer to the new id **mid-turn**. That dance cost two incidents (DOR-493, DOR-838).

None of these are bugs in isolation; they are the tax of doing a recovery operation — resume — on every single message instead of only when recovery is actually needed.

## Decision

**One persistent `query()` per ACTIVE claude-code session, with `WARM` as a real state, an idle timer that closes the process, and resume demoted to the recovery path.**

- A session's subprocess is held across turns. Between turns it sits in `WARM`: process up, MCP connections live, prompt cache hot, no turn open. `WARM` is a genuine state in the pump's state machine (`session-pump.ts`), not an accident of a `try/finally`. Making it real is the whole point — it is what buys warm cache, and later (P4) steering and staging.
- **Resume is demoted, not deleted.** It stops being the per-message mechanism and becomes exactly what it always should have been: the recovery path taken on a crash, a restart, or a cold start. The anchor hack, the substring-matched retry, and the rebind survive only there, off the hot path, where a session actually needs rebuilding from its transcript.
- This is a **per-session opt-in** (`runtimes.claudeCode.persistentSession`, shipped OFF). The capability flag `supportsPersistentSession: true` says the adapter **can** hold a process across turns, never that every session does; a default install still starts one process per message and `getSessionWarmth` honestly answers `cold`. Turning the opt-in on takes effect at a session's next message; turning it off does not retroactively cool a session that is already warm — it keeps its process until an idle reap, an eviction, a warm-ceiling reclaim, or a restart.

### The two-timer model, and why they must never be conflated

There are two independent timers, with two owners, and confusing them would either kill live conversations or leak subprocesses:

| Timer                | Constant                | Default | Owner                                        | What it retires                             |
| -------------------- | ----------------------- | ------- | -------------------------------------------- | ------------------------------------------- |
| **Process idle**     | `SESSIONS.WARM_IDLE_MS` | 5 min   | `SessionPump` (the claude-code adapter)      | the **process** — `WARM → REAPED`           |
| **Session eviction** | `SESSIONS.TIMEOUT_MS`   | 30 min  | `SessionStore.checkSessionHealth` (platform) | the **session record** — the person's place |

**Eviction implies a reap; a reap never implies eviction.** When a session record is evicted, its process is reaped first. But when a process is reaped for idleness, the record, the transcript, and the conversation are all untouched — the next message simply resumes into them and the person cannot tell anything happened.

That invisibility is exactly what makes the short window safe to set. Five minutes would be a reckless eviction timeout — it would throw away someone's place while they thought between turns. But it is a perfectly safe **reap** timeout precisely because a reap costs nothing observable: the only visible consequence is that the next turn pays a resume it would otherwise have skipped. Long enough to keep the warm cache across a pause for thought; short enough that a session abandoned mid-afternoon is not still holding a CLI subprocess and its MCP children at dinner.

### The warm ceiling is a separate number from the session ceiling, on purpose

`SESSIONS.MAX_WARM_SESSIONS` (default **12**) counts **processes**. `SESSIONS.MAX_SESSIONS` (default **50**) counts **session records**. They are deliberately different numbers because they are different kinds of limit:

- **Warmth is a cache, so it is LRU-rationed.** The thirteenth warm session does not fail; the least-recently-used warm process is reaped to make room, and a host is only refused when nothing is reclaimable — every process either mid-turn or parked on a person. LRU is exactly right for a cache, and fifty concurrent CLI subprocesses plus their MCP children on a laptop is not a shape to ship.
- **Session records are not a cache**, so `MAX_SESSIONS` stays a hard refusal ceiling — `ensureSession`'s throw remains the genuinely exceptional path it has always been.

Collapsing the two into one number would force a choice between refusing sessions too early (if 12) or holding too many subprocesses (if 50). Keeping them separate lets records stay generous while processes stay bounded.

### The relaunch pin list, and the account pin as a security control

A warm process pins whatever it was launched with. Change any pinned value and the next turn would silently run under stale settings unless the process is reaped and relaunched first. The pin list (`launch-fingerprint.ts`, `PIN_DISPOSITIONS`) is therefore exhaustive, and each field is classified as either **relaunch** (a change forces reap-and-relaunch) or **live** (a change is applied to the running process):

- **Relaunch pins:** `cwd`, the Claude **account root** (`CLAUDE_CONFIG_DIR`), the resolved credential env, the agent identity, the system-prompt append, `settingSources`, the rest of the process `env`, `effort` (with its `thinking` block), and `fastMode`.
- **Live pins:** `mcpServers` (`setMcpServers`), `plugins` (`reloadPlugins`), `permissionMode` (`setPermissionMode`), and `model` (`setModel`).

**The account pin is a security control, not an optimization detail.** A Claude account _is_ a config directory: it carries that account's transcripts and its own sign-in, so the account a process launched under is the account its work **bills to**. A dispatch that rode a process launched under a different account would bill a paying client's conversation to someone else. No other row has that consequence. So the account is compared **first and unconditionally**, ahead of any other pin and with no "these fingerprints are otherwise identical" shortcut in front of it, and again through the ordinary pin loop; a cross-account reuse is its own error class (`AccountPinViolationError`) because it is a security event, not a bug. Two string compares is a trivial price to never send someone else's invoice.

## Amendment — 2026-08-18 (DOR-1309): the canonical-id rebind is a THIRD incident, on the hot path this ADR was supposed to keep it off

Status stays **accepted**; this narrows one consequence of the decision, it does not reopen it.

The Context section names two incidents the mid-turn rebind cost before this ADR — DOR-493, DOR-838 — both on the resume-per-message path this ADR demotes, and the Decision says resume's fragilities, the rebind included, "survive only there, off the hot path." That is true about WHERE the rebind runs: a persistent session's first turn is a genuine cold start, so it still gets its canonical id re-minted mid-stream (`system/init`, ADR-0267) exactly as a cold-start turn always has. It said nothing about who has to hear about it once it happens.

DOR-1309 was the third incident, and it happened on the pump's hot path rather than the demoted resume path. `PersistentDispatch.bundles` and `SessionPumpRegistry.entries` — the two structures that hold this ADR's warm process state — were keyed by whatever raw id a caller passed, never resolved through the same alias graph `SessionStore` already keeps for its own reverse index. A session's second message, sent under the id the first message's rebind had just taught the client, missed the pump entirely and warmed a SECOND process beside the first — which then sat orphaned, holding memory, until the idle reap this ADR's `WARM_IDLE_MS` describes above. Turn two paid the cost turn one was supposed to have already paid, on the very path built to make turn two fast.

**The invariant this settles for every future per-session registry in this adapter**: any structure that holds process state keyed by session identity resolves that identity through `SessionStore.sessionKeyOf` before it ever touches its own map — never by whichever id a caller happened to pass. `PersistentDispatch` and `SessionPumpRegistry` both take that resolver at construction now (`services/runtimes/claude-code/sessions/persistent-dispatch.ts`, `session-pump-registry.ts`); the next per-session structure this adapter grows inherits the same obligation, and does not get to invent its own alias tracking to meet it — `SessionStore` is the one place that already has to know a session's whole rename chain, so it is the one place anything else may ask.

## Note — 2026-09-02 (DOR-1291): the phantom-cancellation class is quiet, and persistence is NOT shown to be why

Status stays **accepted**; this records a measurement outcome the programme was carrying, and changes nothing this ADR decided.

The persistent-session programme carried an adjacent hypothesis: that holding one `query()` open across turns would remove the phantom tool-call cancellations of DOR-1087 outright, because DorkOS would stop racing the CLI's internal queue. Spec `persistent-session-runtime` task 5.1 was the measurement meant to settle it, and the tripwire it reads shipped in PR #1066 (`services/observability/phantom-cancellations.ts`, which splits its count by path: `turn` for resume-per-message, `pump` for the persistent path).

**What the evidence says.** The class has gone quiet. Since the tripwire went live on 2026-08-17 there are **zero** firings — across 30 server log files, both Claude account homes on this machine, and both legs of the flag. The task 5.1 run (`research/20260817_persistent-session-flag-measurement.md`) found the same: zero on arm A and zero on arm B.

**What the evidence does not say.** That persistence is the reason. **The flag-OFF leg is exactly as clean as the flag-on leg**, and that is the whole point: if a warm process were what removed this class, the resume-per-message path would still be producing phantoms while the pump produced none. It produces none either. A hypothesis whose control arm improved just as much is not confirmed by the result — the two arms simply do not distinguish it.

The likelier cause is the set of fixes that landed independently of persistence and are live on both legs: **DOR-1087** (detection, plus the corrective note the resume path steers into a live turn), **DOR-1149** (the sentinel re-verified against the shipped CLI bundle, so detection kept matching), and above all **DOR-1238** — holding stdin open for as long as the turn is alive (`messaging/turn-liveness.ts`). DOR-1238 removed the one trigger anybody ever settled: DorkOS ending the CLI's stdin closed the SDK control stream, and every tool matched by the SDK-side PreToolUse hook was then cancelled at entry. That fix removes a cause rather than detecting it, and it applies whichever leg a session runs on.

So the honest, weaker claim — the one this note records — is: **the phantom class is closed in practice, on both paths, and the credit most plausibly belongs to the DOR-1087/1149/1238 fixes rather than to persistence.** The remaining triggers named in `messaging/phantom-cancellation.ts` were never explained, only stopped firing, so "closed" here means _not observed_, not _understood_.

**Consequence: the detector stays, and stays on both paths.** It is not scaffolding left over from a finished measurement. The resume path it also guards is live product — the recovery route this ADR deliberately kept (cold start, restart, a reap), reached on every install regardless of the flag, and reachable deliberately by anyone who turns **Warm agents** off in the Control Center. A class that is quiet for reasons nobody fully understands is exactly the kind that earns a tripwire; the cost of keeping one is a counter and a log line.

## Consequences

### Positive

- Turn two of a conversation is materially faster than turn one: no spawn, no MCP reconnect, and a warm prompt cache. That performance claim is the justification for the work and is measured against the flag off and on (spec §Performance), not asserted.
- Resume's fragilities — the anchor hack, the substring-matched retry, the mid-turn rebind — are confined to the cold-start and recovery path. They stop running on every message and run only when a session genuinely needs rebuilding.
- `WARM` being a real state is what makes steering and staging (P4) possible at all; there is now a live turn and a live process to deliver into.
- A reap is invisible, so the 5-minute idle window is aggressive without being risky, and the warm ceiling can bound subprocess count without ever refusing a session.

### Negative

- A warm process holds memory — the subprocess and its MCP children — for its whole idle window. The warm ceiling bounds the total, but the resting footprint of an active host is higher than the old spawn-per-turn model, which held nothing between turns.
- LRU thrash is possible on a host with many simultaneously active sessions: a process reaped to make room, then immediately rewanted. The metric to watch is reap-then-immediately-rewarm frequency, and the remedy is raising the ceiling, not lengthening the idle timer.
- The pin list is now load-bearing correctness: a launch parameter added without a pin disposition would silently ride a stale warm process. `launch-fingerprint.test.ts` pins the disposition table against spec §4.5 so a new option fails a test rather than defaulting to "rides the warm process".
- The two paths — persistent and resume-per-message — run side by side behind a per-session flag, so the recovery path cannot be deleted and both must stay tested. That is the cost of a reversible, comparable rollout, and it is intended: a measurement run that flips the flag off must reap or restart before it can claim it is measuring the other path.

## Alternatives Considered

**Keep resume-per-message and queue only at our layer.** We could have taken the server-owned durable queue (ADR-c) and left the runtime on the old resume-per-message path — durable queueing without a warm process. Rejected because it discards most of the motivation. It leaves **every turn cold** — a fresh subprocess, a fresh MCP handshake, and a cold prompt cache on every message, exactly the cost this work exists to remove — and it makes **steering impossible**, because there is no live turn to inject into when the process only exists inside a single `result`. A durable queue in front of a cold runtime is a better waiting room for the same slow turn; it is not the feature.

## Non-Goals

**The persistent process does not survive a DorkOS restart.** This is deliberate and inherited. ADR-0264 already accepts losing an in-flight turn when the server restarts; the pump takes that same boundary. On restart every warm process is gone, and the first message to each session recovers through resume — which is precisely why resume is kept rather than deleted. What _does_ survive a restart is the durable queue (ADR-c) and the session record and transcript; the warm process is the one thing that is allowed to be lost, because it is a cache and losing a cache is invisible once it refills.

The cross-runtime framing follows from this being a claude-code adapter fact. Codex (ADR-0309) and OpenCode (ADR-0308) do not become persistent; they keep their fresh-subprocess and sidecar models and declare `supportsPersistentSession: false`. Persistence is a property one adapter has, surfaced honestly through a capability flag, not a contract every runtime must meet — the same per-runtime-degradation stance as ADR-0310.

### The `priority` field (D3): we measured nothing, so we relied on nothing

The SDK exposes a `priority` field, and it was tempting to build turn-ordering on it. We did not. Even at `@anthropic-ai/claude-agent-sdk@0.3.224` the field carries **no prose documentation** — the only thing read out of the bundled binary is that the sole queue-driven abort keys on `priority: 'now'`, which nothing in the CLI enqueues and DorkOS never sets. Building on an undocumented field whose behavior we could only infer would be relying on something we never measured. So nothing in the pump reads or writes `priority`. This is recorded here rather than as an ADR of its own, because "we measured nothing and therefore relied on nothing" is a note, not a decision worth its own record.
