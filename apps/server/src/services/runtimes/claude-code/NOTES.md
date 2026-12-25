# Claude Code SDK Verification Notes

Live-verified facts about `@anthropic-ai/claude-agent-sdk` that the adapter depends on and
that are not obvious from the types alone. Each entry says what was checked and how, so the
next person can tell an observed fact from an assumed one.

---

## Verdict 1: which launch parameters can be changed on a LIVE query — task 3.5 (DOR-1170)

Spec `persistent-session-runtime` §4.5 asks for a verdict **per field** on
`model` / `effort` / `fastMode`, and warns against assuming the three behave alike. They do
not. The dispositions live in `PIN_DISPOSITIONS`
(`sessions/launch-fingerprint.ts`); this is why each landed where it did.

### Evidence basis

SDK **0.3.268**, the version this repo pins. Verified against both the declarations
(`sdk.d.ts`) and the **shipped implementation** (`sdk.mjs`), which is the stronger of the
two: a method can be declared and not wired, and the implementation shows the actual
control-request subtype that goes down the wire.

**Not** verified by running a credentialed turn against a live model. Doing that costs real
money and this repo deliberately gates such runs behind an explicit opt-in (see AGENTS.md).
So: "the SDK sends this control request on a live streaming query" is observed; "the CLI on
the other end honours it for the next turn" is read from the SDK's own documentation, not
watched. Anything resting on the second is marked LIVE-VERIFY below, and every one of those
was resolved in the **safe** direction — relaunch — rather than assumed to work.

### The four that are set on the live process

Each is a real control-request round-trip in `sdk.mjs`, on the `Query` returned by a
streaming-input `query()`:

| Field            | Method                    | Wire subtype (`sdk.mjs`) |
| ---------------- | ------------------------- | ------------------------ |
| `model`          | `setModel(model?)`        | `set_model`              |
| `permissionMode` | `setPermissionMode(mode)` | `set_permission_mode`    |
| `mcpServers`     | `setMcpServers(servers)`  | `mcp_set_servers`        |
| `plugins`        | `reloadPlugins()`         | `reload_plugins`         |

`setModel` carries **only a model id**. It does not carry effort, thinking or fastMode, so
it cannot be the mechanism for those three — which is the per-field answer the spec asked
for, and the reason the row splits.

### `effort` — RELAUNCH

There is no `setEffort`. The nearest lever is
`applyFlagSettings({ effortLevel })` (`apply_flag_settings`), which is real and which the
SDK documents as session-scoped. It is still not enough, and the reason is ours, not the
SDK's: DorkOS resolves `effort` and the `thinking` block **together**, against the selected
model's capability (`messaging/thinking-config.ts` — an adaptive-capable model gets
`thinking: { type: 'adaptive', display: 'summarized' }`, a non-adaptive one gets no
`thinking` at all). `applyFlagSettings` moves the settings-layer effort and leaves
`Options.thinking` exactly as it was launched. That is a **partial** application: the live
process would end up in a combination no fresh launch would ever produce, which is precisely
the staleness the pin list exists to prevent.

So the pin covers the resolved pair, and a change to either relaunches. This also makes the
live `setModel` safe: a model change that WOULD have resolved different reasoning options
moves that pin and relaunches instead of silently running the old model's thinking config on
the new model.

LIVE-VERIFY: whether `applyFlagSettings({ effortLevel })` alone takes effect on the very next
turn was not watched on a live model. Irrelevant to the verdict — the coupling above decides
it either way — but it is the thing to check if effort is ever revisited.

**Carve-out added for DOR-1308.** "The selected model's capability" above is read
synchronously from `RuntimeCache.resolveModelCapability` (`messaging/runtime-cache.ts`), which
does NOT start empty on every boot — it persists the model list to
`${dorkHome}/cache/runtimes/claude-code/models.json` with a 24-hour TTL and loads it lazily on
the first call. It comes back `undefined` (unresolved) for reasons more specific than "server
just booted":

- no on-disk cache file exists yet (a genuinely fresh install, or the cache directory was
  cleared),
- the on-disk file is older than 24 hours or fails to parse,
- or — the case that outlives all the others — the session's selected model simply matches no
  row the cache has ever seen. `getCachedModel` looks the value up by `value` then by
  `resolvedModel`; a model absent from both stays unresolved until an actual SDK turn's
  `onModelsReceived` widens the cached list. Nothing ages this back to "resolved" on its own.

Any of those left `effort`/`thinking` resolved against an unknown capability at launch, and a
later dispatch — after some turn's response had populated or widened the cache — resolved the
SAME session setting into a different shape, so the pin read "changed" and relaunched a process
that was warm and correctly configured. Nothing the user had touched actually moved.

`compareLaunchFingerprints`'s `reasoningChanged` helper now carries the session's raw effort
setting alongside the derived shape (`LaunchFingerprint.reasoning`), canonicalized through
`toSdkEffort` before comparison so two DorkOS settings the SDK treats identically (`minimal` and
`low`; `undefined` and `none`) are never read as a change either (review finding S2 — comparing
the raw string caught this as a false relaunch during review). A canonicalized setting change
always relaunches. With the setting unchanged, a derived-shape difference is trusted only when
`live` — the running process's OWN launch — resolved its capability; `wanted`'s side is not
required, so a live model swap onto an uncached model (capability newly unresolved) still
relaunches rather than silently reusing (review finding S3). This keeps the `setModel` guarantee
above intact for the case that matters and only stops treating "this specific process's capability
never resolved" as a change the user asked for.

**What that carve-out does not close.** `bundle.fingerprint` (`persistent-dispatch.ts`) refreshes
only when a dispatch takes the `adjust` path (a live-settable pin actually moved) or the process
is replaced; a plain `ride` — nothing to adjust — leaves it exactly as it was at that process's
own launch. So a process launched with its capability unresolved carries
`reasoning.capabilityResolved: false` in its OWN stored fingerprint for as long as it stays warm,
however many turns later the cache resolves. If nothing else about that session ever forces a
relaunch or a live-settable adjust, that one warm process can run its entire life deriving
`effort`/`thinking` against an unknown capability — in practice, an adaptive-capable model never
gets `thinking: { type: 'adaptive', display: 'summarized' }` on that process, so its thinking
blocks stay empty (the "omitted" default) until something else reaps it. This is a known,
accepted gap, not a further bug to chase: closing it would mean re-deriving reasoning options on
every `ride`, which is the cache-population problem this carve-out exists to tolerate, just moved
one level up.

### `fastMode` — RELAUNCH

`Settings.fastMode` exists and `applyFlagSettings` accepts any `Settings`
key, so a live path plausibly exists. Two things stopped it being taken:

1. The launch spells fastMode through `Options.settings`, a **different layer** from the
   flag-settings layer `applyFlagSettings` merges into, and there is a second, adjacent key
   (`fastModePerSessionOptIn`) whose interaction with it is not documented.
2. `applyFlagSettings` shallow-merges top-level keys, so a later call with any other
   `settings` key would silently drop it.

Neither is fatal; both are unverified. A relaunch costs one cold boot on a setting a person
toggles rarely, and a wrong answer costs a turn that ran in the wrong mode. Fail safe.

LIVE-VERIFY: `applyFlagSettings({ fastMode })` on a live query, against `Options.settings`.
Move the pin to `live` only after watching a turn actually change behaviour.

### `additionalDirectories` (folder grants) — RELAUNCH

A turn's folder grants ride `Options.settings.permissions` (`messaging/directory-grants.ts`, spec
`agent-home-desk` §4.2), the same layer as `fastMode`, and the CLI reads it at launch. A grant a later
turn does not carry must not stay reachable in a warm process (I5), and `applyFlagSettings` would face
the same shallow-merge objection as `fastMode` above, so a changed set relaunches. The pin is the
sorted `path:access` list read back off the settings, so a reordered set rides. Room sessions carry a
stable set, so the steady state costs nothing.

The settings form, not `Options.additionalDirectories` (`--add-dir`), is a verified choice, not a
reasoned one — live turns on 2026-09-26 against SDK 0.3.280 / CLI 2.1.280, each with a control:
`Read` inside a grant raised no `canUseTool` in `default`; `Edit` inside a `write` grant raised none in
`acceptEdits`; `Edit`/`Write` inside a `read` grant were refused under `acceptEdits` AND
`bypassPermissions`; a granted folder's `.claude/skills` and `CLAUDE.md` did not load (both did under
`--add-dir`, the second with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`). The module doc carries
the detail.

One folder does ride `Options.additionalDirectories`: the agent's own registered home, when the turn
works outside it (DOR-5250, `tooling/home-skills-folder.ts`), so its skills, commands and agents load
and a `/name` from them runs. It is the agent's own folder from the registry, never a room's, and never
on a marked turn. Run live against SDK 0.3.304 / CLI 2.1.304 (`home-skills-folder.binary.test.ts`): the home's
`.claude/settings*.json` hooks and allow rules and its `.mcp.json` do not load from an added folder; its
`CLAUDE.md` would load when the user settings set the variable above, so the launch blanks it in its
flag-level `settings.env`; the home's deny rules still refuse a write to `.dork/agent.json`. The pin is
the same `additionalDirectories` row, with the added folders after the grants, so a turn that moves in
or out of the home relaunches. The `/` menu's command list is cached per folder AND added home
(`commandsKeyFor`), so another agent's session in the same folder never sees it.

### `mcpServers` is compared by DECLARED CONFIG, not by instance

The MCP server factory builds new `McpServer` objects per launch on purpose ("Already
connected to a transport" from reusing one), so object identity is meaningless across
launches. Without ignoring it, `setMcpServers` would fire on every dispatch and reconnect
every server for no change.

`instance` is therefore the only field dropped. Everything else the config declares is
hashed into the descriptor, because two of those fields carry credentials: an `http`/`sse`
server's `headers` and a `stdio` server's `env`, both filled from the session's connector
accounts (`mcp-server-config.ts`). An earlier version compared only name, transport and
URL/command, which meant a refreshed OAuth token — or a switch to a different account on the
same toolkit, which keeps the server name and URL — compared EQUAL: `setMcpServers` never
fired and the warm process went on using the old credential. Fields are hashed rather than
spelled so no secret lands in the fingerprint.

### External servers go over stdin, never on the command line (DOR-3882)

The SDK turns `options.mcpServers` into `--mcp-config <json>`, so stdio env, http headers and a
sign-in's bearer would sit in the process's arguments. `sdk/launch-query.ts` is the only launch:
it passes `sdk` servers on the option, hands the full map to `setMcpServers`, and holds the input stream
until that answers. The CLI answers once the servers are connected (measured: 307 ms, 4,359 ms with a
stdio server that took 4 s), so their tools are ready on the first turn.

The swap itself waits, up to `IN_PROCESS_CONNECT_BOUND_MS`, for in-process servers to report connected:
the CLI stops reading their connect answers while it handles a swap, so one sent straight after launch let a
hung external server make `dorkos` hit the same 30 s limit, and it stayed failed for that process.

Past `PLUGIN_RELOAD_ACK_TIMEOUT_MS` it fails closed: nothing goes back on the command line, the chat
says some tools may not work, the turn opens, and the fingerprint records what the process holds as
unknown (`MCP_SERVERS_UNKNOWN`), so the next dispatch always sends its list. The CLI finishes a request it
was slow on, so a server can land after the bound, and only that record lets a later Remove reach it.
Warm chats took this path already; they now say so too, and record the same unknown.

The CLI holds the first message until its own connect wait ends, so the 8 s bound sets when the notice
goes out, not when the reply starts: a stdio server that never answers meant about 27 s to the first
model request (Security measured 30.2 s, the CLI's own 30 s connect limit), the same as on the command
line before this change.

**Name clash:** a repo `.mcp.json` server with the same name as a managed one, with project servers
on, now starts at launch and is replaced before the first message. On the command line it never started.
With `strictMcpConfig` none of this applies.

Measured in `--network none` Docker with CLI 2.1.304: `${VAR}` in the config does expand, but it puts
the value in the CLI's environment, where the agent's own Bash can read it. Not used.

**The limit:** this fixes the CLI's command line only. A stdio server's own environment stays readable by
same-user programs, and its own arguments stay on its own command line, readable by every account on the
computer. So keeping an agent from a server does not keep a stdio secret from that agent's shell (DOR-505).

### `toolSurface` (what the `dorkos` server lists) — RELAUNCH (DOR-2685)

Because `mcpServers` drops `instance`, an in-process (`sdk`) server compares by its name alone,
so its tool list never reached a warm process: an extension's tools arriving or leaving, or a
permission change hiding a tool, rode the process that listed the old set. The factory now
records a digest of the list it built (each tool's name, description and input JSON Schema,
sorted; `mcp-tools/tool-surface.ts`) against the instance, and the `toolSurface` pin compares it.
The five connector tools count, listed on a session-long fact (the runtime has the connector
boundary and the agent is registered) rather than on the per-turn connector context, so a process
warmed for a staged note lists what the turn after it lists.
That process has no run, so no rules object is held for it: the space builds the rules the chat's next
turn would start with (`stagedLaunch` in `shared/policy/turn-marks-held.ts`), for the launch alone. The
folder deny rules are read from the same answer, since `permissionsDeny` is a relaunch pin too. A pin
that differs replaces the process, and the new one resumes from before the note, so the note is lost.

**LIVE-VERIFY, resolved toward relaunch.** `setMcpServers` handed an `sdk` server under the
SAME name might replace its tool list in place, but no run has shown the CLI doing that, and
the pin would also have to fire it for a server whose declared config did not change. A
differing surface therefore reaps the process at its next dispatch, before the turn opens, never
mid-turn (`persistent-dispatch.test.ts` pins both). Move the pin to `live` only once a live test
shows a warm process listing a new tool after `setMcpServers`.

**It waits for a working process.** Every other relaunch pin moves because this session's own
settings did. This one moves from outside: an extension installed or turned on, a permission
changed, a dev-link save. So when it is the reason to relaunch and `quietness()` says the process
is still working (a helper agent, a Monitor, a delivery owed, a person being asked), the dispatch
rides it with the old surface kept in the stored fingerprint (`withLiveToolSurface`), applies any
live changes, and asks again at the next dispatch. A tool-list change never tears down background
work; another pin that moved at the same time still relaunches as it always did.

The cost is one prompt-cache loss per change per warm session. Changes are rare: an extension
installed, updated, turned on or off, or a dev-link save that edits its tool declarations. The
digest is a pure function of names, descriptions and schemas, so two builds of an unchanged list
compare equal (`mcp-tools/__tests__/tool-surface.test.ts`), and a `server.ts`-only extension
restart, which re-registers the same declarations, normally relaunches nothing. The exception is
a dispatch that lands in the moment between the restart's remove and its re-register, which sees
the tools gone and then back: two relaunches, costing cache only.

### The agent identity token is pinned by IDENTITY, not by value

`agent-identity-service.mint()` returns fresh random bytes on every call
(`randomBytes(16).toString('hex')`), so two resolutions for the same agent produce different
tokens. Pinning the token value would relaunch on every single dispatch and warmth would
never exist. The pin is the identity the token was minted for.

**Revocation still bites a live process, and needs no relaunch — on the bearer path.** The
token in the child's env is only a lookup key; authority is resolved server-side on every
request. `resolve()` filters on `isNull(revokedAt)` per call and
`middleware/agent-identity.ts` calls it per request with no cache, so the moment
`revoke(agentPath)` marks the rows, the very next `dorkos call` from the running process
stops resolving. Nothing is baked in but the key.

Two precisions, because "stops resolving" is not the same as "stops working":

- A call that does not resolve becomes **unattributed**, not refused. Identity is never
  required, and the anonymous ceiling is `destructive` by default
  (`DEFAULT_ANONYMOUS_TIER_CEILING`), so revocation removes attribution and any
  identity-scoped standing grants — meaning MORE approval prompts — rather than failing the
  tools outright. It only denies where an operator has lowered `anonymousTierCeiling`.
- The **in-session** MCP path does not use the token at all: it resolves from the session's
  cwd via `describeAgent()`, and `createInSessionContextResolver` keeps an identity it found,
  or a clean "nobody", for the life of the MCP server instance (a lookup that fails is never
  kept: the next call asks again) — which is one per `query()`, i.e. one per PROCESS. Under a pump
  that is the whole warm lifetime, so a revocation lands only on the next relaunch, where on
  the resume-per-message path it landed on the next message. That is a property of warmth,
  not of this pin: `agentPath` does not move when a token is revoked, so no fingerprint row
  could catch it. Worth a follow-up against the pump — the resolver wants invalidating when a
  process is reused, not just when it is built.

---

## Verdict 2: `startup()` / `WarmQuery` — evaluated, not adopted — task 3.5 (DOR-1170)

`startup({ options, initializeTimeoutMs })` is exported and implemented (`sdk.mjs`, the
function behind the `startup` export). It spawns the subprocess, awaits
`initializationResult()`, and returns a handle whose `query(prompt)` may be called once — a
second call throws `WarmQuery.query() can only be called once`.

**It does not change the pin list.** `startup()` takes the same `Options` a launch does,
`resume` included, so every pinned value is still resolved once at launch under either boot
path. The fingerprint, its comparison, and the unconditional account rule are identical with
or without it.

Where it would genuinely fit is the pump's `warm()` path, which today boots through
`createIdlePrompt()` — a held stream containing no message — only to get a process up without
opening a turn. `startup()` does that with no prompt at all, and its one-shot `query()` is not
a constraint, because a pump calls `query()` once per process anyway. Its default
`initializeTimeoutMs` (60 s) even matches the pump's own `INIT_TIMEOUT_MS`.

Left alone here for scope: adopting it edits `session-pump.ts`'s boot path, which task 3.5
does not own, and it buys the pin list nothing. Worth raising against the pump itself.
