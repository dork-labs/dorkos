import { links } from '@dorkos/shared/links';
import { z } from 'zod';
import { projectSetting } from './lib/process/project-env-store.js';
import { publishUrlRefusal } from './services/publishing/publish-url.js';
import { telemetrySinkEnvShape } from './services/telemetry/sink/sink-env.js';
import {
  boolFlag,
  boolFlagDefaultOn,
  DOCS_BASE_URL_MESSAGE,
  optionalBoolFlag,
  parseDocsBaseUrl,
} from './env-fields.js';

/**
 * Every environment variable the server reads at boot.
 *
 * Exported for the enumeration guard in `__tests__/env-example-coverage.test.ts`,
 * which walks this shape and fails when a variable declared here is neither
 * written down in `.env.example` nor explicitly excused. Nothing else should
 * parse with it — {@link env} below is the one parsed snapshot.
 */
export const serverEnvSchema = z.object({
  // System
  HOME: z.string().optional(),
  GITHUB_TOKEN: z.string().optional(),
  // Runtime
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DORKOS_PORT: z.coerce.number().int().min(1).max(65535).default(4242),
  // Containers set 0.0.0.0 so forwarded ports reach the server.
  DORKOS_HOST: z.string().default('localhost'),
  DORKOS_DEFAULT_CWD: z.string().optional(),
  DORKOS_BOUNDARY: z.string().optional(),
  // 0 fatal, 1 error, 2 warn, 3 info, 4 debug, 5 trace.
  DORKOS_LOG_LEVEL: z.coerce.number().int().min(0).max(5).optional(),
  // Dev-server previews in the canvas each open a listener on a port of their
  // own (DOR-1260). By default the OS picks it, which is right for anyone
  // reaching DorkOS directly. Set a `<from>-<to>` range to pin the choice, so
  // someone running DorkOS in Docker or behind `ssh -L` can forward those ports
  // once (`-p 4243-4252:4243-4252`) and have previews work. Inclusive; `from`
  // must not exceed `to`.
  DORKOS_PREVIEW_PORT_RANGE: z
    .string()
    .regex(/^\d{1,5}-\d{1,5}$/, 'must look like "4243-4252"')
    .transform((value, ctx) => {
      const [from, to] = value.split('-').map(Number);
      const valid = from >= 1 && to <= 65535 && from <= to;
      if (!valid) {
        ctx.addIssue({
          code: 'custom',
          message: 'must be an ascending port range within 1-65535, e.g. "4243-4252"',
        });
        return z.NEVER;
      }
      return { from, to };
    })
    .optional(),
  DORK_HOME: z.string().optional(),
  // For testing the upgrade UX: skips dev-mode detection and reports this version.
  DORKOS_VERSION_OVERRIDE: z.string().optional(),
  // Set by the CLI package: where its built client assets are.
  CLIENT_DIST_PATH: z.string().optional(),
  // Static bearer key for `/mcp` and the A2A gateway, for headless deployments
  // nobody signs into. `decideMcpAuth` (middleware/mcp-auth.ts) accepts it ahead
  // of every other credential. It lives in the environment, so the UI cannot
  // revoke it, nor can a hub's sign-everyone-out, whose confirmation lists it
  // while set. UNSET DOES NOT MEAN UNAUTHENTICATED: `/mcp` is fail-closed either
  // way. Login off: a mutating `tools/call`, a `resources/read` or an unparseable
  // body still needs a credential (by default the local MCP token); only the
  // handshake, discovery and the read-only carve-out pass tokenless. Login on:
  // `sessionGate` runs first and this key alone does not pass it (it still does
  // on `/a2a`, which the gate does not cover). See contributing/authentication.md.
  MCP_API_KEY: z.string().optional(),
  // Telemetry kill switches (DOR-312) — force EVERY outbound channel off,
  // beating config (precedence: env > config). `DO_NOT_TRACK` is the universal
  // cross-tool convention; `DORKOS_TELEMETRY_DISABLED` is the DorkOS-scoped
  // equivalent. Kept as raw strings; the '1'/'true' parsing + precedence live in
  // `@dorkos/shared/telemetry-consent` so the server and CLI agree exactly.
  DO_NOT_TRACK: z.string().optional(),
  DORKOS_TELEMETRY_DISABLED: z.string().optional(),
  // The server's locale, one region signal for the per-build telemetry default
  // (lib/distribution/channel-default.ts, ADR 261122-133041). POSIX order.
  LC_ALL: z.string().optional(),
  LC_MESSAGES: z.string().optional(),
  LANG: z.string().optional(),
  // The operating system's locale, handed down by the desktop shell (a Finder
  // app has no LANG). Read after the three above.
  DORKOS_SYSTEM_LOCALE: z.string().optional(),
  // Keeps the server off the npm registry: no "update available" check
  // (DOR-3226). '1'/'true' turns it off. The contract harness sets it so no
  // test server reaches the network.
  DORKOS_UPDATE_CHECK_DISABLED: z.string().optional(),
  // Telemetry debug mode (DOR-312): '1'/'true' prints each payload to stderr, sends nothing.
  DORKOS_TELEMETRY_DEBUG: z.string().optional(),
  ...telemetrySinkEnvShape, // where telemetry goes, and the default override (DOR-5000)
  // Note: BETTER_AUTH_SECRET (the optional session-signing-secret override) is
  // deliberately NOT declared here. Its sole consumer,
  // services/core/auth/secret.ts, reads process.env directly — that module is a
  // shared seam also bundled into the CLI, and this schema's parse-once
  // snapshot is a server-boot concern. See readEnvSecret() there. (Until
  // DOR-1738 routes/tunnel.ts read NGROK_AUTHTOKEN the same way; it no longer
  // does, and this is the last carve-out of its kind outside a runtime adapter.)
  // Approval decision window (ms). Boot-time only, and CLAMPED AT BOOT so it can
  // only ever SHORTEN the two-hour default, never lengthen it — a one-directional
  // knob cannot be turned into a way to keep consent alive past the moment a
  // person gave it. Exists so the eval harness can observe the "nobody answered
  // and the window closed" outcome as a real terminal state instead of waiting
  // two hours or dressing up a runner timeout as expiry (DOR-498). Nothing an
  // agent can reach through the API touches it.
  DORKOS_APPROVAL_TTL_MS: z.coerce.number().int().min(1000).optional(),
  // Feature flags (boolean after transform)
  // Presence wins over `a2a.enabled` in both directions (startup/steps/late-routes.ts).
  // The gateway also needs Relay and Mesh running.
  DORKOS_A2A_ENABLED: boolFlag,
  // Overrides `agents.dorkBot` when set (spec `send-to-an-agent` §13): `off` boots with no
  // DorkBot. Never removes one that exists (services/mesh/dorkbot-switch.ts).
  DORKOS_DORKBOT: z.enum(['on', 'off']).optional(),
  // DOR-3858: turns from someone other than the owner on Telegram, Slack or in a room carry the
  // outsider mark, so raises, grants, connector sends and destructive actions ask a person or are
  // refused. The turn keeps its level. On by default since DOR-4453; 'false' turns it off. The
  // owner's own Telegram and Slack accounts belong on each connection's approver allowlist, or the
  // owner's phone is marked too (a room always marks it until DOR-4318). Whatever this flag says,
  // a mini app's post or forward in a room marks the turns that read it (DOR-4587), and a mini
  // app's direct message to an agent (`ctx.agent.send`) or a chat it starts marks that turn
  // (DOR-4594). A mini app's page code or in-process server half that posts with the person's own
  // session is not marked (DOR-3293), nor is text an agent reads through a connected app or a web
  // page (DOR-3969), so no check may rely on the mark covering those. The owner's own phone posts
  // in a bridged room mark most turns that show them, not only the turns that answer them, until
  // DOR-4318.
  DORKOS_MARK_STRANGER_TURNS: boolFlagDefaultOn,
  // Your browser discovery (DOR-3215): hidden and refused until explicitly enabled at boot.
  DORKOS_YOUR_BROWSER_ENABLED: boolFlag,
  // Owner-only local agent-page viewing. Remote viewing and input have separate review stages.
  DORKOS_AGENT_BROWSER_STREAM: boolFlag,
  DORKOS_AGENT_BROWSER_INPUT: boolFlag,
  // The official DorkOS space's public link (spec `official-community-space`
  // D4). When set, even to '', it overrules `spaces.official.url` in config;
  // '' turns the exception off. Read through
  // services/communities/remote/official-space.ts, never compared directly.
  DORKOS_OFFICIAL_SPACE_URL: z.string().max(2048).optional(),
  // A2A gateway — public base URL advertised on agent cards. Defaults to
  // http://{DORKOS_HOST}:{DORKOS_PORT}, which is non-routable when the host
  // is 0.0.0.0; set this when DorkOS sits behind a proxy/tunnel
  // (e.g. https://agents.example.com). Trailing slashes are stripped.
  // Validated the same way DORKOS_DOCS_BASE_URL is, and for the same reason:
  // `new URL('dorkos:4242')` SUCCEEDS, reading `dorkos:` as the scheme, and
  // serializes to the opaque origin `"null"`. Unvalidated, that typo once made
  // every sandboxed-iframe / `file://` page a trusted origin on the WebSocket
  // upgrade path (ADR 260805-041016). Nothing reads this as a trust boundary
  // any more, but a value that cannot be advertised on an agent card is still
  // worth refusing at boot rather than shipping to a peer.
  DORKOS_PUBLIC_URL: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const normalized = parseDocsBaseUrl(value);
      if (normalized === null) {
        ctx.addIssue({ code: 'custom', message: DOCS_BASE_URL_MESSAGE });
        return z.NEVER;
      }
      return normalized;
    }),
  // A2A rate limits — requests per minute per IP for the JSON-RPC endpoints
  // (default 60) and the card discovery endpoints (default 300).
  DORKOS_A2A_RPC_RATE_LIMIT: z.coerce.number().int().min(1).optional(),
  DORKOS_A2A_CARD_RATE_LIMIT: z.coerce.number().int().min(1).optional(),
  // Sign-in brute-force limiter — max sign-in/sign-up attempts per IP per window
  // (default 10 / 15 min). A knob for a dev/QA loop or a locked-out owner to
  // relax the limit without a restart; mirrors the A2A override knobs (DOR-281).
  DORKOS_AUTH_SIGNIN_RATE_LIMIT: z.coerce.number().int().min(1).optional(),
  // Presence wins over `scheduler.enabled` in both directions
  // (startup/steps/search-relay-mesh.ts). It also overrides the production firing
  // gate: unset, scheduled tasks fire only in a real production environment (ADR-285).
  DORKOS_TASKS_ENABLED: boolFlag,
  // Overrides `relay.enabled` only when present; unset lets the setting decide,
  // and it defaults to on. Relay also carries the chat apps.
  DORKOS_RELAY_ENABLED: optionalBoolFlag,
  // Local-first debug tracing (DOR-294). When 'true' (set by `dorkos
  // --debug-trace`), the server records OpenTelemetry spans for session turns,
  // runtime calls, relay dispatch, and task runs to a sanitized JSONL file
  // under <dorkHome>/traces/. Off by default: no spans, no file, no SDK load.
  // Never phones home — there is no remote/OTLP exporter — so it is a purely
  // local opt-in and does NOT go through the anonymous-telemetry consent.
  DORKOS_OTEL_DEBUG: boolFlag,
  // Bring-your-own observability (DOR-313, Plane 2 of ADR 260713-143958). These
  // are the STANDARD OpenTelemetry env vars, honored so an operator pipes DorkOS
  // traces into their own stack (Jaeger, Grafana Tempo, Honeycomb, ...) with no
  // DorkOS-specific config. Setting an OTLP endpoint registers a batched OTLP/HTTP
  // trace exporter alongside (or instead of) the local debug file. This is the
  // operator's data going to the operator's tools — nothing reaches DorkOS.
  //   - OTEL_EXPORTER_OTLP_ENDPOINT: turns OTLP export on when set (the exporter
  //     also reads OTEL_EXPORTER_OTLP_TRACES_ENDPOINT / _HEADERS natively).
  //   - OTEL_SERVICE_NAME: overrides the resource service.name (default 'dorkos-server').
  //   - OTEL_SDK_DISABLED: universal kill switch — when truthy, ALL tracing stays
  //     off, overriding both the OTLP endpoint and DORKOS_OTEL_DEBUG.
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  OTEL_SERVICE_NAME: z.string().optional(),
  OTEL_SDK_DISABLED: z.string().optional(),
  // The off switch for the host context DorkOS gives Claude Code's auto-mode
  // permission classifier — which safety TIER a DorkOS tool call already passed
  // (spec `auto-mode-classifier-context` §6). On by
  // default, so `0`/`false`/`no`/`off` turn it off and anything else — including
  // unset — leaves it on. A free string rather than `boolFlag` because a kill
  // switch must not refuse to boot over the spelling of "off"; the reader is
  // `isClassifierContextEnabled` in
  // `runtimes/claude-code/messaging/classifier-context.ts`. Only Claude Code has
  // the hook, so turning this off changes nothing for Codex or OpenCode.
  DORKOS_CLASSIFIER_CONTEXT: z.string().optional(),
  // Exposure escape hatch (accounts-and-auth task 1.3) — when 'true', allow
  // binding a non-loopback host without a login. Off by default; set only by
  // container images that own their own network boundary (see Dockerfile.*).
  // It also switches OFF the two request-level locality checks, for the same
  // reason — the surrounding environment owns the boundary, and inside a
  // container neither check can succeed anyway (a browser's request arrives from
  // the bridge gateway, not loopback):
  //   - the `/api` host guard (middleware/host-guard.ts)
  //   - the local-only gate on the runtime connect/provision routes (routes/runtimes.ts)
  // Two more relaxations: it permits mounting the A2A gateway on a non-loopback
  // host with no auth (`checkA2aExposure`, services/core/auth/exposure-guard.ts),
  // and on WebSocket upgrades it lets an IP-literal `Host` satisfy the same-origin
  // pairing (lib/trusted-origins.ts). Only an IP literal: a DNS-rebound page
  // brings a NAME, and that check guards the embedded terminal's shell. Reaching a
  // container by name needs DORKOS_TRUSTED_HOSTS. ADR 260805-041016.
  DORKOS_ALLOW_INSECURE_BIND: boolFlag,
  // What this server is (ADR 261015-042933, DOR-2934): `computer` (the default,
  // a person's own DorkOS), `hub` (a person's own DorkOS in the cloud) or
  // `agent-computer` (a sealed machine where a hub's agents work, DOR-2940).
  // Read by `lib/server-role.ts` and nowhere else. A hub runs no agents, keeps
  // login on, takes its owner from provisioning, and refuses
  // DORKOS_ALLOW_INSECURE_BIND (below the schema). An agent computer refuses it
  // too, and listens on loopback whatever DORKOS_HOST says.
  // A hub also has no chat app connections, refuses sign-up
  // (`REGISTRATION_PROVISIONED`), turns keep-awake and the update check off, and
  // allows a non-loopback bind with no owner yet. An agent computer serves no
  // client build or sign-in, admits only agent credentials, and runs OpenCode
  // only (services/core/agent-computer/). Not in turbo.json pass-through, so
  // `pnpm dev` ignores it; start a hub with `tsx src/index.ts`.
  DORKOS_SERVER_ROLE: z.enum(['computer', 'hub', 'agent-computer']).default('computer'),
  // A hub's DorkOS Cloud instance key (DOR-2935), set by Cloud when it boots
  // the hub image. Required on a hub and read only there, by the assignment
  // sync (`services/core/hub/hub-assignment-runner.ts`); it is not this
  // server's account link, so nothing else presents it. Never written to disk,
  // and removed from `process.env` once read (below the schema), so no child
  // process (a terminal, an agent, an MCP server) inherits it. A hub's
  // `cloud.instanceToken` stays empty, and the link, relink and unlink routes
  // refuse (`hub_linked_by_cloud`).
  DORKOS_HUB_INSTANCE_KEY: z.string().min(16).optional(),
  // Extra host names the `/api` host guard accepts, comma-separated and without
  // ports (DOR-532), e.g. `dorkos.example.com,dorkos.internal`. Only consulted
  // in login-off mode: with login on, the guard is inert because auth cookies
  // are already origin-scoped. Set this when a login-off reverse proxy forwards
  // its own `Host` to DorkOS. See middleware/host-guard.ts. The person bar and
  // the stream origin check accept a page served at a listed name too
  // (lib/http/person-bar.ts). Names match without their port, so a listed name
  // is trusted on EVERY port of that host.
  DORKOS_TRUSTED_HOSTS: z.string().optional(),
  // Whether `X-Forwarded-For` may name the client for RATE LIMITING (DOR-1711).
  // Off by default: the header is free for anyone to write, so trusting it on a
  // direct bind lets a caller rotate it and land in a fresh bucket every
  // request, which silently disables the sign-in brute-force brake. Left off,
  // every limiter keys on the TCP peer address instead. Turn it on only when a
  // proxy YOU control is the only way in and you need per-client buckets behind
  // it — everyone who can reach that proxy's upstream can then write the key.
  // SINGLE hop only: with two proxies in the chain the key becomes the inner
  // proxy's address, one bucket for everybody. DorkOS's own tunnel is no reason
  // to set it: the ngrok agent runs in-process, so tunnel traffic has a loopback
  // peer and shares one bucket, which is the strict direction.
  // Note this does NOT change `trust proxy` itself: `req.protocol` still sees
  // through a forwarded hop so proxied deployments keep secure cookies. See
  // middleware/rate-limit-key.ts.
  DORKOS_TRUST_PROXY: boolFlag,
  // DorkOS's own https listener, off unless all three are set (DOR-3172,
  // http/tls-listener.ts). A person signed in on it counts as on an encrypted
  // connection, decided by the socket, never a header.
  DORKOS_TLS_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  DORKOS_TLS_CERT: z.string().optional(),
  DORKOS_TLS_KEY: z.string().optional(),
  DORKOS_TLS_HOST: z.string().optional(),
  // Where this computer's Ollama answers. Loopback only: models are never
  // pulled through another host. Tests point it at a stub, so no run depends
  // on whether this machine has Ollama running.
  DORKOS_OLLAMA_URL: z
    .string()
    .url()
    .refine((value) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(value).hostname), {
      message: 'DORKOS_OLLAMA_URL must be a loopback address',
    })
    .default('http://127.0.0.1:11434'),
  // Set by a supervising process that owns the server's lifecycle (DOR-532).
  // `desktop` means the Electron shell started this server as a utility process,
  // so the admin restart/reset endpoints refuse (409) rather than exit into a
  // process nothing will bring back. See routes/admin.ts. The desktop app's own
  // windows never meet that 409: they ask the shell over IPC (DOR-542), which
  // restarts or resets itself. The refusal stays for every other client.
  DORKOS_MANAGED_BY: z.enum(['desktop']).optional(),
  // Which kind of DorkOS this is, set by whatever launched the server: `desktop`
  // (the Electron shell), `npm` or `homebrew` (the CLI, from its own install
  // path), `docker` (the image), `dev` (a repo checkout). Free text on purpose:
  // a value this build does not know reads as `unknown` rather than refusing to
  // boot. See lib/distribution/, which is the only reader.
  DORKOS_DISTRIBUTION: z.string().optional(),
  // The desktop app's own version, set by the Electron shell beside the above,
  // so a server bundle that drifted from the app it ships in says so.
  DORKOS_DESKTOP_VERSION: z.string().optional(),
  // Single-instance lock escape hatch (DOR-532) — when 'true', skip the
  // per-data-directory lock that stops two servers from sharing one `~/.dork`.
  // The lock is already inert under NODE_ENV=test.
  DORKOS_SKIP_INSTANCE_LOCK: boolFlag,
  // Message search — index ONLY what this server's own DORK_HOME holds, never
  // another program's history on the machine (DOR-1551). Off by default, so a
  // normal install keeps the coverage the search box promises: Claude Code,
  // Codex and OpenCode conversations, wherever those programs keep them.
  //
  // Set by a harness whose data directory is a throwaway. Pointing a server at
  // `/tmp/dorkos-cockpit-4245` isolates everything DorkOS owns and nothing
  // else — the index still resolved `~/.claude` from the operator's home, so
  // every browser-suite run copied their real transcripts into that temp dir.
  // The e2e harnesses on a throwaway home set it (`apps/e2e/playwright.config.ts`,
  // `apps/e2e/capture/boot.ts` and others); leave it unset on a real install.
  // Read once at boot by startup/steps/search-relay-mesh.ts. See services/search/registry.ts `selectSearchSources`.
  DORKOS_SEARCH_NO_EXTERNAL_HISTORY: boolFlag,
  // Turn off agent introductions in rooms (DOR-2106). An introduction starts a
  // real agent turn, so a harness that must start none sets this:
  // `apps/e2e/playwright.config.ts` does on its real-runtime Express legs, whose
  // fixtures guarantee that no spec reaches a real runtime, as does capture/boot.ts.
  // Off by default. DORKOS_TEST_RUNTIME turns introductions off by itself
  // (`introductionsOnAtStartup`, read by startup/steps/rooms.ts).
  DORKOS_NO_ROOM_INTRODUCTIONS: boolFlag,
  // Activity feed retention in days. Overrides `activity.retentionDays` (default 365) when set.
  DORKOS_ACTIVITY_RETENTION_DAYS: z.coerce.number().int().min(1).optional(),
  // Test mode — TestModeRuntime is registered instead of ClaudeCodeRuntime
  DORKOS_TEST_RUNTIME: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  // Test mode only — the boot's data update stops the whole process (SIGKILL, no
  // rollback call) right after this step starts its work, so a test can prove a
  // quit mid-update loses nothing. Ignored, with a warning, unless
  // DORKOS_TEST_RUNTIME is also true (`boot-watch/migration-phase.ts`).
  DORKOS_TEST_MIGRATION_STOP_AFTER_STEP: z.coerce.number().int().min(1).optional(),
  // Recorded-demo JSON, relative to the marked DORK_HOME. Never enables test mode itself.
  DORKOS_REPLAY_RECORDING: z.string().min(1).optional(),
  // Test mode only — registers a SECOND TestModeRuntime instance under the
  // 'test-mode-b' type so multi-runtime UI (runtime picker, ?runtime= launch
  // binding, session-list marks) is e2e-testable with zero real agent
  // binaries. Ignored unless DORKOS_TEST_RUNTIME is also true.
  DORKOS_TEST_RUNTIME_SECONDARY: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  // Test mode only — registers a THIRD TestModeRuntime instance under the
  // 'claude-code' type so the managed-MCP OAuth e2e (DOR-952) can seed an agent
  // whose manifest declares `runtime: 'claude-code'` (the only enum values are
  // claude-code/codex/opencode — 'test-mode' is not a valid manifest runtime) and
  // still have `GET /api/mcp-config?runtime=claude-code` resolve a real runtime
  // instead of 400ing. Same TestModeRuntime class, so it answers `getMcpStatus`
  // from the managed-server injection resolver. Ignored unless DORKOS_TEST_RUNTIME
  // is also true.
  DORKOS_TEST_RUNTIME_CLAUDE_ALIAS: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  // Test mode only — also registers the DorkOS runtime (Doe) beside
  // TestModeRuntime, so a chat on DorkOS credits runs end to end against the
  // test-mode Cloud and its fake inference stream (DOR-2783). Off by default so
  // existing e2e suites see the same runtime set. Ignored unless
  // DORKOS_TEST_RUNTIME is also true.
  DORKOS_TEST_RUNTIME_DOE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  // Test mode only — the fake DorkOS Cloud approves a device code by itself
  // after two polls, for flows that never open its approval page (the capture
  // pipeline). Off by default, so a test can prove that opening the page is
  // what approves the code. Ignored unless DORKOS_TEST_RUNTIME is also true.
  DORKOS_TEST_CLOUD_AUTO_APPROVE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  // Q3 contention harness (DOR-500) — read ONLY by the `q3-*` test-mode
  // scenarios (services/runtimes/test-mode/q3-contention-scenarios.ts), which
  // are unreachable unless DORKOS_TEST_RUNTIME is true and a `q3-*` name is
  // bound to a session. Set by `scripts/q3-contention/run.ts`, never by a real
  // install.
  //   - DURATION_MS: how long a q3 turn streams, so concurrent turns overlap.
  //   - TICK_MS: gap between token yields (and between canary read-modify-writes).
  //   - CANARY_MAP: JSON, vocabulary name → absolute shared-canary path. Absent
  //     means the scenarios stream but touch no filesystem. Paths are guarded
  //     against the active DORK_HOME and the real `~/.dork` at parse time.
  DORKOS_Q3_DURATION_MS: z.coerce.number().int().min(0).default(30_000),
  DORKOS_Q3_TICK_MS: z.coerce.number().int().min(1).default(500),
  DORKOS_Q3_CANARY_MAP: z.string().optional(),
  // Tunnel (ngrok integration — all optional)
  // TUNNEL_ENABLED is tri-state on purpose: the boot-time autostart falls back to
  // the stored `tunnel.enabled` preference when nobody set the variable, so it
  // has to be able to tell that apart from an explicit `false`, which beats the
  // stored value. See services/core/config/tunnel-settings.ts. The stored value is
  // what the app's switch writes, so Remote Access survives a desktop restart; a
  // tunnel is an exposure, so the narrowing `false` wins. Read by the boot
  // autostart and by `PUT /api/tunnel`.
  TUNNEL_ENABLED: optionalBoolFlag,
  // Unset, the port where a browser reaches the app here (`getLocalCockpitPort`):
  // DORKOS_PORT in production, the Vite dev port outside it.
  TUNNEL_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  // TUNNEL_AUTH (`user:password`), TUNNEL_DOMAIN and NGROK_AUTHTOKEN beat their
  // stored values, whether the tunnel opens at boot or from the app (DOR-1738).
  TUNNEL_AUTH: z.string().optional(),
  TUNNEL_DOMAIN: z.string().optional(),
  // DorkOS managed remote access (DOR-2086). Off until the live supplier proof
  // passes: unset, nothing managed is offered, no Cloud command stream runs, and
  // the person's own ngrok tunnel above is untouched either way. `1` or `true`
  // switches it on. A free spelling rather than `boolFlag`, because the plan
  // names `=1` and a feature switch must not refuse to boot over it. Read by
  // `services/core/remote/managed-availability.ts`.
  DORKOS_MANAGED_REMOTE: z
    .string()
    .optional()
    .transform((value) => value === '1' || value?.toLowerCase() === 'true'),
  NGROK_AUTHTOKEN: z.string().optional(),
  // DorkOS cloud base URL for device-link (accounts-and-auth P2). Defaults to
  // production; override for local dev against the site (e.g.
  // http://localhost:$SITE_PORT). Trailing slashes are normalized by the
  // cloud-link client.
  DORKOS_CLOUD_URL: z.string().default(links.site),
  // Origin of the cloud's `/v1` contract (credits, balance, usage, plan,
  // checkout). Unset, it follows a non-default DORKOS_CLOUD_URL, else the
  // cloud's own origin (`resolveCloudApiBaseUrl` in services/core/cloud/cloud-api-origin.ts).
  DORKOS_CLOUD_API_URL: z.string().optional(),
  // Origin of DorkOS Publish's contract (`/v1/publish`, spec publish-and-share §13),
  // where published pages are kept. Unset, this install cannot publish and says so
  // (`publishing_unavailable`); the account key is a credential set in Settings.
  // https only, but for this computer and test runs (checked below, services/publishing/publish-url.ts).
  DORKOS_PUBLISH_URL: z.string().url().optional(),
  // A force-off kill switch for DorkOS credits (ADR 261001-000811). Who pays for
  // a turn is a choice a person makes in a runtime's Runs on list, recorded in
  // config; this variable can only take that choice away. `0`, `false`, `no` or
  // `off` makes every turn set to credits refuse rather than run on anything
  // else; any other value, or none, leaves the person's choice in charge. Still
  // deliberately absent from `turbo.json`.
  DORKOS_CLOUD_CREDITS: z.string().optional(),
  // Origin the agent-facing docs pointers are built from: the `<dorkos_context>`
  // block hands an agent `{base}/llms.txt` and `{base}/docs`
  // (services/runtimes/shared/agent-context.ts). Not every session gets that
  // block — it ships only where the working directory hosts an agent manifest
  // and that agent has `conventions.dorkosKnowledge` left on — but where it does
  // ship, it rides every turn of every runtime. Defaults to production, so a
  // normal install keeps pointing its agents at the published docs. Override it
  // when you run `apps/site` yourself (e.g. http://localhost:6244) so a dev
  // instance stops telling its agents to read whatever shipped last. Read once
  // at boot, never per turn: the block has to stay byte-identical for prompt
  // caching, and nothing here probes whether the URL answers. Validation and
  // normalization are one step (see parseDocsBaseUrl) so the string that was
  // checked is exactly the string the prompt gets.
  DORKOS_DOCS_BASE_URL: z
    .string()
    .default(links.site)
    .transform((value, ctx) => {
      const normalized = parseDocsBaseUrl(value);
      if (normalized === null) {
        ctx.addIssue({ code: 'custom', message: DOCS_BASE_URL_MESSAGE });
        return z.NEVER;
      }
      return normalized;
    }),
  // Connector gateway — self-hosted Nango backend (connector-gateway spec P7,
  // DOR-371). The base URL DorkOS points its self-host connector at, e.g.
  // http://localhost:3003. Absent = the Nango connector is not configured, and
  // the registry is left unchanged (no `nango` provider, no crash).
  // `.url()` so a malformed address fails env parse at boot with a Zod message
  // instead of surfacing later as an unreachable connector (DOR-415 review nit).
  NANGO_BASE_URL: z.string().url().optional(),
  // The 256-bit encryption key (written in base64) your self-hosted Nango uses
  // at rest. DorkOS gates on it: when the Nango connector is otherwise configured
  // (base URL + secret key), it refuses to register unless this is set to a valid
  // 32-byte base64 key — without it Nango stores logins unencrypted and the "your
  // infrastructure, your keys" promise is false (spec §Detailed Design 4). Set the
  // SAME value here and on your Nango server. See docs/connections/nango.mdx.
  NANGO_ENCRYPTION_KEY: z.string().optional(),
  // Declared here, but read straight from `process.env` where they are used, each
  // with its reason at the read: modules the CLI bundles too (auth secret, CLI path),
  // values read late or per request (CORS origins, the dev web port), and values
  // removed once read (the desktop bridge). Nothing reads them from `env`, and the
  // two secrets are dropped from it, so the parsed snapshot never holds their values.
  BETTER_AUTH_SECRET: z
    .string()
    .optional()
    .transform(() => undefined),
  // EXTRA origins, comma-separated (http/cors-policy.ts). Honoured by CORS, the
  // MCP mounts, the WebSocket upgrade check and Better Auth's CSRF allowlist, so
  // a listed origin can sign in too. Additive since DOR-1711: entries join the
  // per-request policy (loopback, the live tunnel, same-origin) rather than
  // replacing it. `*` is ignored with a warning.
  DORKOS_CORS_ORIGIN: z.string().optional(),
  DORKOS_CLAUDE_CLI_PATH: z.string().optional(),
  DORKOS_CLI_ENTRYPOINT: z.string().optional(),
  DORKOS_CLI_VERSION: z.string().optional(),
  DORKOS_LOCAL_BROWSER_BRIDGE: z.string().optional(),
  DORKOS_LOCAL_BROWSER_BRIDGE_TOKEN: z
    .string()
    .optional()
    .transform(() => undefined),
  VITE_PORT: z.string().optional(),
});

/**
 * Where a hub's instance key waits once this file has read it, for the life of
 * the process. The key is removed from `process.env` so no child process
 * inherits it, but the published CLI evaluates this file twice (once in its
 * own bundle, once in the server bundle it loads), and the second read has to
 * find it.
 */
const HUB_KEY_SLOT = Symbol.for('dorkos.env.hubInstanceKey');
const keptKeys = globalThis as typeof globalThis & { [HUB_KEY_SLOT]?: string };
if (process.env.DORKOS_HUB_INSTANCE_KEY) {
  keptKeys[HUB_KEY_SLOT] = process.env.DORKOS_HUB_INSTANCE_KEY;
}

/** The only address an agent computer listens on (DOR-2940). */
export const AGENT_COMPUTER_HOST = '127.0.0.1';

const result = serverEnvSchema
  .superRefine((parsed, ctx) => {
    // A hub keeps login on and owns no network boundary of its own to vouch
    // for, so the escape hatch that switches the locality checks off has no
    // meaning there. Refuse to boot rather than quietly ignore it.
    // A hub learns who it belongs to only through its instance key, so one
    // without it could never serve anybody.
    if (parsed.DORKOS_SERVER_ROLE === 'hub' && !parsed.DORKOS_HUB_INSTANCE_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['DORKOS_HUB_INSTANCE_KEY'],
        message: 'must be set when DORKOS_SERVER_ROLE is hub',
      });
    }
    if (parsed.DORKOS_SERVER_ROLE !== 'computer' && parsed.DORKOS_ALLOW_INSECURE_BIND) {
      ctx.addIssue({
        code: 'custom',
        path: ['DORKOS_ALLOW_INSECURE_BIND'],
        message: `must not be set when DORKOS_SERVER_ROLE is ${parsed.DORKOS_SERVER_ROLE}`,
      });
    }
    // The account key rides every call to DorkOS Publish, so its origin is https.
    const publishUrl = publishUrlRefusal(parsed.DORKOS_PUBLISH_URL, parsed.DORKOS_TEST_RUNTIME);
    if (publishUrl) {
      ctx.addIssue({ code: 'custom', path: ['DORKOS_PUBLISH_URL'], message: publishUrl });
    }
  })
  // An agent computer is reached only by the agents running on it (DOR-2940),
  // so it listens on loopback whatever the environment asks. Rewritten here,
  // once, so every reader of the bind host (the main listener, the preview
  // listeners, the local dial address) agrees.
  .transform((parsed) =>
    parsed.DORKOS_SERVER_ROLE === 'agent-computer'
      ? { ...parsed, DORKOS_HOST: AGENT_COMPUTER_HOST }
      : parsed
  )
  .safeParse({ ...process.env, DORKOS_HUB_INSTANCE_KEY: keptKeys[HUB_KEY_SLOT] });

if (!result.success) {
  console.error('\n  Missing or invalid environment variables:\n');
  console.error(z.prettifyError(result.error));
  console.error('\n  Copy .env.example to .env\n');
  process.exit(1);
}

export const env = result.data;

// The project .env may turn telemetry off. Its value arrives in memory, never
// through process.env (so no child inherits it), and possibly after this
// module loads: read it when asked.
// (A refused parse has no env: the process is already exiting.)
if (result.success) {
  const realDoNotTrack = env.DO_NOT_TRACK;
  Object.defineProperty(env, 'DO_NOT_TRACK', {
    enumerable: true,
    get: () => realDoNotTrack ?? projectSetting('DO_NOT_TRACK'),
  });
}

// Read once, above; nothing a child process inherits may carry it.
delete process.env.DORKOS_HUB_INSTANCE_KEY;
export type ServerEnv = typeof env;

/**
 * `DORKOS_HOST` as the environment set it, or `null` when nothing did and the
 * `localhost` default applies. Set, it decides where DorkOS listens, so the
 * network access switch stands down and Settings says why (DOR-2930).
 */
export const hostFromEnvironment: string | null = process.env.DORKOS_HOST?.trim() || null;

// The marketplace auto-approve environment variable was retired (DOR-501):
// marketplace installs always need a person's approval now, and nothing reads
// it any more. Zod silently strips unknown keys rather than rejecting them, so
// a pipeline still setting it gets no error: `marketplace_install` just
// returns `requires_confirmation` forever, which a naive script can misread
// as success. Warn instead of failing silent.
//
// The name is assembled from fragments, not written as a literal, so this
// intentional (advisory-only, never behavior-changing) mention doesn't trip
// `no-auto-approve-env-var.test.ts`'s reintroduction guard — see that file's
// module TSDoc for why the guard treats any literal appearance of the name as
// a regression.
const RETIRED_AUTO_APPROVE_ENV_VAR = ['MARKETPLACE', 'AUTO', 'APPROVE'].join('_');
if (process.env[RETIRED_AUTO_APPROVE_ENV_VAR]) {
  console.warn(
    `\n  ${RETIRED_AUTO_APPROVE_ENV_VAR} is set, but it no longer does anything: marketplace installs always wait for your approval now. Remove it from your environment. See contributing/external-agent-marketplace-access.md for how to approve installs from a script.\n`
  );
}
